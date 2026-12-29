"""اسکریپتِ مستقل (زیرپروسه) که واقعاً کار لاگین/همگام‌سازی با فروشیار را انجام می‌دهد.

چرا زیرپروسه؟ روی ویندوز، اجرای Playwright مستقیم داخلِ حلقه‌ی رویدادِ uvicorn (وقتی هم‌زمان
درخواست‌های دیگر هم در حالِ پردازش‌اند) باعثِ هنگ‌کردنِ نامعلومِ عملیات‌های صبرِ صریح (wait_for) می‌شود —
اجرای همین منطق در یک پروسه‌ی پایتونِ کاملاً جدا و مستقل، این مشکل را کاملاً دور می‌زند چون آن پروسه
حلقه‌ی رویدادِ اختصاصیِ خودش را دارد.

ورودی: سه آرگومان (base_url, username, password) از طریقِ متغیرهای محیطی (نه آرگومانِ خط‌فرمان، تا رمزِ
عبور در لیستِ پروسه‌های سیستم/لاگ قابل‌مشاهده نباشد).
خروجی: یک خط JSON در stdout — یا {"ok": true, "leads": [...]}  یا {"ok": false, "error": "..."}.
"""

import asyncio
import json
import os
import re
import shutil
import sys

os.environ.setdefault(
    "PLAYWRIGHT_BROWSERS_PATH",
    os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), ".playwright-browsers"),
)

STAGES = [
    "new", "re_request", "no_answer", "unreachable", "following_up",
    "consult_set", "consult_done", "consult_missed", "call_later", "cpr",
    "content", "buyer", "cancelled", "cancelled_followup", "useless", "lost",
]


async def run(base_url: str, username: str, password: str) -> dict:
    from playwright.async_api import async_playwright

    login_url = base_url.rstrip("/") + "/"
    profile_dir = os.path.join(
        os.path.dirname(os.path.dirname(os.path.abspath(__file__))), ".playwright-profile-" + os.urandom(4).hex()
    )

    async with async_playwright() as p:
        try:
            context = await p.chromium.launch_persistent_context(profile_dir, channel="chrome", headless=True)
        except Exception:
            context = await p.chromium.launch_persistent_context(profile_dir, headless=True)
        page = context.pages[0] if context.pages else await context.new_page()
        try:
            try:
                await page.goto(login_url, wait_until="networkidle", timeout=8000)
            except Exception:
                await page.goto(login_url, wait_until="domcontentloaded", timeout=30000)

            user_input = page.locator('input[placeholder="username"], input[name="username"]').first
            pass_input = page.locator('input[type="password"]').first
            if await pass_input.count() > 0:
                # گاهی کلیکِ اول قبل از آماده‌شدنِ کاملِ JS صفحه (هیدریشنِ React) نادیده گرفته
                # می‌شود؛ چند بار (با پرکردنِ دوباره‌ی فیلدها) تلاش می‌کنیم تا واقعاً از صفحه خارج شویم
                for attempt in range(4):
                    await user_input.fill(username)
                    await pass_input.fill(password)
                    submit_btn = page.locator('button[type="submit"]').first
                    if await submit_btn.count() == 0:
                        submit_btn = page.get_by_role("button", name=re.compile("ورود")).first
                    await submit_btn.click()
                    try:
                        await page.locator('input[type="password"]').wait_for(state="detached", timeout=8000)
                        break
                    except Exception:
                        continue

            if await page.locator('input[type="password"]').count() > 0:
                return {"ok": False, "error": "ورود ناموفق بود — نام‌کاربری یا رمز عبور اشتباه است"}

            if "/crm" not in page.url:
                await page.goto(base_url.rstrip("/") + "/crm/", wait_until="domcontentloaded", timeout=30000)

            collected: dict = {}

            async def _on_response(response):
                url = response.url
                if "/api/crm/leads?" not in url or "/api/crm/leads/" in url:
                    return
                m = re.search(r"[?&]stage=([^&]+)", url)
                if not m:
                    return
                try:
                    if response.ok:
                        collected[m.group(1)] = await response.json()
                except Exception:
                    pass

            page.on("response", _on_response)

            # پروفایلِ کاملاً تازه (بدونِ کش) یعنی بارگذاریِ اولِ صفحه کندتر است — صبرِ بیشتر می‌دهیم
            hamburger = page.get_by_role("button", name=re.compile("منو")).first
            try:
                await hamburger.wait_for(state="visible", timeout=30000)
            except Exception:
                if os.environ.get("CRM_DEBUG_SCREENSHOT"):
                    try:
                        await page.screenshot(path=os.environ["CRM_DEBUG_SCREENSHOT"])
                    except Exception:
                        pass
                hamburger = page.locator("header button, nav button").last
                await hamburger.wait_for(state="visible", timeout=15000)
            await hamburger.click(timeout=5000)
            leads_menu = page.get_by_text("لیدهای من", exact=False).first
            await leads_menu.wait_for(state="visible", timeout=15000)
            await leads_menu.click(timeout=5000)

            for _ in range(4):
                await page.wait_for_timeout(2000)
                if len(collected) >= len(STAGES) - 2:
                    break

            all_leads = []
            for stage, result in collected.items():
                if not isinstance(result, dict):
                    continue
                leads = ((result.get("data") or {}).get("leads")) or []
                for lead in leads:
                    lead["_stage_bucket"] = stage
                all_leads.extend(leads)

            return {"ok": True, "leads": all_leads}
        finally:
            await context.close()
            shutil.rmtree(profile_dir, ignore_errors=True)


def main():
    base_url = os.environ.get("CRM_BASE_URL", "")
    username = os.environ.get("CRM_USERNAME", "")
    password = os.environ.get("CRM_PASSWORD", "")
    try:
        result = asyncio.run(run(base_url, username, password))
    except Exception as exc:  # noqa: BLE001
        result = {"ok": False, "error": f"{type(exc).__name__}: {exc}"}
    print(json.dumps(result, ensure_ascii=False))


if __name__ == "__main__":
    main()
