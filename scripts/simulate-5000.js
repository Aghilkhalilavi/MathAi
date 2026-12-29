// scripts/simulate-5000.js
// ════════════════════════════════════════════════════════════════
// شبیه‌سازی ۵۰۰۰ دانشجوی همزمان:
//   • ثبت‌نام و خرید اشتراک‌های مختلف
//   • پرسش انواع سوالات (آسان تا خیلی سخت)
//   • دریافت جواب و PDF
//   • یادگیری از سوال‌ها
//   • ارزیابی مصرف توکن
//
// اجرا: node scripts/simulate-5000.js
// ════════════════════════════════════════════════════════════════
import 'dotenv/config';
import { DatabaseManager, normalizeQueryKey } from '../src/database.js';
import { AIProcessor }       from '../src/aiProcessor.js';
import { AuthService }       from '../src/services/auth.js';
import { ResponseCache, RateLimiter } from '../src/services/cache.js';
import { MathSolverService } from '../src/services/mathSolver.js';
import { PDFGenerator }      from '../src/latexService.js';

// ── CLI ──────────────────────────────────────────────────────
const args = Object.fromEntries(
  process.argv.slice(2).map(a => { const [k,v]=a.replace(/^--/,'').split('='); return [k,v??true]; })
);
const N_STUDENTS  = Number(args.students)     || 5000;
const CONCURRENCY = Number(args.concurrency)  || 10;
const DRY         = !!args.dry;
const REPORT_ONLY = !!args.report;
const PDF_ENABLED = !args['no-pdf'];

// ── رنگ ──────────────────────────────────────────────────────
const G='\x1b[32m',R='\x1b[31m',Y='\x1b[33m',C='\x1b[36m',B='\x1b[1m',X='\x1b[0m';

// ════════════════════════════════════════════════════════════════
// پروفایل دانشجویان — ۶ نوع متفاوت
// ════════════════════════════════════════════════════════════════
const PROFILES = [
  {
    id: 'curious_highschool', label: '🏫 دبیرستانی', weight: 0.22,
    plan: 'free', planChance: 0,
    questions: [
      'مساحت مثلثی با اضلاع ۳، ۴ و ۵ را حساب کن',
      'معادله ۲x + ۵ = ۱۳ را حل کن',
      'ریشه‌های x² - 7x + 12 = 0 را بیاب',
      'sin(30°) و cos(60°) را محاسبه کن',
      'مجموع ۱ تا ۱۰۰ را با فرمول گاوس بیاب',
      'ضریب دوجمله‌ای C(6,2) را حساب کن',
      'اگر a=3 و b=4 باشد، a²+b² چند است؟',
      'حل کن: 3(x-2) = 2(x+1)',
    ],
    difficulty: 'beginner',
  },
  {
    id: 'undergrad_basic', label: '📚 دانشجوی سال اول', weight: 0.28,
    plan: 'free', planChance: 0.3,
    questions: [
      'مشتق f(x) = x³ + 2x² - 5x + 1 را حساب کن',
      'انتگرال ∫(2x + 3)dx را بیاب',
      'حد lim(x→0) sin(x)/x را محاسبه کن',
      'دترمینان ماتریس [[2,1],[4,3]] را بیاب',
      'مقادیر ویژه ماتریس [[3,1],[0,2]] را حساب کن',
      'بسط تیلور e^x را تا مرتبه ۴ بنویس',
      'انتگرال معین ∫₀¹ x² dx را حساب کن',
      'معادله دیفرانسیل y\' + 2y = 4 را حل کن',
    ],
    difficulty: 'beginner-intermediate',
  },
  {
    id: 'undergrad_advanced', label: '🎓 دانشجوی سال ۳-۴', weight: 0.25,
    plan: 'basic', planChance: 0.6,
    questions: [
      'انتگرال ∫ x·sin(x) dx را با جزء به جزء حل کن',
      'مشتق تابع f(x) = ln(x² + 1) · e^(2x) را حساب کن',
      'معادله دیفرانسیل y\'\' - 4y\' + 4y = e^(2x) را حل کن',
      'تبدیل لاپلاس f(t) = t·e^(-2t) را بیاب',
      'سری فوریه تابع f(x) = x روی [-π, π] را بنویس',
      'انتگرال ∫ x²/(x²+4) dx را با کسر جزئی حل کن',
      'فضای null و range ماتریس A = [[1,2,3],[4,5,6]] را بیاب',
      'انتگرال دوگانه ∫∫_D (x²+y²) dA روی دایره r=1 را حساب کن',
    ],
    difficulty: 'intermediate',
  },
  {
    id: 'grad_student', label: '🔬 دانشجوی ارشد/دکترا', weight: 0.15,
    plan: 'pro', planChance: 0.8,
    questions: [
      'اثبات کن که فضای Banach هر دنباله کوشی را همگرا می‌کند',
      'قضیه Cauchy-Goursat را برای انتگرال‌های مختلط اثبات کن',
      'نشان بده گروه Z/nZ برای هر n طبیعی یک گروه آبلی است',
      'قضیه بازماندگی Sylow را برای گروه‌های متناهی اثبات کن',
      'اثبات کن هر اپراتور خطی کمپکت روی فضای هیلبرت دارای طیف متری است',
      'معادله PDE: u_t = k·u_xx با شرایط دیریکله را با جداسازی متغیر حل کن',
      'قضیه Green را در صفحه اثبات کرده و مثال بزن',
      'نامساوی Cauchy-Schwarz را در فضای L²([a,b]) اثبات کن',
    ],
    difficulty: 'advanced',
  },
  {
    id: 'olympiad_student', label: '🏆 المپیادی', weight: 0.06,
    plan: 'pro', planChance: 0.9,
    questions: [
      'اثبات کن برای هر n طبیعی، n⁵ - n بر ۳۰ بخش‌پذیر است',
      'پیدا کن تمام توابع f: ℝ→ℝ که f(x+y) = f(x)f(y) باشد',
      'اثبات کن مجموع مربع‌های ۳ عدد طبیعی پشت سرهم هرگز مربع کامل نیست',
      'در مثلث ABC نشان بده R ≥ 2r (R = شعاع محاط‌شده، r = نیم‌محیط)',
      'اثبات کن برای اعداد حقیقی مثبت a,b,c: (a+b)(b+c)(c+a) ≥ 8abc',
      'در دایره‌ای با مرکز O، وتر AB و CD یکدیگر را در P قطع می‌کنند. اثبات کن PA·PB = PC·PD',
      'اثبات کن عدد √2 + √3 جبری است و پولینوم مینیمال آن را بیاب',
      'پیدا کن همه n که n! + 1 عدد مربع کامل باشد (مسئله Brocard)',
    ],
    difficulty: 'advanced',
  },
  {
    id: 'professional', label: '💼 حرفه‌ای/محقق', weight: 0.04,
    plan: 'pro', planChance: 1.0,
    questions: [
      'مدل لجستیک رشد جمعیت dP/dt = rP(1-P/K) را حل و تفسیر کن',
      'بهینه‌سازی محدب: minimize f(x)=x₁²+x₂² subject to x₁+x₂≥1 را با KKT حل کن',
      'معادله Black-Scholes برای قیمت‌گذاری اختیار معامله اروپایی را استخراج کن',
      'تجزیه SVD ماتریس A = [[1,2],[3,4],[5,6]] را حساب کن',
      'ثابت کن الگوریتم Newton-Raphson برای ریشه‌یابی همگرایی مربعی دارد',
      'فرمول Euler-Lagrange را استخراج و در مسئله brachistrochrone اعمال کن',
      'توزیع نرمال چندمتغیره را تعریف کرده و خواص اساسی آن را اثبات کن',
      'اتحاد زیر را با استفاده از سری فوریه اثبات کن: Σ 1/n² = π²/6',
    ],
    difficulty: 'advanced',
  },
];

// ════════════════════════════════════════════════════════════════
// METRICS — ردیابی همه چیز
// ════════════════════════════════════════════════════════════════
class Metrics {
  constructor() {
    this.start = Date.now();
    // Registration
    this.registrations = { total:0, success:0, fail:0, byPlan:{free:0,basic:0,pro:0} };
    // Queries
    this.queries = { total:0, symbolic:0, cache:0, knowledge:0, ai:0, fail:0 };
    this.byDifficulty = { beginner:0, 'beginner-intermediate':0, intermediate:0, advanced:0 };
    this.byDomain = {};
    // Tokens
    this.tokens = { total:0, prompt:0, completion:0, costUSD:0, byModel:{} };
    this.tokensPerQuery = [];
    // PDF
    this.pdf = { requested:0, generated:0, fail:0, totalSizeKB:0 };
    // Timing
    this.timing = { min:Infinity, max:0, sum:0, count:0 };
    // Learning
    this.learning = { newKBEntries:0, cacheHits:0, symbolicHits:0 };
    // Errors
    this.errors = [];
  }

  recordQuery(result, profile, ms, pdfGenerated) {
    this.queries.total++;
    this.byDifficulty[profile.difficulty] = (this.byDifficulty[profile.difficulty]||0)+1;
    if (result.fromSymbolic) this.queries.symbolic++;
    else if (result.fromCache) this.queries.cache++;
    else if (result.fromKnowledgeBase) this.queries.knowledge++;
    else this.queries.ai++;
    if (result.mathDomain) this.byDomain[result.mathDomain] = (this.byDomain[result.mathDomain]||0)+1;
    // timing
    this.timing.min = Math.min(this.timing.min, ms);
    this.timing.max = Math.max(this.timing.max, ms);
    this.timing.sum += ms;
    this.timing.count++;
    if (pdfGenerated) { this.pdf.generated++; }
  }

  recordTokens(usage) {
    if (!usage) return;
    const prompt = usage.prompt_tokens || 0;
    const completion = usage.completion_tokens || 0;
    const total = usage.total_tokens || (prompt + completion);
    this.tokens.total += total;
    this.tokens.prompt += prompt;
    this.tokens.completion += completion;
    this.tokensPerQuery.push(total);
    // Mistral Large pricing: ~$3/M input, ~$9/M output (2024 estimate)
    this.tokens.costUSD += (prompt * 0.000003) + (completion * 0.000009);
  }

  recordError(msg, profile) {
    this.errors.push({ msg: msg.substring(0,80), profile: profile.id, time: Date.now()-this.start });
    this.queries.fail++;
  }

  report() {
    const elapsed = (Date.now()-this.start)/1000;
    const avgMs = this.timing.count > 0 ? Math.round(this.timing.sum/this.timing.count) : 0;
    const p50 = percentile(this.tokensPerQuery, 50);
    const p95 = percentile(this.tokensPerQuery, 95);
    const throughput = (this.queries.total / elapsed).toFixed(2);

    console.log(`\n${B}${C}${'═'.repeat(68)}`);
    console.log(`  📊 گزارش جامع شبیه‌سازی ۵۰۰۰ دانشجو`);
    console.log(`${'═'.repeat(68)}${X}`);

    console.log(`\n${B}👥 ثبت‌نام و اشتراک:${X}`);
    console.log(`  کل ثبت‌نام: ${this.registrations.total} | موفق: ${G}${this.registrations.success}${X} | ناموفق: ${R}${this.registrations.fail}${X}`);
    console.log(`  اشتراک رایگان: ${this.registrations.byPlan.free} | پایه: ${this.registrations.byPlan.basic} | حرفه‌ای: ${this.registrations.byPlan.pro}`);

    console.log(`\n${B}🧮 سوالات:${X}`);
    console.log(`  کل: ${this.queries.total} | نرخ: ${throughput} req/s`);
    console.log(`  ${G}موتور نمادین:${X} ${this.queries.symbolic} (${pct(this.queries.symbolic, this.queries.total)}٪)`);
    console.log(`  ${C}حافظه کش:${X}     ${this.queries.cache} (${pct(this.queries.cache, this.queries.total)}٪)`);
    console.log(`  ${Y}پایگاه دانش:${X}  ${this.queries.knowledge} (${pct(this.queries.knowledge, this.queries.total)}٪)`);
    console.log(`  🤖 Mistral AI:  ${this.queries.ai} (${pct(this.queries.ai, this.queries.total)}٪)`);
    console.log(`  ${R}ناموفق:${X}        ${this.queries.fail}`);

    console.log(`\n${B}📈 سطح دشواری:${X}`);
    Object.entries(this.byDifficulty).filter(([,v])=>v>0).forEach(([k,v])=>
      console.log(`  ${k}: ${v} (${pct(v,this.queries.total)}٪)`)
    );

    console.log(`\n${B}🌐 دامین ریاضی:${X}`);
    Object.entries(this.byDomain).sort((a,b)=>b[1]-a[1]).slice(0,8).forEach(([k,v])=>
      console.log(`  ${k}: ${v}`)
    );

    console.log(`\n${B}🔑 مصرف توکن Mistral:${X}`);
    console.log(`  کل توکن: ${B}${this.tokens.total.toLocaleString()}${X}`);
    console.log(`  prompt: ${this.tokens.prompt.toLocaleString()} | completion: ${this.tokens.completion.toLocaleString()}`);
    console.log(`  P50: ${p50} توکن/سوال | P95: ${p95} توکن/سوال`);
    console.log(`  ${B}${Y}هزینه تخمینی: $${this.tokens.costUSD.toFixed(4)} USD${X}`);
    if (this.queries.ai > 0) {
      const perQuery = Math.round(this.tokens.total / this.queries.ai);
      const per1000 = (this.tokens.costUSD / this.queries.ai * 1000).toFixed(3);
      console.log(`  میانگین: ${perQuery} توکن/سوال AI | هزینه هر ۱۰۰۰ سوال: $${per1000}`);
    }

    console.log(`\n${B}📄 PDF:${X}`);
    console.log(`  درخواست: ${this.pdf.requested} | موفق: ${G}${this.pdf.generated}${X} | ناموفق: ${R}${this.pdf.fail}${X}`);

    console.log(`\n${B}⚡ پرفورمنس:${X}`);
    console.log(`  زمان: ${elapsed.toFixed(1)}s | میانگین پاسخ: ${avgMs}ms`);
    console.log(`  سریع‌ترین: ${this.timing.min}ms | کندترین: ${this.timing.max}ms`);

    console.log(`\n${B}📚 یادگیری:${X}`);
    console.log(`  ورودی جدید KB: ${G}${this.learning.newKBEntries}${X}`);
    console.log(`  hits از کش: ${this.learning.cacheHits}`);

    if (this.errors.length > 0) {
      console.log(`\n${B}${R}❌ خطاها (${this.errors.length}):${X}`);
      this.errors.slice(0,5).forEach(e => console.log(`  [${e.profile}] ${e.msg}`));
      if (this.errors.length > 5) console.log(`  ... و ${this.errors.length-5} خطای دیگر`);
    }

    console.log(`\n${C}${'═'.repeat(68)}${X}\n`);
  }
}

function pct(a,b) { return b===0 ? 0 : Math.round(a/b*100); }
function percentile(arr, p) {
  if (!arr.length) return 0;
  const sorted = [...arr].sort((a,b)=>a-b);
  return sorted[Math.floor(sorted.length * p/100)] || 0;
}
function pick(arr) { return arr[Math.floor(Math.random() * arr.length)]; }
function rnd(min,max) { return Math.floor(Math.random()*(max-min+1))+min; }

// ════════════════════════════════════════════════════════════════
// MAIN
// ════════════════════════════════════════════════════════════════
async function main() {
  console.log(`\n${B}${C}${'═'.repeat(68)}`);
  console.log(`  🎓 شبیه‌سازی ${N_STUDENTS} دانشجوی همزمان — ریاضی‌یار`);
  console.log(`${'═'.repeat(68)}${X}\n`);

  if (!process.env.MISTRAL_API_KEY && !DRY) {
    console.error(`${R}❌ MISTRAL_API_KEY نیاز است. برای تست بدون API: --dry${X}`);
    process.exit(1);
  }

  // ── Init services ──────────────────────────────────────────
  const db = new DatabaseManager();
  await db.connect();

  const ai = DRY ? null : new AIProcessor({
    mistralApiKey: (process.env.MISTRAL_API_KEY||'').trim(),
    model: 'mistral-large-latest',
    temperature: 0.15,
    maxTokens: 3000,
    timeout: 45000,
    maxRetries: 2,
    enableVerification: false,  // faster for simulation
    enableSelfCorrection: false,
  });

  const cache   = new ResponseCache(2000, 30);
  const limiter = new RateLimiter(999999, 60);
  const authSvc = new AuthService(db);
  const pdf     = PDF_ENABLED ? new PDFGenerator({ timeoutSeconds: 20 }) : null;

  const solver = new MathSolverService({ ai, db, pdf, cache, limiter });
  const metrics = new Metrics();

  // ── Build student list ─────────────────────────────────────
  const students = [];
  for (let i = 0; i < N_STUDENTS; i++) {
    const r = Math.random();
    let cum = 0;
    let profile = PROFILES[0];
    for (const p of PROFILES) {
      cum += p.weight;
      if (r < cum) { profile = p; break; }
    }
    students.push({
      id: `student_${i}`,
      email: `student_${i}_${Date.now()}@test.mathsolver.ir`,
      password: 'Pass123!',
      name: `دانشجو ${i+1}`,
      profile,
      buyPlan: Math.random() < profile.planChance,
    });
  }

  // Plan distribution
  const planDist = { free:0, basic:0, pro:0 };
  students.forEach(s => {
    const plan = s.buyPlan ? s.profile.plan : 'free';
    planDist[plan]++;
  });
  console.log(`${B}توزیع برنامه‌ریزی شده:${X}`);
  console.log(`  رایگان: ${planDist.free} | پایه: ${planDist.basic} | حرفه‌ای: ${planDist.pro}`);
  console.log(`  همزمانی: ${CONCURRENCY} thread\n`);

  if (DRY) {
    console.log(`${Y}⚠️  حالت dry — بدون API. فقط ساختار تست می‌شود.${X}`);
  }

  let processed = 0;
  let kbBefore = (await db.getKnowledgeStats()).totalEntries;

  // ── Worker function ────────────────────────────────────────
  async function processStudent(student) {
    const t0 = Date.now();

    // 1. Register
    metrics.registrations.total++;
    let userId = null;
    try {
      if (!DRY) {
        const reg = await authSvc.register({
          email: student.email,
          password: student.password,
          name: student.name,
        });
        if (reg.ok) {
          userId = reg.user.id;
          metrics.registrations.success++;
          // 2. Subscribe if applicable
          const plan = student.buyPlan ? student.profile.plan : 'free';
          metrics.registrations.byPlan[plan]++;
          if (student.buyPlan && plan !== 'free') {
            await db.upsertSubscription({
              userId,
              plan,
              expiresAt: new Date(Date.now() + 30*24*3600*1000).toISOString(),
              pdfEnabled: true,
            });
          }
        } else {
          metrics.registrations.fail++;
        }
      } else {
        userId = `dry_${student.id}`;
        metrics.registrations.success++;
        const plan = student.buyPlan ? student.profile.plan : 'free';
        metrics.registrations.byPlan[plan]++;
      }
    } catch(e) {
      metrics.registrations.fail++;
      userId = `anon_${student.id}`;
    }

    // 3. Ask 1-3 questions
    const numQ = rnd(1, 3);
    const askedQs = new Set();

    for (let q = 0; q < numQ; q++) {
      let question;
      // avoid repeats
      let attempts = 0;
      do { question = pick(student.profile.questions); attempts++; }
      while (askedQs.has(question) && attempts < 10);
      askedQs.add(question);

      const qStart = Date.now();
      const requestPdf = PDF_ENABLED && student.buyPlan && student.profile.plan !== 'free' && Math.random() < 0.4;
      if (requestPdf) metrics.pdf.requested++;

      try {
        let result;
        if (DRY) {
          // Simulate result without AI
          await new Promise(r => setTimeout(r, rnd(5,20)));
          result = {
            ok: true,
            solution: `\\[ \\boxed{جواب شبیه‌سازی شده} \\]`,
            fromSymbolic: Math.random() < 0.3,
            fromCache: Math.random() < 0.2,
            fromKnowledgeBase: Math.random() < 0.15,
            mathDomain: pick(['calculus','algebra','geometry','number_theory','olympiad']),
            analysis: { type: 'calculus', difficulty: student.profile.difficulty },
            pdfAvailable: false,
          };
        } else {
          result = await solver.solve({ userId, query: question, requestPdf });
          // Track token usage
          if (ai?.stats) {
            const prevTokens = metrics.tokens.total;
            metrics.recordTokens({
              total_tokens: ai.stats.totalTokens - prevTokens,
              prompt_tokens: Math.round((ai.stats.totalTokens - prevTokens) * 0.65),
              completion_tokens: Math.round((ai.stats.totalTokens - prevTokens) * 0.35),
            });
          }
        }

        const ms = Date.now() - qStart;
        metrics.recordQuery(result, student.profile, ms, requestPdf && result.pdfAvailable);

        if (!result.ok) {
          metrics.recordError(result.error || 'unknown error', student.profile);
        }

        // Learning tracking
        if (!result.fromCache && !result.fromKnowledgeBase && !result.fromSymbolic && result.ok) {
          metrics.learning.newKBEntries++;
        }
        if (result.fromCache) metrics.learning.cacheHits++;
        if (result.fromSymbolic) metrics.learning.symbolicHits++;

      } catch(e) {
        metrics.recordError(e.message, student.profile);
      }
    }

    // Progress update
    processed++;
    if (processed % 100 === 0 || processed === N_STUDENTS) {
      const elapsed = ((Date.now() - metrics.start)/1000).toFixed(1);
      const pctDone = Math.round(processed/N_STUDENTS*100);
      const eta = processed > 10
        ? Math.round(((Date.now()-metrics.start)/processed)*(N_STUDENTS-processed)/1000)
        : '?';
      process.stdout.write(
        `\r  [${String(pctDone).padStart(3)}٪] ${processed}/${N_STUDENTS} | ` +
        `سوال:${metrics.queries.total} | کش:${metrics.queries.cache} | AI:${metrics.queries.ai} | ` +
        `توکن:${metrics.tokens.total.toLocaleString()} | ${elapsed}s ETA:${eta}s   `
      );
    }
  }

  // ── Concurrent execution ───────────────────────────────────
  console.log(`${B}🚀 شروع شبیه‌سازی...${X}\n`);
  let cursor = 0;
  async function worker() {
    while (cursor < students.length) {
      const student = students[cursor++];
      await processStudent(student);
    }
  }
  await Promise.all(Array.from({length: CONCURRENCY}, worker));

  // ── Final learning stats ───────────────────────────────────
  const kbAfter = (await db.getKnowledgeStats()).totalEntries;
  metrics.learning.newKBEntries = kbAfter - kbBefore;

  // ── Also get AI actual token stats ────────────────────────
  if (!DRY && ai) {
    const aiStats = ai.getStats();
    metrics.tokens.total = aiStats.totalTokens || metrics.tokens.total;
    metrics.tokens.costUSD = metrics.tokens.total * 0.000006; // avg ~$6/1M
  }

  console.log('\n');
  metrics.report();

  // ── DB stats check ─────────────────────────────────────────
  const dbStats = await db.getKnowledgeStats();
  console.log(`${B}📚 وضعیت پایگاه دانش بعد از شبیه‌سازی:${X}`);
  console.log(`  کل ورودی: ${dbStats.totalEntries}`);
  console.log(`  تأیید شده: ${dbStats.verifiedCount}`);
  if (dbStats.byCategory?.length > 0) {
    console.log(`  دسته‌بندی:`);
    dbStats.byCategory.slice(0,8).forEach(c =>
      console.log(`    ${c.category}: ${c.count} ورودی`)
    );
  }

  await db.close();
}

main().catch(e => { console.error('\n❌', e.message); process.exit(1); });
