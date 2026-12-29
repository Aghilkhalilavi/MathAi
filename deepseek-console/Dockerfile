# imageِ رسمیِ Playwright که Chromium و همه‌ی وابستگی‌های سیستمی‌اش (fonts, libs) رو از قبل داره —
# برای قابلیتِ «اتصال خودکار به فروشیار» لازمه؛ بدونِ این image، نصبِ Chromium رو کانتینرِ سبک
# معمولاً به‌خاطرِ کتابخانه‌های سیستمیِ گمشده شکست می‌خورد
FROM mcr.microsoft.com/playwright/python:v1.48.0-jammy AS base

WORKDIR /app

COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

COPY app ./app
COPY run.py ./run.py

ENV HOST=0.0.0.0 \
    PORT=8000 \
    PYTHONUNBUFFERED=1

EXPOSE 8000

CMD ["python", "-m", "uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000"]
