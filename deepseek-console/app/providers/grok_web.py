"""ارائه‌دهنده‌ی Grok (وب): پورتِ async/httpx از endpoint ریورس‌انجینیری‌شده‌ی
/rest/app-chat/conversations/new که پروژه‌های grok2api (مثلاً github.com/sodikinnaa/grok2api)
استفاده می‌کنند. secret همان توکنِ SSO است (کوکیِ `sso` از مرورگر، بعد از لاگین در grok.com).

هشدار: x.ai پشتِ Cloudflare است و ممکن است بدونِ TLS-fingerprint-spoofing (مثل curl_cffi) درخواست‌ها
را بلاک کند؛ این پیاده‌سازی با httpx ساده است و در آن صورت پیام خطای واضح می‌دهد."""

import json
import uuid
from typing import Any, AsyncGenerator, Dict, List, Optional, Tuple

import httpx

from ..config import settings
from .base import BaseProvider, ProviderError
from .relay import relay_completion

CHAT_API = "https://grok.com/rest/app-chat/conversations/new"

MODELS = [
    {"id": "grok-4-fast", "name": "Grok 4 Fast", "thinking": False, "search": False, "_mode": "MODEL_MODE_FAST"},
    {"id": "grok-4-expert", "name": "Grok 4 Expert", "thinking": True, "search": False, "_mode": "MODEL_MODE_EXPERT"},
]
_MODEL_CFG = {m["id"]: m for m in MODELS}


def _build_cookie(sso_token: str) -> str:
    sso_token = sso_token.strip()
    if sso_token.startswith("sso="):
        # اگر کاربر کل رشته‌ی کوکی رو پیست کرده باشه (sso=...; sso-rw=...; cf_clearance=...)، همون‌جوری بفرست
        return sso_token
    return f"sso={sso_token}; sso-rw={sso_token}"


def _build_prompt(messages: List[Dict[str, Any]]) -> str:
    parts = []
    for m in messages:
        role = m.get("role", "user")
        content = m.get("content", "") or ""
        if isinstance(content, list):
            content = " ".join(c.get("text", "") for c in content if isinstance(c, dict))
        if role == "system":
            parts.append(f"[System instruction]: {content}")
        elif role == "assistant":
            parts.append(f"[Assistant]: {content}")
        else:
            parts.append(content)
    return "\n\n".join(p for p in parts if p)


class GrokWebProvider(BaseProvider):
    id = "grok-web"
    label_fa = "Grok (وب، نیازمند توکنِ SSO)"
    # با واسطه، حساب‌ها روی خودِ grok2api است و اینجا حسابی لازم نیست
    requires_account = not settings.grok_relay_url
    models = MODELS
    _relay_transport: Optional[httpx.AsyncBaseTransport] = None  # فقط برای تست

    def __init__(self, secret: str, timeout: float = 120.0, user_agent: str = "", proxy: str = ""):
        super().__init__(secret, timeout)
        self._ua = user_agent or "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36"
        self._proxy = proxy or None

    def _headers(self) -> Dict[str, str]:
        return {
            "Content-Type": "application/json",
            "Accept": "*/*",
            "Origin": "https://grok.com",
            "Referer": "https://grok.com/",
            "User-Agent": self._ua,
            "Cookie": _build_cookie(self.secret),
            "x-xai-request-id": str(uuid.uuid4()),
        }

    async def check_token(self) -> bool:
        try:
            async with httpx.AsyncClient(timeout=15.0, proxy=self._proxy) as client:
                r = await client.get("https://grok.com/rest/auth/me", headers=self._headers())
                return r.status_code == 200
        except httpx.HTTPError:
            return False

    async def completion(
        self,
        messages: List[Dict[str, Any]],
        model: str,
        chat_session_id: str = "",
        parent_message_id: Optional[int] = None,
    ) -> AsyncGenerator[Tuple[str, str], None]:
        if settings.grok_relay_url:
            # حساب‌ها و دورزدنِ Cloudflare را خودِ واسطه (grok2api) مدیریت می‌کند
            async for item in relay_completion(
                "Grok", settings.grok_relay_url, settings.grok_relay_key,
                settings.grok_relay_model or model, messages, self.timeout, self._relay_transport,
            ):
                yield item
            return

        if not self.secret:
            raise ProviderError("برای Grok (وب) به توکنِ SSO نیاز است — از /admin یک حساب اضافه کنید.", status=503)

        cfg = _MODEL_CFG.get(model, MODELS[0])
        prompt = _build_prompt(messages)
        if not prompt.strip():
            raise ProviderError("پیام خالی است", status=400)

        payload = {
            "deviceEnvInfo": {
                "darkModeEnabled": False, "devicePixelRatio": 2,
                "screenHeight": 1080, "screenWidth": 1920, "viewportHeight": 950, "viewportWidth": 1920,
            },
            "disableMemory": False,
            "disableSearch": not cfg.get("search", False),
            "disableSelfHarmShortCircuit": False,
            "disableTextFollowUps": False,
            "enableImageGeneration": True,
            "enableImageStreaming": True,
            "enableSideBySide": True,
            "fileAttachments": [],
            "forceConcise": False,
            "forceSideBySide": False,
            "imageAttachments": [],
            "imageGenerationCount": 2,
            "isAsyncChat": False,
            "isReasoning": cfg.get("thinking", False),
            "message": prompt,
            "modelMode": cfg["_mode"],
            "modelName": model,
            "responseMetadata": {"requestModelDetails": {"modelId": model}},
            "returnImageBytes": False,
            "returnRawGrokInXaiRequest": False,
            "sendFinalMetadata": True,
            "temporary": False,
            "toolOverrides": {},
        }

        yielded_any = False
        try:
            async with httpx.AsyncClient(timeout=self.timeout, proxy=self._proxy) as client:
                async with client.stream("POST", CHAT_API, json=payload, headers=self._headers()) as resp:
                    if resp.status_code == 401 or resp.status_code == 403:
                        raise ProviderError(f"توکنِ SSO نامعتبر یا منقضی شده (HTTP {resp.status_code})", status=resp.status_code, invalid_token=True)
                    if resp.status_code == 429:
                        raise ProviderError("محدودیتِ نرخِ Grok — کمی صبر کن", status=429, rate_limited=True)
                    if resp.status_code >= 400:
                        body = (await resp.aread()).decode("utf-8", errors="ignore")
                        raise ProviderError(f"خطای سرور Grok: {resp.status_code} — {body[:300]}", status=resp.status_code)

                    async for line in resp.aiter_lines():
                        line = line.strip()
                        if not line:
                            continue
                        if line.startswith("data:"):
                            line = line[5:].strip()
                        if line in ("", "[DONE]"):
                            continue
                        try:
                            data = json.loads(line)
                        except json.JSONDecodeError:
                            continue
                        resp_obj = (data.get("result") or {}).get("response") or {}
                        token = resp_obj.get("token")
                        if token:
                            yielded_any = True
                            yield "content", token
        except httpx.HTTPError as exc:
            raise ProviderError(
                f"اتصال به Grok ناموفق بود: {exc} (ممکن است Cloudflare درخواستِ غیرِ-مرورگری را بلاک کرده باشد)",
                status=502,
            )

        if not yielded_any:
            raise ProviderError("Grok پاسخی برنگرداند — توکنِ SSO را بررسی کن یا دوباره امتحان کن.", status=502)
