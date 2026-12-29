"""پوششی روی کلاینت موجود DeepSeek وب تا با رابط BaseProvider سازگار شود (بدون تغییر منطق قبلی)."""

from typing import Any, AsyncGenerator, Dict, List, Optional, Tuple

from ..deepseek_client import MODELS as _DEEPSEEK_MODELS
from ..deepseek_client import DeepSeekClient, DeepSeekError, build_prompt, sanitize_text
from .base import BaseProvider, ProviderError


class DeepSeekWebProvider(BaseProvider):
    id = "deepseek-web"
    label_fa = "DeepSeek (وب، نیازمند userToken)"
    models = _DEEPSEEK_MODELS

    def __init__(self, secret: str, timeout: float = 120.0, user_agent: str = "", proxy: str = ""):
        super().__init__(secret, timeout)
        self._client = DeepSeekClient(secret, user_agent or "Mozilla/5.0", timeout)
        self._session_id: str = ""

    async def close(self) -> None:
        await self._client.close()

    async def check_token(self) -> bool:
        try:
            return await self._client.check_token()
        except DeepSeekError:
            return False

    async def completion(
        self,
        messages: List[Dict[str, Any]],
        model: str,
        chat_session_id: str = "",
        parent_message_id: Optional[int] = None,
    ) -> AsyncGenerator[Tuple[str, str], None]:
        prompt = build_prompt(messages)
        try:
            session_id = chat_session_id or await self._client.create_chat_session()
            self._session_id = session_id
            parent = parent_message_id if chat_session_id else None
            async for path, text in self._client.completion(session_id, prompt, model, parent):
                yield path, sanitize_text(text)
        except DeepSeekError as exc:
            raise ProviderError(str(exc), status=exc.status, invalid_token=exc.invalid_token, rate_limited=exc.rate_limited)

    @property
    def last_session_id(self) -> str:
        return self._session_id

    @property
    def last_message_id(self) -> Optional[int]:
        return self._client.last_message_id
