"""همگام‌سازیِ لیدها از فروشیار — واقعاً کارِ لاگین/اسکرپ در crm_sync_worker.py و در یک زیرپروسه‌ی
کاملاً جدا انجام می‌شود (نه داخلِ حلقه‌ی رویدادِ uvicorn)، چون روی ویندوز اجرای مستقیمِ Playwright
همزمان با پردازشِ درخواست‌های دیگر باعثِ هنگ‌کردنِ نامعلومِ wait_for می‌شد.

نکته‌ی امنیتی: رمزِ عبور فقط از طریقِ متغیرِ محیطیِ زیرپروسه (نه آرگومانِ خط‌فرمان) منتقل می‌شود، هیچ‌جا
لاگ/چاپ نمی‌شود، و همه‌چیز توسطِ سرورِ خودِ کاربر (نه دستیارِ هوش‌مصنوعی) اجرا می‌شود."""

import asyncio
import json
import os
import sys
from typing import Any, Dict, List


class CrmSyncError(Exception):
    pass


async def sync_meta_crm_leads(base_url: str, username: str, password: str, timeout_s: float = 120.0) -> List[Dict[str, Any]]:
    worker = os.path.join(os.path.dirname(os.path.abspath(__file__)), "crm_sync_worker.py")
    env = dict(os.environ)
    env["CRM_BASE_URL"] = base_url
    env["CRM_USERNAME"] = username
    env["CRM_PASSWORD"] = password

    proc = await asyncio.create_subprocess_exec(
        sys.executable, worker,
        stdout=asyncio.subprocess.PIPE,
        stderr=asyncio.subprocess.PIPE,
        env=env,
    )
    try:
        stdout, stderr = await asyncio.wait_for(proc.communicate(), timeout=timeout_s)
    except asyncio.TimeoutError:
        proc.kill()
        raise CrmSyncError("همگام‌سازی بیش از حد طول کشید (تایم‌اوت)")

    if proc.returncode != 0 and not stdout.strip():
        raise CrmSyncError(f"زیرپروسه‌ی همگام‌سازی خطا داد: {stderr.decode('utf-8', 'ignore')[:400]}")

    try:
        # آخرین خطِ غیرخالیِ stdout همان JSON نتیجه است
        last_line = [l for l in stdout.decode("utf-8", "ignore").splitlines() if l.strip()][-1]
        result = json.loads(last_line)
    except Exception as exc:
        raise CrmSyncError(f"پاسخ نامعتبر از زیرپروسه: {exc} — stderr: {stderr.decode('utf-8','ignore')[:300]}")

    if not result.get("ok"):
        raise CrmSyncError(result.get("error") or "همگام‌سازی ناموفق بود")

    return result.get("leads") or []
