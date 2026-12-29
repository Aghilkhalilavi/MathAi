import asyncio
import hashlib
import importlib
import json
import logging
import os
import re
import secrets
import time
import uuid
from collections import deque
from contextlib import asynccontextmanager
from typing import Any, Dict, List, Optional

from fastapi import Depends, FastAPI, Header, HTTPException
from fastapi.exception_handlers import http_exception_handler
from starlette.exceptions import HTTPException as StarletteHTTPException
from fastapi.responses import FileResponse, HTMLResponse, JSONResponse, RedirectResponse, StreamingResponse
from pydantic import BaseModel

from . import agent_tools, db
from .admin_ui import ADMIN_HTML
from .agent_ui import AGENT_HTML
from .config import settings
from .demo_ui import DEMO_HTML
from .home_ui import HOME_HTML
from .models import ChatCompletionRequest, ChatMessage
from .providers.base import ProviderError
from .registry import PROVIDER_CLASSES, all_models, build_provider, provider_for_model

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(name)s %(levelname)s %(message)s")
log = logging.getLogger("web2api")

async def _crm_auto_sync_loop():
    while True:
        await asyncio.sleep(60)
        try:
            conn = db.get_crm_connection()
            if conn and conn.auto_sync_minutes > 0:
                due = (time.time() - conn.last_sync_at) >= conn.auto_sync_minutes * 60
                if due:
                    log.info("CRM auto-sync: در حال اجرا...")
                    await _run_crm_sync(conn.base_url, conn.username, conn.password)
        except Exception as exc:  # noqa: BLE001
            log.warning("CRM auto-sync failed: %s", exc)


async def recheck_account(acc: "db.Account") -> str:
    """اعتبارِ یک حساب را دوباره می‌سنجد؛ حسابِ سالم زنده می‌شود و خطای شبکه حسابِ نامعتبر را خراب‌تر نمی‌کند."""
    provider = build_provider(acc.provider, acc.secret, user_agent=settings.user_agent, proxy=settings.upstream_proxy or "")
    try:
        if await provider.check_token():
            db.mark_ok(acc.id)
            return "ok"
        db.mark_failure(acc.id, "بررسی توکن ناموفق بود", cooldown=0, invalid=True)
        return "invalid"
    except ProviderError as exc:
        if exc.invalid_token:
            db.mark_failure(acc.id, str(exc), cooldown=0, invalid=True)
            return "invalid"
        if acc.status != "invalid":
            db.mark_failure(acc.id, str(exc), cooldown=60)
        return "unreachable"
    finally:
        await provider.close()


async def _account_recheck_loop() -> None:
    minutes = settings.account_recheck_minutes
    if minutes <= 0:
        return
    while True:
        await asyncio.sleep(minutes * 60)
        try:
            for acc in db.list_accounts():
                if acc.status == "invalid" or (acc.status == "cooldown" and acc.available):
                    res = await recheck_account(acc)
                    log.info("بازبینیِ حساب %s (%s): %s", acc.name, acc.provider, res)
        except Exception as exc:  # noqa: BLE001
            log.warning("account recheck failed: %s", exc)


@asynccontextmanager
async def lifespan(_app: FastAPI):
    tasks = [asyncio.create_task(_crm_auto_sync_loop()), asyncio.create_task(_account_recheck_loop())]
    try:
        yield
    finally:
        for t in tasks:
            t.cancel()


app = FastAPI(title="web2api", version="0.3.0", lifespan=lifespan)


@app.exception_handler(StarletteHTTPException)
async def _http_exc(request, exc):
    # کلاینت‌های OpenAI خطا را در سطحِ بالا (error) می‌خوانند، نه داخلِ detail
    if request.url.path.startswith("/v1/") and isinstance(exc.detail, dict) and "error" in exc.detail:
        return JSONResponse(exc.detail, status_code=exc.status_code, headers=getattr(exc, "headers", None))
    return await http_exception_handler(request, exc)


CODE_MODE_SYSTEM_PROMPT = (
    "You are a coding assistant. Answer with working code first. Use fenced code blocks with the "
    "correct language tag. Keep prose minimal: at most one short sentence before or after the code "
    "block, only if essential. No filler, no repeating the question, no long explanations unless "
    "explicitly asked."
)

DISCLAIMER = (
    "این پروژه فقط برای اهداف آموزشی و پژوهشی است. استفاده از آن ممکن است ناقض شرایط خدمات "
    "سرویس‌های هدف باشد و منجر به مسدود شدن حساب کاربری شود. مسئولیت هرگونه استفاده نادرست بر عهده کاربر است."
)

MAX_FAILOVER_ATTEMPTS = 3


async def admin_auth(authorization: Optional[str] = Header(default=None)):
    """دسترسی به پنل مدیریت: فقط با کلید مالک سرور (API_KEY در .env)، اگر تنظیم شده باشد."""
    if not settings.api_key:
        return
    token = (authorization or "").replace("Bearer ", "", 1).strip()
    if token != settings.api_key:
        raise HTTPException(status_code=401, detail={"error": {"message": "invalid api key", "type": "invalid_request_error"}})


async def get_current_user(authorization: Optional[str] = Header(default=None)) -> Optional[db.User]:
    """احراز هویت چندکاربره برای /v1: هر کاربر با کلید اختصاصی خودش، یا مالک سرور با API_KEY."""
    token = (authorization or "").replace("Bearer ", "", 1).strip()

    if settings.api_key and token == settings.api_key:
        return None  # مالک سرور: بدون احتساب در سهمیه‌ی کاربران

    users = db.list_users()
    if users:
        user = db.get_user_by_api_key(token) if token else None
        if not user:
            raise HTTPException(status_code=401, detail={"error": {"message": "کلید API نامعتبر یا غیرفعال است", "type": "invalid_request_error"}})
        return user

    if settings.api_key:
        raise HTTPException(status_code=401, detail={"error": {"message": "invalid api key", "type": "invalid_request_error"}})

    return None  # هیچ کاربری تعریف نشده و API_KEY هم ست نشده: دسترسی باز و لوکال


class AddAccountBody(BaseModel):
    provider: str = "deepseek-web"
    secret: str
    name: str = ""


class AddUserBody(BaseModel):
    name: str = ""


def _resolve_secret(provider_id: str, preferred_account_id: Optional[str] = None):
    """اکانت DeepSeek سالم را از استخر حساب‌ها انتخاب می‌کند: (secret, account | None)."""
    acc = db.pick_account(provider_id, preferred_account_id)
    if acc:
        return acc.secret, acc
    return None, None


@app.get("/", response_class=HTMLResponse, include_in_schema=False)
async def root():
    return ADMIN_HTML


SITES_DIR = os.path.abspath(os.path.join(os.path.dirname(os.path.dirname(__file__)), "sites"))
_SITE_NAME_RE = re.compile(r"^[A-Za-z0-9_-]{1,64}$")


@app.get("/sites", include_in_schema=False)
async def sites_index():
    names = sorted(d for d in os.listdir(SITES_DIR) if os.path.isdir(os.path.join(SITES_DIR, d))) if os.path.isdir(SITES_DIR) else []
    items = "".join(f'<li><a href="/sites/{n}/">{n}</a></li>' for n in names) or "<li>هنوز سایتی ساخته نشده.</li>"
    return HTMLResponse(f'<!doctype html><meta charset="utf-8"><html dir="rtl" lang="fa"><body style="font-family:Tahoma;padding:24px"><h2>سایت‌ها</h2><ul>{items}</ul></body></html>', headers={"Cache-Control": "no-store"})


@app.get("/sites/{name}", include_in_schema=False)
@app.get("/sites/{name}/{path:path}", include_in_schema=False)
async def serve_site(name: str, path: str = ""):
    if not _SITE_NAME_RE.match(name):
        raise HTTPException(status_code=404, detail="not found")
    root = os.path.join(SITES_DIR, name)
    target = os.path.abspath(os.path.join(root, path))
    if target != root and not target.startswith(root + os.sep):
        raise HTTPException(status_code=404, detail="not found")
    if os.path.isdir(target):
        target = os.path.join(target, "index.html")
    if not os.path.isfile(target):
        raise HTTPException(status_code=404, detail="not found")
    return FileResponse(target, headers={"Cache-Control": "no-store"})


MATH_PORT = int(os.environ.get("MATH_SOLVER_PORT", "3000"))


@app.get("/math/status", include_in_schema=False)
async def math_status():
    import socket

    def probe():
        try:
            with socket.create_connection(("127.0.0.1", MATH_PORT), timeout=1.5):
                return True
        except OSError:
            return False

    return {"up": await asyncio.to_thread(probe), "port": MATH_PORT}


@app.get("/math", response_class=HTMLResponse, include_in_schema=False)
async def math_page():
    return HTMLResponse(
        """<!doctype html><html lang="fa" dir="rtl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>ریاضی‌یار</title><style>html,body{height:100%;margin:0;font-family:Tahoma,sans-serif;background:#f7f8fa}
header{height:44px;display:flex;align-items:center;gap:14px;padding:0 16px;background:#fff;border-bottom:1px solid #e4e7ec;font-size:13px}
header a{color:#405ce0;text-decoration:none}iframe{width:100%;height:calc(100% - 45px);border:0;display:block}
#err{display:none;padding:40px;text-align:center;color:#d92d20}</style></head><body>
<header><a href="/">&larr; داشبورد</a><b>ریاضی‌یار (Math Solver AI)</b><a id="ext" target="_blank">باز کردن در تب جدید</a></header>
<iframe id="f"></iframe><div id="err">سرور ریاضی‌یار روی پورت """ + str(MATH_PORT) + """ در حال اجرا نیست. در پوشهٔ پروژه <code dir="ltr">npm start</code> را بزنید.</div>
<script>const u=location.protocol+'//'+location.hostname+':'+""" + str(MATH_PORT) + """+'/';document.getElementById('ext').href=u;
fetch('/math/status',{cache:'no-store'}).then(r=>r.json()).then(j=>{if(j.up){document.getElementById('f').src=u}else{document.getElementById('f').style.display='none';document.getElementById('err').style.display='block'}});</script></body></html>""",
        headers={"Cache-Control": "no-store"},
    )


@app.get("/chat", response_class=HTMLResponse, include_in_schema=False)
async def chat_page():
    return HOME_HTML


@app.get("/health")
async def health():
    accounts = db.list_accounts()
    return {
        "status": "ok",
        "accounts": len(accounts),
        "users": len(db.list_users()),
        "conversations": len(db.list_conversations()),
        "providers": list(PROVIDER_CLASSES.keys()),
        "disclaimer": DISCLAIMER,
    }


@app.get("/v1/models")
async def list_models():
    return {
        "object": "list",
        "data": [
            {
                "id": m["id"],
                "object": "model",
                "created": 1700000000,
                "owned_by": m["provider"],
                "description": m["name"],
            }
            for m in all_models()
        ],
    }


def _openai_chunk(chunk_id: str, model: str, delta: Dict[str, Any], finish: Optional[str] = None) -> str:
    payload = {
        "id": chunk_id,
        "object": "chat.completion.chunk",
        "created": int(time.time()),
        "model": model,
        "choices": [{"index": 0, "delta": delta, "finish_reason": finish}],
    }
    return f"data: {json.dumps(payload, ensure_ascii=False)}\n\n"


def _openai_final(chunk_id: str, model: str, content: str, reasoning: str, usage: Dict[str, int]) -> Dict[str, Any]:
    message: Dict[str, Any] = {"role": "assistant", "content": content}
    if reasoning:
        message["reasoning_content"] = reasoning
    return {
        "id": chunk_id,
        "object": "chat.completion",
        "created": int(time.time()),
        "model": model,
        "choices": [{"index": 0, "message": message, "finish_reason": "stop"}],
        "usage": usage,
    }


_rate_windows: Dict[str, deque] = {}


def _check_rate_limit(user: Optional[db.User]) -> None:
    limit = settings.rate_limit_per_minute
    if not user or limit <= 0:
        return
    now = time.monotonic()
    window = _rate_windows.setdefault(user.id, deque())
    while window and now - window[0] > 60:
        window.popleft()
    if len(window) >= limit:
        retry = max(1, int(60 - (now - window[0])) + 1)
        raise HTTPException(status_code=429, headers={"Retry-After": str(retry)}, detail={"error": {"message": f"سقفِ {limit} درخواست در دقیقه پر شده؛ {retry} ثانیه‌ی دیگر دوباره امتحان کنید.", "type": "rate_limit_error"}})
    window.append(now)


@app.post("/v1/chat/completions")
async def chat_completions(req: ChatCompletionRequest, user: Optional[db.User] = Depends(get_current_user)):
    _check_rate_limit(user)
    return await _chat_completions_impl(req, user)


@app.post("/admin/api/test-chat", dependencies=[Depends(admin_auth)])
async def admin_test_chat(req: ChatCompletionRequest):
    """همان endpoint چت، ولی فقط برای باکس «تست چت زنده»ی خود داشبورد (بدون نیاز به کلید کاربر)."""
    return await _chat_completions_impl(req, None)


def _upstream_http_error(exc: ProviderError) -> HTTPException:
    headers = {"Retry-After": "5"} if (exc.status == 429 or exc.status >= 500) else None
    return HTTPException(
        status_code=exc.status,
        headers=headers,
        detail={"error": {"message": str(exc), "type": "upstream_error"}},
    )


SINGLE_CHAT_MAX_MESSAGES = 200


async def _chat_completions_impl(req: ChatCompletionRequest, user: Optional[db.User]):
    if user and user.single_chat and not req.session_id:
        # این کلید «یک چتِ واحد» دارد: همه‌ی درخواست‌هایش در یک گفت‌وگوی ثابتِ DeepSeek ادامه پیدا می‌کنند
        req.session_id = f"single-{user.id}"
        current = db.get_conversation(req.session_id)
        if current and current.msg_count >= SINGLE_CHAT_MAX_MESSAGES:
            archived = db.archive_conversation(req.session_id)
            log.info("چتِ واحدِ کلیدِ %s به %d پیام رسید؛ بایگانی شد (%s) و چتِ تازه شروع می‌شود.", user.id, current.msg_count, archived)
    provider_id = provider_for_model(req.model)
    conv = db.get_conversation(req.session_id) if req.session_id else None
    preferred_account_id = conv.account_id if conv and conv.provider == provider_id else None
    secret, account = _resolve_secret(provider_id, preferred_account_id)
    provider_cls = PROVIDER_CLASSES.get(provider_id)
    if not secret and not (provider_cls and not provider_cls.requires_account):
        raise HTTPException(
            status_code=503,
            detail={"error": {"message": f"هیچ حساب فعالی برایِ «{provider_id}» ثبت نشده؛ از /admin یک حساب اضافه کنید.", "type": "server_error"}},
        )
    secret = secret or ""

    messages = [m.model_dump(exclude_none=True) for m in req.messages]
    if not any((m.get("content") or "").strip() if isinstance(m.get("content"), str) else m.get("content") for m in messages):
        raise HTTPException(status_code=400, detail={"error": {"message": "empty prompt", "type": "invalid_request_error"}})

    if req.mode == "code":
        messages = [{"role": "system", "content": CODE_MODE_SYSTEM_PROMPT}] + messages

    provider = build_provider(provider_id, secret, user_agent=settings.user_agent, proxy=settings.upstream_proxy or "")
    chunk_id = f"chatcmpl-{uuid.uuid4().hex[:24]}"
    user_id = user.id if user else None

    upstream_session_id = (
        conv.upstream_session_id
        if conv and conv.provider == provider_id and account and conv.account_id == account.id
        else ""
    )
    send_messages, parent_message_id = _plan_upstream_messages(messages, conv if upstream_session_id else None)

    started = time.time()

    if req.stream:
        async def event_stream():
            thinking_mode = "reason" in req.model.lower() or "r1" in req.model.lower() or "think" in req.model.lower()
            try:
                yield _openai_chunk(chunk_id, req.model, {"role": "assistant", "content": ""})
                async for path, text in provider.completion(send_messages, req.model, upstream_session_id, parent_message_id):
                    if not text:
                        continue
                    if path == "thinking":
                        if thinking_mode:
                            yield _openai_chunk(chunk_id, req.model, {"reasoning_content": text})
                    else:
                        yield _openai_chunk(chunk_id, req.model, {"content": text})
                yield _openai_chunk(chunk_id, req.model, {}, "stop")
                yield "data: [DONE]\n\n"
                if account:
                    db.mark_ok(account.id)
                db.add_log(provider_id, req.model, "ok", int((time.time() - started) * 1000), user_id=user_id)
                _save_conversation(req, provider_id, account, provider, user_id, messages, conv)
            except ProviderError as exc:
                if account:
                    db.mark_failure(account.id, str(exc), cooldown=300 if exc.invalid_token else 60, invalid=exc.invalid_token)
                db.add_log(provider_id, req.model, "error", int((time.time() - started) * 1000), str(exc), user_id=user_id)
                yield _openai_chunk(chunk_id, req.model, {"content": f"\n[خطای بالادستی: {exc}]"}, "stop")
                yield "data: [DONE]\n\n"
            except asyncio.CancelledError:
                db.add_log(provider_id, req.model, "cancelled", int((time.time() - started) * 1000), "اتصالِ کلاینت وسطِ استریم قطع شد", user_id=user_id)
                raise
            finally:
                await provider.close()

        return StreamingResponse(
            event_stream(),
            media_type="text/event-stream",
            headers={
                "Cache-Control": "no-cache",
                "Connection": "keep-alive",
                "X-Accel-Buffering": "no",
            },
        )

    try:
        for attempt in range(MAX_FAILOVER_ATTEMPTS):
            content_parts: List[str] = []
            thinking_parts: List[str] = []
            try:
                async for path, text in provider.completion(send_messages, req.model, upstream_session_id, parent_message_id):
                    if path == "thinking":
                        thinking_parts.append(text)
                    else:
                        content_parts.append(text)
                if account:
                    db.mark_ok(account.id)
                db.add_log(provider_id, req.model, "ok", int((time.time() - started) * 1000), user_id=user_id)
                conv_id = _save_conversation(req, provider_id, account, provider, user_id, messages, conv)
                break
            except ProviderError as exc:
                if account:
                    db.mark_failure(account.id, str(exc), cooldown=300 if exc.invalid_token else 60, invalid=exc.invalid_token)
                db.add_log(provider_id, req.model, "error", int((time.time() - started) * 1000), str(exc), user_id=user_id)
                if exc.status == 400 or attempt == MAX_FAILOVER_ATTEMPTS - 1:
                    raise _upstream_http_error(exc)
                await provider.close()
                secret, account = _resolve_secret(provider_id, None)
                if account is None or not secret:
                    raise _upstream_http_error(exc)
                provider = build_provider(provider_id, secret, user_agent=settings.user_agent, proxy=settings.upstream_proxy or "")
                upstream_session_id = ""
                send_messages, parent_message_id = messages, None
                log.info("failover به حسابِ دیگر برایِ %s (دور %d)", provider_id, attempt + 1)
                continue
    finally:
        await provider.close()

    content = "".join(content_parts)
    reasoning = "".join(thinking_parts)
    usage = {
        "prompt_tokens": sum(len(str(m.get("content", ""))) for m in messages) // 4,
        "completion_tokens": (len(content) + len(reasoning)) // 4,
        "total_tokens": 0,
    }
    usage["total_tokens"] = usage["prompt_tokens"] + usage["completion_tokens"]
    resp = _openai_final(chunk_id, req.model, content, reasoning, usage)
    return JSONResponse(resp, headers={"x-web2api-session-id": conv_id})


def _dialog_turns(messages: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    return [m for m in messages if m.get("role") != "system"]


def _turns_fingerprint(turns: List[Dict[str, Any]]) -> str:
    """اثرِ انگشتِ پیام‌های سمتِ ما (بدونِ پاسخ‌های مدل، که متنِ واقعی‌شان فقط در خودِ دیپ‌سیک است)."""
    ours = [[m.get("role"), m.get("content")] for m in turns if m.get("role") != "assistant"]
    return hashlib.sha1(json.dumps(ours, ensure_ascii=False, sort_keys=True).encode("utf-8")).hexdigest()


def _plan_upstream_messages(
    messages: List[Dict[str, Any]], conv: Optional[db.Conversation]
) -> "tuple[List[Dict[str, Any]], Optional[int]]":
    """چه چیزی باید به چتِ بالادستی فرستاده شود.

    اگر همین چت قبلاً در دیپ‌سیک ادامه داشته و تاریخچه‌ی ارسالی فقط چند پیام به انتهایش اضافه کرده،
    فقط همان پیام‌های تازه فرستاده می‌شوند (دیپ‌سیک بقیه را خودش به خاطر دارد). در غیر این صورت
    (تاریخچه عوض شده، یا اولین پیام) کلِ تاریخچه فرستاده می‌شود.
    """
    if not conv or not conv.upstream_session_id or conv.parent_message_id is None:
        return messages, None
    turns = _dialog_turns(messages)
    n = conv.sent_count
    if n > 0 and len(turns) > n and _turns_fingerprint(turns[:n]) == conv.sent_hash:
        new = [m for m in turns[n:] if m.get("role") != "assistant"]
        if new:
            return new, conv.parent_message_id
    return messages, conv.parent_message_id


def _save_conversation(
    req: ChatCompletionRequest,
    provider_id: str,
    account,
    provider,
    user_id: Optional[str] = None,
    messages: Optional[List[Dict[str, Any]]] = None,
    prev: Optional[db.Conversation] = None,
) -> str:
    upstream_id = getattr(provider, "last_session_id", "") or ""
    message_id = getattr(provider, "last_message_id", None)
    conv_id = req.session_id or uuid.uuid4().hex[:16]
    first_user = next((m.content for m in req.messages if m.role == "user" and isinstance(m.content, str)), "")
    turns = _dialog_turns(messages or [])
    tracked = bool(upstream_id) and message_id is not None
    db.save_conversation(
        db.Conversation(
            id=conv_id,
            provider=provider_id,
            account_id=account.id if account else None,
            upstream_session_id=upstream_id,
            model=req.model,
            title=(prev.title if prev and prev.title else (first_user or "")[:60]),
            user_id=user_id,
            created_at=prev.created_at if prev else time.time(),
            parent_message_id=message_id if tracked else None,
            # +1 برای پاسخی که دیپ‌سیک همین الان داد و در درخواستِ بعدی به‌صورت assistant برمی‌گردد
            sent_count=len(turns) + 1 if tracked else 0,
            sent_hash=_turns_fingerprint(turns) if tracked else "",
            msg_count=(prev.msg_count if prev else 0) + 1,
        )
    )
    return conv_id


# ---------- Admin API (فقط با کلید مالک سرور) ----------


@app.get("/admin/providers", dependencies=[Depends(admin_auth)])
async def api_list_providers():
    out = []
    for pid, cls in PROVIDER_CLASSES.items():
        accounts = db.list_accounts(pid)
        out.append(
            {
                "id": pid,
                "label_fa": cls.label_fa,
                "models": cls.models,
                "account_count": len(accounts),
                "healthy_accounts": len([a for a in accounts if a.status == "ok"]),
            }
        )
    return out


@app.get("/admin/api/accounts", dependencies=[Depends(admin_auth)])
async def api_list_accounts():
    return [
        {
            "id": a.id,
            "provider": a.provider,
            "name": a.name,
            "status": a.status,
            "last_error": a.last_error,
            "failure_count": a.failure_count,
            "cooldown_until": a.cooldown_until,
            "created_at": a.created_at,
            "secret_preview": (a.secret[:6] + "...") if a.secret else "",
        }
        for a in db.list_accounts()
    ]


@app.post("/admin/api/accounts", dependencies=[Depends(admin_auth)])
async def api_add_account(body: AddAccountBody):
    if body.provider not in PROVIDER_CLASSES:
        raise HTTPException(status_code=400, detail=f"ارائه‌دهنده‌ی ناشناخته: {body.provider}")
    acc = db.add_account(body.provider, body.name, body.secret)
    provider = build_provider(body.provider, acc.secret, user_agent=settings.user_agent, proxy=settings.upstream_proxy or "")
    try:
        ok = await provider.check_token()
        if ok:
            db.mark_ok(acc.id)
        else:
            db.mark_failure(acc.id, "بررسی توکن ناموفق بود", cooldown=0, invalid=True)
    except ProviderError as exc:
        db.mark_failure(acc.id, str(exc), cooldown=0, invalid=exc.invalid_token)
    finally:
        await provider.close()
    fresh = db.get_account(acc.id)
    return {"id": acc.id, "status": fresh.status, "last_error": fresh.last_error}


@app.post("/admin/api/accounts/{account_id}/recheck", dependencies=[Depends(admin_auth)])
async def api_recheck_account(account_id: str):
    acc = db.get_account(account_id)
    if not acc:
        raise HTTPException(status_code=404, detail="account not found")
    result = await recheck_account(acc)
    fresh = db.get_account(account_id)
    return {"result": result, "status": fresh.status, "last_error": fresh.last_error}


@app.delete("/admin/api/accounts/{account_id}", dependencies=[Depends(admin_auth)])
async def api_delete_account(account_id: str):
    if not db.remove_account(account_id):
        raise HTTPException(status_code=404, detail="account not found")
    return {"deleted": account_id}


@app.get("/admin/api/conversations", dependencies=[Depends(admin_auth)])
async def api_list_conversations():
    return [
        {
            "id": c.id,
            "provider": c.provider,
            "account_id": c.account_id,
            "user_id": c.user_id,
            "model": c.model,
            "title": c.title,
            "created_at": c.created_at,
        }
        for c in db.list_conversations()
    ]


@app.delete("/admin/api/conversations/{conv_id}", dependencies=[Depends(admin_auth)])
async def api_delete_conversation(conv_id: str):
    if not db.delete_conversation(conv_id):
        raise HTTPException(status_code=404, detail="conversation not found")
    return {"deleted": conv_id}


@app.get("/admin/logs", dependencies=[Depends(admin_auth)])
async def api_logs(limit: int = 100):
    return db.list_logs(limit)


# ---------- مدیریت کاربران (دسترسی چندکاربره به /v1) ----------


@app.get("/admin/api/users", dependencies=[Depends(admin_auth)])
async def api_list_users():
    convs = db.list_conversations()
    chat_counts: Dict[str, int] = {}
    for c in convs:
        if c.user_id:
            chat_counts[c.user_id] = chat_counts.get(c.user_id, 0) + 1
    return [
        {
            "id": u.id,
            "name": u.name,
            "api_key": u.api_key,
            "active": u.active,
            "request_count": u.request_count,
            "chat_count": chat_counts.get(u.id, 0),
            "single_chat": u.single_chat,
            "last_used_at": u.last_used_at,
            "created_at": u.created_at,
        }
        for u in db.list_users()
    ]


@app.post("/admin/api/users", dependencies=[Depends(admin_auth)])
async def api_add_user(body: AddUserBody):
    api_key = "w2a-" + secrets.token_urlsafe(24)
    user = db.add_user(body.name, api_key)
    return {"id": user.id, "name": user.name, "api_key": user.api_key}


class UserSingleChatBody(BaseModel):
    single_chat: bool


@app.patch("/admin/api/users/{user_id}", dependencies=[Depends(admin_auth)])
async def api_update_user(user_id: str, body: UserSingleChatBody):
    if not db.set_user_single_chat(user_id, body.single_chat):
        raise HTTPException(status_code=404, detail="user not found")
    return {"id": user_id, "single_chat": body.single_chat}


@app.delete("/admin/api/users/{user_id}", dependencies=[Depends(admin_auth)])
async def api_delete_user(user_id: str):
    if not db.remove_user(user_id):
        raise HTTPException(status_code=404, detail="user not found")
    return {"deleted": user_id}


@app.get("/admin", response_class=HTMLResponse)
async def admin_page():
    return ADMIN_HTML




# ---------- لیدهای وارد‌شده از CRM (فروشیار / Meta CRM) ----------

CRM_LEAD_SYSTEM_PROMPT = """تو یک مشاور ارشد فروش و بازاریابی فارسی‌زبان هستی. یک رکورد واقعی از سیستم CRM یک
فروشنده به تو داده می‌شود (شامل نام، محصول مدنظر، وضعیت پیگیری، تعداد تماس، یادداشت‌ها و غیره). بر اساس همین
داده‌ها خروجی را دقیقاً با این ساختار و به فارسی بنویس:

## امتیاز لید: <یک عدد بین 0 تا 100>
یک جمله دلیل کوتاه.

## تحلیل وضعیت فعلی
۲-۳ جمله: این لید الان کجای مسیر فروش است و چرا (بر اساس مرحله، تعداد تماس، نتیجه‌ی آخرین تماس).

## مسیر پیشنهادی پیگیری
۳ تا ۵ قدم عملی و مشخص که فروشنده باید دقیقاً چه کاری با همین لید انجام دهد.

## پیام نمونه برای ارسال
یک پیام کوتاه و حرفه‌ای (۲-۴ جمله) که فروشنده می‌تواند مستقیم برای این لید بفرستد.

فقط بر اساس داده‌ی داده‌شده تحلیل کن، حدس اضافه نزن."""


def _build_crm_lead_prompt(lead: "db.CrmLead") -> str:
    parts = [f"نام: {lead.name or 'نامشخص'}"]
    if lead.phone:
        parts.append(f"تلفن: {lead.phone}")
    if lead.product:
        parts.append(f"محصول/دوره‌ی مدنظر: {lead.product}")
    if lead.segment:
        parts.append(f"دسته‌بندی/جو مشتری: {lead.segment}")
    if lead.source:
        parts.append(f"منبع لید: {lead.source}")
    if lead.stage:
        parts.append(f"مرحله‌ی فعلی در CRM: {lead.stage}")
    parts.append(f"تعداد تماس‌های گرفته‌شده: {lead.call_count}")
    if lead.notes:
        parts.append(f"یادداشت فروشنده: {lead.notes}")
    return "\n".join(parts)


@app.get("/admin/api/crm-leads", dependencies=[Depends(admin_auth)])
async def api_list_crm_leads():
    return [
        {
            "id": l.id, "name": l.name, "phone": l.phone, "product": l.product,
            "segment": l.segment, "source": l.source, "stage": l.stage, "notes": l.notes,
            "call_count": l.call_count, "analysis": l.analysis, "score": l.score,
            "imported_at": l.imported_at, "analyzed_at": l.analyzed_at,
        }
        for l in db.list_crm_leads()
    ]


def _import_raw_crm_leads(payload: List[Dict[str, Any]]) -> List[str]:
    imported = []
    for raw in payload:
        custom = raw.get("custom_data") or {}
        if isinstance(custom, str):
            try:
                custom = json.loads(custom)
            except Exception:
                custom = {}
        notes_parts = []
        if raw.get("notes"):
            notes_parts.append(str(raw["notes"]))
        analysis = custom.get("last_call_analysis") or {}
        if analysis.get("summary"):
            notes_parts.append(f"آخرین تماس: {analysis['summary']}")
        if custom.get("last_interest_level"):
            notes_parts.append(f"سطح علاقه: {custom['last_interest_level']}")
        if custom.get("last_call_outcome"):
            notes_parts.append(f"نتیجه‌ی آخرین تماس: {custom['last_call_outcome']}")
        lead = db.add_crm_lead(
            external_id=str(raw.get("id") or ""),
            name=raw.get("full_name") or raw.get("username") or "",
            phone=raw.get("phone") or "",
            product=raw.get("novinhub_product_name") if (raw.get("novinhub_product_name") and raw.get("novinhub_product_name") != "نامشخص") else (raw.get("product_id") or raw.get("interest") or ""),
            segment=raw.get("novinhub_segment") or "",
            source=raw.get("source") or raw.get("platform") or "",
            stage=raw.get("stage") or "",
            notes=" | ".join(notes_parts),
            call_count=raw.get("call_count") or 0,
            raw_json=json.dumps(raw, ensure_ascii=False),
        )
        imported.append(lead.id)
    return imported


@app.post("/admin/api/crm-leads/import", dependencies=[Depends(admin_auth)])
async def api_import_crm_leads(payload: List[Dict[str, Any]]):
    imported = _import_raw_crm_leads(payload)
    return {"imported": len(imported), "ids": imported}


# ---------- اتصال خودکار به فروشیار (Playwright، بدون دخالت دستی) ----------

class CrmConnectRequest(BaseModel):
    base_url: str = "https://salesmohsenmodhej.ir"
    username: str
    password: str
    auto_sync_minutes: int = 0


@app.get("/admin/api/crm-connection", dependencies=[Depends(admin_auth)])
async def api_get_crm_connection():
    conn = db.get_crm_connection()
    if not conn:
        return {"connected": False}
    return {
        "connected": True,
        "base_url": conn.base_url,
        "username": conn.username,
        "auto_sync_minutes": conn.auto_sync_minutes,
        "last_sync_at": conn.last_sync_at,
        "last_sync_status": conn.last_sync_status,
        "last_sync_count": conn.last_sync_count,
    }


@app.delete("/admin/api/crm-connection", dependencies=[Depends(admin_auth)])
async def api_delete_crm_connection():
    db.clear_crm_connection()
    return {"disconnected": True}


async def _run_crm_sync(base_url: str, username: str, password: str) -> int:
    from .crm_sync import CrmSyncError, sync_meta_crm_leads

    try:
        raw_leads = await sync_meta_crm_leads(base_url, username, password)
    except CrmSyncError as exc:
        db.update_crm_sync_result(f"error: {exc}", 0)
        raise HTTPException(status_code=400, detail={"error": {"message": str(exc)}})
    except Exception as exc:  # noqa: BLE001
        db.update_crm_sync_result(f"error: {exc}", 0)
        raise HTTPException(status_code=502, detail={"error": {"message": f"همگام‌سازی ناموفق بود: {exc}"}})
    imported = _import_raw_crm_leads(raw_leads)
    db.update_crm_sync_result("ok", len(imported))
    return len(imported)


@app.post("/admin/api/crm-connect", dependencies=[Depends(admin_auth)])
async def api_crm_connect(req: CrmConnectRequest):
    db.set_crm_connection(req.base_url, req.username, req.password, req.auto_sync_minutes)
    count = await _run_crm_sync(req.base_url, req.username, req.password)
    return {"connected": True, "imported": count}


@app.post("/admin/api/crm-sync", dependencies=[Depends(admin_auth)])
async def api_crm_sync_now():
    conn = db.get_crm_connection()
    if not conn:
        raise HTTPException(status_code=400, detail={"error": {"message": "هنوز به هیچ CRM وصل نشده‌ای"}})
    count = await _run_crm_sync(conn.base_url, conn.username, conn.password)
    return {"imported": count}


@app.post("/admin/api/crm-leads/{lead_id}/analyze", dependencies=[Depends(admin_auth)])
async def api_analyze_crm_lead(lead_id: str):
    lead = db.get_crm_lead(lead_id)
    if not lead:
        raise HTTPException(status_code=404, detail={"error": {"message": "لید پیدا نشد"}})
    chat_req = ChatCompletionRequest(
        model="deepseek-chat",
        stream=False,
        messages=[
            ChatMessage(role="system", content=CRM_LEAD_SYSTEM_PROMPT),
            ChatMessage(role="user", content=_build_crm_lead_prompt(lead)),
        ],
    )
    resp = await _chat_completions_impl(chat_req, None)
    content = json.loads(resp.body)["choices"][0]["message"]["content"]
    score = None
    m = re.search(r"امتیاز[^\d]{0,10}(\d{1,3})", content)
    if m:
        score = min(100, int(m.group(1)))
    db.save_crm_lead_analysis(lead_id, content, score)
    return {"analysis": content, "score": score}


@app.delete("/admin/api/crm-leads/{lead_id}", dependencies=[Depends(admin_auth)])
async def api_delete_crm_lead(lead_id: str):
    db.remove_crm_lead(lead_id)
    return {"deleted": lead_id}


# ---------- افزونه: دستیارِ عامل‌محورِ کدنویسی روی یک پروژه‌ی محلی (مثلِ Claude Code) ----------

AGENT_MAX_STEPS = 6


AGENT_DEFAULT_MODEL = "deepseek-chat"


class AgentTurnRequest(BaseModel):
    workspace: str
    history: List[Dict[str, Any]] = []
    message: str
    model: str = AGENT_DEFAULT_MODEL


class AgentConfirmRequest(BaseModel):
    workspace: str
    history: List[Dict[str, Any]] = []
    pending: Dict[str, Any]
    approved: bool
    model: str = AGENT_DEFAULT_MODEL


def _project_session_id(workspace: str) -> str:
    """یک شناسه‌ی ثابت برای هر پروژه، تا همه‌ی گام‌های ایجنت در همان یک چتِ DeepSeek بمانند."""
    key = os.path.normcase(os.path.abspath(workspace))
    return "proj-" + hashlib.sha1(key.encode("utf-8")).hexdigest()[:16]


async def _agent_call_model(messages: List[Dict[str, Any]], model: str, workspace: str) -> str:
    chat_req = ChatCompletionRequest(
        model=model,
        stream=False,
        messages=[ChatMessage(**m) for m in messages],
        session_id=_project_session_id(workspace),
    )
    resp = await _chat_completions_impl(chat_req, None)
    return json.loads(resp.body)["choices"][0]["message"]["content"] or ""


def _agent_workspace(raw: str) -> str:
    workspace = os.path.abspath(raw or "")
    if not os.path.isdir(workspace):
        raise HTTPException(status_code=400, detail={"error": {"message": f"مسیرِ پروژه معتبر نیست یا پیدا نشد: {raw}"}})
    return workspace


_agent_progress: Dict[str, str] = {}
_agent_changes: Dict[str, int] = {}


def _set_progress(workspace: str, text: Optional[str]) -> None:
    if text is None:
        _agent_progress.pop(workspace, None)
    else:
        _agent_progress[workspace] = text


async def _agent_loop(
    workspace: str, history: List[Dict[str, Any]], model: str = AGENT_DEFAULT_MODEL, max_steps: int = AGENT_MAX_STEPS
) -> Dict[str, Any]:
    actions: List[str] = []
    for _ in range(max_steps):
        tree = agent_tools.build_project_tree(workspace)
        sys_messages = [
            {"role": "system", "content": agent_tools.SYSTEM_PROMPT},
            {"role": "system", "content": f"ساختارِ کلیِ پروژه (ریشه: {os.path.basename(workspace)}):\n{tree}"},
        ]
        _set_progress(workspace, "🤔 مدل در حال فکر کردن…")
        reply = await _agent_call_model(sys_messages + history, model, workspace)
        tool = agent_tools.match_tool_call(reply)

        if not tool:
            if agent_tools.unverified_change_claim(reply, history):
                reply += "\n\n⚠️ توجه: در این گفتگو هیچ تغییری با موفقیت اعمال نشده؛ ادعای بالا تأیید نشده است."
            history.append({"role": "assistant", "content": reply})
            return {"done": True, "reply": reply, "history": history, "actions": actions, "pending": None}

        history.append({"role": "assistant", "content": reply[: tool.end]})

        if tool.type in ("SEARCH", "LIST_DIR", "READ_FILE"):
            try:
                if tool.type == "SEARCH":
                    result = agent_tools.search_workspace(workspace, tool.arg)
                    actions.append("🔍 جست‌وجو: " + tool.arg)
                elif tool.type == "LIST_DIR":
                    result = agent_tools.list_dir(workspace, tool.arg)
                    actions.append("📂 لیست: " + tool.arg)
                else:
                    result = agent_tools.read_file(workspace, tool.arg)
                    actions.append("📄 خواندن: " + tool.arg)
                _set_progress(workspace, actions[-1])
            except agent_tools.AgentToolError as e:
                result = "خطا: " + str(e)
            history.append({"role": "user", "content": "[نتیجه‌ی ابزار]\n" + result})
            continue

        if tool.type == "RUN":
            return {
                "done": False, "history": history, "actions": actions,
                "pending": {"type": "RUN", "command": tool.arg},
            }

        if tool.type == "WRITE_FILE":
            try:
                exists = os.path.isfile(agent_tools.resolve_safe(workspace, tool.arg))
                old_content = agent_tools.read_file_raw(workspace, tool.arg) if exists else ""
            except agent_tools.AgentToolError as e:
                history.append({"role": "user", "content": "[نتیجه‌ی ابزار]\nخطا: " + str(e)})
                continue
            return {
                "done": False, "history": history, "actions": actions,
                "pending": {
                    "type": "WRITE_FILE", "path": tool.arg, "content": tool.write_content,
                    "existed": exists, "old_content": old_content,
                },
            }

        if tool.type == "EDIT":
            try:
                old_content, new_content = agent_tools.apply_edit(workspace, tool.arg, tool.edit_old, tool.edit_new)
            except agent_tools.AgentToolError as e:
                history.append({"role": "user", "content": "[نتیجه‌ی ابزار]\nخطا: " + str(e)})
                continue
            return {
                "done": False, "history": history, "actions": actions,
                "pending": {"type": "EDIT", "path": tool.arg, "old_content": old_content, "new_content": new_content},
            }

    final = "⚠️ به سقفِ تعدادِ قدم‌ها رسیدم — اگر هنوز کار مونده، دوباره بگو ادامه بده."
    history.append({"role": "assistant", "content": final})
    return {"done": True, "reply": final, "history": history, "actions": actions, "pending": None}


_agent_ui_mtime = 0.0
_agent_ui_html = AGENT_HTML


def _current_agent_html() -> str:
    """صفحه‌ی /agent را وقتی agent_ui.py تغییر کرد دوباره می‌خواند تا ویرایش‌ها بدون ری‌استارت در پیش‌نمایش دیده شوند."""
    global _agent_ui_mtime, _agent_ui_html
    try:
        from . import agent_ui

        mtime = os.path.getmtime(agent_ui.__file__)
        if mtime != _agent_ui_mtime:
            if _agent_ui_mtime:
                importlib.reload(agent_ui)
            _agent_ui_mtime, _agent_ui_html = mtime, agent_ui.AGENT_HTML
    except Exception:
        log.exception("agent_ui reload failed")
    return _agent_ui_html


@app.get("/demo", response_class=HTMLResponse)
async def demo_page():
    return DEMO_HTML


@app.get("/agent", response_class=HTMLResponse)
async def agent_page():
    return HTMLResponse(_current_agent_html(), headers={"Cache-Control": "no-store"})


@app.get("/admin/api/agent/files", dependencies=[Depends(admin_auth)])
async def api_agent_files(workspace: str, path: str = ""):
    """لیستِ یک پوشه (بدونِ صدا زدنِ مدل) — برای درختِ فایلِ کناریِ صفحه‌ی افزونه."""
    ws = _agent_workspace(workspace)
    abs_path = agent_tools.resolve_safe(ws, path)
    if not os.path.isdir(abs_path):
        raise HTTPException(status_code=400, detail={"error": {"message": f"پوشه نیست: {path}"}})
    entries = []
    try:
        for e in sorted(os.scandir(abs_path), key=lambda x: (not x.is_dir(), x.name.lower())):
            if e.name in agent_tools.IGNORE_DIRS or (e.name.startswith(".") and e.name not in agent_tools.KEEP_HIDDEN):
                continue
            entries.append({"name": e.name, "is_dir": e.is_dir()})
    except OSError as exc:
        raise HTTPException(status_code=400, detail={"error": {"message": str(exc)}})
    return {"path": path, "entries": entries}


@app.post("/admin/api/agent/turn", dependencies=[Depends(admin_auth)])
async def api_agent_turn(req: AgentTurnRequest):
    workspace = _agent_workspace(req.workspace)
    history = list(req.history) + [{"role": "user", "content": req.message}]
    try:
        return await _agent_loop(workspace, history, model=req.model or AGENT_DEFAULT_MODEL)
    finally:
        _set_progress(workspace, None)


@app.get("/admin/api/agent/progress", dependencies=[Depends(admin_auth)])
async def api_agent_progress(workspace: str):
    """مرحله‌ی جاریِ حلقه‌ی دستیار (برای نمایشِ پیشرفت در صفحه)."""
    ws = _agent_workspace(workspace)
    return {"step": _agent_progress.get(ws, ""), "changes": _agent_changes.get(ws, 0)}


STALE_PENDING_MSG = "خطا: فایل بعد از پیشنهادِ این تغییر عوض شده و تغییر اعمال نشد؛ فایل را دوباره بخوان و تغییر را از نو پیشنهاد بده."


@app.post("/admin/api/agent/confirm", dependencies=[Depends(admin_auth)])
async def api_agent_confirm(req: AgentConfirmRequest):
    workspace = _agent_workspace(req.workspace)
    history = list(req.history)
    pending = req.pending

    if not req.approved:
        result_text = "کاربر این عملیات را رد کرد."
    else:
        try:
            if pending.get("type") == "RUN":
                result_text = agent_tools.run_command(workspace, pending["command"])
            elif pending.get("type") == "WRITE_FILE":
                if pending.get("existed") and agent_tools.read_file_raw(workspace, pending["path"]) != (pending.get("old_content") or ""):
                    result_text = STALE_PENDING_MSG
                else:
                    result_text = agent_tools.write_file(workspace, pending["path"], pending["content"])
                    result_text += agent_tools.verify_file(workspace, pending["path"])
                    _agent_changes[workspace] = _agent_changes.get(workspace, 0) + 1
                    if settings.agent_auto_test and "خطای سینتکس" not in result_text:
                        result_text += await asyncio.to_thread(agent_tools.auto_test, workspace, pending["path"])
            elif pending.get("type") == "EDIT":
                if agent_tools.read_file_raw(workspace, pending["path"]) != (pending.get("old_content") or ""):
                    result_text = STALE_PENDING_MSG
                else:
                    agent_tools.save_text(agent_tools.resolve_safe(workspace, pending["path"]), pending["new_content"])
                    result_text = "ویرایش با موفقیت اعمال شد: " + pending["path"]
                    result_text += agent_tools.verify_file(workspace, pending["path"])
                    _agent_changes[workspace] = _agent_changes.get(workspace, 0) + 1
                    if settings.agent_auto_test and "خطای سینتکس" not in result_text:
                        result_text += await asyncio.to_thread(agent_tools.auto_test, workspace, pending["path"])
            else:
                result_text = "خطا: نوع عملیاتِ ناشناخته"
        except Exception as e:  # noqa: BLE001
            result_text = "خطا: " + str(e)

    history.append({"role": "user", "content": "[نتیجه‌ی ابزار]\n" + result_text})
    try:
        return await _agent_loop(workspace, history, model=req.model or AGENT_DEFAULT_MODEL)
    finally:
        _set_progress(workspace, None)




# ---------- NotebookLM (کتابخانه‌ی غیررسمیِ notebooklm-py؛ نیازمندِ لاگینِ گوگل که کاربر خودش انجام می‌دهد) ----------

class NotebookCreateBody(BaseModel):
    title: str


class NotebookSourceBody(BaseModel):
    url: str


class NotebookAskBody(BaseModel):
    question: str


def _notebooklm_error(exc: Exception) -> HTTPException:
    return HTTPException(
        status_code=503,
        detail={"error": {"message": f"NotebookLM در دسترس نیست یا لاگین نشده‌ای ({type(exc).__name__}: {exc}). "
                                     "در ترمینال خودت `notebooklm login` را اجرا کن و با حساب گوگل وارد شو."}},
    )


@app.get("/admin/api/notebooklm/notebooks", dependencies=[Depends(admin_auth)])
async def api_notebooklm_list():
    from notebooklm import NotebookLMClient
    try:
        async with await NotebookLMClient.from_storage(timeout=180.0) as client:
            items = await client.notebooks.list()
            return [{"id": nb.id, "title": getattr(nb, "title", "")} for nb in items]
    except Exception as exc:  # noqa: BLE001
        raise _notebooklm_error(exc)


@app.post("/admin/api/notebooklm/notebooks", dependencies=[Depends(admin_auth)])
async def api_notebooklm_create(body: NotebookCreateBody):
    from notebooklm import NotebookLMClient
    try:
        async with await NotebookLMClient.from_storage(timeout=180.0) as client:
            nb = await client.notebooks.create(body.title)
            return {"id": nb.id, "title": getattr(nb, "title", body.title)}
    except Exception as exc:  # noqa: BLE001
        raise _notebooklm_error(exc)


@app.post("/admin/api/notebooklm/notebooks/{notebook_id}/sources", dependencies=[Depends(admin_auth)])
async def api_notebooklm_add_source(notebook_id: str, body: NotebookSourceBody):
    from notebooklm import NotebookLMClient
    try:
        async with await NotebookLMClient.from_storage(timeout=180.0) as client:
            await client.sources.add_url(notebook_id, body.url)
            return {"added": body.url}
    except Exception as exc:  # noqa: BLE001
        raise _notebooklm_error(exc)


@app.post("/admin/api/notebooklm/notebooks/{notebook_id}/ask", dependencies=[Depends(admin_auth)])
async def api_notebooklm_ask(notebook_id: str, body: NotebookAskBody):
    from notebooklm import NotebookLMClient
    try:
        async with await NotebookLMClient.from_storage(timeout=180.0) as client:
            result = await client.chat.ask(notebook_id, body.question)
            return {"answer": getattr(result, "answer", None) or str(result)}
    except Exception as exc:  # noqa: BLE001
        raise _notebooklm_error(exc)


# ---------- NotebookLM: تولید پادکست و فلش‌کارت (کارِ پس‌زمینه) + «بسته‌ی مطالعه» برای ریاضی‌یار ----------

NB_DATA_DIR = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "data", "notebooklm")
_nb_jobs: Dict[str, Dict[str, Any]] = {}


class NotebookGenerateBody(BaseModel):
    kind: str  # "audio" | "flashcards"
    instructions: str = ""
    language: str = "fa"


class StudyPackBody(BaseModel):
    title: str = "ریاضی‌یار"
    content: str
    kinds: List[str] = ["flashcards"]
    language: str = "fa"


async def _nb_run_job(job_id: str, notebook_id: str, kind: str, instructions: str, language: str) -> None:
    from notebooklm import NotebookLMClient
    job = _nb_jobs[job_id]
    try:
        os.makedirs(NB_DATA_DIR, exist_ok=True)
        async with await NotebookLMClient.from_storage(timeout=180.0) as client:
            if kind == "audio":
                started = await client.artifacts.generate_audio(notebook_id, language=language, instructions=instructions or None)
            else:
                started = await client.artifacts.generate_flashcards(notebook_id, instructions=instructions or None)
            task_id = getattr(started, "task_id", None) or getattr(started, "id", None)
            job["status"] = "generating"
            done = await client.artifacts.wait_for_completion(notebook_id, task_id, timeout=900.0)
            if getattr(done, "is_failed", False):
                raise RuntimeError(getattr(done, "error", None) or "تولید ناموفق بود")
            if kind == "audio":
                path = os.path.join(NB_DATA_DIR, f"{job_id}.mp4")
                await client.artifacts.download_audio(notebook_id, path)
                job["file"] = path
            else:
                path = os.path.join(NB_DATA_DIR, f"{job_id}.json")
                await client.artifacts.download_flashcards(notebook_id, path, output_format="json")
                with open(path, "r", encoding="utf-8") as f:
                    job["cards"] = json.load(f)
        job["status"] = "done"
    except Exception as exc:  # noqa: BLE001
        job["status"] = "error"
        job["error"] = f"{type(exc).__name__}: {exc}"


def _nb_start_job(notebook_id: str, kind: str, instructions: str, language: str, owner: str = "") -> str:
    if kind not in ("audio", "flashcards"):
        raise HTTPException(status_code=400, detail={"error": {"message": "kind باید audio یا flashcards باشد"}})
    job_id = uuid.uuid4().hex[:12]
    _nb_jobs[job_id] = {"id": job_id, "notebook_id": notebook_id, "kind": kind, "status": "queued", "owner": owner, "created_at": time.time()}
    asyncio.create_task(_nb_run_job(job_id, notebook_id, kind, instructions, language))
    return job_id


def _nb_job_view(job_id: str, owner: str = "") -> Dict[str, Any]:
    job = _nb_jobs.get(job_id)
    if not job or (owner and job.get("owner") != owner):
        raise HTTPException(status_code=404, detail={"error": {"message": "کار پیدا نشد"}})
    return {k: v for k, v in job.items() if k not in ("file", "owner")} | {"has_file": bool(job.get("file"))}


@app.post("/admin/api/notebooklm/notebooks/{notebook_id}/generate", dependencies=[Depends(admin_auth)])
async def api_notebooklm_generate(notebook_id: str, body: NotebookGenerateBody):
    return {"job_id": _nb_start_job(notebook_id, body.kind, body.instructions, body.language)}


@app.get("/admin/api/notebooklm/jobs/{job_id}", dependencies=[Depends(admin_auth)])
async def api_notebooklm_job(job_id: str):
    return _nb_job_view(job_id)


@app.get("/admin/api/notebooklm/jobs/{job_id}/file", dependencies=[Depends(admin_auth)])
async def api_notebooklm_job_file(job_id: str):
    job = _nb_jobs.get(job_id)
    if not job or not job.get("file") or not os.path.isfile(job["file"]):
        raise HTTPException(status_code=404, detail={"error": {"message": "فایلی آماده نیست"}})
    return FileResponse(job["file"], media_type="audio/mp4", filename=f"podcast-{job_id}.mp4")


@app.post("/v1/notebooklm/study")
async def v1_notebooklm_study(body: StudyPackBody, user: Optional[db.User] = Depends(get_current_user)):
    """برای ریاضی‌یار: متنِ یک حل/درس را می‌دهد، یک notebook می‌سازد و فلش‌کارت/پادکست تولید می‌کند."""
    from notebooklm import NotebookLMClient
    owner = user.id if user else "owner"
    try:
        async with await NotebookLMClient.from_storage(timeout=180.0) as client:
            nb = await client.notebooks.create(body.title[:80] or "ریاضی‌یار")
            await client.sources.add_text(nb.id, body.title[:80] or "حل مسئله", body.content, wait=True)
    except Exception as exc:  # noqa: BLE001
        raise _notebooklm_error(exc)
    jobs = {k: _nb_start_job(nb.id, k, "", body.language, owner=owner) for k in body.kinds if k in ("audio", "flashcards")}
    return {"notebook_id": nb.id, "jobs": jobs}


@app.get("/v1/notebooklm/jobs/{job_id}")
async def v1_notebooklm_job(job_id: str, user: Optional[db.User] = Depends(get_current_user)):
    return _nb_job_view(job_id, owner=user.id if user else "owner")


@app.get("/v1/notebooklm/jobs/{job_id}/file")
async def v1_notebooklm_job_file(job_id: str, user: Optional[db.User] = Depends(get_current_user)):
    owner = user.id if user else "owner"
    job = _nb_jobs.get(job_id)
    if not job or job.get("owner") != owner or not job.get("file") or not os.path.isfile(job["file"]):
        raise HTTPException(status_code=404, detail={"error": {"message": "فایلی آماده نیست"}})
    return FileResponse(job["file"], media_type="audio/mp4", filename=f"podcast-{job_id}.mp4")
