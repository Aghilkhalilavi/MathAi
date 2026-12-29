import asyncio
import json
import logging
import re
from typing import Any, AsyncGenerator, Dict, List, Optional, Tuple

import httpx

from .pow_solver import solve_pow_response

log = logging.getLogger("web2api.deepseek")

BASE_URL = "https://chat.deepseek.com"
CHAT_COMPLETION_PATH = "/api/v0/chat/completion"
POW_CHALLENGE_PATH = "/api/v0/chat/create_pow_challenge"
SESSION_CREATE_PATH = "/api/v0/chat_session/create"

DEFAULT_HEADERS = {
    "Accept": "*/*",
    "Referer": "https://chat.deepseek.com/",
    "Origin": "https://chat.deepseek.com",
    "x-client-platform": "web",
    "x-client-version": "2.0.2",
    "x-app-version": "2.0.2",
    "x-client-locale": "zh_CN",
    "x-client-timezone-offset": "28800",
    "Content-Type": "application/json",
}

MODELS = [
    {"id": "deepseek-chat", "name": "DeepSeek Chat (V3, fast)", "thinking": False, "search": False},
    {"id": "deepseek-reasoner", "name": "DeepSeek Reasoner (R1, thinking)", "thinking": True, "search": False},
    {"id": "deepseek-search", "name": "DeepSeek Chat + web search", "thinking": False, "search": True},
]


class DeepSeekError(Exception):
    def __init__(self, message: str, status: int = 502, invalid_token: bool = False, rate_limited: bool = False):
        super().__init__(message)
        self.status = status
        self.invalid_token = invalid_token
        self.rate_limited = rate_limited


def resolve_model(model: str) -> Dict[str, Any]:
    m = model.lower()
    if "reason" in m or "r1" in m or "think" in m:
        return {"thinking_enabled": True, "search_enabled": False}
    if "search" in m:
        return {"thinking_enabled": False, "search_enabled": True}
    return {"thinking_enabled": False, "search_enabled": False}


def _merge_content(content: Any) -> str:
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        parts = []
        for part in content:
            if isinstance(part, dict):
                if part.get("type") == "text":
                    parts.append(part.get("text", ""))
                elif part.get("type") == "image_url":
                    parts.append("[image]")
            elif isinstance(part, str):
                parts.append(part)
        return "\n".join(p for p in parts if p)
    return str(content or "")


def build_prompt(messages: List[Dict[str, Any]], max_turns: int = 20) -> str:
    system_parts: List[str] = []
    turns: List[Tuple[str, str]] = []
    for msg in messages:
        role = msg.get("role", "user")
        text = _merge_content(msg.get("content"))
        if not text:
            continue
        if role == "system":
            system_parts.append(text)
        elif role == "assistant":
            turns.append(("Assistant", text))
        elif role == "tool":
            name = msg.get("name") or msg.get("tool_call_id") or "tool"
            turns.append(("Tool", f"({name}) {text}"))
        else:
            turns.append(("User", text))

    if len(turns) > max_turns:
        turns = turns[-max_turns:]

    if len(turns) == 1 and not system_parts:
        return turns[0][1]

    parts: List[str] = []
    if system_parts:
        parts.append("\n\n".join(system_parts))
    if turns:
        parts.append("\n\n".join(f"{role}: {text}" for role, text in turns))
    return "\n\n".join(parts)


class DeepSeekClient:
    def __init__(self, token: str, user_agent: str, timeout: float = 120.0):
        self.token = token
        self.last_message_id: Optional[int] = None
        headers = dict(DEFAULT_HEADERS)
        headers["User-Agent"] = user_agent
        headers["Authorization"] = f"Bearer {token}"
        self._client = httpx.AsyncClient(
            base_url=BASE_URL,
            headers=headers,
            timeout=httpx.Timeout(timeout, connect=15.0),
            follow_redirects=True,
        )

    async def close(self) -> None:
        await self._client.aclose()

    async def _request(self, method: str, path: str, **kwargs) -> httpx.Response:
        resp = await self._client.request(method, path, **kwargs)
        if resp.status_code == 401:
            raise DeepSeekError("token invalid or expired (401)", status=401, invalid_token=True)
        if resp.status_code == 403:
            raise DeepSeekError(f"forbidden (403): {resp.text[:200]}", status=403, invalid_token=True)
        if resp.status_code == 429:
            raise DeepSeekError("rate limited (429)", status=429, rate_limited=True)
        return resp

    async def check_token(self) -> bool:
        resp = await self._request("GET", "/api/v0/users/current")
        if resp.status_code != 200:
            return False
        try:
            data = resp.json()
        except Exception:
            return False
        return data.get("code") == 0

    async def create_chat_session(self) -> str:
        resp = await self._request("POST", SESSION_CREATE_PATH, json={"character_id": None})
        if resp.status_code != 200:
            raise DeepSeekError(f"create session failed: HTTP {resp.status_code} {resp.text[:200]}")
        data = resp.json()
        if data.get("code") != 0:
            raise DeepSeekError(f"create session failed: {data.get('msg', 'unknown')}")
        biz = data.get("data", {})
        if biz.get("biz_code") not in (0, None):
            raise DeepSeekError(f"create session failed: {biz.get('biz_msg', 'unknown')}")
        biz_data = biz.get("biz_data") or biz
        session = biz_data.get("chat_session") or biz_data
        session_id = session.get("id") or session.get("chat_session_id")
        if not session_id:
            raise DeepSeekError(f"no chat_session_id in response: {json.dumps(data)[:300]}")
        return session_id

    async def create_pow_challenge(self, target_path: str) -> dict:
        resp = await self._request("POST", POW_CHALLENGE_PATH, json={"target_path": target_path})
        if resp.status_code != 200:
            raise DeepSeekError(f"pow challenge failed: HTTP {resp.status_code} {resp.text[:200]}")
        data = resp.json()
        challenge = (
            data.get("data", {}).get("biz_data", {}).get("challenge")
            or data.get("data", {}).get("challenge")
            or data.get("challenge")
            or data
        )
        if not isinstance(challenge, dict) or "challenge" not in challenge:
            raise DeepSeekError(f"invalid pow challenge payload: {json.dumps(data)[:300]}")
        return challenge

    async def completion(
        self,
        chat_session_id: str,
        prompt: str,
        model: str = "deepseek-chat",
        parent_message_id: Optional[int] = None,
    ) -> AsyncGenerator[Tuple[str, str], None]:
        """Yields (path, text) tuples: path is 'content' or 'thinking'.

        parent_message_id باید شناسه‌ی آخرین پاسخِ همین چت باشد؛ اگر None باشد دیپ‌سیک
        یک شاخه‌ی تازه بدون حافظه‌ی پیام‌های قبلی می‌سازد. شناسه‌ی پاسخِ جدید در
        self.last_message_id ذخیره می‌شود.
        """
        self.last_message_id = None
        flags = resolve_model(model)
        challenge = await self.create_pow_challenge(CHAT_COMPLETION_PATH)
        pow_response = await asyncio.to_thread(solve_pow_response, challenge, CHAT_COMPLETION_PATH)

        body = {
            "chat_session_id": chat_session_id,
            "parent_message_id": parent_message_id,
            "prompt": prompt,
            "ref_file_ids": [],
            "thinking_enabled": flags["thinking_enabled"],
            "search_enabled": flags["search_enabled"],
            "preempt": False,
        }

        headers = {"x-ds-pow-response": pow_response}
        async with self._client.stream(
            "POST", CHAT_COMPLETION_PATH, json=body, headers=headers
        ) as resp:
            if resp.status_code != 200:
                text = await resp.aread()
                if resp.status_code in (401, 403):
                    raise DeepSeekError(f"completion forbidden: {text[:200]}", status=403, invalid_token=True)
                if resp.status_code == 429:
                    raise DeepSeekError("rate limited (429)", status=429, rate_limited=True)
                raise DeepSeekError(f"completion failed: HTTP {resp.status_code} {text[:300]}")

            current_path = "thinking" if flags["thinking_enabled"] else "content"
            buffer = ""
            async for chunk in resp.aiter_text():
                buffer += chunk
                while "\n" in buffer:
                    line, buffer = buffer.split("\n", 1)
                    line = line.strip()
                    if not line.startswith("data:"):
                        continue
                    payload = line[5:].strip()
                    if payload == "[DONE]":
                        return
                    try:
                        data = json.loads(payload)
                    except json.JSONDecodeError:
                        continue
                    self._capture_message_id(data)
                    for path, text in self._parse_event(data, current_path):
                        current_path = path
                        yield path, text

    def _capture_message_id(self, data: Any) -> None:
        if not isinstance(data, dict):
            return
        mid = data.get("response_message_id")
        if mid is None:
            v = data.get("v")
            if isinstance(v, dict) and isinstance(v.get("response"), dict):
                mid = v["response"].get("message_id")
        if isinstance(mid, int):
            self.last_message_id = mid

    def _parse_event(self, data: dict, current_path: str) -> List[Tuple[str, str]]:
        out: List[Tuple[str, str]] = []
        p = data.get("p")
        v = data.get("v")

        def frag_iter(frag, set_path):
            nonlocal current_path
            if not isinstance(frag, dict):
                return
            frag_type = str(frag.get("type") or "").upper()
            if frag_type == "THINK":
                current_path = "thinking"
            elif frag_type in ("ANSWER", "RESPONSE"):
                current_path = "content"
            content = frag.get("content")
            if isinstance(content, str) and content:
                out.append((current_path, content))

        if isinstance(v, dict) and isinstance(v.get("response"), dict):
            resp = v["response"]
            if resp.get("thinking_enabled") is True:
                current_path = "thinking"
            elif resp.get("thinking_enabled") is False:
                current_path = "content"
            frags = resp.get("fragments")
            if isinstance(frags, list):
                for frag in frags:
                    frag_iter(frag, False)

        if p == "response/fragments":
            if isinstance(v, list):
                for frag in v:
                    frag_iter(frag, True)
            elif isinstance(v, dict):
                frag_iter(v, True)

        # افزوده‌شدن متن: یا با p که به response/fragments شروع می‌شود، یا اصلاً
        # بدون p (تکه‌ی خام ادامه‌ی متن). رویدادهای متادیتا مثل response/status
        # (که v آن‌ها رشته‌ای مثل "FINISHED" است) عمداً نادیده گرفته می‌شوند.
        if isinstance(v, str) and (p is None or p.startswith("response/fragments")):
            out.append((current_path, v))

        return out


def sanitize_text(text: str) -> str:
    text = re.sub(r"\[\[\d+(,\d+)*\]\]", "", text)
    text = re.sub(r"!\[.*?\]\(.*?\)", "", text)
    return text
