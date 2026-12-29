import os
from typing import Optional

try:
    from dotenv import load_dotenv

    load_dotenv()
except ImportError:
    pass


class Settings:
    def __init__(self) -> None:
        # پیش‌فرض فقط رو خودِ همین سیستم باز می‌شود (نه کل شبکه‌ی محلی) — این سرور شامل توکن‌های
        # واقعیِ DeepSeek و کلیدهای API کاربرانه؛ برای باز کردنِ عمدیِ آن به شبکه، HOST=0.0.0.0
        # را صریحاً در .env ست کن، ولی همراهِ آن API_KEY را هم حتماً بگذار
        self.host: str = os.getenv("HOST", "127.0.0.1")
        self.port: int = int(os.getenv("PORT", "8000"))
        self.api_key: Optional[str] = os.getenv("API_KEY") or None
        self.max_history_turns: int = int(os.getenv("MAX_HISTORY_TURNS", "20"))
        # سقفِ درخواستِ هر کاربر در دقیقه؛ 0 یعنی بدونِ محدودیت
        self.rate_limit_per_minute: int = int(os.getenv("RATE_LIMIT_PER_MINUTE", "60"))
        # اجرای خودکارِ تست‌های پروژه بعد از هر ویرایشِ .py که کاربر تأیید کرده (اجرای کد بدون تأییدِ جدا؛ پیش‌فرض خاموش)
        self.agent_auto_test: bool = (os.getenv("AGENT_AUTO_TEST") or "").lower() in ("1", "true", "yes")
        self.account_recheck_minutes: float = float(os.getenv("ACCOUNT_RECHECK_MINUTES") or 15)
        self.user_agent: str = os.getenv(
            "USER_AGENT",
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
            "(KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
        )
        # پروکسیِ بالادستی برای سرویس‌هایی مثل Gemini که ممکن است مستقیم در دسترس نباشند
        # (مثلاً همون پروکسیِ محلی که ربات تلگرام ازش استفاده می‌کند: 127.0.0.1:10808)
        self.upstream_proxy: Optional[str] = os.getenv("UPSTREAM_PROXY") or os.getenv("HTTPS_PROXY") or None
        # واسطه‌ی Gemini: یک سرورِ سازگار با OpenAI (مثلاً gemini-web2api روی یک VPSِ خارجی).
        # اگر ست شود، درخواست‌های Gemini به‌جای gemini.google.com به این آدرس می‌روند (بدونِ پروکسی).
        self.gemini_relay_url: str = (os.getenv("GEMINI_RELAY_URL") or "").rstrip("/")
        self.gemini_relay_key: str = os.getenv("GEMINI_RELAY_KEY") or ""
        # اگر نام مدل‌ها روی واسطه فرق دارد، همه‌ی درخواست‌ها با این نام فرستاده می‌شوند
        self.gemini_relay_model: str = os.getenv("GEMINI_RELAY_MODEL") or ""
        # واسطه‌ی Grok: مثلاً grok2api (github.com/chenyme/grok2api) که روی همین سیستم یا جای دیگر اجرا شده
        self.grok_relay_url: str = (os.getenv("GROK_RELAY_URL") or "").rstrip("/")
        self.grok_relay_key: str = os.getenv("GROK_RELAY_KEY") or ""
        self.grok_relay_model: str = os.getenv("GROK_RELAY_MODEL") or ""


settings = Settings()
