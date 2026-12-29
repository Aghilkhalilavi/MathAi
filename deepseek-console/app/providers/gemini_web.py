"""ارائه‌دهنده‌ی Gemini (وب): پورتِ async/httpx از پروتکلِ StreamGenerate که پروژه‌ی
gemini-web2api (github.com/Sophomoresty/gemini-web2api) ریورس‌انجینیری کرده. بدون کوکی هم
(به‌صورت ناشناس، مدل‌های رایگان) کار می‌کند؛ کوکی فقط برای مدل‌های Pro لازم است.

secret می‌تواند خالی باشد (حالت ناشناس) یا رشته‌ی کوکیِ کامل از مرورگر (شامل SID/HSID/SSID/
APISID/SAPISID/__Secure-1PSID) باشد."""

import hashlib
import json
import re
import time
import uuid
from typing import Any, AsyncGenerator, Dict, List, Optional, Tuple

import httpx

from ..config import settings
from .base import BaseProvider, ProviderError
from .relay import relay_completion

GEMINI_BL = "boq_assistant-bard-web-server_20260716.08_p0"

MODELS = [
    {"id": "gemini-3.7-flash", "name": "Gemini 3.7 Flash", "thinking": False, "search": False, "_mode": 1, "_think": 4},
    {"id": "gemini-3.6-flash", "name": "Gemini 3.6 Flash", "thinking": False, "search": False, "_mode": 1, "_think": 4},
    {"id": "gemini-3.5-flash-thinking", "name": "Gemini 3.5 Flash (Thinking)", "thinking": True, "search": False, "_mode": 2, "_think": 0},
    {"id": "gemini-3.1-pro", "name": "Gemini 3.1 Pro (نیازمند کوکی)", "thinking": False, "search": False, "_mode": 3, "_think": 4},
    {"id": "gemini-auto", "name": "Gemini Auto", "thinking": False, "search": False, "_mode": 4, "_think": 4},
    {"id": "gemini-flash-lite", "name": "Gemini Flash Lite", "thinking": False, "search": False, "_mode": 6, "_think": 4},
]
_MODEL_CFG = {m["id"]: m for m in MODELS}


def _make_sapisidhash(sapisid: str) -> str:
    ts = int(time.time())
    h = hashlib.sha1(f"{ts} {sapisid} https://gemini.google.com".encode()).hexdigest()
    return f"SAPISIDHASH {ts}_{h}"


def _clean_text(text: str, strip: bool = True) -> str:
    text = re.sub(
        r"```(?:python|javascript|text)\?code_(?:reference|stdout)&code_event_index=\d+\n.*?```\n?",
        "", text, flags=re.DOTALL,
    )
    return text.strip() if strip else text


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


class GeminiWebProvider(BaseProvider):
    id = "gemini-web"
    label_fa = "Gemini (وب، کوکیِ مرورگر — اختیاری)"
    requires_account = False  # بدون کوکی هم به‌صورت ناشناس کار می‌کند
    models = MODELS
    _relay_transport: Optional[httpx.AsyncBaseTransport] = None  # فقط برای تست

    def __init__(self, secret: str, timeout: float = 120.0, user_agent: str = "", proxy: str = ""):
        super().__init__(secret, timeout)
        self._ua = user_agent or "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36"
        self._proxy = proxy or None

    def _sapisid(self) -> str:
        if not self.secret:
            return ""
        for pair in self.secret.split(";"):
            if "=" in pair:
                k, v = pair.strip().split("=", 1)
                if k.strip() == "SAPISID":
                    return v.strip()
        return ""

    def _headers(self) -> Dict[str, str]:
        headers = {
            "Content-Type": "application/x-www-form-urlencoded",
            "Origin": "https://gemini.google.com",
            "Referer": "https://gemini.google.com/app",
            "X-Same-Domain": "1",
            "User-Agent": self._ua,
        }
        if self.secret:
            headers["Cookie"] = self.secret
            sapisid = self._sapisid()
            if sapisid:
                headers["Authorization"] = _make_sapisidhash(sapisid)
        return headers

    async def check_token(self) -> bool:
        if not self.secret:
            return True  # حالت ناشناس همیشه قابل‌استفاده‌ست
        try:
            async with httpx.AsyncClient(timeout=15.0, proxy=self._proxy) as client:
                r = await client.get("https://gemini.google.com/app", headers={"Cookie": self.secret, "User-Agent": self._ua})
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
        if settings.gemini_relay_url:
            async for item in relay_completion(
                "Gemini", settings.gemini_relay_url, settings.gemini_relay_key,
                settings.gemini_relay_model or model, messages, self.timeout, self._relay_transport,
            ):
                yield item
            return

        cfg = _MODEL_CFG.get(model, MODELS[0])
        prompt = _build_prompt(messages)
        if not prompt.strip():
            raise ProviderError("پیام خالی است", status=400)

        inner = [None] * 80
        inner[0] = [prompt, 0, None, None, None, None, 0]
        inner[1] = ["en"]
        inner[2] = ["", "", "", None, None, None, None, None, None, ""]
        inner[6] = [0]
        inner[7] = 1
        inner[10] = 1
        inner[11] = 0
        inner[17] = [[cfg["_think"]]]
        inner[18] = 0
        inner[27] = 1
        inner[30] = [4]
        inner[41] = [2]
        inner[53] = 0
        inner[59] = str(uuid.uuid4())
        inner[61] = []
        inner[68] = 1
        inner[79] = cfg["_mode"]

        outer = [None, json.dumps(inner)]
        body = {"f.req": json.dumps(outer)}
        reqid = int(time.time()) % 1000000
        url = (
            "https://gemini.google.com/_/BardChatUi/data/assistant.lamda.BardFrontendService/StreamGenerate"
            f"?bl={GEMINI_BL}&hl=en&_reqid={reqid}&rt=c"
        )

        prev_text = ""
        yielded_any = False
        try:
            async with httpx.AsyncClient(timeout=self.timeout, proxy=self._proxy) as client:
                async with client.stream("POST", url, data=body, headers=self._headers()) as resp:
                    if resp.status_code >= 400:
                        raise ProviderError(f"خطای سرور Gemini: {resp.status_code}", status=resp.status_code, invalid_token=resp.status_code in (401, 403))
                    buf = ""
                    async for chunk in resp.aiter_text():
                        buf += chunk
                        if "BardErrorInfo" in buf:
                            m = re.search(r"BardErrorInfo\s*\[(\d+)\]", buf)
                            if m:
                                raise ProviderError(f"Gemini درخواست را رد کرد: BardErrorInfo [{m.group(1)}]", status=502)
                        while "\n" in buf:
                            line, buf = buf.split("\n", 1)
                            if '"wrb.fr"' not in line or len(line) < 200:
                                continue
                            try:
                                arr = json.loads(line)
                                inner_str = arr[0][2]
                                if not inner_str or len(inner_str) < 50:
                                    continue
                                inner2 = json.loads(inner_str)
                                if isinstance(inner2, list) and len(inner2) > 4 and inner2[4]:
                                    for part in inner2[4]:
                                        if isinstance(part, list) and len(part) > 1 and isinstance(part[1], list):
                                            for t in part[1]:
                                                if isinstance(t, str) and len(t) > len(prev_text):
                                                    delta = _clean_text(t[len(prev_text):], strip=False)
                                                    if delta:
                                                        yielded_any = True
                                                        yield "content", delta
                                                    prev_text = t
                            except (json.JSONDecodeError, IndexError, TypeError):
                                continue
        except httpx.HTTPError as exc:
            raise ProviderError(f"اتصال به Gemini ناموفق بود: {exc}", status=502)

        if not yielded_any:
            raise ProviderError("Gemini پاسخی برنگرداند (ممکن است نیاز به کوکیِ معتبر داشته باشد).", status=502)
