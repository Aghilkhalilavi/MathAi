// scripts/train-4000.js
// ════════════════════════════════════════════════════════════════
// شبیه‌سازی ۴۰۰۰ دانشجو در ۵ سطح مختلف
// هر سوال از پایپ‌لاین کامل (clarify→analyze→solve→verify) رد می‌شود
// جواب‌ها در knowledge_base با فیلدهای:
//   category, difficulty, verified, confidence, rating, hitCount
// ذخیره می‌شوند و سیستم از آن‌ها یاد می‌گیرد.
//
// اجرا:
//   node scripts/train-4000.js                    (4000 سوال، همزمانی 3)
//   node scripts/train-4000.js --count=500        (فقط 500 تا برای تست)
//   node scripts/train-4000.js --concurrency=5    (5 درخواست موازی)
//   node scripts/train-4000.js --category=calculus (فقط یک دسته)
//   node scripts/train-4000.js --resume           (ادامه از جایی که ماند)
// ════════════════════════════════════════════════════════════════

import 'dotenv/config';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { DatabaseManager, normalizeQueryKey } from '../src/database.js';
import { AIProcessor } from '../src/aiProcessor.js';
import { ResponseCache, RateLimiter } from '../src/services/cache.js';
import { MathSolverService } from '../src/services/mathSolver.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const LOG_FILE = path.join(__dirname, '../data/training-log.json');

// ── CLI args ─────────────────────────────────────────────────
const args = Object.fromEntries(
  process.argv.slice(2).map(a => {
    const [k, v] = a.replace(/^--/, '').split('=');
    return [k, v ?? true];
  })
);
const TARGET_COUNT  = Number(args.count)       || 4000;
const CONCURRENCY   = Number(args.concurrency) || 3;
const FILTER_CAT    = args.category            || null;
const RESUME        = !!args.resume;
const DRY_RUN       = !!args.dry;

// ── Helpers ───────────────────────────────────────────────────
const rnd = (min, max) => Math.floor(Math.random() * (max - min + 1)) + min;
const pick = arr => arr[Math.floor(Math.random() * arr.length)];
const signed = n => n < 0 ? `- ${Math.abs(n)}` : `+ ${n}`;
const range = n => Array.from({ length: n }, (_, i) => i);

function shuffle(arr) {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

// ════════════════════════════════════════════════════════════════
// ۵ پروفایل دانشجو — هر سطح سبک و عمق سوال متفاوت دارد
// ════════════════════════════════════════════════════════════════
const STUDENT_PROFILES = {

  // سطح ۱ — دانش‌آموز دبیرستان (پایه)
  highschool: {
    weight: 0.20, // 20% از سوالات
    label: '🏫 دبیرستان',
    difficulty: 'beginner',
    categories: ['algebra', 'geometry', 'trigonometry', 'statistics'],
    style: (q) => `${q}`,
  },

  // سطح ۲ — دانشجوی سال اول (پایه تا متوسط)
  freshman: {
    weight: 0.25,
    label: '📚 سال اول دانشگاه',
    difficulty: 'beginner-intermediate',
    categories: ['algebra', 'calculus', 'geometry', 'statistics', 'linear_algebra'],
    style: (q) => `${q}`,
  },

  // سطح ۳ — دانشجوی سال دوم/سوم (متوسط)
  sophomore: {
    weight: 0.30,
    label: '🎓 سال دوم/سوم',
    difficulty: 'intermediate',
    categories: ['calculus', 'linear_algebra', 'differential_equations', 'statistics', 'number_theory', 'complex_numbers'],
    style: (q) => `${q}`,
  },

  // سطح ۴ — دانشجوی سال چهارم/ارشد (پیشرفته)
  senior: {
    weight: 0.15,
    label: '🔬 سال چهارم/ارشد',
    difficulty: 'advanced',
    categories: ['differential_equations', 'complex_numbers', 'linear_algebra', 'sequences', 'number_theory'],
    style: (q) => `${q}`,
  },

  // سطح ۵ — دکترا (خیلی پیشرفته)
  phd: {
    weight: 0.10,
    label: '🧪 دکترا',
    difficulty: 'advanced',
    categories: ['differential_equations', 'complex_numbers', 'sequences', 'number_theory', 'linear_algebra'],
    style: (q) => `${q}`,
  },
};

// ════════════════════════════════════════════════════════════════
// بانک سوالات — ۴۰۰۰+ سوال متنوع در ۱۵ دسته
// ════════════════════════════════════════════════════════════════
function generateQuestionBank() {
  const Q = [];

  // ── ۱. جبر پایه (Algebra) ────────────────────────────────
  // معادلات خطی
  for (const a of range(10).map(i => i + 1)) {
    for (const b of [-8, -5, -3, -1, 1, 3, 5, 7, 9, 11]) {
      const c = a * rnd(-5, 5) + b;
      Q.push({ cat: 'algebra', diff: 'beginner',
        q: `معادله ${a}x ${signed(b)} = ${c} را حل کن` });
    }
  }

  // معادلات درجه دوم
  for (const b of range(15).map(i => i - 7)) {
    for (const c of [-12, -8, -6, -4, -2, 2, 4, 6, 8, 12]) {
      Q.push({ cat: 'algebra', diff: 'beginner',
        q: `ریشه‌های معادله x² ${signed(b)}x ${signed(c)} = 0 را بیاب` });
    }
  }

  // معادلات درجه سوم و چهارم
  for (const n of range(20)) {
    const a = rnd(1,3), b = rnd(-4,4), c = rnd(-6,6);
    Q.push({ cat: 'algebra', diff: 'intermediate',
      q: `معادله x³ ${signed(a)}x² ${signed(b)}x ${signed(c)} = 0 را حل کن` });
  }

  // دستگاه معادلات
  for (const n of range(25)) {
    const a=rnd(1,5), b=rnd(1,4), c=rnd(-5,10), d=rnd(1,3), e=rnd(1,3), f=rnd(-8,8);
    Q.push({ cat: 'algebra', diff: 'beginner',
      q: `دستگاه معادلات { ${a}x + ${b}y = ${c} و ${d}x - ${e}y = ${f} } را حل کن` });
  }

  // نامعادلات
  for (const n of range(20)) {
    const a = rnd(1,5), b = rnd(-6,6);
    Q.push({ cat: 'algebra', diff: 'beginner',
      q: `نامعادله ${a}x² ${signed(b)}x - ${rnd(1,10)} < 0 را حل کن` });
    Q.push({ cat: 'algebra', diff: 'intermediate',
      q: `نامعادله |${a}x ${signed(b)}| ≤ ${rnd(2,8)} را حل کن` });
  }

  // توابع و ترکیب توابع
  for (const n of range(15)) {
    const a = rnd(1,4), b = rnd(-5,5);
    Q.push({ cat: 'algebra', diff: 'intermediate',
      q: `اگر f(x) = ${a}x² ${signed(b)} و g(x) = 2x - 1 باشد، (f∘g)(x) و (g∘f)(x) را بیاب` });
    Q.push({ cat: 'algebra', diff: 'intermediate',
      q: `معکوس تابع f(x) = (${a}x ${signed(b)})/(x - ${rnd(1,4)}) را بیاب و دامنه آن را بنویس` });
  }

  // ── ۲. حساب دیفرانسیل و انتگرال (Calculus) ──────────────
  // مشتق
  const derivFns = [
    ['x³ + 2x² - 5x + 1', 'polynomial'],
    ['e^{2x}\\sin(x)', 'product'],
    ['\\ln(x² + 1)', 'chain'],
    ['\\frac{x²+1}{x-1}', 'quotient'],
    ['\\sqrt{x³ + 4}', 'chain'],
    ['x·e^{-x}', 'product'],
    ['\\cos(3x²)', 'chain'],
    ['\\ln(\\sin(x))', 'chain'],
    ['\\frac{\\sin(x)}{x}', 'quotient'],
    ['x^x', 'logarithmic'],
    ['\\arctan(2x)', 'inverse_trig'],
    ['\\sinh(x)·\\cosh(x)', 'hyperbolic'],
    ['e^{x²}', 'chain'],
    ['\\tan^{-1}(x/a)', 'inverse_trig'],
    ['x²·\\ln(x)', 'product'],
  ];
  for (const [fn, type] of derivFns) {
    for (const n of range(8)) {
      Q.push({ cat: 'calculus', diff: n < 3 ? 'beginner' : n < 6 ? 'intermediate' : 'advanced',
        q: `مشتق تابع f(x) = ${fn} را حساب کن (${type}, نسخه ${n+1})` });
    }
  }

  // انتگرال نامعین
  const intFns = [
    ['x²\\sin(x)', 'by_parts'],
    ['xe^x', 'by_parts'],
    ['\\frac{1}{x²+4}', 'trig_sub'],
    ['\\cos²(x)', 'reduction'],
    ['x\\ln(x)', 'by_parts'],
    ['\\frac{x}{\\sqrt{x²+1}}', 'substitution'],
    ['\\frac{x²}{x³+1}', 'substitution'],
    ['e^x\\cos(x)', 'by_parts'],
    ['\\frac{1}{\\sin(x)\\cos(x)}', 'trig'],
    ['\\sqrt{a²-x²}', 'trig_sub'],
    ['\\frac{x+1}{x²-x-6}', 'partial_fractions'],
    ['\\frac{1}{(x+1)(x+2)}', 'partial_fractions'],
    ['x³e^{x²}', 'substitution'],
    ['\\sin³(x)', 'reduction'],
    ['\\frac{\\ln(x)}{x}', 'substitution'],
  ];
  for (const [fn, method] of intFns) {
    for (const n of range(6)) {
      Q.push({ cat: 'calculus', diff: n < 2 ? 'intermediate' : 'advanced',
        q: `انتگرال ∫ ${fn} dx را به روش ${method} حساب کن (نسخه ${n+1})` });
    }
  }

  // انتگرال معین
  const definiteIntFns = [
    ['x²', 0, 3], ['\\sin(x)', 0, '\\pi'], ['e^x', 0, 1],
    ['\\frac{1}{x}', 1, 'e'], ['\\sqrt{x}', 0, 4], ['x·e^{-x}', 0, '\\infty'],
    ['\\cos²(x)', 0, '\\pi/2'], ['\\frac{1}{1+x²}', 0, 1],
  ];
  for (const [fn, a, b] of definiteIntFns) {
    for (const n of range(5)) {
      Q.push({ cat: 'calculus', diff: 'intermediate',
        q: `انتگرال معین ∫_{${a}}^{${b}} ${fn} dx را حساب کن (نسخه ${n+1})` });
    }
  }

  // حد
  const limFns = [
    ['\\frac{\\sin(x)}{x}', 'x→0'], ['\\frac{1-\\cos(x)}{x²}', 'x→0'],
    ['\\frac{x²-1}{x-1}', 'x→1'], ['(1+\\frac{1}{n})^n', 'n→∞'],
    ['\\frac{\\ln(1+x)}{x}', 'x→0'], ['\\frac{e^x-1}{x}', 'x→0'],
    ['\\frac{\\tan(x)}{x}', 'x→0'], ['n^{1/n}', 'n→∞'],
    ['\\frac{x-\\sin(x)}{x³}', 'x→0'], ['(\\cos(x))^{1/x²}', 'x→0'],
  ];
  for (const [fn, pt] of limFns) {
    for (const n of range(5)) {
      Q.push({ cat: 'calculus', diff: n < 2 ? 'beginner' : 'intermediate',
        q: `حد ${fn} وقتی ${pt} را محاسبه کن (نسخه ${n+1})` });
    }
  }

  // مشتق بالاتر و کاربردها
  for (const n of range(20)) {
    const a = rnd(1,4), b = rnd(-3,3);
    Q.push({ cat: 'calculus', diff: 'intermediate',
      q: `برای تابع f(x) = ${a}x⁴ ${signed(b)}x³ - x² + 2، نقاط بیشینه، کمینه و عطف را بیاب` });
    Q.push({ cat: 'calculus', diff: 'intermediate',
      q: `مشتق دوم f(x) = x·e^{${a}x} را حساب کن و نقاط عطف را بیاب` });
  }

  // قضایای مهم
  for (const n of range(15)) {
    const a = rnd(0,2), b = rnd(3,6);
    Q.push({ cat: 'calculus', diff: 'intermediate',
      q: `قضیه میانگین مقداری را برای f(x) = x³ - ${a}x در بازه [${a}, ${b}] بررسی کن` });
    Q.push({ cat: 'calculus', diff: 'advanced',
      q: `سری تیلور f(x) = e^x را در نقطه x=0 تا مرتبه ${4+n%4} بنویس و خطا را برآورد کن` });
  }

  // ── ۳. هندسه (Geometry) ──────────────────────────────────
  const geoProblems = [
    n => `مساحت دایره‌ای با شعاع ${n} سانتیمتر را بیاب`,
    n => `حجم کره‌ای با شعاع ${n} سانتیمتر را حساب کن`,
    n => `محیط و مساحت بیضی با نیم‌محورهای ${n} و ${n+3} را بیاب`,
    n => `طول قوس دایره با شعاع ${n} و زاویه مرکزی ${30*(n%6+1)} درجه را بیاب`,
    n => `مساحت منطقه محصور بین y = x² و y = ${n}x را با انتگرال بیاب`,
    n => `حجم جسمی که با دوران ناحیه بین y=${n}x و y=x² حول محور x تشکیل می‌شود را بیاب`,
    n => `معادله خط عمود بر خط 2x - ${n}y = 5 که از نقطه (${n}, 1) می‌گذرد را بیاب`,
    n => `فاصله نقطه (${n}, ${n+1}) از خط 3x - 4y + ${n} = 0 را بیاب`,
    n => `معادله دایره‌ای که مرکز آن (${n}, ${-n}) و از نقطه (${n+3}, ${-n+4}) می‌گذرد را بیاب`,
    n => `مقاطع مخروطی: معادله بیضی با مراکز F₁(${-n}, 0) و F₂(${n}, 0) که مجموع فاصله‌ها ${2*n+4} است را بنویس`,
  ];
  for (const fn of geoProblems) {
    for (const n of range(1, 15)) {
      Q.push({ cat: 'geometry', diff: n <= 5 ? 'beginner' : n <= 10 ? 'intermediate' : 'advanced',
        q: fn(n) });
    }
  }

  // ── ۴. مثلثات (Trigonometry) ─────────────────────────────
  for (const n of range(1, 25)) {
    const vals = ['1/2', '√2/2', '√3/2', '-1/2', '0', '1', '-1'];
    Q.push({ cat: 'trigonometry', diff: 'beginner',
      q: `معادله sin(x) = ${pick(vals)} را در بازه [0, 2π] حل کن (نسخه ${n})` });
    Q.push({ cat: 'trigonometry', diff: 'intermediate',
      q: `معادله ${n}·sin(x) + cos(x) = ${rnd(0,2)} را در بازه [0, 2π] حل کن` });
    Q.push({ cat: 'trigonometry', diff: 'intermediate',
      q: `با استفاده از اتحادهای مثلثاتی، sin(${n}x)·cos(${n}x) را ساده کن` });
    Q.push({ cat: 'trigonometry', diff: 'advanced',
      q: `اثبات کن: sin(A+B)·sin(A-B) = sin²(A) - sin²(B) (مسئله ${n})` });
  }

  // ── ۵. جبر خطی (Linear Algebra) ──────────────────────────
  for (const n of range(1, 20)) {
    const a=rnd(1,5), b=rnd(0,4), c=rnd(0,3), d=rnd(1,5);
    Q.push({ cat: 'linear_algebra', diff: 'intermediate',
      q: `دترمینان ماتریس [[${a},${b},1],[${c},${d},2],[1,1,${n%4+1}]] را حساب کن` });
    Q.push({ cat: 'linear_algebra', diff: 'intermediate',
      q: `مقادیر و بردارهای ویژه ماتریس [[${a},${b}],[${c},${d}]] را بیاب` });
    Q.push({ cat: 'linear_algebra', diff: 'advanced',
      q: `دستگاه معادلات Ax=b را با A=[[${a},${b}],[${c},${d}]] و b=[${n},${n+1}] با حذف گاوس حل کن` });
    Q.push({ cat: 'linear_algebra', diff: 'advanced',
      q: `اثبات کن ماتریس [[${a},${b}],[${c},${d}]] قابل قطری‌شدن است یا خیر و اگر هست، آن را قطری کن` });
  }

  // ── ۶. معادلات دیفرانسیل (ODEs) ─────────────────────────
  for (const n of range(1, 20)) {
    const a = rnd(1,5), b = rnd(0,4);
    Q.push({ cat: 'differential_equations', diff: 'intermediate',
      q: `معادله دیفرانسیل y' + ${a}y = ${b}e^{-${a}x} با شرط y(0) = 1 را حل کن` });
    Q.push({ cat: 'differential_equations', diff: 'intermediate',
      q: `معادله y'' - ${a}y' + ${rnd(2,8)}y = 0 را با شرایط y(0)=${rnd(0,3)}, y'(0)=${rnd(-2,2)} حل کن` });
    Q.push({ cat: 'differential_equations', diff: 'advanced',
      q: `معادله برنولی y' + ${a}y = ${b}y^${rnd(2,3)} را حل کن` });
    Q.push({ cat: 'differential_equations', diff: 'advanced',
      q: `با استفاده از تبدیل لاپلاس معادله y'' + ${a}y' + ${b}y = e^{-t} را با y(0)=0, y'(0)=1 حل کن` });
  }

  // ── ۷. آمار و احتمال (Statistics) ───────────────────────
  for (const n of range(1, 25)) {
    const data = range(6).map(() => rnd(1, 30));
    Q.push({ cat: 'statistics', diff: 'beginner',
      q: `میانگین، میانه، مد و انحراف معیار داده‌های زیر را حساب کن: ${data.join(', ')}` });
    Q.push({ cat: 'statistics', diff: 'intermediate',
      q: `در آزمایشی با ${n+2} پرتاب سکه، احتمال دقیقاً ${rnd(1,n+1)} شیر را با توزیع دوجمله‌ای حساب کن` });
    Q.push({ cat: 'statistics', diff: 'intermediate',
      q: `متغیر X با توزیع نرمال (μ=${n*2}, σ=${rnd(1,5)}). محاسبه کن P(${n} < X < ${n*3})` });
    Q.push({ cat: 'statistics', diff: 'advanced',
      q: `فاصله اطمینان ۹۵٪ برای میانگین جامعه‌ای با n=${20+n}, x̄=${50+n}, s=${rnd(5,15)} را بیاب` });
  }

  // ── ۸. نظریه اعداد (Number Theory) ──────────────────────
  for (const n of range(1, 30)) {
    const x = 12 + n*7, y = 18 + n*11;
    Q.push({ cat: 'number_theory', diff: 'beginner',
      q: `بزرگ‌ترین مقسوم‌علیه مشترک (gcd) و کوچک‌ترین مضرب مشترک (lcm) اعداد ${x} و ${y} را با الگوریتم اقلیدس بیاب` });
    Q.push({ cat: 'number_theory', diff: 'intermediate',
      q: `عدد ${x*y + rnd(1,50)} را به عوامل اول تجزیه کن` });
    Q.push({ cat: 'number_theory', diff: 'advanced',
      q: `با قضیه فرما ثابت کن ${pick([7,11,13,17,19,23])}^{p-1} ≡ 1 (mod p) برای اعداد اول p` });
    Q.push({ cat: 'number_theory', diff: 'advanced',
      q: `معادله دیوفانتوسی ${rnd(2,8)}x + ${rnd(3,9)}y = ${rnd(10,50)} را حل کن` });
  }

  // ── ۹. اعداد مختلط (Complex Numbers) ────────────────────
  for (const n of range(1, 20)) {
    const a=rnd(-5,5), b=rnd(-5,5), c=rnd(-4,4), d=rnd(-4,4);
    Q.push({ cat: 'complex_numbers', diff: 'beginner',
      q: `حاصل (${a}+${b}i)(${c}+${d}i) را در فرم a+bi بنویس` });
    Q.push({ cat: 'complex_numbers', diff: 'intermediate',
      q: `قدر مطلق و آرگومان عدد مختلط ${a}+${b}i را بیاب` });
    Q.push({ cat: 'complex_numbers', diff: 'intermediate',
      q: `(${a}+${b}i)^${rnd(3,5)} را با قضیه دموآور حساب کن` });
    Q.push({ cat: 'complex_numbers', diff: 'advanced',
      q: `ریشه‌های ${rnd(3,6)}ام عدد مختلط ${a}+${b}i را بیاب` });
  }

  // ── ۱۰. دنباله‌ها و سری‌ها ───────────────────────────────
  for (const n of range(1, 25)) {
    const a=rnd(1,10), d=rnd(1,5), r=pick([2,3,'1/2','1/3']);
    Q.push({ cat: 'sequences', diff: 'beginner',
      q: `دنباله حسابی با a₁=${a} و قدر نسبت d=${d}: جمله ۲۰ام را بیاب و مجموع ۱۵ جمله اول را حساب کن` });
    Q.push({ cat: 'sequences', diff: 'beginner',
      q: `دنباله هندسی با a₁=${a} و نسبت r=${r}: مجموع بی‌نهایت را (در صورت همگرایی) بیاب` });
    Q.push({ cat: 'sequences', diff: 'intermediate',
      q: `همگرایی سری Σ(n=${n} تا ∞) 1/n^${rnd(1,3)} را با آزمون‌های همگرایی بررسی کن` });
    Q.push({ cat: 'sequences', diff: 'advanced',
      q: `شعاع همگرایی سری توانی Σ (x/${rnd(2,5)})^n را بیاب` });
  }

  // ── ۱۱. ترکیبیات (Combinatorics) ─────────────────────────
  for (const n of range(1, 25)) {
    Q.push({ cat: 'combinatorics', diff: 'beginner',
      q: `C(${n+5}, ${rnd(2,4)}) و P(${n+5}, ${rnd(2,4)}) را حساب کن` });
    Q.push({ cat: 'combinatorics', diff: 'intermediate',
      q: `از ${n+5} نفر می‌خواهیم ${rnd(2,4)} نفر انتخاب کنیم. به چند روش این کار انجام می‌شود؟` });
    Q.push({ cat: 'combinatorics', diff: 'intermediate',
      q: `ضریب x^${rnd(2,5)} در بسط (x+y)^${n+3} را با قضیه دوجمله‌ای نیوتن بیاب` });
    Q.push({ cat: 'combinatorics', diff: 'advanced',
      q: `به چند روش می‌توان ${n+4} نفر را دور یک میز گرد نشاند اگر ${rnd(2,3)} نفر مشخص باید کنار هم باشند؟` });
  }

  // ── ۱۲. مسائل کاربردی (Applied) ──────────────────────────
  for (const n of range(1, 30)) {
    Q.push({ cat: 'applied', diff: 'intermediate',
      q: `یک توپ از ارتفاع ${5+n} متری رها می‌شود. با استفاده از h(t)=${5+n}-4.9t², زمان رسیدن به زمین و سرعت برخورد را بیاب` });
    Q.push({ cat: 'applied', diff: 'intermediate',
      q: `رشد باکتری از N₀=${rnd(100,500)} با نرخ ${rnd(1,5)}٪ در ساعت — بعد از ${rnd(5,20)} ساعت چند باکتری داریم؟` });
    Q.push({ cat: 'applied', diff: 'advanced',
      q: `بهینه‌سازی: مستطیلی با محیط ${4*(n+5)} متر — ابعادی که مساحت را ماکزیمم کند را بیاب` });
    Q.push({ cat: 'applied', diff: 'advanced',
      q: `مسئله سرعت‌های مرتبط: مخروطی با ارتفاع ${n+5} و شعاع ${n+3} با نرخ ${rnd(1,5)} m³/min پر می‌شود — نرخ تغییر ارتفاع را بیاب` });
  }

  // ── ۱۳. منطق و اثبات (Proof) ─────────────────────────────
  for (const n of range(1, 20)) {
    Q.push({ cat: 'proof', diff: 'intermediate',
      q: `با استقرای ریاضی اثبات کن: مجموع ${n} عدد اول = n(n+1)/2` });
    Q.push({ cat: 'proof', diff: 'advanced',
      q: `با تناقض اثبات کن: √${pick([2,3,5,7,11])} عدد گنگ است (مسئله ${n})` });
    Q.push({ cat: 'proof', diff: 'advanced',
      q: `اثبات کن اعداد اول نامتناهی هستند (به روش اقلیدس)` });
  }

  // ── ۱۴. ماشین حساب عددی (Numerical) ─────────────────────
  for (const n of range(1, 20)) {
    Q.push({ cat: 'numerical', diff: 'intermediate',
      q: `با روش نیوتن-رافسون معادله x³ - ${n}x - ${rnd(1,5)} = 0 را با دقت ۰.۰۰۱ و x₀=${rnd(1,3)} حل کن` });
    Q.push({ cat: 'numerical', diff: 'advanced',
      q: `با روش انتگرال عددی Simpson انتگرال ∫₀¹ e^{-x²} dx را با n=${rnd(4,10)} تقریب بزن` });
  }

  // ── ۱۵. مسائل چالشی (Challenge) ─────────────────────────
  const challenges = [
    'اثبات کن: عدد e ترانسندنت است (راهنمایی: از قضیه Hermite استفاده کن)',
    'مجموع 1 + 1/4 + 1/9 + 1/16 + ... = π²/6 را با روش Euler اثبات کن',
    'تابع گاما Γ(n) = (n-1)! را برای n طبیعی اثبات کن و Γ(1/2) را محاسبه کن',
    'با استفاده از فرمول اویلر e^{iπ} + 1 = 0 را اثبات کن',
    'اثبات کن: هر عدد صحیح مثبت به روش یکتا به عوامل اول تجزیه می‌شود',
    'حل مسئله: چرا 0.999... = 1 است؟ ۳ اثبات متفاوت بیاور',
    'تابع Riemann Zeta ζ(2) = π²/6 را با یک روش ابتکاری حساب کن',
    'معادله فانکشنال f(x+y) = f(x)+f(y) را حل کن (معادله Cauchy)',
  ];
  for (const c of challenges) {
    for (const n of range(3)) {
      Q.push({ cat: 'challenge', diff: 'advanced', q: c });
    }
  }

  return Q;
}

// ════════════════════════════════════════════════════════════════
// تخصیص سوالات به پروفایل‌های دانشجو
// ════════════════════════════════════════════════════════════════
function assignToStudents(questions, totalStudents) {
  const assignments = [];
  const profileNames = Object.keys(STUDENT_PROFILES);

  questions.forEach((q, idx) => {
    // پیدا کردن مناسب‌ترین پروفایل برای این سوال
    const matchingProfiles = profileNames.filter(p => {
      const profile = STUDENT_PROFILES[p];
      return profile.categories.includes(q.cat) ||
             q.cat === 'challenge' && p === 'phd' ||
             q.cat === 'applied' && ['sophomore','senior'].includes(p);
    });

    const profileName = matchingProfiles.length > 0
      ? pick(matchingProfiles)
      : pick(profileNames);

    const profile = STUDENT_PROFILES[profileName];
    const studentId = `student-${profileName}-${idx % Math.ceil(totalStudents * profile.weight)}`;

    assignments.push({
      ...q,
      studentId,
      profileName,
      profileLabel: profile.label,
    });
  });

  return assignments;
}

// ════════════════════════════════════════════════════════════════
// Progress persistence — ادامه از جایی که ماند
// ════════════════════════════════════════════════════════════════
function loadProgress() {
  try {
    if (fs.existsSync(LOG_FILE)) {
      return JSON.parse(fs.readFileSync(LOG_FILE, 'utf-8'));
    }
  } catch {}
  return { done: new Set(), learned: 0, failed: 0, startedAt: new Date().toISOString() };
}

function saveProgress(progress) {
  try {
    fs.mkdirSync(path.dirname(LOG_FILE), { recursive: true });
    fs.writeFileSync(LOG_FILE, JSON.stringify({
      ...progress,
      done: [...progress.done],
      updatedAt: new Date().toISOString(),
    }, null, 2));
  } catch {}
}

// ════════════════════════════════════════════════════════════════
// MAIN
// ════════════════════════════════════════════════════════════════
async function main() {
  console.log('\n' + '═'.repeat(60));
  console.log('🎓  شبیه‌سازی دانشجویان ریاضی‌یار');
  console.log('═'.repeat(60));

  if (!process.env.MISTRAL_API_KEY || process.env.MISTRAL_API_KEY === 'your_mistral_api_key_here') {
    console.error('\n❌ MISTRAL_API_KEY در .env تنظیم نشده!\n');
    process.exit(1);
  }

  // تولید بانک سوالات
  const allQuestions = generateQuestionBank();
  console.log(`\n📚 بانک سوالات تولید شد: ${allQuestions.length} سوال`);

  // فیلتر بر اساس category
  const filtered = FILTER_CAT
    ? allQuestions.filter(q => q.cat === FILTER_CAT)
    : allQuestions;

  // تخصیص به دانشجویان
  const shuffled = shuffle(filtered);
  const questions = assignToStudents(shuffled.slice(0, TARGET_COUNT), 4000);

  console.log(`🎯 هدف: ${questions.length} سوال از ${Object.keys(STUDENT_PROFILES).length} پروفایل دانشجو`);

  // نمایش توزیع
  const distByProfile = {};
  const distByCat = {};
  for (const q of questions) {
    distByProfile[q.profileLabel] = (distByProfile[q.profileLabel] || 0) + 1;
    distByCat[q.cat] = (distByCat[q.cat] || 0) + 1;
  }
  console.log('\n📊 توزیع بر اساس سطح:');
  Object.entries(distByProfile).forEach(([k, v]) =>
    console.log(`   ${k}: ${v} سوال (${((v/questions.length)*100).toFixed(1)}٪)`));
  console.log('\n📊 توزیع بر اساس دسته:');
  Object.entries(distByCat).sort((a,b) => b[1]-a[1]).forEach(([k, v]) =>
    console.log(`   ${k}: ${v}`));

  if (DRY_RUN) {
    console.log('\n✅ dry-run تمام شد — بدون فراخوانی API');
    return;
  }

  // راه‌اندازی سرویس‌ها
  const db = new DatabaseManager();
  await db.connect();

  const ai = new AIProcessor({
    mistralApiKey: process.env.MISTRAL_API_KEY,
    model: process.env.MISTRAL_MODEL || 'mistral-large-latest',
    temperature: 0.15,
    maxTokens: 3000,
    timeout: 60000,
    maxRetries: 3,
    enableVerification: true,
    enableSelfCorrection: true,
    verificationThreshold: 0.7,
  });

  const cache = new ResponseCache(10000, 365); // cache بزرگ برای training
  const limiter = new RateLimiter(999999, 60); // بدون محدودیت در training

  const solver = new MathSolverService({ ai, db, pdf: null, cache, limiter });

  // بارگذاری progress
  const progress = RESUME ? loadProgress() : {
    done: new Set(), learned: 0, alreadyKnown: 0, failed: 0,
    startedAt: new Date().toISOString()
  };
  if (!(progress.done instanceof Set)) progress.done = new Set(progress.done);

  const startTime = Date.now();
  let processed = 0;

  // آمار به تفکیک دسته
  const statsByCat = {};

  async function processOne(item) {
    const key = normalizeQueryKey(item.q);

    // اگر قبلاً پردازش شده، رد کن
    if (RESUME && progress.done.has(key)) {
      progress.alreadyKnown = (progress.alreadyKnown || 0) + 1;
      processed++;
      return;
    }

    try {
      const result = await solver.solve({
        userId: item.studentId,
        query: item.q,
        requestPdf: false,
      });

      processed++;
      progress.done.add(key);
      statsByCat[item.cat] = statsByCat[item.cat] || { ok: 0, fail: 0 };

      if (result.ok) {
        if (result.fromKnowledgeBase) {
          progress.alreadyKnown = (progress.alreadyKnown || 0) + 1;
          statsByCat[item.cat].ok++;
        } else {
          progress.learned++;
          statsByCat[item.cat].ok++;
        }
      } else {
        progress.failed++;
        statsByCat[item.cat].fail++;
        if (result.error && !result.error.includes('تمام شد')) {
          console.warn(`   ⚠️ [${item.cat}] ${result.error?.slice(0, 70)}`);
        }
      }
    } catch (err) {
      processed++;
      progress.failed++;
      statsByCat[item.cat] = statsByCat[item.cat] || { ok: 0, fail: 0 };
      statsByCat[item.cat].fail++;
      console.warn(`   ❌ [${item.cat}] ${err.message?.slice(0, 70)}`);
    }

    // نمایش پیشرفت
    if (processed % 20 === 0 || processed === questions.length) {
      const elapsed = ((Date.now() - startTime) / 1000).toFixed(0);
      const pct = ((processed / questions.length) * 100).toFixed(1);
      const eta = processed > 5
        ? Math.round(((Date.now() - startTime) / processed) * (questions.length - processed) / 1000)
        : '?';

      process.stdout.write(
        `\r   [${pct.padStart(5)}٪]  پردازش: ${processed}/${questions.length}  |  `+
        `جدید: ${progress.learned}  |  قبلی: ${progress.alreadyKnown||0}  |  `+
        `ناموفق: ${progress.failed}  |  ⏱ ${elapsed}s  ETA: ${eta}s   `
      );

      // ذخیره progress هر ۵۰ سوال
      if (processed % 50 === 0) saveProgress(progress);
    }
  }

  console.log(`\n\n🚀 شروع پردازش با ${CONCURRENCY} thread موازی...\n`);

  // Worker pool
  let cursor = 0;
  async function worker() {
    while (cursor < questions.length) {
      const idx = cursor++;
      await processOne(questions[idx]);
    }
  }
  await Promise.all(range(CONCURRENCY).map(() => worker()));

  // ذخیره نهایی
  saveProgress(progress);

  // آمار نهایی
  const dbStats = await db.getKnowledgeStats();
  const elapsed = ((Date.now() - startTime) / 1000 / 60).toFixed(1);

  console.log('\n\n' + '═'.repeat(60));
  console.log('✅  آموزش تمام شد!');
  console.log('═'.repeat(60));
  console.log(`\n📈 نتایج این اجرا:`);
  console.log(`   جدید یاد گرفته شد  : ${progress.learned}`);
  console.log(`   قبلاً یادگرفته شده : ${progress.alreadyKnown || 0}`);
  console.log(`   ناموفق             : ${progress.failed}`);
  console.log(`   زمان کل            : ${elapsed} دقیقه`);
  console.log(`\n📚 پایگاه دانش کلی:`);
  console.log(`   کل سوالات یاد گرفته : ${dbStats.totalEntries}`);
  console.log(`   کل استفاده شده      : ${dbStats.totalHits}`);
  if (dbStats.byCategory?.length) {
    console.log(`   توزیع دسته‌ها:`);
    dbStats.byCategory.forEach(c =>
      console.log(`     ${c.category}: ${c.count} سوال`)
    );
  }
  console.log(`\n💡 راهنما: بعد از training، سوالات مشابه بدون AI جواب داده می‌شوند!`);
  console.log('═'.repeat(60) + '\n');

  await db.close();
}

main().catch(err => {
  console.error('\n❌ خطای کلی:', err.message);
  process.exit(1);
});
