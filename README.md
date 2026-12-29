# ریاضی‌یار — Math Solver AI

حل‌کننده هوشمند مسائل ریاضی با Mistral AI، پشتیبانی از KaTeX، سیستم اشتراک و پنل مدیریت.

---

## ویژگی‌ها

- 🧮 **حل مسئله گام‌به‌گام** با رندر LaTeX/KaTeX در مرورگر
- 📖 **توضیح موضوعات** ریاضی به فارسی
- 👤 **سیستم کاربری** با ثبت‌نام، ورود، پروفایل
- 💳 **اشتراک** — رایگان / پایه / حرفه‌ای (درگاه زرین‌پال)
- 🔐 **پنل ادمین** برای مدیریت کاربران، اشتراک‌ها و لاگ‌ها
- 📊 **داشبورد کاربری** با آمار و تاریخچه سوالات
- 💾 **کش هوشمند** و پایگاه دانش SQLite
- 📄 **PDF** (نیاز به نصب pdflatex)

---

## راه‌اندازی

### ۱. نصب وابستگی‌ها

```bash
npm install
```

### ۲. تنظیم محیط

```bash
cp .env.example .env
```

فایل `.env` را ویرایش کنید و مقادیر زیر را پر کنید:

| متغیر | توضیح |
|---|---|
| `MISTRAL_API_KEY` | **اجباری** — از [console.mistral.ai](https://console.mistral.ai) |
| `JWT_SECRET` | یک رشته تصادفی طولانی — `openssl rand -hex 32` |
| `ZARINPAL_MERCHANT` | شناسه مرچنت زرین‌پال (برای پرداخت) |
| `ZARINPAL_SANDBOX` | `true` برای تست، `false` برای production |

### ۳. ساخت ادمین اول

```bash
node scripts/create-admin.js "نام ادمین" admin@example.com رمزعبور
```

### ۴. اجرا

```bash
npm start          # production
npm run dev        # development (hot reload)
```

سایت روی `http://localhost:3000` در دسترس است.

---

## صفحات

| آدرس | توضیح |
|---|---|
| `/` | داشبورد کاربری |
| `/solve` | حل مسئله و توضیح موضوع |
| `/login` | ورود |
| `/register` | ثبت‌نام |
| `/profile` | پروفایل و تنظیمات |
| `/payment` | خرید اشتراک |
| `/admin` | پنل مدیریت (فقط ادمین) |
| `/help` | راهنما |

---

## API

| متد | مسیر | توضیح |
|---|---|---|
| `POST` | `/api/solve` | حل مسئله |
| `POST` | `/api/explain` | توضیح موضوع |
| `POST` | `/api/auth/register` | ثبت‌نام |
| `POST` | `/api/auth/login` | ورود |
| `GET` | `/api/auth/me` | اطلاعات کاربر |
| `GET` | `/api/user/stats` | آمار کاربر |
| `GET` | `/api/user/queries` | تاریخچه سوالات |
| `PUT` | `/api/user/update` | ویرایش پروفایل |
| `POST` | `/api/auth/change-password` | تغییر رمز |
| `POST` | `/api/payment/request` | ایجاد پرداخت |
| `GET` | `/api/payment/verify` | تأیید پرداخت (callback) |
| `GET` | `/api/health` | وضعیت سرویس |

---

## طرح‌های اشتراک

| طرح | قیمت | سوال روزانه | PDF |
|---|---|---|---|
| رایگان | 0 | 5 | ❌ |
| پایه | 49,000 تومان | 50 | ✅ |
| حرفه‌ای | 99,000 تومان | 200 | ✅ |

---

## PDF (اختیاری)

```bash
# Ubuntu/Debian
sudo apt-get install texlive-latex-recommended texlive-fonts-recommended

# macOS
brew install --cask mactex
```

---

## متغیرهای محیطی کامل

برای مشاهده همه تنظیمات فایل `.env.example` را ببینید.
---

## آموزش پایگاه دانش — شبیه‌سازی ۴۰۰۰ دانشجو

اسکریپت آموزش، ۴۰۰۰ سوال در ۵ سطح مختلف را از پایپ‌لاین کامل AI رد می‌کند و جواب‌ها را ذخیره می‌کند. دفعات بعد که کاربر سوال مشابهی بپرسد، جواب فوری و بدون هزینه API داده می‌شود.

### ۵ پروفایل دانشجو

| سطح | درصد | دسته‌های سوال |
|---|---|---|
| 🏫 دبیرستان | ۲۰٪ | جبر، هندسه، مثلثات، آمار |
| 📚 سال اول | ۲۵٪ | جبر، حساب، هندسه، جبر خطی |
| 🎓 سال دوم/سوم | ۳۰٪ | حساب پیشرفته، ODE، آمار، اعداد مختلط |
| 🔬 ارشد | ۱۵٪ | ODE، جبر خطی، نظریه اعداد |
| 🧪 دکترا | ۱۰٪ | مسائل چالشی، اثبات، سری‌های پیشرفته |

### دستورات

```bash
# تست سریع (بدون API)
npm run train:test

# آموزش ۱۰۰ سوال (برای آزمایش)
npm run train:quick

# آموزش کامل ۴۰۰۰ سوال
npm run train:full

# ادامه از جایی که ماند
npm run train:resume

# فقط یک دسته
npm run train:calculus
node scripts/train-4000.js --category=algebra --count=500

# با تنظیمات دلخواه
node scripts/train-4000.js --count=2000 --concurrency=5 --category=geometry
```

### فایل‌های تولیدشده

- `data/training-log.json` — progress برای resume
- `data/my-custom.db` — پایگاه دانش SQLite

### هزینه تقریبی API

هر سوال ≈ ۳-۵ هزار token → ۴۰۰۰ سوال ≈ ۱۶-۲۰ میلیون token  
با Mistral Large: تقریباً ۲-۴ دلار برای کل training
---

## یادگیری از Lean 4 / Mathlib4

اسکریپت `lean4-learn.js` از کد منبع [Lean 4](https://github.com/leanprover/lean4) و [Mathlib4](https://github.com/leanprover-community/mathlib4) یاد می‌گیرد.

### چیزی که از Lean 4 یاد گرفتیم

| تاکتیک | کاربرد | مثال |
|---|---|---|
| `ring` | اتحادهای جبری | `(x+y)² = x²+2xy+y²` |
| `linarith` | نامساوی‌های خطی | `x>0, y>0 ⟹ x+y>0` |
| `nlinarith` | نامساوی‌های غیرخطی | AM-GM، کوشی-شوارتز |
| `norm_num` | تأیید عددی | `2¹⁰=1024`، `97 is prime` |
| `omega` | حساب ℤ/ℕ | `n(n+1) mod 2 = 0` |
| `simp` | ساده‌سازی خودکار | `A ∪ ∅ = A` |
| `induction` | استقرای ریاضی | `Σk = n(n+1)/2` |
| `rw` | بازنویسی | chain rewriting |
| `calc` | برهان محاسباتی | زنجیره نامساوی |
| `exact` | ارائه مستقیم | لم‌های Mathlib |

### قضایای formalized شده در knowledge_base

- نامساوی AM-GM: `√(ab) ≤ (a+b)/2`
- نامساوی کوشی-شوارتز: `(ac+bd)² ≤ (a²+b²)(c²+d²)`
- قضیه فرما کوچک: `aᵖ⁻¹ ≡ 1 (mod p)`
- قضیه مقدار میانی (IVT)
- قضیه رتبه-پوچ‌فضا: `dim(ker f) + dim(im f) = dim(V)`
- فرمول جمع هندسی و حسابی
- نامساوی برنولی: `(1+x)ⁿ ≥ 1+nx`
- قضیه باقیمانده چینی (CRT)
- فرمول انتگرال: `∫₀¹ x² dx = 1/3`
- و بیش از ۵۰ قضیه دیگر...

### دستورات

```bash
# مشاهده قضایا (بدون API)
npm run lean4:dry

# یادگیری از همه قضایا
npm run lean4

# فقط قضایای ring
npm run lean4:ring

# با تأیید دوباره (کند‌تر اما دقیق‌تر)
npm run lean4:verify

# با تنظیمات دلخواه
node scripts/lean4-learn.js --count=100 --tactic=induction --verify
```

