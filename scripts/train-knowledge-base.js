// scripts/train-knowledge-base.js
//
// «۱۰۰۰ دانشجو» — این اسکریپت تعداد زیادی سوال متنوع ریاضی (تولید برنامه‌نویسی‌شده
// با پارامترهای متغیر، نه کپی‌پیست دستی) را از مسیر واقعی حل مسئله رد می‌کند.
// هر پاسخ موفق برای همیشه در جدول knowledge_base ذخیره می‌شود تا دفعات بعد
// که یک کاربر واقعی سوال مشابه بپرسد، پاسخ فوری و بدون هزینه‌ی API داده شود.
//
// اجرا:   npm run train
//   یا:   node scripts/train-knowledge-base.js --count=1000 --concurrency=4
//
// این اسکریپت idempotent است: اگر دوباره اجرا شود، سوالاتی که قبلاً در
// knowledge_base ثبت شده‌اند را فوری رد می‌کند (بدون پرداخت هزینه‌ی AI کامل).

import 'dotenv/config';
import { DatabaseManager } from '../src/database.js';
import { AIProcessor } from '../src/services/aiProcessor.js';
import { ResponseCache, RateLimiter } from '../src/services/cache.js';
import { MathSolverService } from '../src/services/mathSolver.js';

// ────────────────────────────────────────────────────────────
// آرگومان‌های خط فرمان
// ────────────────────────────────────────────────────────────
const args = Object.fromEntries(
  process.argv.slice(2).map(a => {
    const [k, v] = a.replace(/^--/, '').split('=');
    return [k, v ?? true];
  })
);
const TARGET_COUNT = Number(args.count) || 1000;
const CONCURRENCY = Number(args.concurrency) || 4;

// ────────────────────────────────────────────────────────────
// تولید سوالات متنوع — به‌جای نوشتن ۱۰۰۰ خط دستی، الگوها را با
// پارامترهای متغیر ترکیب می‌کنیم تا واقعاً سوالات متفاوت ساخته شوند.
// ────────────────────────────────────────────────────────────
function range(n) { return Array.from({ length: n }, (_, i) => i + 1); }
function pick(arr, i) { return arr[i % arr.length]; }
// نمایش تمیز "± n" به‌جای "+ -n"
function signed(n) { return n < 0 ? `- ${Math.abs(n)}` : `+ ${n}`; }

const Q = [];

// 1) معادلات خطی  ax + b = c
for (const a of range(8)) {
  for (const b of [-7, -3, -1, 1, 2, 5, 9, 12]) {
    const c = a * pick([2, -4, 6, 10, -3], a + b) + b;
    Q.push({ cat: 'algebra', text: `حل کن: ${a}x ${signed(b)} = ${c}` });
  }
}

// 2) معادلات درجه دوم  x² + bx + c = 0
for (const b of range(12)) {
  for (const c of [-12, -8, -4, -1, 2, 4, 6, 9]) {
    Q.push({ cat: 'algebra', text: `ریشه‌های معادله x^2 + ${b}x ${signed(c)} = 0 را بیاب` });
  }
}

// 3) دستگاه دو معادله خطی
for (const a of range(10)) {
  for (const b of [1, 2, 3, -2, -1]) {
    Q.push({ cat: 'algebra', text: `دستگاه معادلات ${a}x ${signed(b)}y = ${a + b} و x - y = ${b} را حل کن` });
  }
}

// 4) مشتق توابع چندجمله‌ای / نمایی / لگاریتمی / مثلثاتی
const derivFns = ['x^3 + 2x^2 - 5x', 'e^{2x}\\sin(x)', '\\ln(x^2+1)', '\\cos(3x)/x', 'x^x', '\\sqrt{x^3+1}', 'x^2 e^{-x}', '\\tan(x^2)'];
for (const fn of derivFns) {
  for (const n of range(15)) {
    Q.push({ cat: 'calculus', text: `مشتق f(x) = ${fn} را در حالت کلی محاسبه کن (نسخه ${n})` });
  }
}

// 5) انتگرال (نامعین و معین)
const intFns = ['x^2\\sin(x)', 'x e^{x}', '\\frac{1}{x^2+4}', '\\cos^2(x)', 'x\\ln(x)', '\\frac{x}{\\sqrt{x^2+1}}'];
for (const fn of intFns) {
  for (const n of range(10)) {
    Q.push({ cat: 'calculus', text: `انتگرال ${fn} dx را حساب کن (مسئله ${n})` });
    Q.push({ cat: 'calculus', text: `انتگرال معین ${fn} را از 0 تا ${pick([1, 2, 3, 'π', 'π/2'], n)} حساب کن` });
  }
}

// 6) حد توابع
const limFns = ['\\sin(x)/x', '(1-\\cos(x))/x^2', '(x^2-1)/(x-1)', '(1+1/x)^x', '\\ln(1+x)/x', '(e^x-1)/x'];
for (const fn of limFns) {
  for (const pt of ['x \\to 0', 'x \\to \\infty', 'x \\to 1']) {
    for (const n of range(6)) {
      Q.push({ cat: 'calculus', text: `حد ${fn} وقتی ${pt} را حساب کن (نسخه ${n})` });
    }
  }
}

// 7) هندسه — مساحت/محیط/حجم
const shapes = [
  i => `مساحت دایره‌ای با شعاع ${i} را بیاب`,
  i => `حجم کره‌ای با شعاع ${i} را محاسبه کن`,
  i => `مساحت مثلثی با ضلع‌های ${i}، ${i + 2}، ${i + 4} را بیاب`,
  i => `حجم مخروطی با شعاع قاعده ${i} و ارتفاع ${i + 3} را حساب کن`,
  i => `مساحت بین دو نمودار y = x^2 و y = ${i}x را بیاب`,
  i => `طول کمان دایره‌ای با شعاع ${i} و زاویه مرکزی ${30 * (i % 6 + 1)} درجه را حساب کن`,
  i => `مساحت ذوزنقه‌ای با قاعده‌های ${i} و ${i + 5} و ارتفاع ${i + 1} را بیاب`,
];
for (const fn of shapes) {
  for (const i of range(12)) Q.push({ cat: 'geometry', text: fn(i) });
}

// 8) مثلثات
for (const n of range(20)) {
  Q.push({ cat: 'trigonometry', text: `معادله sin(x) = ${pick([0.5, '√2/2', '√3/2', -0.5, 1], n)} را در بازه [0, 2π] حل کن (نسخه ${n})` });
  Q.push({ cat: 'trigonometry', text: `با استفاده از اتحادهای مثلثاتی ثابت کن: sin^2(x) + cos^2(${n}x) رابطه‌ای با عدد ۱ دارد یا نه (مسئله ${n})` });
}

// 9) آمار و احتمال
for (const n of range(20)) {
  const data = range(6).map(i => (i * n) % 17 + 1).join(', ');
  Q.push({ cat: 'statistics', text: `میانگین و واریانس داده‌های زیر را حساب کن: ${data}` });
  Q.push({ cat: 'probability', text: `احتمال اینکه در ${n + 1} پرتاب سکه دقیقاً ${Math.max(1, Math.floor((n + 1) / 2))} بار شیر بیاید را حساب کن` });
}

// 10) جبر خطی — ماتریس‌ها
for (const n of range(15)) {
  const a = (n % 5) + 1, b = (n % 3) + 1, c = (n % 4) + 1, d = (n % 6) + 1;
  Q.push({ cat: 'linear_algebra', text: `دترمینان ماتریس [[${a},${b}],[${c},${d}]] را حساب کن` });
  Q.push({ cat: 'linear_algebra', text: `معکوس ماتریس [[${a},${b}],[${c},${d}]] را بیاب` });
  Q.push({ cat: 'linear_algebra', text: `مقادیر ویژه ماتریس [[${a},${b}],[${b},${d}]] را بیاب` });
}

// 11) نظریه اعداد
for (const n of range(20)) {
  const x = 12 + n * 3, y = 18 + n * 5;
  Q.push({ cat: 'number_theory', text: `بزرگ‌ترین مقسوم‌علیه مشترک (gcd) اعداد ${x} و ${y} را بیاب` });
  Q.push({ cat: 'number_theory', text: `کوچک‌ترین مضرب مشترک (lcm) اعداد ${x} و ${y} را بیاب` });
  Q.push({ cat: 'number_theory', text: `تجزیه عدد ${x * 2 + 7} به عوامل اول را انجام بده` });
}

// 12) دنباله‌ها و سری‌ها
for (const n of range(20)) {
  const a1 = n, d = (n % 4) + 1, r = 2;
  Q.push({ cat: 'sequences_series', text: `جمله n-ام دنباله حسابی با جمله اول ${a1} و گام ${d} را بیاب و سپس مجموع ۲۰ جمله اول را حساب کن` });
  Q.push({ cat: 'sequences_series', text: `مجموع سری هندسی با جمله اول ${a1} و نسبت ${r} تا بی‌نهایت را حساب کن (در صورت همگرایی)` });
}

// 13) اعداد مختلط
for (const n of range(15)) {
  const a = n, b = (n % 7) - 3;
  Q.push({ cat: 'complex_numbers', text: `قدر مطلق و آرگومان عدد مختلط ${a} ${signed(b)}i را بیاب` });
  Q.push({ cat: 'complex_numbers', text: `حاصل (${a} ${signed(b)}i)^3 را با فرم قطبی حساب کن` });
}

// 14) معادلات دیفرانسیل ساده
for (const n of range(15)) {
  Q.push({ cat: 'differential_equations', text: `معادله دیفرانسیل y' = ${n}y را با شرط اولیه y(0) = 1 حل کن` });
  Q.push({ cat: 'differential_equations', text: `معادله دیفرانسیل y'' + ${n}y = 0 را حل کن` });
}

// 15) مسائل کلامی متنوع
for (const n of range(25)) {
  Q.push({ cat: 'word_problem', text: `یک قطار با سرعت ${60 + n * 5} کیلومتر بر ساعت در ${2 + (n % 4)} ساعت چه مسافتی را طی می‌کند؟ اگر قطار دوم با سرعت ${80 + n * 3} کیلومتر بر ساعت ${1 + (n % 3)} ساعت دیرتر از همان نقطه حرکت کند، در چه زمانی به قطار اول می‌رسد؟` });
  Q.push({ cat: 'word_problem', text: `سنی پدر ${3 + (n % 3)} برابر سن فرزندش است. اگر ${5 + n} سال دیگر، سن پدر ${2 + (n % 2)} برابر سن فرزند شود، سن فعلی هر دو را بیاب.` });
}

// shuffle (deterministic seed-free, کافی برای تنوع) و برش به تعداد هدف
function shuffle(arr) {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

const QUESTIONS = shuffle(Q).slice(0, TARGET_COUNT);

// ────────────────────────────────────────────────────────────
// اجرای واقعی روی پایپ‌لاین حل مسئله
// ────────────────────────────────────────────────────────────
async function main() {
  if (!process.env.MISTRAL_API_KEY) {
    console.error('❌ MISTRAL_API_KEY در .env تنظیم نشده — اسکریپت متوقف شد.');
    process.exit(1);
  }

  console.log(`🎓 شبیه‌سازی ${QUESTIONS.length} دانشجو در حال پرسیدن سوالات متنوع ریاضی...`);
  console.log(`   همزمانی: ${CONCURRENCY} درخواست موازی\n`);

  const db = new DatabaseManager();
  await db.connect();

  const ai = new AIProcessor({
    mistralApiKey: process.env.MISTRAL_API_KEY,
    model: process.env.MISTRAL_MODEL || 'mistral-large-latest',
  });
  const cache = new ResponseCache(2000, 30);
  const limiter = new RateLimiter(100000, 60); // محدودیت بسیار بالا — مخصوص این اسکریپت
  const pdf = { generate: async () => ({ ok: false, error: 'pdf disabled during training' }) };

  const solver = new MathSolverService({ ai, db, pdf, cache, limiter });

  let done = 0, learned = 0, alreadyKnown = 0, failed = 0;
  const startTime = Date.now();

  async function processOne(q, idx) {
    const userId = `seed-student-${idx}`;
    try {
      const result = await solver.solve({ userId, query: q.text, requestPdf: false });
      done++;
      if (result.ok) {
        if (result.fromKnowledgeBase) alreadyKnown++;
        else learned++;
      } else {
        failed++;
        console.warn(`   ⚠️  [${q.cat}] ناموفق: ${result.error?.slice(0, 80)}`);
      }
    } catch (err) {
      done++; failed++;
      console.warn(`   ⚠️  [${q.cat}] خطا: ${err.message?.slice(0, 80)}`);
    }

    if (done % 25 === 0 || done === QUESTIONS.length) {
      const elapsed = ((Date.now() - startTime) / 1000).toFixed(0);
      console.log(`   پیشرفت: ${done}/${QUESTIONS.length}  |  جدید: ${learned}  |  قبلاً یادگرفته: ${alreadyKnown}  |  ناموفق: ${failed}  |  ${elapsed}s`);
    }
  }

  // اجرای کنترل‌شده با همزمانی محدود (worker pool ساده)
  let cursor = 0;
  async function worker() {
    while (cursor < QUESTIONS.length) {
      const idx = cursor++;
      await processOne(QUESTIONS[idx], idx);
    }
  }
  await Promise.all(range(CONCURRENCY).map(() => worker()));

  const stats = await db.getKnowledgeStats();
  console.log(`\n✅ آموزش تمام شد.`);
  console.log(`   نتیجه این اجرا → جدید: ${learned}  |  قبلاً یادگرفته شده: ${alreadyKnown}  |  ناموفق: ${failed}`);
  console.log(`   اندازه کل پایگاه دانش → ${stats.totalEntries} سوال یادگرفته‌شده  |  ${stats.totalHits} بار استفاده شده`);
  console.log(`   توزیع دسته‌ها:`, stats.byCategory.map(c => `${c.category}:${c.count}`).join('  '));

  await db.close();
  process.exit(0);
}

main().catch(err => {
  console.error('❌ خطای کلی در اسکریپت آموزش:', err);
  process.exit(1);
});
