import argparse
import json
import os
import sys
import time

from google import genai


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("input")
    parser.add_argument("--model", default="gemini-3.8-flash")
    args = parser.parse_args()

    api_key = os.environ.get("GEMINI_API_KEY", "").strip()
    if not api_key:
        raise RuntimeError("کلید رسمی Gemini تنظیم نشده است")

    client = genai.Client(api_key=api_key)
    uploaded = None
    try:
        uploaded = client.files.upload(file=args.input)
        prompt = (
            "وظیفهٔ تو فقط تبدیل دقیق این فایل صوتی به متن فارسی است. تمام گفتار قابل‌شنیدن را "
            "به ترتیب وقوع و تا حد امکان واژه‌به‌واژه بنویس؛ خلاصه، تحلیل، ترجمه، پاسخ به گویندگان، "
            "یا متن تبلیغاتی تولید نکن. مکث‌ها و تکرارهای معنادار را حذف نکن و هیچ جمله‌ای را از روی "
            "حدس کامل نکن. نام اشخاص، شماره‌ها، تاریخ‌ها، مبلغ‌ها، قیمت‌ها و اصطلاحات تخصصی را فقط "
            "همان‌طور که شنیده می‌شوند ثبت کن؛ اگر مطمئن نیستی [نامفهوم] بنویس. "
            "گویندگان را فقط وقتی از صدا قابل تشخیص‌اند با «گوینده ۱:» و «گوینده ۲:» مشخص کن؛ "
            "هویت یا نقش مشتری و فروشنده را حدس نزن. برای بازهٔ بدون گفتار متنی نساز. "
            "خروجی فقط متن رونویسی‌شده باشد و هیچ مقدمه یا توضیحی نداشته باشد."
        )
        last_error = None
        for model in dict.fromkeys([args.model, "gemini-3.7-flash", "gemini-3.6-flash"]):
            for attempt in range(2):
                try:
                    response = client.models.generate_content(model=model, contents=[prompt, uploaded])
                    transcript = (getattr(response, "text", None) or "").strip()
                    if not transcript:
                        raise RuntimeError("Gemini متن معتبری برنگرداند")
                    print(json.dumps({"success": True, "transcript": transcript, "model": model,}, ensure_ascii=True))
                    return
                except Exception as exc:
                    last_error = exc
                    message = str(exc)
                    if attempt == 0 and ("429" in message or "503" in message or "UNAVAILABLE" in message):
                        time.sleep(5)
                        continue
                    break
        raise RuntimeError(str(last_error or "تبدیل Gemini ناموفق بود"))
    finally:
        if uploaded is not None and getattr(uploaded, "name", None):
            try:
                client.files.delete(name=uploaded.name)
            except Exception:
                pass


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:
        print(json.dumps({"success": False, "message": str(exc)}, ensure_ascii=True))
        sys.exit(1)
