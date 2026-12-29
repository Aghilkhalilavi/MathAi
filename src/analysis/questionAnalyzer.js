// src/analysis/questionAnalyzer.js
// ════════════════════════════════════════════════════════════════
// لایه تحلیل عمیق سوالات ریاضی — قبل از ارسال به AI
// ۷ لایه تحلیل: پیش‌پردازش، دسته‌بندی، برنامه‌ریزی گام‌ها،
// تنظیم سطح، هشدارها، context غنی، تشخیص symbolic
// ════════════════════════════════════════════════════════════════
import { detectDomain, MATH_DOMAINS } from '../domains/mathDomains.js';
import { recognizeTopic }              from '../domains/topicRecognizer.js';
import { SymbolicEngine }              from '../services/symbolicEngine.js';

// ══ ۱. PREPROCESSOR ═══════════════════════════════════════════
export function preprocessQuery(raw) {
  let q = String(raw).trim();

  // اختصارات فارسی
  const abbr = {
    'مش ': 'مشتق ', 'انتگ ': 'انتگرال ', 'مع ': 'معادله ',
    'ماتر ': 'ماتریس ', 'دتر ': 'دترمینان ',
  };
  for (const [f, t] of Object.entries(abbr)) q = q.replace(new RegExp(f, 'g'), t);

  const structure = {
    hasEquation:      /=/.test(q) && !/==/.test(q),
    hasBounds:        /از\s*[\d.]+\s*تا|from\s*[\d.]+\s*to/.test(q),
    hasCondition:     /اگر|شرط|where|given|subject to|برای هر|for all/.test(q.toLowerCase()),
    // «ثابت کن/کنید» رایج‌ترین شکل محاوره‌ای «اثبات کن» در فارسی است ولی چون فعل
    // است نه اسم، با کلمهٔ «اثبات» متفاوت می‌نویسد و قبلاً اصلاً تشخیص داده نمی‌شد
    hasProof:         /اثبات|ثابت\s*کن|prove|نشان دهید|show that/.test(q.toLowerCase()),
    hasMultipleParts: /الف[\).]|ب[\).]|part [abc]|\(i\)|\(ii\)/.test(q),
    language:         /[\u0600-\u06FF]/.test(q) ? 'fa' : 'en',
    variables:        [...new Set((q.match(/\b[a-zA-Z]\b/g) || []))].filter(v => !'eiπ'.includes(v)),
  };

  return { cleaned: q, structure };
}

// ══ ۲. CLASSIFIER ═════════════════════════════════════════════
export function classifyQuestion(query, structure) {
  const q = query.toLowerCase();
  const patterns = [
    ['derivative','product_rule',    /مشتق.*ضرب|product rule|\(.*\)\s*\*\s*\(.*\)/],
    ['derivative','chain_rule',      /زنجیر|chain rule|ترکیب.*مشتق/],
    ['derivative','implicit',        /ضمنی|implicit diff/],
    ['derivative','higher_order',    /مشتق.*دوم|second deriv|d²|y''|y\'\'/],
    ['derivative','partial',         /مشتق جزئی|partial deriv|∂/],
    ['derivative','basic',           /مشتق|\bderivative\b|d\/dx/],
    ['integral','by_parts',          /جزء به جزء|by parts|\bIBP\b/],
    ['integral','substitution',      /جایگزینی|u-sub|substitution/],
    ['integral','partial_fractions', /کسر جزئی|partial fraction/],
    ['integral','trig',              /انتگرال.*sin|انتگرال.*cos|trig integral/],
    ['integral','improper',          /نامناسب|improper integral|∫.*∞/],
    ['integral','multiple',          /دوگانه|double integral|∫∫/],
    // نامعین باید قبل از معین چک شود — «نامعین»/«indefinite» زیررشتهٔ «معین»/«definite»
    // را در خودش دارد (پیشوند نفی نا-)، پس اگر ترتیب برعکس بود، معین همیشه اول match
    // می‌شد و indefinite هیچ‌وقت قابل‌دسترس نبود
    ['integral','indefinite',        /نامعین|indefinite/],
    ['integral','definite',          /معین|definite|از.*تا|from.*to/],
    // catch-all برای نماد خام ∫/\int بدون کلمهٔ همراه (مثلاً وقتی clarify() فقط
    // نماد نمادین خروجی می‌دهد بدون کلمهٔ «انتگرال»/«integral») — بدون این، چنین
    // سوالاتی به‌کل از گروه integral رد می‌شدند و حتی ممکن بود با x² به equation:quadratic
    // اشتباه دسته‌بندی شوند
    ['integral','basic',             /∫|\\int\b/],
    ['limit','lhopital',             /لوپیتال|l.hopital|0\/0/],
    ['limit','infinity',             /حد.*بی‌نهایت|limit.*infinity|lim.*∞/],
    ['limit','basic',                /\bحد\b|\blimit\b|\blim\b/],
    ['series','taylor',              /تیلور|مک‌لورن|taylor|maclaurin/],
    ['series','fourier',             /فوریه|fourier/],
    ['series','convergence',         /همگرایی سری|converge.*series|ratio test/],
    ['ode','linear_constant',        /y[\'\"″]+\s*[+\-].*y|constant coeff|ضریب ثابت/],
    ['ode','separable',              /جداپذیر|separable/],
    ['ode','laplace',                /لاپلاس|laplace transform/],
    ['ode','general',                /معادله دیفرانسیل|معادلات دیفرانسیل|\bode\b|dy\/dx/],
    ['pde','heat',                   /معادله حرارت|heat equation/],
    ['pde','wave',                   /\bموج\b|wave equation/],
    ['pde','general',                /معادله.*جزئی|\bpde\b/],
    // درجه‌سه باید قبل از درجه‌دو چک شود — معادلهٔ درجه‌سه معمولاً جملهٔ x² هم دارد
    // (مثلاً x³-3x²+2=0)، پس اگر ترتیب برعکس بود، quadratic همیشه اول match می‌شد
    ['equation','cubic',             /x³|x\^3|درجه.*سه|cubic/],
    ['equation','quadratic',         /x²|x\^2|درجه.*دو|quadratic/],
    ['equation','system',            /دستگاه معادله|دستگاه معادلات|system of eq/],
    ['equation','exponential',       /معادله.*توانی|exponential eq/],
    ['equation','trigonometric',     /معادله.*مثلثاتی|trigonometric equation|trig equation/],
    ['equation','general',           /معادله|equation|حل.*=|solve.*=/],
    ['linear_algebra','eigenvalues', /مقادیر\s*ویژه|مقدار.*ویژه|eigenvalue|eigenvector|eigen/],
    ['linear_algebra','determinant', /دترمینان|determinant|\bdet\b/],
    ['linear_algebra','inverse',     /معکوس ماتریس|matrix inverse/],
    ['linear_algebra','row_reduction',/حذف گاوس|gaussian elimination|rref/],
    ['linear_algebra','diagonalization',/قطری‌سازی|diagonalization/],
    ['linear_algebra','general',     /ماتریس|matrix|خطی/],
    ['number_theory','modular',      /پیمانه|\bmod\s*\d|congruence|≡/],
    ['number_theory','divisibility', /بخش‌پذیری|divisibility|gcd|lcm/],
    ['number_theory','prime',        /عدد اول|\bprime\b/],
    ['probability','conditional',    /احتمال مشروط|conditional prob|P\(A\|B\)/],
    // «normal»/«binomial» به‌تنهایی خیلی عام بودند و باعث می‌شد «normal vector»
    // (هندسه) یا «binomial theorem» (جبر) به‌اشتباه احتمال تشخیص داده شوند
    ['probability','distribution',   /توزیع|distribution|normal distribution|binomial distribution/],
    ['probability','expectation',    /امید ریاضی|expected value|E\[X\]/],
    // پیدا شد ۲۰۲۶-۰۹-۰۵: هیچ catch-allی برایِ «احتمال» نبود — «احتمال
    // شرطی» (رایج‌تر از «احتمال مشروط» که پترنِ بالا فقط همون را می‌گرفت) و
    // هر سوالِ عمومیِ دیگرِ احتمال کاملاً بی‌نوع می‌ماند (می‌افتاد به general)
    ['probability','general',        /احتمال|\bprobability\b|بیز|\bbayes\b/i],
    ['geometry','analytic',          /هندسه.*تحلیلی|analytic geom/],
    ['geometry','vector',            /برداری|\bvector\b|dot product|cross product/],
    ['geometry','euclidean',         /مثلث|محیط|مساحت|\btriangle\b/],
    // پیدا شد ۲۰۲۶-۰۹-۰۵: این پنج نوع اصلاً پترن نداشتند — سوالِ «ثابت کن هر
    // زیرگروه یک گروه آبلی محدود...» چون کلمه‌ی «ثابت کن» هم داشت، همیشه به
    // proof/general می‌افتاد و type واقعیِ خودش (group_theory) هیچ‌وقت
    // ثبت نمی‌شد — یعنی TYPE_TO_KEYWORDS برای آن بی‌فایده می‌ماند، مهم نیست
    // چقدر دانشِ مرتبط (مثلاً Mathlib4) در learned_facts موجود باشد. باید قبل
    // از proof چک شوند (نه بعدش) تا این تخصصی‌ترها اولویت داشته باشند
    ['group_theory','general',       /نظریه\s*گروه|group\s*theory|زیرگروه|subgroup|آبلی|abelian|لاگرانژ.*گروه|هم‌?ریختی|homomorphism/i],
    ['ring_theory','general',        /نظریه\s*حلقه|ring\s*theory|ایده‌?آل|\bideal\b/i],
    ['topology','general',           /توپولوژی|topology|فضای\s*توپولوژیک|topological\s*space|همئومورف|homeomorph|فشردگی|compactness|همبندی|connectedness/i],
    ['measure_theory','general',     /نظریه\s*اندازه|measure\s*theory|فضای\s*اندازه|measure\s*space|سیگما.?جبر|sigma.?algebra|لبگ|lebesgue/i],
    ['manifold','general',           /منیفلد|manifold|هندسه\s*دیفرانسیل|differential\s*geometry|فضای\s*مماس|tangent\s*space/i],
    ['complex_analysis','general',   /آنالیز\s*مختلط|complex\s*analysis|هولومورف|holomorphic|تحلیلی\s*مختلط|cauchy.?riemann|کوشی.?ریمان/i],
    ['proof','induction',            /استقرا|\binduction\b|برای هر n|for all n/],
    ['proof','contradiction',        /تناقض|contradiction/],
    ['proof','general',              /اثبات|ثابت\s*کن|\bprove\b|نشان دهید|show that/],
  ];

  for (const [type, sub, pat] of patterns) {
    if (pat.test(q)) return { type, subtype: sub };
  }
  return { type: 'general', subtype: 'general' };
}

// ── پل واژگان: خروجی AI analyze() (aiProcessor.js) از یک واژگان type متفاوت
// استفاده می‌کند (calculus/algebra/statistics/differential_equations/...) —
// بدون این نگاشت، هر سیستمی که بر اساس type محلی کلید می‌خورد (TYPE_TO_KEYWORDS
// در learned_facts، ANALOGICAL/WOLFRAM_PIPELINE در mathAlgorithms.js) وقتی این
// مسیر AI-fallback فعال شود (فقط زمانی که طبقه‌بندی محلی 'general' مانده) بی‌صدا
// miss می‌کند. فقط مواردی نگاشت می‌شوند که با اطمینان معقول قابل تعیین‌اند؛
// در غیر این صورت مقدار اصلی AI بدون تغییر برمی‌گردد (نه بدتر از قبل)
export function normalizeAiType(type, subtype = '') {
  const st = String(subtype || '').toLowerCase();
  switch (type) {
    case 'calculus':
      if (/integr/.test(st)) return 'integral';
      if (/deriv/.test(st)) return 'derivative';
      if (/limit/.test(st)) return 'limit';
      if (/series|taylor|fourier|maclaurin/.test(st)) return 'series';
      return type;
    case 'algebra':
    case 'trigonometry':
      return 'equation';
    case 'statistics':
      return 'probability';
    case 'differential_equations':
      return /pde|partial/.test(st) ? 'pde' : 'ode';
    case 'sequences':
      return 'series';
    case 'combinatorics':
      return 'probability';
    default:
      // geometry/number_theory/linear_algebra از قبل با واژگان محلی یکسان‌اند
      return type;
  }
}

// ══ ۳. STEP PLANNER ═══════════════════════════════════════════
export function planSolutionSteps(type, subtype, difficulty, structure) {
  const plans = {
    derivative: {
      product_rule:   ['شناسایی u و v', 'محاسبه u′ و v′', 'اعمال: (uv)′=u′v+uv′', 'ساده‌سازی', 'تأیید در یک نقطه'],
      chain_rule:     ['شناسایی f (بیرونی) و g (درونی)', 'محاسبه f′ و g′', 'اعمال: f′(g(x))·g′(x)', 'ساده‌سازی', 'تأیید'],
      higher_order:   ['مشتق اول', 'مشتق دوم', 'ادامه تا مرتبه هدف', 'ساده‌سازی'],
      partial:        ['ثابت نگه داشتن سایر متغیرها', 'مشتق‌گیری نسبت به متغیر هدف', 'تأیید'],
      basic:          ['شناسایی نوع تابع', 'اعمال قانون مشتق‌گیری', 'ساده‌سازی', 'تأیید'],
    },
    integral: {
      by_parts:       ['انتخاب u و dv با ترتیب LIATE', 'محاسبه du و v', 'اعمال: ∫u dv = uv − ∫v du', 'محاسبه ∫v du', 'ساده‌سازی', 'تأیید: مشتق‌گیری از جواب'],
      substitution:   ['شناسایی u=g(x)', 'محاسبه du=g′dx', 'جایگزینی', 'انتگرال‌گیری', 'بازگشت به x', 'تأیید'],
      partial_fractions:['فاکتورگیری مخرج', 'نوشتن کسرهای جزئی', 'تعیین A,B,...', 'انتگرال‌گیری جداگانه', 'تأیید'],
      definite:       ['یافتن F(x) ضدمشتق', 'اعمال F(b)−F(a)', 'محاسبه عددی', 'تأیید'],
      trig:           ['شناسایی هویت مناسب', 'جایگزینی هویت', 'ساده‌سازی', 'انتگرال‌گیری', 'تأیید'],
      basic:          ['شناسایی قانون انتگرال', 'اعمال قانون', 'اضافه C', 'تأیید با مشتق‌گیری'],
    },
    limit: {
      lhopital:   ['تأیید شکل 0/0 یا ∞/∞', 'مشتق صورت و مخرج', 'محاسبه حد جدید', 'تکرار در صورت لزوم', 'تأیید عددی'],
      basic:      ['جایگزینی مستقیم', 'بررسی نامعین بودن', 'فاکتورگیری یا L′Hôpital', 'محاسبه', 'تأیید از چپ و راست'],
      infinity:   ['تقسیم بر بزرگ‌ترین توان', 'حذف جملات صفر شونده', 'محاسبه حد', 'تأیید'],
    },
    series: {
      taylor:       ['نوشتن فرمول: f(x)=Σfⁿ(a)/n! (x-a)ⁿ', 'محاسبه مشتقات در a', 'جایگزینی', 'بررسی همگرایی'],
      convergence:  ['شناسایی نوع سری', 'اعمال آزمون مناسب (ratio/root/comparison)', 'نتیجه‌گیری همگرایی'],
    },
    ode: {
      linear_constant:['نوشتن معادله مشخصه r²+pr+q=0', 'یافتن ریشه‌ها', 'نوشتن yₕ', 'یافتن yₚ', 'y=yₕ+yₚ', 'اعمال IC', 'تأیید'],
      separable:      ['جداسازی: f(y)dy=g(x)dx', 'انتگرال‌گیری', 'ساده‌سازی', 'اعمال IC', 'تأیید'],
      laplace:        ['تبدیل لاپلاس کل معادله', 'حل Y(s)', 'لاپلاس معکوس', 'تأیید'],
      general:        ['تعیین نوع ODE', 'روش حل مناسب', 'جواب عمومی', 'اعمال شرایط اولیه', 'تأیید'],
    },
    pde: {
      heat:     ['فرض u(x,t)=X(x)T(t)', 'معادله مشخصه', 'جواب‌های X و T', 'ترکیب با سری فوریه', 'اعمال شرایط مرزی'],
      wave:     ['جداسازی متغیر', 'معادله‌های X و T', 'فرکانس‌های طبیعی', 'ترکیب با روش D Alembert', 'تأیید'],
      general:  ['شناسایی نوع PDE', 'روش جداسازی متغیر', 'حل معادلات ODEهای حاصل', 'ترکیب جواب'],
    },
    equation: {
      quadratic:  ['a,b,c شناسایی', 'Δ=b²−4ac محاسبه', 'فرمول ریشه‌ها', 'تأیید هر دو ریشه'],
      cubic:      ['جستجوی ریشه گویا (rational root test)', 'فاکتورگیری', 'حل درجه ۲ باقی‌مانده', 'تأیید'],
      system:     ['روش مناسب (حذفی/جایگزینی)', 'حل دستگاه', 'تأیید در هر دو معادله'],
      general:    ['جداسازی ناشناخته', 'حل مرحله‌به‌مرحله', 'تأیید'],
    },
    linear_algebra: {
      eigenvalues:       ['det(A−λI)=0', 'حل معادله مشخصه', 'برای هر λ: (A−λI)v=0', 'تأیید Av=λv'],
      determinant:       ['انتخاب روش', 'توسعه کوفاکتور یا حذف گاوس', 'محاسبه', 'تأیید'],
      diagonalization:   ['یافتن eigenvalues', 'یافتن eigenvectors', 'ساخت P و D', 'تأیید A=PDP⁻¹'],
      row_reduction:     ['ماتریس گسترده', 'عملیات سطری', 'فرم RREF', 'استخراج جواب'],
      general:           ['تعریف عملیات', 'اجرای عملیات', 'تأیید'],
    },
    number_theory: {
      modular:      ['کاهش mod n', 'اعمال قضایا (فرما/اویلر)', 'حل', 'تأیید'],
      divisibility: ['استفاده از تعریف گcd', 'الگوریتم اقلیدس', 'تأیید'],
      prime:        ['آزمون اولیه بودن', 'اثبات/رد', 'تأیید'],
    },
    proof: {
      induction:      ['پایه: اثبات برای n=1', 'فرض استقرایی: فرض صحت n=k', 'گام: اثبات n=k+1 با استفاده از فرض', 'نتیجه‌گیری', '□'],
      contradiction:  ['فرض نقیض', 'استنتاج منطقی', 'رسیدن به تناقض', 'نتیجه‌گیری', '□'],
      general:        ['بیان دقیق چه باید اثبات شود', 'انتخاب روش اثبات', 'اثبات', '□'],
    },
    geometry: {
      euclidean: ['رسم دیاگرام', 'نوشتن معلومات', 'اعمال قضیه مربوطه', 'محاسبه', 'تأیید'],
      vector:    ['نوشتن بردارها', 'اعمال عملیات برداری', 'ساده‌سازی', 'تأیید هندسی'],
      analytic:  ['نوشتن معادله', 'جبر', 'تفسیر هندسی', 'تأیید'],
    },
    probability: {
      conditional:   ['P(A∩B) و P(B) محاسبه', 'اعمال P(A|B)=P(A∩B)/P(B)', 'تأیید'],
      distribution:  ['شناسایی توزیع', 'محاسبه پارامترها', 'اعمال فرمول', 'تأیید'],
      expectation:   ['E[X]=Σx·P(X=x)', 'Var(X)=E[X²]−(E[X])²', 'محاسبه', 'تأیید'],
    },
  };

  let plan = plans[type]?.[subtype] || plans[type]?.basic || plans[type]?.general || [
    'تحلیل مسئله و انتخاب روش',
    'اجرای روش گام‌به‌گام با جزئیات کامل',
    'ساده‌سازی نتیجه',
    'تأیید جواب',
  ];

  if (difficulty === 'advanced') plan = [...plan, 'بحث درباره تعمیم و موارد خاص'];
  if (structure.hasCondition) plan = ['بررسی شرایط و دامنه تعریف', ...plan];
  if (structure.hasMultipleParts) plan = ['حل بخش اول', 'حل بخش دوم', 'ترکیب نتایج'];
  if (structure.hasProof) plan = plan.filter(s => !s.includes('محاسبه'));

  return plan;
}

// ══ ۴. DIFFICULTY CALIBRATOR ══════════════════════════════════
export function calibrateDifficulty(type, subtype, structure, domain) {
  const base = { olympiad:'advanced', pure:'advanced', applied:'intermediate', general:'intermediate', school:'beginner', financial:'intermediate' }[domain] || 'intermediate';
  const boosts = {
    'proof:induction':1, 'proof:contradiction':1,
    'ode:laplace':0.5, 'ode:system':0.5,
    'integral:by_parts':0.3, 'integral:multiple':1,
    'pde:general':1, 'pde:heat':0.5,
    'linear_algebra:diagonalization':0.5, 'series:fourier':0.5,
  };
  const levels = ['beginner','intermediate','advanced'];
  const baseIdx = levels.indexOf(base);
  const boost = boosts[`${type}:${subtype}`] || 0;
  const complexity = [structure.hasCondition, structure.hasMultipleParts, structure.hasProof, (structure.variables?.length||0)>2].filter(Boolean).length;
  return levels[Math.min(2, baseIdx + Math.round(boost) + (complexity >= 2 ? 1 : 0))];
}

// ══ ۵. WARNING EXTRACTOR ══════════════════════════════════════
export function extractWarnings(type, subtype, query) {
  const q = query.toLowerCase();
  const w = [];
  const wmap = {
    'derivative:product_rule':   ["Don't just multiply derivatives — use (uv)′=u′v+uv′","After product rule, factor out common terms"],
    'derivative:chain_rule':     ["Never forget to multiply by the derivative of the inner function g′(x)","f′ is evaluated at g(x), NOT at x"],
    'integral:by_parts':         ["LIATE order: Logarithm>Inverse trig>Algebraic>Trig>Exponential","∫v du must be simpler than the original","May need IBP twice for exponential×trig"],
    'integral:substitution':     ["Substitute BOTH the expression AND dx","For definite integrals: change bounds or back-substitute"],
    'integral:partial_fractions':["Factor denominator COMPLETELY first","Repeated roots: A/(x-a) + B/(x-a)²","Irreducible quadratic: (Ax+B)/(x²+px+q)"],
    'limit:lhopital':            ["FIRST verify form IS 0/0 or ∞/∞","Differentiate numerator and denominator SEPARATELY","May need L′Hôpital multiple times"],
    'equation:quadratic':        ["Check Δ=b²-4ac first — negative Δ means complex roots","ALWAYS verify both roots in original equation"],
    'ode:linear_constant':       ["If forcing term matches homogeneous solution, multiply particular guess by x","Apply initial conditions AFTER finding complete general solution"],
    'linear_algebra:eigenvalues':["det(A−λI)=0, not det(A)−λ=0","Verify: Av=λv for each eigenpair","Repeated eigenvalues may have fewer linearly independent eigenvectors"],
    'proof:induction':           ["Must use inductive hypothesis explicitly","Both base case AND inductive step required","Strong induction: assume for all k≤n, not just k=n"],
  };
  const key = `${type}:${subtype}`;
  if (wmap[key]) w.push(...wmap[key]);
  if (q.includes('log') || q.includes('ln'))    w.push('Domain: log/ln only defined for x > 0');
  if (q.includes('sqrt') || q.includes('√'))    w.push('Domain: √ only defined for x ≥ 0 in ℝ');
  if (/\d+\/[a-zA-Z(]/.test(query))           w.push('Check for division by zero in the domain');
  return w;
}

// ══ ۶. CONTEXT BUILDER ════════════════════════════════════════
export function buildRichContext(analysis) {
  const { type, subtype, difficulty, domain, domainFa, structure, steps, topic, patterns, lean4Facts, warnings, verificationStrategy } = analysis;
  const lines = [
    '## 🔬 DEEP ANALYSIS (generated before seeing this)',
    `Type: ${type} → ${subtype} | Domain: ${domain} (${domainFa}) | Difficulty: ${difficulty}`,
    topic ? `Topic: ${topic.nameFa} (${topic.nameEn})` : '',
    '',
  ];

  if (steps?.length) {
    lines.push(`## 📋 SOLUTION ROADMAP (${steps.length} steps — follow this order):`);
    steps.forEach((s, i) => lines.push(`  ${i+1}. ${s}`));
    lines.push('');
  }

  if (warnings?.length) {
    lines.push('## ⚠️ CRITICAL WARNINGS (common mistakes on THIS exact type):');
    warnings.forEach(w => lines.push(`  ⚠ ${w}`));
    lines.push('');
  }

  if (patterns?.length) {
    lines.push('## 📐 APPLICABLE MATHEMATICAL PATTERNS:');
    patterns.forEach(p => lines.push(`  • ${p}`));
    lines.push('');
  }

  if (lean4Facts?.length) {
    lines.push('## ✓ FORMALLY VERIFIED THEOREMS (Lean4/Mathlib):');
    lean4Facts.forEach(f => lines.push(`  ✓ ${f}`));
    lines.push('');
  }

  if (verificationStrategy) {
    lines.push(`## 🎯 VERIFICATION METHOD: ${verificationStrategy}`);
  }

  return lines.filter(Boolean).join('\n');
}

// ══ ۷. FULL ANALYZER ══════════════════════════════════════════
export class QuestionAnalyzer {
  constructor() {
    this.symbolic = new SymbolicEngine();
    this.stats = { analyzed:0, symbolic:0, aiRequired:0 };
  }

  async analyze(rawQuery) {
    this.stats.analyzed++;
    const { cleaned, structure } = preprocessQuery(rawQuery);
    const domain     = detectDomain(cleaned);
    const { type, subtype } = classifyQuestion(cleaned, structure);
    const topic      = recognizeTopic(cleaned);
    const difficulty = calibrateDifficulty(type, subtype, structure, domain);
    const steps      = planSolutionSteps(type, subtype, difficulty, structure);
    const warnings   = extractWarnings(type, subtype, cleaned);

    let symbolicResult = null, canSolveSymbolically = false;
    try {
      symbolicResult = await this.symbolic.autoSolve(cleaned);
      canSolveSymbolically = !!(symbolicResult?.ok && !symbolicResult?.requiresAI);
      this.stats[canSolveSymbolically ? 'symbolic' : 'aiRequired']++;
    } catch { this.stats.aiRequired++; }

    let patterns = [], lean4Facts = [];
    try {
      const { SmartContextEngine } = await import('../aiProcessor.js');
      patterns   = SmartContextEngine.extractPatterns(cleaned, { type, subtype });
      lean4Facts = SmartContextEngine.lean4Facts(domain);
    } catch {}

    const verificationStrategy = getVerificationStrategy(type, subtype);

    const result = {
      rawQuery, cleaned, structure, domain,
      domainFa: MATH_DOMAINS[domain]?.nameFa || 'عمومی',
      type, subtype, difficulty, topic, steps, warnings,
      patterns, lean4Facts, verificationStrategy,
      canSolveSymbolically,
      symbolicResult: canSolveSymbolically ? symbolicResult : null,
    };
    result.richContext = buildRichContext(result);
    return result;
  }

  getStats() { return { ...this.stats }; }
}

function getVerificationStrategy(type, subtype) {
  const s = {
    'derivative':          'Substitute known values (e.g. x=1) and verify numerically',
    'integral:definite':   'Compare with numerical integration (Riemann sum)',
    'integral:indefinite': 'Differentiate result — must recover original integrand',
    'equation':            'Substitute each root back into original equation',
    'ode':                 'Substitute solution into ODE + verify initial conditions',
    'linear_algebra':      'Verify Av=λv or AA⁻¹=I',
    'proof':               'Check each logical inference, look for gaps',
    'limit':               'Compute f(x) for x close to limit point numerically',
  };
  return s[`${type}:${subtype}`] || s[type] || 'Substitute answer back into original problem';
}

export default QuestionAnalyzer;
