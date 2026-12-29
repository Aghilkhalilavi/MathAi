"""رابط مشترک همه‌ی ارائه‌دهندگان (Provider). هر ارائه‌دهنده یک API رسمی و رایگان/کم‌هزینه را پوشش می‌دهد."""

from typing import Any, AsyncGenerator, Dict, List, Optional, Tuple


class ProviderError(Exception):
    def __init__(self, message: str, status: int = 502, invalid_token: bool = False, rate_limited: bool = False):
        super().__init__(message)
        self.status = status
        self.invalid_token = invalid_token
        self.rate_limited = rate_limited


class BaseProvider:
    """کلاس پایه‌ی هر ارائه‌دهنده. هر پیاده‌سازی باید متد completion را override کند."""

    id: str = "base"
    label_fa: str = "پایه"
    requires_account: bool = True  # آیا برای استفاده نیاز به کلید/توکن دارد
    models: List[Dict[str, Any]] = []

    def __init__(self, secret: str, timeout: float = 120.0):
        self.secret = secret
        self.timeout = timeout

    async def close(self) -> None:
        pass

    async def check_token(self) -> bool:
        """اعتبارسنجی سریع کلید/توکن. اگر پیاده‌سازی نشود همیشه True برمی‌گرداند."""
        return True

    async def completion(
        self,
        messages: List[Dict[str, Any]],
        model: str,
        chat_session_id: str = "",
        parent_message_id: Optional[int] = None,
    ) -> AsyncGenerator[Tuple[str, str], None]:
        """تولید پاسخ به‌صورت جریانی: هر آیتم (path, text) است؛ path یکی از 'content' یا 'thinking'.

        chat_session_id و parent_message_id فقط برای ارائه‌دهنده‌هایی معنا دارند که چتِ سمتِ سرور
        را ادامه می‌دهند (مثل دیپ‌سیک)؛ بقیه می‌توانند نادیده‌شان بگیرند.
        """
        raise NotImplementedError
        yield  # pragma: no cover
