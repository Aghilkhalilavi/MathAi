"""ارسالِ درخواست به یک «واسطه»ی سازگار با OpenAI (مثل gemini-web2api یا grok2api که جای دیگری اجرا
می‌شود) و تبدیلِ استریمِ SSE آن به همان خروجیِ (path, text) که بقیه‌ی ارائه‌دهنده‌ها می‌دهند."""

import json
from typing import Any, AsyncGenerator, Dict, List, Optional, Tuple

import httpx

from .base import ProviderError


async def relay_completion(
    label: str,
    base_url: str,
    api_key: str,
    model: str,
    messages: List[Dict[str, Any]],
    timeout: float,
    transport: Optional[httpx.AsyncBaseTransport] = None,
) -> AsyncGenerator[Tuple[str, str], None]:
    base = base_url.rstrip("/")
    url = base + ("/chat/completions" if base.endswith("/v1") else "/v1/chat/completions")
    headers = {"Content-Type": "application/json"}
    if api_key:
        headers["Authorization"] = "Bearer " + api_key
    body = {"model": model, "messages": messages, "stream": True}

    yielded_any = False
    try:
        # trust_env=False: واسطه خودش در دسترس است؛ نباید از پروکسیِ سیستم (که شاید خاموش باشد) رد شود
        async with httpx.AsyncClient(timeout=timeout, transport=transport, trust_env=False) as client:
            async with client.stream("POST", url, json=body, headers=headers) as resp:
                if resp.status_code >= 400:
                    text = (await resp.aread()).decode("utf-8", "replace")[:300]
                    raise ProviderError(
                        f"خطای واسطه‌ی {label}: HTTP {resp.status_code} {text}",
                        status=resp.status_code,
                        invalid_token=resp.status_code in (401, 403),
                        rate_limited=resp.status_code == 429,
                    )
                async for line in resp.aiter_lines():
                    line = line.strip()
                    if not line.startswith("data:"):
                        continue
                    payload = line[5:].strip()
                    if payload == "[DONE]":
                        break
                    try:
                        data = json.loads(payload)
                    except json.JSONDecodeError:
                        continue
                    if data.get("error"):
                        err = data["error"]
                        msg = err.get("message") if isinstance(err, dict) else err
                        raise ProviderError(f"واسطه‌ی {label}: {msg}", status=502)
                    for choice in data.get("choices") or []:
                        delta = choice.get("delta") or choice.get("message") or {}
                        thinking = delta.get("reasoning_content")
                        if thinking:
                            yielded_any = True
                            yield "thinking", thinking
                        content = delta.get("content")
                        if content:
                            yielded_any = True
                            yield "content", content
    except httpx.HTTPError as exc:
        # اگر بخشی از پاسخ قبلاً ارسال شده، قطعِ ناگهانیِ استریم را نادیده بگیر
        if not yielded_any:
            raise ProviderError(f"اتصال به واسطه‌ی {label} ({base}) ناموفق بود: {exc}", status=502)

    if not yielded_any:
        raise ProviderError(f"واسطه‌ی {label} پاسخی برنگرداند.", status=502)
