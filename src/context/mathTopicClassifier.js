// src/context/mathTopicClassifier.js
// ════════════════════════════════════════════════════════════════
// شناسایی دقیق موضوع ریاضی از متن سوال
// نگاشت به: arXiv category، Wikipedia topic، keywords جستجو
// ════════════════════════════════════════════════════════════════

// ── نقشه کامل موضوعات ریاضی ─────────────────────────────────
export const MATH_TOPICS = {

  // ════════ آنالیز ════════
  'real_analysis': {
    nameFa: 'آنالیز حقیقی',
    arxivCat: 'math.CA',
    arxivKeywords: ['real analysis', 'measure theory', 'lebesgue', 'epsilon delta', 'uniform convergence'],
    wikiTopics: ['Real_analysis', 'Measure_theory', 'Lebesgue_integration'],
    textbookSearch: 'Rudin "Principles of Mathematical Analysis" OR Royden "Real Analysis"',
    patterns: [/آنالیز حقیقی|real analysis|اندازه|measure|لبگ|lebesgue|ε-δ|epsilon.*delta|uniform.*converge|یکنواخت.*همگرا/i],
  },

  'complex_analysis': {
    nameFa: 'آنالیز مختلط',
    arxivCat: 'math.CV',
    arxivKeywords: ['complex analysis', 'holomorphic', 'meromorphic', 'residue theorem', 'conformal'],
    wikiTopics: ['Complex_analysis', 'Holomorphic_function', 'Residue_theorem'],
    textbookSearch: 'Ahlfors "Complex Analysis" OR Conway "Functions of One Complex Variable"',
    patterns: [/آنالیز مختلط|complex analysis|هولومورف|holomorphic|مرومورف|meromorphic|باقیمانده|residue|زتا.*ریمان|riemann.*zeta/i],
  },

  'functional_analysis': {
    nameFa: 'آنالیز تابعی',
    arxivCat: 'math.FA',
    arxivKeywords: ['functional analysis', 'banach space', 'hilbert space', 'operator theory', 'spectral theory'],
    wikiTopics: ['Functional_analysis', 'Banach_space', 'Hilbert_space'],
    textbookSearch: 'Rudin "Functional Analysis" OR Kreyszig "Introductory Functional Analysis"',
    patterns: [/آنالیز تابعی|functional analysis|باناخ|banach|هیلبرت|hilbert|اپراتور|operator|طیف|spectral|فضای تابعی/i],
  },

  'pde': {
    nameFa: 'معادلات دیفرانسیل با مشتقات جزئی',
    arxivCat: 'math.AP',
    arxivKeywords: ['partial differential equations', 'PDE', 'elliptic', 'parabolic', 'wave equation', 'heat equation'],
    wikiTopics: ['Partial_differential_equation', 'Elliptic_partial_differential_equation'],
    textbookSearch: 'Evans "Partial Differential Equations" OR Strauss "Partial Differential Equations"',
    patterns: [/معادله.*جزئی|partial differential|pde|معادله موج|wave equation|معادله حرارت|heat equation|لاپلاس|laplace|پواسون|poisson/i],
  },

  'ode': {
    nameFa: 'معادلات دیفرانسیل معمولی',
    arxivCat: 'math.CA',
    arxivKeywords: ['ordinary differential equations', 'ODE', 'initial value problem', 'stability'],
    wikiTopics: ['Ordinary_differential_equation', 'Differential_equation'],
    textbookSearch: 'Tenenbaum "Ordinary Differential Equations" OR Boyce "Elementary Differential Equations"',
    patterns: [/معادله دیفرانسیل معمولی|ordinary differential|ode\b|مسئله مقدار اولیه|initial value|پایداری.*حل|stability.*solution/i],
  },

  // ════════ جبر ════════
  'abstract_algebra': {
    nameFa: 'جبر انتزاعی',
    arxivCat: 'math.GR',
    arxivKeywords: ['group theory', 'ring theory', 'field theory', 'galois theory', 'module theory'],
    wikiTopics: ['Abstract_algebra', 'Group_theory', 'Ring_theory', 'Galois_theory'],
    textbookSearch: 'Dummit Foote "Abstract Algebra" OR Lang "Algebra" OR Hungerford "Algebra"',
    patterns: [/جبر انتزاعی|abstract algebra|گروه.*ابلی|abelian group|حلقه|ring theory|میدان|field theory|گالوا|galois|مدول|module/i],
  },

  'linear_algebra': {
    nameFa: 'جبر خطی',
    arxivCat: 'math.RA',
    arxivKeywords: ['linear algebra', 'matrix', 'eigenvalue', 'vector space', 'linear transformation'],
    wikiTopics: ['Linear_algebra', 'Matrix_(mathematics)', 'Eigenvalues_and_eigenvectors'],
    textbookSearch: 'Strang "Linear Algebra" OR Axler "Linear Algebra Done Right"',
    patterns: [/جبر خطی|linear algebra|ماتریس|matrix|مقدار ویژه|eigenvalue|فضای برداری|vector space|دترمینان|determinant/i],
  },

  'algebraic_geometry': {
    nameFa: 'هندسه جبری',
    arxivCat: 'math.AG',
    arxivKeywords: ['algebraic geometry', 'scheme', 'variety', 'cohomology', 'sheaf theory'],
    wikiTopics: ['Algebraic_geometry', 'Scheme_(mathematics)', 'Algebraic_variety'],
    textbookSearch: 'Hartshorne "Algebraic Geometry" OR Shafarevich "Basic Algebraic Geometry"',
    patterns: [/هندسه جبری|algebraic geometry|طرح|scheme|تنوع جبری|algebraic variety|همولوژی|cohomology|دسته‌ای|sheaf/i],
  },

  'commutative_algebra': {
    nameFa: 'جبر جابجایی',
    arxivCat: 'math.AC',
    arxivKeywords: ['commutative algebra', 'noetherian', 'ideal', 'localization', 'integral domain'],
    wikiTopics: ['Commutative_algebra', 'Noetherian_ring', 'Ideal_(ring_theory)'],
    textbookSearch: 'Atiyah MacDonald "Introduction to Commutative Algebra" OR Matsumura "Commutative Ring Theory"',
    patterns: [/جبر جابجایی|commutative algebra|نوتری|noetherian|ایده‌آل.*حلقه|ideal.*ring|محلی‌سازی|localization/i],
  },

  // ════════ توپولوژی و هندسه ════════
  'topology': {
    nameFa: 'توپولوژی',
    arxivCat: 'math.GN',
    arxivKeywords: ['topology', 'topological space', 'homeomorphism', 'compactness', 'connectedness'],
    wikiTopics: ['Topology', 'Topological_space', 'Homeomorphism'],
    textbookSearch: 'Munkres "Topology" OR Armstrong "Basic Topology"',
    patterns: [/توپولوژی|topology|فضای توپولوژیک|topological space|همئومورف|homeomorphism|فشردگی|compactness|همبندی|connected/i],
  },

  'algebraic_topology': {
    nameFa: 'توپولوژی جبری',
    arxivCat: 'math.AT',
    arxivKeywords: ['algebraic topology', 'homotopy', 'homology', 'fundamental group', 'fibration'],
    wikiTopics: ['Algebraic_topology', 'Homotopy', 'Homology_(mathematics)', 'Fundamental_group'],
    textbookSearch: 'Hatcher "Algebraic Topology" OR Spanier "Algebraic Topology"',
    patterns: [/توپولوژی جبری|algebraic topology|هموتوپی|homotopy|همولوژی|homology|گروه بنیادی|fundamental group|فیبراسیون|fibration/i],
  },

  'differential_geometry': {
    nameFa: 'هندسه دیفرانسیل',
    arxivCat: 'math.DG',
    arxivKeywords: ['differential geometry', 'manifold', 'riemannian', 'curvature', 'geodesic', 'lie group'],
    wikiTopics: ['Differential_geometry', 'Manifold', 'Riemannian_geometry', 'Geodesic'],
    textbookSearch: 'do Carmo "Differential Geometry" OR Lee "Introduction to Smooth Manifolds"',
    patterns: [/هندسه دیفرانسیل|differential geometry|منیفلد|manifold|ریمانی|riemannian|انحنا|curvature|ژئودزیک|geodesic|گروه لی|lie group/i],
  },

  'riemannian_geometry': {
    nameFa: 'هندسه ریمانی',
    arxivCat: 'math.DG',
    arxivKeywords: ['riemannian geometry', 'ricci curvature', 'sectional curvature', 'einstein manifold'],
    wikiTopics: ['Riemannian_geometry', 'Ricci_curvature', 'Sectional_curvature'],
    textbookSearch: 'do Carmo "Riemannian Geometry" OR Petersen "Riemannian Geometry"',
    patterns: [/هندسه ریمانی|riemannian geometry|انحنای ریچی|ricci curvature|انحنای مقطعی|sectional curvature|منیفلد اینشتین|einstein manifold/i],
  },

  'symplectic_geometry': {
    nameFa: 'هندسه سمپلکتیک',
    arxivCat: 'math.SG',
    arxivKeywords: ['symplectic geometry', 'symplectic manifold', 'hamiltonian', 'lagrangian submanifold'],
    wikiTopics: ['Symplectic_geometry', 'Symplectic_manifold', 'Hamiltonian_mechanics'],
    textbookSearch: 'McDuff Salamon "Introduction to Symplectic Topology" OR da Silva "Lectures on Symplectic Geometry"',
    patterns: [/هندسه سمپلکتیک|symplectic geometry|منیفلد سمپلکتیک|symplectic manifold|هامیلتونی|hamiltonian|لاگرانژی|lagrangian/i],
  },

  // ════════ نظریه اعداد ════════
  'number_theory': {
    nameFa: 'نظریه اعداد',
    arxivCat: 'math.NT',
    arxivKeywords: ['number theory', 'prime numbers', 'diophantine', 'zeta function', 'modular forms', 'elliptic curves'],
    wikiTopics: ['Number_theory', 'Prime_number', 'Diophantine_equation', 'Riemann_zeta_function'],
    textbookSearch: 'Ireland Rosen "Classical Introduction to Modern Number Theory" OR Hardy Wright "Introduction to Theory of Numbers"',
    patterns: [/نظریه اعداد|number theory|اعداد اول|prime number|دیوفانتوس|diophantine|تابع زتا|zeta function|فرم‌های مدولار|modular forms|منحنی بیضوی|elliptic curve|قضیه فرما|fermat theorem/i],
  },

  'analytic_number_theory': {
    nameFa: 'نظریه اعداد تحلیلی',
    arxivCat: 'math.NT',
    arxivKeywords: ['analytic number theory', 'L-functions', 'Riemann hypothesis', 'prime counting function'],
    wikiTopics: ['Analytic_number_theory', 'Riemann_hypothesis', 'Prime-counting_function'],
    textbookSearch: 'Apostol "Introduction to Analytic Number Theory" OR Davenport "Multiplicative Number Theory"',
    patterns: [/نظریه اعداد تحلیلی|analytic number theory|فرضیه ریمان|riemann hypothesis|توابع-L|l-function|قضیه اعداد اول|prime number theorem/i],
  },

  // ════════ ترکیبیات و احتمال ════════
  'combinatorics': {
    nameFa: 'ترکیبیات',
    arxivCat: 'math.CO',
    arxivKeywords: ['combinatorics', 'graph theory', 'enumeration', 'generating functions', 'ramsey theory'],
    wikiTopics: ['Combinatorics', 'Graph_theory', 'Ramsey_theory', 'Generating_function'],
    textbookSearch: 'Stanley "Enumerative Combinatorics" OR van Lint Wilson "A Course in Combinatorics"',
    patterns: [/ترکیبیات|combinatorics|نظریه گراف|graph theory|شمارش|enumeration|رمسی|ramsey|تابع مولد|generating function/i],
  },

  'probability': {
    nameFa: 'احتمال و آمار',
    arxivCat: 'math.PR',
    arxivKeywords: ['probability theory', 'stochastic process', 'martingale', 'brownian motion', 'measure theory'],
    wikiTopics: ['Probability_theory', 'Stochastic_process', 'Martingale_(probability_theory)', 'Brownian_motion'],
    textbookSearch: 'Billingsley "Probability and Measure" OR Durrett "Probability: Theory and Examples"',
    patterns: [/احتمال|probability|فرآیند تصادفی|stochastic process|مارتینگل|martingale|حرکت براونی|brownian motion|زنجیر مارکف|markov chain/i],
  },

  // ════════ جبر مقوله‌ای ════════
  'category_theory': {
    nameFa: 'نظریه مقوله',
    arxivCat: 'math.CT',
    arxivKeywords: ['category theory', 'functor', 'natural transformation', 'adjoint functor', 'topos'],
    wikiTopics: ['Category_theory', 'Functor', 'Natural_transformation', 'Adjoint_functors'],
    textbookSearch: 'Mac Lane "Categories for the Working Mathematician" OR Awodey "Category Theory"',
    patterns: [/نظریه مقوله|category theory|قیف|functor|تبدیل طبیعی|natural transformation|توپوس|topos|مجاور|adjoint/i],
  },

  // ════════ آمار و ریاضی کاربردی ════════
  'mathematical_statistics': {
    nameFa: 'آمار ریاضی',
    arxivCat: 'math.ST',
    arxivKeywords: ['mathematical statistics', 'hypothesis testing', 'estimation theory', 'bayesian inference'],
    wikiTopics: ['Mathematical_statistics', 'Hypothesis_testing', 'Bayesian_inference'],
    textbookSearch: 'Casella Berger "Statistical Inference" OR Lehmann Romano "Testing Statistical Hypotheses"',
    patterns: [/آمار ریاضی|mathematical statistics|آزمون فرض|hypothesis test|برآورد|estimation|بیزی|bayesian|فاصله اطمینان|confidence interval/i],
  },

  'optimization': {
    nameFa: 'بهینه‌سازی',
    arxivCat: 'math.OC',
    arxivKeywords: ['optimization', 'convex optimization', 'linear programming', 'KKT conditions', 'duality'],
    wikiTopics: ['Mathematical_optimization', 'Convex_optimization', 'Linear_programming'],
    textbookSearch: 'Boyd Vandenberghe "Convex Optimization" OR Bertsekas "Nonlinear Programming"',
    patterns: [/بهینه‌سازی|optimization|برنامه‌ریزی خطی|linear programming|محدب|convex|شرایط kkt|kkt conditions|دوگانی|duality|لاگرانژ|lagrangian/i],
  },

  'numerical_analysis': {
    nameFa: 'آنالیز عددی',
    arxivCat: 'math.NA',
    arxivKeywords: ['numerical analysis', 'finite element', 'numerical methods', 'error analysis', 'convergence'],
    wikiTopics: ['Numerical_analysis', 'Finite_element_method', 'Newton\'s_method'],
    textbookSearch: 'Burden Faires "Numerical Analysis" OR Trefethen Bau "Numerical Linear Algebra"',
    patterns: [/آنالیز عددی|numerical analysis|اجزای محدود|finite element|روش عددی|numerical method|خطای گرد|round.*error|تقریب عددی/i],
  },

  // ════════ فیزیک-ریاضی ════════
  'mathematical_physics': {
    nameFa: 'فیزیک ریاضی',
    arxivCat: 'math-ph',
    arxivKeywords: ['mathematical physics', 'quantum mechanics', 'field theory', 'statistical mechanics'],
    wikiTopics: ['Mathematical_physics', 'Quantum_mechanics', 'Quantum_field_theory'],
    textbookSearch: 'Reed Simon "Methods of Modern Mathematical Physics" OR Thirring "A Course in Mathematical Physics"',
    patterns: [/فیزیک ریاضی|mathematical physics|مکانیک کوانتومی|quantum mechanics|نظریه میدان|field theory|مکانیک آماری|statistical mechanics/i],
  },

  // پیش‌فرض
  // ════════ توپولوژی پیشرفته ════════
  'manifold_theory': {
    nameFa: 'نظریه منیفلد',
    arxivCat: 'math.GT',
    arxivKeywords: ['manifold', 'smooth manifold', 'topological manifold', 'cobordism', 'surgery theory', 'Morse theory'],
    wikiTopics: ['Manifold', 'Smooth_manifold', 'Differentiable_manifold'],
    textbookSearch: 'Lee "Introduction to Smooth Manifolds" OR Guillemin "Differential Topology"',
    patterns: [/منیفلد|manifold|هموار.*فضا|smooth manifold|توپولوژیکال منیفلد|topological manifold|مورس|morse theory|کوبوردیسم|cobordism/i],
  },

  'homotopy_theory': {
    nameFa: 'نظریه هموتوپی',
    arxivCat: 'math.AT',
    arxivKeywords: ['homotopy theory', 'homotopy group', 'fiber bundle', 'spectral sequence', 'model category', 'infinity category'],
    wikiTopics: ['Homotopy_theory', 'Homotopy_group', 'Fiber_bundle'],
    textbookSearch: 'Hatcher "Algebraic Topology" OR May "A Concise Course in Algebraic Topology"',
    patterns: [/نظریه هموتوپی|homotopy theory|گروه هموتوپی|homotopy group|دسته فیبری|fiber bundle|دنباله طیفی|spectral sequence|دسته مدل|model category/i],
  },

  'lie_theory': {
    nameFa: 'گروه‌ها و جبرهای لی',
    arxivCat: 'math.RT',
    arxivKeywords: ['Lie group', 'Lie algebra', 'representation theory', 'root system', 'Cartan', 'semisimple'],
    wikiTopics: ['Lie_group', 'Lie_algebra', 'Representation_theory'],
    textbookSearch: 'Hall "Lie Groups Lie Algebras" OR Humphreys "Introduction to Lie Algebras"',
    patterns: [/گروه لی|lie group|جبر لی|lie algebra|نظریه نمایش|representation theory|سیستم ریشه|root system|نیمه‌ساده|semisimple|کارتان|cartan/i],
  },

  'sheaf_theory': {
    nameFa: 'نظریه دسته‌ها و کوهومولوژی',
    arxivCat: 'math.AG',
    arxivKeywords: ['sheaf theory', 'cohomology', 'derived functor', 'topos', 'etale cohomology', 'de Rham cohomology'],
    wikiTopics: ['Sheaf_(mathematics)', 'Cohomology', 'De_Rham_cohomology'],
    textbookSearch: 'Hartshorne "Algebraic Geometry" OR Iversen "Cohomology of Sheaves"',
    patterns: [/نظریه دسته|sheaf theory|کوهومولوژی|cohomology|دسته اشتقاقی|derived functor|توپوس|topos|دوراَم|de rham|اِتال|etale/i],
  },

  'measure_theory': {
    nameFa: 'نظریه اندازه',
    arxivCat: 'math.CA',
    arxivKeywords: ['measure theory', 'Lebesgue measure', 'sigma algebra', 'Borel measure', 'Radon measure', 'ergodic theory'],
    wikiTopics: ['Measure_(mathematics)', 'Lebesgue_measure', 'Sigma-algebra'],
    textbookSearch: 'Royden "Real Analysis" OR Folland "Real Analysis: Modern Techniques"',
    patterns: [/نظریه اندازه|measure theory|اندازه لبگ|lebesgue measure|سیگما جبر|sigma.?algebra|اندازه بورل|borel measure|نظریه ارگودیک|ergodic theory/i],
  },

  'harmonic_analysis': {
    nameFa: 'آنالیز هارمونیک',
    arxivCat: 'math.CA',
    arxivKeywords: ['harmonic analysis', 'Fourier analysis', 'Fourier series', 'wavelet', 'Hardy space', 'singular integral'],
    wikiTopics: ['Harmonic_analysis', 'Fourier_analysis', 'Fourier_series'],
    textbookSearch: 'Stein "Harmonic Analysis" OR Katznelson "An Introduction to Harmonic Analysis"',
    patterns: [/آنالیز هارمونیک|harmonic analysis|آنالیز فوریه|fourier analysis|سری فوریه|fourier series|موجک|wavelet|فضای هاردی|hardy space/i],
  },

  'commutative_algebra': {
    nameFa: 'جبر جابجایی',
    arxivCat: 'math.AC',
    arxivKeywords: ['commutative algebra', 'Noetherian ring', 'local ring', 'ideal theory', 'Krull dimension', 'Cohen-Macaulay'],
    wikiTopics: ['Commutative_algebra', 'Noetherian_ring', 'Local_ring'],
    textbookSearch: 'Atiyah "Introduction to Commutative Algebra" OR Matsumura "Commutative Ring Theory"',
    patterns: [/جبر جابجایی|commutative algebra|حلقه نوتری|noetherian ring|حلقه موضعی|local ring|بعد کرول|krull dimension|کوهن-مکالی|cohen.?macaulay/i],
  },

  'mathematical_logic': {
    nameFa: 'منطق ریاضی',
    arxivCat: 'math.LO',
    arxivKeywords: ['mathematical logic', 'model theory', 'proof theory', 'set theory', 'Godel', 'forcing', 'computability'],
    wikiTopics: ['Mathematical_logic', 'Model_theory', 'Proof_theory', 'Set_theory'],
    textbookSearch: 'Enderton "A Mathematical Introduction to Logic" OR Shoenfield "Mathematical Logic"',
    patterns: [/منطق ریاضی|mathematical logic|نظریه مدل|model theory|نظریه اثبات|proof theory|نظریه مجموعه|set theory|گودل|godel|اجبار|forcing/i],
  },

  'analytic_number_theory': {
    nameFa: 'نظریه اعداد تحلیلی',
    arxivCat: 'math.NT',
    arxivKeywords: ['analytic number theory', 'Riemann zeta function', 'prime number theorem', 'L-functions', 'modular forms'],
    wikiTopics: ['Analytic_number_theory', 'Riemann_hypothesis', 'Prime_number_theorem'],
    textbookSearch: 'Davenport "Multiplicative Number Theory" OR Iwaniec "Analytic Number Theory"',
    patterns: [/نظریه اعداد تحلیلی|analytic number theory|تابع زتا ریمان|riemann zeta|قضیه اعداد اول|prime number theorem|فرم مدولار|modular form|فرضیه ریمان|riemann hypothesis/i],
  },

  'geometric_analysis': {
    nameFa: 'آنالیز هندسی',
    arxivCat: 'math.DG',
    arxivKeywords: ['geometric analysis', 'geometric flow', 'Ricci flow', 'minimal surface', 'mean curvature flow'],
    wikiTopics: ['Geometric_analysis', 'Ricci_flow', 'Minimal_surface'],
    textbookSearch: 'Chow "The Ricci Flow" OR Colding "A Course in Minimal Surfaces"',
    patterns: [/آنالیز هندسی|geometric analysis|جریان هندسی|geometric flow|جریان ریچی|ricci flow|سطح کمینه|minimal surface|جریان انحنا|curvature flow/i],
  },

  'mathematical_physics_adv': {
    nameFa: 'فیزیک ریاضی پیشرفته',
    arxivCat: 'math-ph',
    arxivKeywords: ['mathematical physics', 'quantum field theory', 'string theory', 'conformal field theory', 'TQFT', 'supersymmetry'],
    wikiTopics: ['Mathematical_physics', 'Quantum_field_theory', 'String_theory'],
    textbookSearch: 'Reed "Methods of Modern Mathematical Physics" OR Nakahara "Geometry Topology and Physics"',
    patterns: [/فیزیک ریاضی پیشرفته|quantum field theory|نظریه ریسمان|string theory|نظریه میدان مطابق|conformal field theory|tqft|ابرتقارن|supersymmetry/i],
  },

  'combinatorial_game_theory': {
    nameFa: 'نظریه بازی‌های ترکیبیاتی',
    arxivCat: 'math.CO',
    arxivKeywords: ['combinatorial game theory', 'game tree', 'Nim', 'Sprague-Grundy', 'impartial game'],
    wikiTopics: ['Combinatorial_game_theory', 'Sprague–Grundy_theorem'],
    textbookSearch: 'Berlekamp "Winning Ways for Your Mathematical Plays" OR Conway "On Numbers and Games"',
    patterns: [/نظریه بازی.*ترکیبی|combinatorial game|nim\b|اشپراگ.*گرندی|sprague.?grundy|درخت بازی|game tree/i],
  },

  'general_math': {
    nameFa: 'ریاضیات عمومی',
    arxivCat: 'math.GM',
    arxivKeywords: [],
    wikiTopics: ['Mathematics'],
    textbookSearch: '',
    patterns: [],
  },
};

// ── تشخیص موضوع از متن سوال ────────────────────────────────
export function classifyMathTopic(query) {
  const results = [];

  for (const [topicId, topic] of Object.entries(MATH_TOPICS)) {
    if (topicId === 'general_math') continue;
    for (const pattern of topic.patterns) {
      if (pattern.test(query)) {
        results.push({ topicId, topic, confidence: 0.9 });
        break;
      }
    }
    // keyword matching
    const qLower = query.toLowerCase();
    for (const kw of topic.arxivKeywords) {
      if (qLower.includes(kw.toLowerCase())) {
        if (!results.find(r => r.topicId === topicId)) {
          results.push({ topicId, topic, confidence: 0.7 });
        }
        break;
      }
    }
  }

  // sort by confidence
  results.sort((a, b) => b.confidence - a.confidence);

  // اگر چیزی یافت نشد، general بده
  if (results.length === 0) {
    return [{ topicId: 'general_math', topic: MATH_TOPICS.general_math, confidence: 0.3 }];
  }

  return results.slice(0, 3); // حداکثر ۳ موضوع
}

export default { MATH_TOPICS, classifyMathTopic };
