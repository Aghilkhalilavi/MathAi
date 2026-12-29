"""رجیستری ارائه‌دهنده‌ها: DeepSeek (وب)، Gemini (وب)، Grok (وب)."""

import logging
from typing import Dict, List, Type

from .providers.base import BaseProvider
from .providers.deepseek_web import DeepSeekWebProvider
from .providers.gemini_web import GeminiWebProvider
from .providers.grok_web import GrokWebProvider

PROVIDER_CLASSES: Dict[str, Type[BaseProvider]] = {
    DeepSeekWebProvider.id: DeepSeekWebProvider,
    GeminiWebProvider.id: GeminiWebProvider,
    GrokWebProvider.id: GrokWebProvider,
}

_MODEL_TO_PROVIDER: Dict[str, str] = {}
for _pid, _cls in PROVIDER_CLASSES.items():
    for _m in _cls.models:
        _MODEL_TO_PROVIDER[_m["id"]] = _pid


_log = logging.getLogger("web2api.registry")

_PREFIX_TO_PROVIDER = {
    "gemini": GeminiWebProvider.id,
    "grok": GrokWebProvider.id,
    "deepseek": DeepSeekWebProvider.id,
}


def provider_for_model(model: str) -> str:
    exact = _MODEL_TO_PROVIDER.get(model)
    if exact:
        return exact
    name = (model or "").strip().lower()
    for prefix, pid in _PREFIX_TO_PROVIDER.items():
        if name.startswith(prefix):
            return pid
    _log.warning("مدل ناشناخته «%s»؛ پیش‌فرض به %s هدایت شد.", model, DeepSeekWebProvider.id)
    return DeepSeekWebProvider.id


def all_models() -> List[dict]:
    out = []
    for pid, cls in PROVIDER_CLASSES.items():
        for m in cls.models:
            out.append({**m, "provider": pid})
    return out


def build_provider(provider_id: str, secret: str, **kwargs) -> BaseProvider:
    cls = PROVIDER_CLASSES.get(provider_id)
    if not cls:
        raise ValueError(f"ارائه‌دهنده‌ی ناشناخته: {provider_id}")
    return cls(secret, **kwargs)
