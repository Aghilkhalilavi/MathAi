import asyncio
import json

import httpx
import pytest

from app.config import settings
from app.providers.base import ProviderError
from app.providers.gemini_web import GeminiWebProvider


def _sse(*events):
    return "".join(f"data: {json.dumps(e)}\n\n" for e in events) + "data: [DONE]\n\n"


async def _collect(provider):
    return [x async for x in provider.completion([{"role": "user", "content": "hi"}], "gemini-3.7-flash")]


def test_relay_streams_content_and_reasoning(monkeypatch):
    seen = {}

    def handler(request: httpx.Request):
        seen["url"] = str(request.url)
        seen["auth"] = request.headers.get("authorization")
        seen["body"] = json.loads(request.content)
        body = _sse(
            {"choices": [{"delta": {"reasoning_content": "hmm"}}]},
            {"choices": [{"delta": {"content": "Hel"}}]},
            {"choices": [{"delta": {"content": "lo"}}]},
        )
        return httpx.Response(200, text=body, headers={"content-type": "text/event-stream"})

    monkeypatch.setattr(settings, "gemini_relay_url", "http://relay.example/v1")
    monkeypatch.setattr(settings, "gemini_relay_key", "k1")
    monkeypatch.setattr(settings, "gemini_relay_model", "")
    monkeypatch.setattr(GeminiWebProvider, "_relay_transport", httpx.MockTransport(handler))

    out = asyncio.run(_collect(GeminiWebProvider("")))
    assert out == [("thinking", "hmm"), ("content", "Hel"), ("content", "lo")]
    assert seen["url"] == "http://relay.example/v1/chat/completions"
    assert seen["auth"] == "Bearer k1"
    assert seen["body"]["model"] == "gemini-3.7-flash" and seen["body"]["stream"] is True


def test_relay_http_error_becomes_provider_error(monkeypatch):
    monkeypatch.setattr(settings, "gemini_relay_url", "http://relay.example")
    monkeypatch.setattr(settings, "gemini_relay_key", "")
    monkeypatch.setattr(settings, "gemini_relay_model", "gemini-2.5-flash")
    monkeypatch.setattr(
        GeminiWebProvider, "_relay_transport", httpx.MockTransport(lambda r: httpx.Response(401, text="bad key"))
    )
    with pytest.raises(ProviderError) as e:
        asyncio.run(_collect(GeminiWebProvider("")))
    assert e.value.status == 401 and e.value.invalid_token


def test_grok_relay_used_without_sso_token(monkeypatch):
    from app.providers.grok_web import GrokWebProvider

    def handler(request: httpx.Request):
        assert json.loads(request.content)["model"] == "grok-4"
        return httpx.Response(200, text=_sse({"choices": [{"delta": {"content": "hi"}}]}))

    monkeypatch.setattr(settings, "grok_relay_url", "http://127.0.0.1:8000")
    monkeypatch.setattr(settings, "grok_relay_key", "")
    monkeypatch.setattr(settings, "grok_relay_model", "grok-4")
    monkeypatch.setattr(GrokWebProvider, "_relay_transport", httpx.MockTransport(handler))
    out = asyncio.run(_collect(GrokWebProvider("")))
    assert out == [("content", "hi")]
