// src/analysis/mathAlgorithms.js
// ════════════════════════════════════════════════════════════════════
// الگوریتم‌های حل مسائل ریاضی — برگرفته از:
//   • Wolfram Alpha (symbolic CAS pipeline)
//   • Symbolab (step-by-step pedagogical decomposition)
//   • Photomath (OCR + classifier + solver)
//   • Mathway (subject-routing + template matching)
//   • Khan Academy (worked examples + mastery learning)
//   • Polya's 4-step method (understand → plan → execute → reflect)
//   • Least-to-Most Prompting (decompose then solve sequentially)
//   • Analogical Reasoning (find similar, transfer solution pattern)
// ════════════════════════════════════════════════════════════════════

// ════════════════════════════════════════════════════════════════════
// ۱. POLYA'S METHOD — چارچوب اصلی حل مسئله
//    (George Pólya, "How to Solve It", 1945)
//    همه سایت‌های بزرگ از این ۴ مرحله پیروی می‌کنند
// ════════════════════════════════════════════════════════════════════
export const POLYA = {
  steps: ['understand', 'plan', 'execute', 'reflect'],

  understand(query, analysis) {
    // مرحله ۱: درک مسئله
    return {
      what_is_known:    extractKnowns(query, analysis),
      what_is_unknown:  extractUnknowns(query, analysis),
      what_is_asked:    extractGoal(query, analysis),
      constraints:      analysis.structure?.hasCondition ? extractConstraints(query) : [],
      can_draw_diagram: ['geometry','vector','analytic'].includes(analysis.type),
      similar_seen:     null,  // filled by analogical module
    };
  },

  plan(analysis, understanding) {
    // مرحله ۲: طراحی برنامه
    const strategy = selectStrategy(analysis);
    return {
      strategy,
      sub_problems: decomposeProblem(analysis),
      order:        strategy.sequential ? 'sequential' : 'parallel',
      checkpoints:  strategy.steps.filter((_,i) => i % 2 === 0),
    };
  },

  execute(plan, analysis) {
    // مرحله ۳: اجرا (توسط symbolic engine یا AI)
    return {
      steps: plan.sub_problems.map((sp, i) => ({
        n: i + 1,
        problem: sp,
        method: sp.method || plan.strategy.name,
        verifiable: true,
      })),
    };
  },

  reflect(solution, analysis) {
    // مرحله ۴: بازنگری
    return {
      verify_method: getVerificationMethod(analysis),
      generalize:    canGeneralize(analysis),
      common_errors: getCommonErrors(analysis.type, analysis.subtype),
      similar_problems: getSimilarProblemTypes(analysis.type, analysis.subtype),
    };
  },
};

// ════════════════════════════════════════════════════════════════════
// ۲. LEAST-TO-MOST DECOMPOSITION
//    (Zhou et al. 2022 — Stanford + Google Brain)
//    Symbolab از این الگوریتم برای تجزیه مسائل پیچیده استفاده می‌کند
//    ابتدا ساده‌ترین زیرمسئله، سپس پیچیده‌تر
// ════════════════════════════════════════════════════════════════════
export function leastToMostDecompose(query, analysis) {
  const type    = analysis.type    || 'general';
  const subtype = analysis.subtype || 'general';

  const decompositions = {
    // Calculus
    'integral:by_parts': [
      { level: 1, task: 'شناسایی u و dv با قانون LIATE', requires: [] },
      { level: 2, task: 'محاسبه du (مشتق u) و v (انتگرال dv)', requires: [1] },
      { level: 3, task: 'اعمال فرمول ∫u dv = uv − ∫v du', requires: [1,2] },
      { level: 4, task: 'محاسبه ∫v du (انتگرال جدید)', requires: [3] },
      { level: 5, task: 'ترکیب و ساده‌سازی جواب نهایی', requires: [3,4] },
      { level: 6, task: 'تأیید: مشتق جواب = تابع اصلی', requires: [5] },
    ],
    'integral:partial_fractions': [
      { level: 1, task: 'فاکتورگیری کامل مخرج', requires: [] },
      { level: 2, task: 'تعیین فرم کسرهای جزئی (ساده/مکرر/مختلط)', requires: [1] },
      { level: 3, task: 'نوشتن معادلات برای ضرایب A,B,C,...', requires: [2] },
      { level: 4, task: 'حل دستگاه معادلات ضرایب', requires: [3] },
      { level: 5, task: 'انتگرال‌گیری جداگانه از هر کسر', requires: [4] },
      { level: 6, task: 'ترکیب جواب‌ها', requires: [5] },
    ],
    'ode:linear_constant': [
      { level: 1, task: 'تشخیص مرتبه و نوع ODE', requires: [] },
      { level: 2, task: 'نوشتن معادله مشخصه r^n + ... = 0', requires: [1] },
      { level: 3, task: 'یافتن ریشه‌های معادله مشخصه', requires: [2] },
      { level: 4, task: 'ساختن جواب همگن y_h بر اساس ریشه‌ها', requires: [3] },
      { level: 5, task: 'یافتن جواب خاص y_p (تنظیم ضرایب)', requires: [1] },
      { level: 6, task: 'جواب کلی: y = y_h + y_p', requires: [4,5] },
      { level: 7, task: 'اعمال شرایط اولیه برای تعیین ثابت‌ها', requires: [6] },
    ],
    'linear_algebra:eigenvalues': [
      { level: 1, task: 'نوشتن ماتریس A − λI', requires: [] },
      { level: 2, task: 'محاسبه det(A − λI) = 0', requires: [1] },
      { level: 3, task: 'حل معادله مشخصه (چندجمله‌ای در λ)', requires: [2] },
      { level: 4, task: 'یافتن مقادیر ویژه λ₁, λ₂,...', requires: [3] },
      { level: 5, task: 'برای هر λᵢ: حل (A − λᵢI)v = 0', requires: [4] },
      { level: 6, task: 'یافتن بردارهای ویژه v₁, v₂,...', requires: [5] },
      { level: 7, task: 'تأیید: بررسی Avᵢ = λᵢvᵢ', requires: [4,6] },
    ],
    'proof:induction': [
      { level: 1, task: 'فرمول‌بندی دقیق گزاره P(n)', requires: [] },
      { level: 2, task: 'پایه استقرا: اثبات P(1) یا P(0)', requires: [1] },
      { level: 3, task: 'فرض استقرایی: فرض P(k) صحیح است', requires: [1] },
      { level: 4, task: 'گام استقرایی: اثبات P(k+1) با استفاده از P(k)', requires: [3] },
      { level: 5, task: 'نتیجه‌گیری: P(n) برای همه n ∈ ℕ صحیح است', requires: [2,4] },
    ],
    'equation:quadratic': [
      { level: 1, task: 'تشخیص ضرایب a, b, c', requires: [] },
      { level: 2, task: 'محاسبه دیسکریمینان Δ = b² − 4ac', requires: [1] },
      { level: 3, task: 'تشخیص تعداد ریشه‌ها از علامت Δ', requires: [2] },
      { level: 4, task: 'محاسبه ریشه‌ها با فرمول', requires: [1,2] },
      { level: 5, task: 'تأیید: جایگذاری هر ریشه در معادله', requires: [4] },
    ],
  };

  const key = `${type}:${subtype}`;
  if (decompositions[key]) return decompositions[key];

  // Generic decomposition
  return [
    { level: 1, task: 'تحلیل و درک مسئله', requires: [] },
    { level: 2, task: 'انتخاب روش حل مناسب', requires: [1] },
    { level: 3, task: 'اجرای گام‌به‌گام روش', requires: [2] },
    { level: 4, task: 'ساده‌سازی و تأیید جواب', requires: [3] },
  ];
}

// ════════════════════════════════════════════════════════════════════
// ۳. ANALOGICAL REASONING
//    (از Symbolab و Khan Academy — find similar, transfer pattern)
//    وقتی مسئله‌ای دیدیم که شبیه مسئله قبلی است،
//    الگوی حل را منتقل می‌کنیم
// ════════════════════════════════════════════════════════════════════
export const ANALOGICAL = {
  // نمونه مسائل کار شده — Worked Examples (Khan Academy approach)
  workedExamples: {
    'integral:by_parts': {
      example: '∫ x·eˣ dx',
      solution_pattern: 'u=x → du=dx; dv=eˣdx → v=eˣ; ∫x·eˣdx = x·eˣ − ∫eˣdx = x·eˣ − eˣ + C',
      key_insight: 'Algebraic × Exponential → u=Algebraic per LIATE',
      transfer_to: ['∫x·sin(x)dx', '∫x²·eˣdx', '∫ln(x)dx'],
    },
    'limit:lhopital': {
      example: 'lim(x→0) sin(x)/x',
      solution_pattern: 'Check 0/0 form ✓; d/dx[sin(x)]/d/dx[x] = cos(x)/1; lim→cos(0)/1 = 1',
      key_insight: 'Verify indeterminate form first, then differentiate num/denom separately',
      transfer_to: ['lim(x→0)(1-cos(x))/x²', 'lim(x→∞)x·e^(-x)', 'lim(x→0)tan(x)/x'],
    },
    'derivative:chain_rule': {
      example: 'd/dx[sin(x²)]',
      solution_pattern: 'f=sin, g=x²; f\'(g)·g\' = cos(x²)·2x',
      key_insight: 'Outer function derivative × inner function derivative',
      transfer_to: ['d/dx[e^(3x²)]', 'd/dx[(x²+1)⁵]', 'd/dx[ln(sin(x))]'],
    },
    'equation:quadratic': {
      example: 'x² − 5x + 6 = 0',
      solution_pattern: 'a=1,b=-5,c=6; Δ=25-24=1>0; x=(5±1)/2; x₁=3, x₂=2',
      key_insight: 'Factor if integer roots likely, formula otherwise',
      transfer_to: ['2x²+3x-2=0', 'x²+2x+5=0 (complex)', 'x²-4=0'],
    },
    'proof:induction': {
      example: 'Prove Σᵢ₌₁ⁿ i = n(n+1)/2',
      solution_pattern: 'Base: n=1: 1=1·2/2=1 ✓; Inductive: assume k(k+1)/2; prove (k+1)(k+2)/2',
      key_insight: 'Add the (k+1)-th term to both sides and simplify algebraically',
      transfer_to: ['Σi²=n(n+1)(2n+1)/6', 'Σ2ⁱ=2ⁿ⁺¹-1', 'n! > 2ⁿ for n≥4'],
    },
  },

  // پیدا کردن مثال مشابه (Symbolab-style)
  findAnalogy(type, subtype) {
    const key = `${type}:${subtype}`;
    return this.workedExamples[key] || null;
  },

  // ساخت prompt با مثال کار شده
  buildAnalogicalPrompt(query, analysis) {
    const analogy = this.findAnalogy(analysis.type, analysis.subtype);
    if (!analogy) return null;
    return `WORKED EXAMPLE (analogical reference):
Problem: ${analogy.example}
Solution: ${analogy.solution_pattern}
Key insight: ${analogy.key_insight}

Now apply the SAME PATTERN to: ${query}`;
  },
};

// ════════════════════════════════════════════════════════════════════
// ۴. WOLFRAM-STYLE PIPELINE
//    مسیر پردازش Wolfram Alpha: Parse → Classify → Route → Solve → Verify
// ════════════════════════════════════════════════════════════════════
export const WOLFRAM_PIPELINE = {
  stages: ['parse', 'classify', 'route', 'symbolic_attempt', 'numerical_fallback', 'verify', 'format'],

  route(analysis) {
    // تعیین سلسله مراتب solver (مثل Wolfram)
    const { type, subtype, domain } = analysis;

    // Priority 1: Pure symbolic (exact)
    const symbolicTypes = new Set([
      'derivative:basic', 'derivative:product_rule', 'derivative:chain_rule',
      'equation:quadratic', 'equation:cubic', 'equation:system',
      'linear_algebra:determinant', 'linear_algebra:eigenvalues',
      'integral:definite', 'limit:basic', 'limit:lhopital',
      'series:taylor',
    ]);
    if (symbolicTypes.has(`${type}:${subtype}`) || symbolicTypes.has(type)) {
      return { solver: 'symbolic', confidence: 0.98, fallback: 'ai' };
    }

    // Priority 2: Hybrid (symbolic + AI explanation)
    const hybridTypes = new Set([
      'integral:by_parts', 'integral:substitution', 'integral:partial_fractions',
      'ode:separable', 'ode:linear_constant',
      'proof:induction', 'proof:contradiction',
    ]);
    if (hybridTypes.has(`${type}:${subtype}`) || hybridTypes.has(type)) {
      return { solver: 'hybrid', confidence: 0.88, fallback: 'ai' };
    }

    // Priority 3: AI (with symbolic verification)
    return { solver: 'ai', confidence: 0.75, fallback: 'numerical' };
  },

  verify(solution, analysis) {
    const methods = [];
    const type = analysis.type;

    if (type === 'derivative')    methods.push({ method: 'numerical_derivative', sample_points: [0, 1, Math.PI/4] });
    if (type === 'integral')      methods.push({ method: 'differentiate_result', check: 'equals_integrand' });
    if (type === 'equation')      methods.push({ method: 'substitute_back', check: 'LHS_equals_RHS' });
    if (type === 'linear_algebra' && analysis.subtype === 'eigenvalues')
                                  methods.push({ method: 'Av_equals_lambda_v', tolerance: 1e-8 });
    if (type === 'ode')           methods.push({ method: 'substitute_into_ode', check: 'satisfies_equation' });
    if (type === 'proof')         methods.push({ method: 'logical_review', check: 'all_steps_justified' });

    return methods;
  },
};

// ════════════════════════════════════════════════════════════════════
// ۵. SYMBOLAB-STYLE PEDAGOGICAL STEPS
//    هر گام باید: نام گام + عملیات + توضیح چرا
// ════════════════════════════════════════════════════════════════════
export function buildPedagogicalSteps(type, subtype, difficulty) {
  const STEP_TEMPLATES = {
    'derivative:product_rule': [
      { name: 'شناسایی توابع', action: 'u = [تابع اول], v = [تابع دوم]', why: 'قانون مشتق ضرب نیاز به جداسازی دارد' },
      { name: 'مشتق‌گیری', action: "u' = [...], v' = [...]", why: 'برای هر تابع جداگانه مشتق می‌گیریم' },
      { name: 'اعمال قانون', action: "(uv)' = u'v + uv'", why: 'قانون مشتق ضرب لایبنیز' },
      { name: 'ساده‌سازی', action: 'جمع جملات مشابه و فاکتورگیری', why: 'جواب باید ساده‌ترین شکل باشد' },
      { name: 'تأیید', action: 'مقایسه عددی در x = 1', why: 'اطمینان از صحت محاسبات' },
    ],
    'integral:by_parts': [
      { name: 'انتخاب u و dv (LIATE)', action: 'قانون LIATE برای انتخاب u', why: 'انتخاب درست ∫v du را ساده می‌کند' },
      { name: 'محاسبه du و v', action: "du = u'dx, v = ∫dv", why: 'برای اعمال فرمول نیاز داریم' },
      { name: 'اعمال فرمول', action: '∫u dv = uv − ∫v du', why: 'فرمول انتگرال‌گیری جزء‌به‌جزء' },
      { name: 'محاسبه انتگرال جدید', action: 'محاسبه ∫v du', why: 'باید ساده‌تر از انتگرال اصلی باشد' },
      { name: 'ترکیب', action: 'uv − [نتیجه ∫v du] + C', why: 'جواب کامل انتگرال نامعین' },
      { name: 'تأیید', action: 'مشتق‌گیری از جواب', why: 'باید دقیقاً تابع اصلی را بدهد' },
    ],
    'limit:lhopital': [
      { name: 'بررسی شکل', action: 'جایگذاری مستقیم', why: 'ابتدا ببینیم آیا نامعین است' },
      { name: 'تأیید 0/0 یا ∞/∞', action: 'بررسی صورت و مخرج', why: "L'Hôpital فقط برای این دو شکل است" },
      { name: 'مشتق‌گیری', action: 'مشتق صورت و مشتق مخرج — جداگانه', why: 'نه با قانون کسر، بلکه مستقل' },
      { name: 'محاسبه حد جدید', action: 'lim f\'(x)/g\'(x)', why: 'حد جدید باید وجود داشته باشد' },
      { name: 'تأیید عددی', action: 'محاسبه f(x)/g(x) برای x نزدیک به حد', why: 'اطمینان از صحت جواب' },
    ],
    'equation:quadratic': [
      { name: 'شناسایی ضرایب', action: 'ax² + bx + c = 0 → a,b,c', why: 'برای فرمول ریشه نیاز داریم' },
      { name: 'دیسکریمینان', action: 'Δ = b² − 4ac', why: 'تعداد و نوع ریشه‌ها را نشان می‌دهد' },
      { name: 'تفسیر Δ', action: 'Δ>0: دو ریشه حقیقی | Δ=0: یک ریشه | Δ<0: مختلط', why: 'باید بدانیم چند جواب داریم' },
      { name: 'محاسبه ریشه‌ها', action: 'x = (−b ± √Δ) / (2a)', why: 'فرمول کلی ریشه‌های معادله درجه ۲' },
      { name: 'تأیید', action: 'جایگذاری هر ریشه در معادله', requires: 'هر دو باید صدق کنند' },
    ],
  };

  const key = `${type}:${subtype}`;
  if (STEP_TEMPLATES[key]) return STEP_TEMPLATES[key];

  // Generic pedagogical steps
  return [
    { name: 'درک مسئله', action: 'خواندن دقیق و شناسایی مجهول', why: 'قدم اول پولیا' },
    { name: 'انتخاب روش', action: `روش ${subtype || type}`, why: 'مناسب‌ترین رویکرد برای این نوع مسئله' },
    { name: 'اجرا', action: 'اعمال گام‌به‌گام روش انتخابی', why: 'منطقی و مرحله‌ای پیش می‌رویم' },
    { name: 'تأیید', action: 'جایگذاری جواب در مسئله', why: 'اطمینان از صحت' },
  ];
}

// ════════════════════════════════════════════════════════════════════
// ۶. MATHWAY-STYLE SUBJECT ROUTER
//    Mathway هر سوال را به solver تخصصی آن هدایت می‌کند
// ════════════════════════════════════════════════════════════════════
export const MATHWAY_ROUTER = {
  routes: {
    calculus:        { solver: 'calculus_engine',   topics: ['derivative','integral','limit','series','multivariable'] },
    algebra:         { solver: 'algebra_engine',    topics: ['equation','polynomial','inequality','system','factoring'] },
    linear_algebra:  { solver: 'linalg_engine',     topics: ['matrix','vector','eigenvalue','determinant','transformation'] },
    number_theory:   { solver: 'number_theory',     topics: ['prime','modular','gcd','lcm','divisibility'] },
    differential_eq: { solver: 'ode_engine',        topics: ['ode','pde','laplace','fourier'] },
    statistics:      { solver: 'stats_engine',      topics: ['probability','distribution','hypothesis','regression'] },
    geometry:        { solver: 'geometry_engine',   topics: ['euclidean','analytic','trigonometry','vectors'] },
    olympiad:        { solver: 'olympiad_engine',   topics: ['inequality','combinatorics','number_theory','proof'] },
  },

  dispatch(analysis) {
    const type    = analysis.type    || 'general';
    const domain  = analysis.domain  || 'general';
    const subtype = analysis.subtype || 'general';

    // Match to route
    for (const [subject, config] of Object.entries(this.routes)) {
      if (config.topics.some(t => type.includes(t) || subtype.includes(t))) {
        return { subject, solver: config.solver, specialized: true };
      }
    }
    return { subject: 'general', solver: 'general_engine', specialized: false };
  },
};

// ════════════════════════════════════════════════════════════════════
// ۷. KHAN ACADEMY — MASTERY LEARNING
//    مفاهیم پیش‌نیاز را بررسی می‌کند
// ════════════════════════════════════════════════════════════════════
export const MASTERY = {
  prerequisites: {
    'integral:by_parts':        ['derivative:basic','derivative:product_rule','integral:basic'],
    'integral:partial_fractions':['equation:system','integral:basic','polynomial:factoring'],
    'ode:linear_constant':      ['derivative:basic','algebra:equation','integral:basic'],
    'linear_algebra:eigenvalues':['linear_algebra:determinant','equation:polynomial','linear_algebra:matrix'],
    'series:taylor':            ['derivative:higher_order','series:power','limit:basic'],
    'proof:induction':          ['algebra:inequality','algebra:sequences','logic:basic'],
  },

  getPrerequisites(type, subtype) {
    const key = `${type}:${subtype}`;
    return this.prerequisites[key] || [];
  },

  buildMasteryHint(type, subtype, difficulty) {
    const prereqs = this.getPrerequisites(type, subtype);
    if (!prereqs.length) return null;
    return `پیش‌نیاز این مبحث: ${prereqs.map(p => p.split(':')[1] || p).join(' ← ')}`;
  },
};

// ════════════════════════════════════════════════════════════════════
// ۸. STRATEGY SELECTOR
//    انتخاب بهترین استراتژی بر اساس نوع مسئله
// ════════════════════════════════════════════════════════════════════
export function selectStrategy(analysis) {
  const { type, subtype, difficulty, domain } = analysis;

  const STRATEGIES = {
    // Direct computation
    'derivative':             { name: 'قانون مشتق‌گیری مستقیم', sequential: true,  steps: ['identify_function_type','apply_rule','simplify','verify'] },
    'integral:definite':      { name: 'قضیه اساسی حساب دیفرانسیل', sequential: true, steps: ['find_antiderivative','evaluate_bounds','compute'] },
    'integral:by_parts':      { name: 'انتگرال‌گیری جزء‌به‌جزء LIATE', sequential: true, steps: ['liate_select','compute_du_v','apply_formula','solve_remaining'] },
    'integral:substitution':  { name: 'جایگذاری u', sequential: true, steps: ['identify_inner','substitute','integrate','back_substitute'] },
    'limit:lhopital':         { name: "قانون L'Hôpital", sequential: true, steps: ['verify_form','differentiate_num_den','evaluate','verify'] },
    'equation:quadratic':     { name: 'فرمول مستقیم یا فاکتورگیری', sequential: true, steps: ['identify_coeffs','discriminant','formula_or_factor','verify'] },
    'linear_algebra:eigenvalues': { name: 'معادله مشخصه', sequential: true, steps: ['char_equation','solve_polynomial','find_eigenvectors','verify'] },
    'proof:induction':        { name: 'استقرای ریاضی', sequential: true, steps: ['base_case','inductive_hypothesis','inductive_step','conclude'] },
    'proof:contradiction':    { name: 'برهان خلف', sequential: true, steps: ['assume_negation','derive_consequences','reach_contradiction','conclude'] },
    'ode:separable':          { name: 'جداسازی متغیرها', sequential: true, steps: ['separate','integrate_both','apply_ic','verify'] },
    'ode:linear_constant':    { name: 'معادله مشخصه + جواب خاص', sequential: true, steps: ['char_eq','homogeneous','particular','general','apply_ic'] },
    'olympiad':               { name: 'جستجوی ناورداها و مبدأ تطرف', sequential: false, steps: ['explore_examples','find_pattern','find_invariant','prove'] },
  };

  const key = `${type}:${subtype}`;
  if (STRATEGIES[key]) return STRATEGIES[key];
  if (STRATEGIES[type]) return STRATEGIES[type];

  return {
    name: 'روش استاندارد',
    sequential: true,
    steps: ['understand','plan','execute','verify'],
  };
}

// ════════════════════════════════════════════════════════════════════
// ۹. MAIN EXPORT — buildAlgorithmContext
//    این تابع همه الگوریتم‌ها را ترکیب می‌کند و
//    به AI می‌گوید دقیقاً چه کار کند
// ════════════════════════════════════════════════════════════════════
export function buildAlgorithmContext(query, analysis) {
  const { type, subtype, difficulty, domain } = analysis;

  // Collect all algorithm guidance
  const decomposition   = leastToMostDecompose(query, analysis);
  const strategy        = selectStrategy(analysis);
  const pedagogical     = buildPedagogicalSteps(type, subtype, difficulty);
  const analogy         = ANALOGICAL.findAnalogy(type, subtype);
  const routing         = WOLFRAM_PIPELINE.route(analysis);
  const verification    = WOLFRAM_PIPELINE.verify(null, analysis);
  const prerequisite    = MASTERY.buildMasteryHint(type, subtype, difficulty);
  const polya_plan      = POLYA.plan(analysis, {});

  // Build rich context string for AI
  const lines = [];
  lines.push('## 🔬 ALGORITHM CONTEXT (from research on Wolfram/Symbolab/Mathway/Khan Academy)\n');

  // Strategy
  lines.push(`### استراتژی: ${strategy.name}`);
  lines.push(`Solver: ${routing.solver} (confidence: ${Math.round(routing.confidence*100)}%)\n`);

  // Least-to-Most Decomposition
  lines.push(`### تجزیه مسئله (Least-to-Most — ${decomposition.length} زیرمسئله):`);
  decomposition.forEach(d => {
    const deps = d.requires.length ? ` [نیاز به: ${d.requires.join(',')}]` : '';
    lines.push(`  L${d.level}: ${d.task}${deps}`);
  });
  lines.push('');

  // Pedagogical steps (Symbolab-style)
  lines.push('### گام‌های آموزشی (Symbolab-style — هر گام با توضیح):');
  pedagogical.forEach((s, i) => {
    lines.push(`  گام ${i+1} — ${s.name}: ${s.action}`);
    lines.push(`    چرا: ${s.why}`);
  });
  lines.push('');

  // Analogical example (Khan Academy worked examples)
  if (analogy) {
    lines.push('### مثال مشابه کار شده (Analogical Reasoning):');
    lines.push(`  مثال: ${analogy.example}`);
    lines.push(`  الگوی حل: ${analogy.solution_pattern}`);
    lines.push(`  بینش کلیدی: ${analogy.key_insight}`);
    lines.push('');
  }

  // Verification
  if (verification.length) {
    lines.push('### روش‌های تأیید (Wolfram-style):');
    verification.forEach(v => lines.push(`  ✓ ${v.method}: ${v.check || v.tolerance || ''}`));
    lines.push('');
  }

  // Prerequisite
  if (prerequisite) {
    lines.push(`### پیش‌نیاز (Khan Academy Mastery): ${prerequisite}\n`);
  }

  return lines.join('\n');
}

// ════════════════════════════════════════════════════════════════════
// HELPER FUNCTIONS
// ════════════════════════════════════════════════════════════════════
function extractKnowns(query, analysis) {
  const nums = query.match(/[-+]?\d*\.?\d+/g) || [];
  const vars  = [...new Set(query.match(/\b[a-zA-Z]\b/g) || [])];
  return { numbers: nums.slice(0,5), variables: vars.filter(v => !'eiπ'.includes(v)) };
}

function extractUnknowns(query, analysis) {
  if (analysis.type === 'derivative') return ['f\'(x)'];
  if (analysis.type === 'integral') return ['F(x) + C'];
  if (analysis.type === 'equation') return ['x'];
  if (analysis.type === 'limit') return ['L = lim'];
  return ['نامعلوم'];
}

function extractGoal(query, analysis) {
  const goalMap = {
    derivative: 'یافتن مشتق تابع',
    integral: 'یافتن انتگرال',
    limit: 'محاسبه حد',
    equation: 'حل معادله',
    proof: 'اثبات گزاره',
    linear_algebra: 'محاسبه',
    ode: 'حل معادله دیفرانسیل',
  };
  return goalMap[analysis.type] || 'حل مسئله';
}

function extractConstraints(query) {
  const constraints = [];
  if (query.match(/x\s*[>≥]\s*0|positive|مثبت/)) constraints.push('x > 0');
  if (query.match(/x\s*[<≤]\s*0|negative|منفی/)) constraints.push('x < 0');
  if (query.match(/integer|صحیح|n\s*∈\s*ℕ/)) constraints.push('n ∈ ℕ');
  return constraints;
}

function decomposeProblem(analysis) {
  return leastToMostDecompose('', analysis).map(d => ({
    id: d.level,
    description: d.task,
    depends_on: d.requires,
    method: analysis.subtype || analysis.type,
  }));
}

function getVerificationMethod(analysis) {
  const verMap = {
    derivative: 'numerical differentiation check',
    integral: 'differentiate result, compare to integrand',
    equation: 'substitute each root back',
    ode: 'substitute into original ODE',
    linear_algebra: 'matrix multiplication check',
    proof: 'check each logical step',
    limit: 'numerical approach from both sides',
  };
  return verMap[analysis.type] || 'substitute into original problem';
}

function canGeneralize(analysis) {
  return ['proof', 'ode', 'series', 'olympiad'].includes(analysis.type);
}

function getCommonErrors(type, subtype) {
  const errors = {
    'derivative:chain_rule': ['فراموش کردن ضرب در مشتق تابع درونی'],
    'integral:by_parts':     ['انتخاب اشتباه u (LIATE را نادیده گرفتن)', 'فراموش کردن +C'],
    'limit:lhopital':        ['اعمال بدون بررسی نامعین بودن', 'استفاده از قانون کسر به جای مشتق جداگانه'],
    'equation:quadratic':    ['اشتباه در علامت b', 'فراموش کردن بررسی Δ'],
    'proof:induction':       ['عدم استفاده از فرض استقرایی در گام k+1'],
    'linear_algebra:eigenvalues': ['det(A−λI) اشتباه — نه det(A)−λ'],
  };
  return errors[`${type}:${subtype}`] || [];
}

function getSimilarProblemTypes(type, subtype) {
  const similar = {
    'integral:by_parts':      ['∫x·sin(x)dx', '∫x²·eˣdx', '∫ln(x)dx'],
    'derivative:chain_rule':  ['d/dx[sin(x²)]', 'd/dx[e^(x³)]', 'd/dx[(x²+1)^5]'],
    'equation:quadratic':     ['x²-4=0', '2x²+5x+2=0', 'x²+1=0 (مختلط)'],
    'proof:induction':        ['Σi=n(n+1)/2', 'Σi²=n(n+1)(2n+1)/6', '2ⁿ>n² for n≥5'],
  };
  return similar[`${type}:${subtype}`] || [];
}
