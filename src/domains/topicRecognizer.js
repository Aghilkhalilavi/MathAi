// src/domains/topicRecognizer.js
// ════════════════════════════════════════════════════════════════
// موتور شناخت موضوع دقیق — ۱۵۰+ موضوع ریاضی با سلسله‌مراتب کامل
// از سوال متن، موضوع دقیق را تشخیص می‌دهد تا:
//   ۱. منابع مناسب جستجو شود (Wikipedia، arXiv، MathWorld، Lean4)
//   ۲. Prompt تخصصی ساخته شود
//   ۳. کتاب‌ها و جزوات مرتبط پیشنهاد شود
// ════════════════════════════════════════════════════════════════

// ── درخت موضوعات ریاضی ────────────────────────────────────────
export const TOPIC_TREE = {

  // ══════════════════════════════════════════════════════════════
  // آنالیز ریاضی
  // ══════════════════════════════════════════════════════════════
  real_analysis: {
    fa: 'آنالیز حقیقی', en: 'Real Analysis',
    parent: 'pure',
    searchTerms: ['real analysis', 'آنالیز حقیقی'],
    arxivCats: ['math.CA', 'math.FA'],
    books: ['Rudin - Principles of Mathematical Analysis', 'Baby Rudin', 'Royden Real Analysis'],
    subtopics: {
      sequences_series:    { fa: 'دنباله‌ها و سری‌ها', en: 'Sequences and Series', keywords: ['دنباله','سری','همگرا','cauchy sequence','power series','taylor series','سری فوریه','بسط'] },
      continuity:          { fa: 'پیوستگی توابع', en: 'Continuity', keywords: ['پیوسته','continuity','uniform continuity','lipschitz','پیوستگی یکنواخت'] },
      differentiation:     { fa: 'مشتق‌پذیری', en: 'Differentiation', keywords: ['مشتق‌پذیر','differentiable','mean value theorem','قضیه میانگین','rolle'] },
      riemann_integral:    { fa: 'انتگرال ریمان', en: 'Riemann Integration', keywords: ['انتگرال ریمان','riemann integral','darboux','انتگرال‌پذیر','fundamental theorem','قضیه اساسی حساب','antiderivative','انتی‌دریوتیو'] },
      lebesgue:            { fa: 'اندازه و انتگرال لبگ', en: 'Lebesgue Measure & Integration', keywords: ['لبگ','lebesgue','measure','sigma-algebra','measurable','dominated convergence'] },
      metric_spaces:       { fa: 'فضاهای متریک', en: 'Metric Spaces', keywords: ['فضای متریک','metric space','open set','closed set','compact','complete'] },
      function_spaces:     { fa: 'فضاهای تابعی', en: 'Function Spaces', keywords: ['l^p','l2','banach','hilbert space','normed space','فضای نرم‌دار'] },
    },
  },

  complex_analysis: {
    fa: 'آنالیز مختلط', en: 'Complex Analysis',
    parent: 'pure',
    searchTerms: ['complex analysis', 'complex variables', 'آنالیز مختلط'],
    arxivCats: ['math.CV'],
    books: ['Ahlfors Complex Analysis', 'Conway Functions of One Complex Variable', 'Stein & Shakarchi'],
    subtopics: {
      holomorphic:    { fa: 'توابع هولومورفیک', en: 'Holomorphic Functions', keywords: ['holomorphic','analytic','هولومورفیک','analytic function','cauchy-riemann'] },
      cauchy_theorem: { fa: 'قضیه کوشی', en: 'Cauchy\'s Theorem', keywords: ['cauchy theorem','contour integral','انتگرال خطی مختلط','residue theorem'] },
      residues:       { fa: 'باقی‌مانده‌ها', en: 'Residues & Poles', keywords: ['residue','pole','singular','باقی‌مانده','essential singularity','laurent series'] },
      conformal:      { fa: 'نگاشت همدیس', en: 'Conformal Mapping', keywords: ['conformal','bilinear','mobius','نگاشت همدیس','riemann mapping'] },
      riemann_surface:{ fa: 'سطح ریمان', en: 'Riemann Surfaces', keywords: ['riemann surface','سطح ریمان','monodromy','analytic continuation'] },
    },
  },

  functional_analysis: {
    fa: 'آنالیز تابعی', en: 'Functional Analysis',
    parent: 'pure',
    searchTerms: ['functional analysis', 'operator theory', 'آنالیز تابعی'],
    arxivCats: ['math.FA', 'math.OA'],
    books: ['Kreyszig Functional Analysis', 'Rudin Functional Analysis', 'Conway A Course in Functional Analysis'],
    subtopics: {
      banach_spaces:   { fa: 'فضاهای باناخ', en: 'Banach Spaces', keywords: ['banach space','فضای باناخ','norm','complete normed'] },
      hilbert_spaces:  { fa: 'فضاهای هیلبرت', en: 'Hilbert Spaces', keywords: ['hilbert space','فضای هیلبرت','inner product','orthonormal','projection'] },
      operators:       { fa: 'نظریه عملگر', en: 'Operator Theory', keywords: ['linear operator','bounded operator','spectrum','eigenvalue functional','compact operator'] },
      hahn_banach:     { fa: 'قضیه هان-باناخ', en: 'Hahn-Banach Theorem', keywords: ['hahn-banach','هان باناخ','dual space','functional','extension theorem'] },
      spectral:        { fa: 'نظریه طیفی', en: 'Spectral Theory', keywords: ['spectral theorem','طیف','resolvent','eigenfunction expansion'] },
    },
  },

  // ══════════════════════════════════════════════════════════════
  // هندسه
  // ══════════════════════════════════════════════════════════════
  differential_geometry: {
    fa: 'هندسه دیفرانسیل', en: 'Differential Geometry',
    parent: 'pure',
    searchTerms: ['differential geometry', 'Riemannian manifold', 'هندسه دیفرانسیل'],
    arxivCats: ['math.DG'],
    books: ['do Carmo Differential Geometry', 'Lee Introduction to Smooth Manifolds', 'Spivak Comprehensive Intro'],
    subtopics: {
      curves_surfaces:  { fa: 'منحنی‌ها و رویه‌ها', en: 'Curves and Surfaces', keywords: ['curve','surface','curvature','انحنا','frenet','torsion','mean curvature','gaussian curvature'] },
      manifolds:        { fa: 'منیفلد', en: 'Smooth Manifolds', keywords: ['manifold','منیفلد','smooth manifold','atlas','chart','tangent space'] },
      riemannian:       { fa: 'هندسه ریمانی', en: 'Riemannian Geometry', keywords: ['riemannian','metric tensor','geodesic','curvature tensor','ricci','sectional curvature','riemann tensor'] },
      connections:      { fa: 'اتصال‌ها', en: 'Connections & Covariant Derivatives', keywords: ['covariant derivative','connection','christoffel','parallel transport','levi-civita'] },
      differential_forms:{ fa: 'فرم‌های دیفرانسیل', en: 'Differential Forms', keywords: ['differential form','exterior derivative','de rham','stokes theorem','فرم دیفرانسیل'] },
      fiber_bundles:    { fa: 'دسته‌های فیبری', en: 'Fiber Bundles', keywords: ['fiber bundle','principal bundle','vector bundle','connection form','دسته فیبری'] },
    },
  },

  algebraic_geometry: {
    fa: 'هندسه جبری', en: 'Algebraic Geometry',
    parent: 'pure',
    searchTerms: ['algebraic geometry', 'scheme theory', 'هندسه جبری'],
    arxivCats: ['math.AG'],
    books: ['Hartshorne Algebraic Geometry', 'Mumford Red Book', 'Griffiths & Harris'],
    subtopics: {
      varieties:  { fa: 'خم‌های جبری', en: 'Algebraic Varieties', keywords: ['algebraic variety','affine variety','projective variety','خم جبری'] },
      schemes:    { fa: 'طرح‌ها', en: 'Schemes', keywords: ['scheme','sheaf','طرح','coherent sheaf','sheaf cohomology'] },
      curves:     { fa: 'منحنی‌های جبری', en: 'Algebraic Curves', keywords: ['elliptic curve','منحنی جبری','riemann-roch','jacobian','genus'] },
    },
  },

  topology: {
    fa: 'توپولوژی', en: 'Topology',
    parent: 'pure',
    searchTerms: ['topology', 'algebraic topology', 'توپولوژی'],
    arxivCats: ['math.AT', 'math.GN', 'math.GT'],
    books: ['Munkres Topology', 'Hatcher Algebraic Topology', 'Bredon Topology and Geometry'],
    subtopics: {
      point_set:    { fa: 'توپولوژی نقطه‌ای', en: 'Point-Set Topology', keywords: ['open set','closed set','compact','connected','hausdorff','separation axioms','basis'] },
      algebraic:    { fa: 'توپولوژی جبری', en: 'Algebraic Topology', keywords: ['fundamental group','homotopy','homology','cohomology','exact sequence','covering space'] },
      homotopy:     { fa: 'نظریه هموتوپی', en: 'Homotopy Theory', keywords: ['homotopy group','weak homotopy','CW complex','fibration','cofibration'] },
      manifold_top: { fa: 'توپولوژی منیفلد', en: 'Manifold Topology', keywords: ['4-manifold','surgery','cobordism','poincare conjecture','topological manifold'] },
    },
  },

  // ══════════════════════════════════════════════════════════════
  // جبر
  // ══════════════════════════════════════════════════════════════
  abstract_algebra: {
    fa: 'جبر انتزاعی', en: 'Abstract Algebra',
    parent: 'pure',
    searchTerms: ['abstract algebra', 'group theory', 'ring theory', 'جبر انتزاعی'],
    arxivCats: ['math.GR', 'math.RA', 'math.RT'],
    books: ['Dummit & Foote Abstract Algebra', 'Lang Algebra', 'Herstein Topics in Algebra'],
    subtopics: {
      group_theory:  { fa: 'نظریه گروه', en: 'Group Theory', keywords: ['group','گروه','homomorphism','isomorphism','normal subgroup','sylow','coset','quotient group','abelian'] },
      ring_theory:   { fa: 'نظریه حلقه', en: 'Ring Theory', keywords: ['ring','حلقه','ideal','prime ideal','maximal ideal','noetherian','pid','ufd','polynomial ring'] },
      field_theory:  { fa: 'نظریه میدان', en: 'Field Theory', keywords: ['field','میدان','galois theory','extension','algebraic closure','splitting field','galois group'] },
      representation:{ fa: 'نظریه بازنمایی', en: 'Representation Theory', keywords: ['representation','character','irreducible','schur lemma','group algebra','module'] },
      category:      { fa: 'نظریه رسته', en: 'Category Theory', keywords: ['category','functor','natural transformation','adjoint','topos','abelian category','يك‌ريختي'] },
      homological:   { fa: 'جبر همولوژیک', en: 'Homological Algebra', keywords: ['homological','exact sequence','derived functor','ext','tor','chain complex','spectral sequence'] },
    },
  },

  number_theory: {
    fa: 'نظریه اعداد', en: 'Number Theory',
    parent: 'pure',
    searchTerms: ['number theory', 'analytic number theory', 'algebraic number theory', 'نظریه اعداد'],
    arxivCats: ['math.NT'],
    books: ['Hardy & Wright', 'Ireland & Rosen', 'Neukirch Algebraic Number Theory'],
    subtopics: {
      elementary:   { fa: 'نظریه اعداد مقدماتی', en: 'Elementary Number Theory', keywords: ['prime','divisibility','gcd','euler function','fermat','congruence','chinese remainder'] },
      algebraic_nt: { fa: 'نظریه اعداد جبری', en: 'Algebraic Number Theory', keywords: ['algebraic number','ring of integers','ideal factorization','galois','dedekind domain','class group'] },
      analytic_nt:  { fa: 'نظریه اعداد تحلیلی', en: 'Analytic Number Theory', keywords: ['riemann zeta','dirichlet','prime counting','L-function','sieve','riemann hypothesis'] },
      arithmetic_geometry:{ fa: 'هندسه حسابی', en: 'Arithmetic Geometry', keywords: ['elliptic curve number','abelian variety','weil conjecture','étale cohomology','p-adic'] },
      additive_nt:  { fa: 'نظریه اعداد جمعی', en: 'Additive Number Theory', keywords: ['goldbach','waring','partition','additive combinatorics','sumset','freiman'] },
    },
  },

  linear_algebra_adv: {
    fa: 'جبر خطی پیشرفته', en: 'Advanced Linear Algebra',
    parent: 'pure',
    searchTerms: ['linear algebra', 'matrix theory', 'جبر خطی'],
    arxivCats: ['math.RA'],
    books: ['Axler Linear Algebra Done Right', 'Horn & Johnson Matrix Analysis'],
    subtopics: {
      eigentheory:  { fa: 'نظریه مقادیر ویژه', en: 'Eigenvalue Theory', keywords: ['eigenvalue','eigenvector','characteristic polynomial','jordan form','spectral decomposition'] },
      tensors:      { fa: 'تانسورها', en: 'Tensor Algebra', keywords: ['tensor','tensor product','multilinear','تانسور','exterior algebra','symmetric tensor'] },
      matrix_anal:  { fa: 'آنالیز ماتریسی', en: 'Matrix Analysis', keywords: ['matrix norm','condition number','positive definite','svd','schur decomposition','rank-nullity','رتبه-پوچ‌فضا','rank nullity','kernel','null space'] },
    },
  },

  // ══════════════════════════════════════════════════════════════
  // معادلات دیفرانسیل
  // ══════════════════════════════════════════════════════════════
  ode: {
    fa: 'معادلات دیفرانسیل معمولی', en: 'Ordinary Differential Equations',
    parent: 'applied',
    searchTerms: ['ordinary differential equations', 'ODE', 'معادلات دیفرانسیل'],
    arxivCats: ['math.DS', 'math.CA'],
    books: ['Tenenbaum & Pollard ODE', 'Birkhoff & Rota', 'Coddington & Levinson'],
    subtopics: {
      linear_ode:   { fa: 'ODE خطی', en: 'Linear ODEs', keywords: ['linear ode','constant coefficient','wronskian','undetermined coefficients','variation of parameters','resonance','تشدید','y\'\' +','y\'\'+','homogeneous ode'] },
      nonlinear_ode:{ fa: 'ODE غیرخطی', en: 'Nonlinear ODEs', keywords: ['nonlinear ode','phase plane','equilibrium','stability','lyapunov','bifurcation'] },
      systems_ode:  { fa: 'دستگاه ODE', en: 'Systems of ODEs', keywords: ['system of ode','phase portrait','linearization','matrix exponential'] },
      laplace:      { fa: 'تبدیل لاپلاس', en: 'Laplace Transform', keywords: ['laplace transform','تبدیل لاپلاس','transfer function','convolution','heaviside'] },
      power_series: { fa: 'حل سری توانی', en: 'Power Series Solutions', keywords: ['frobenius','regular singular','power series ode','bessel','legendre'] },
    },
  },

  pde: {
    fa: 'معادلات دیفرانسیل با مشتقات جزئی', en: 'Partial Differential Equations',
    parent: 'applied',
    searchTerms: ['partial differential equations', 'PDE', 'معادلات دیفرانسیل جزئی'],
    arxivCats: ['math.AP'],
    books: ['Evans PDE', 'Strauss PDE', 'John Partial Differential Equations'],
    subtopics: {
      elliptic:   { fa: 'PDE بیضوی', en: 'Elliptic PDEs', keywords: ['laplace equation','poisson','elliptic','harmonic function','dirichlet problem','green function'] },
      parabolic:  { fa: 'PDE سهموی', en: 'Parabolic PDEs', keywords: ['heat equation','diffusion','parabolic','fourier heat','heat kernel'] },
      hyperbolic: { fa: 'PDE هذلولوی', en: 'Hyperbolic PDEs', keywords: ['wave equation','characteristics','d\'alembert','shock wave','conservation law','hyperbolic'] },
      fourier:    { fa: 'تحلیل فوریه', en: 'Fourier Analysis', keywords: ['fourier series','fourier transform','DFT','FFT','convolution theorem','parseval'] },
      sobolev:    { fa: 'فضاهای سوبولف', en: 'Sobolev Spaces', keywords: ['sobolev space','weak derivative','sobolev inequality','trace theorem','H^1','W^{k,p}'] },
    },
  },

  // ══════════════════════════════════════════════════════════════
  // ریاضی کاربردی تخصصی
  // ══════════════════════════════════════════════════════════════
  numerical_analysis: {
    fa: 'آنالیز عددی', en: 'Numerical Analysis',
    parent: 'applied',
    searchTerms: ['numerical analysis', 'numerical methods', 'آنالیز عددی'],
    arxivCats: ['math.NA'],
    books: ['Burden & Faires Numerical Analysis', 'Trefethen & Bau Numerical Linear Algebra', 'Higham Accuracy and Stability'],
    subtopics: {
      root_finding:   { fa: 'حل عددی معادلات', en: 'Root Finding', keywords: ['newton-raphson','bisection','secant','brent','fixed point iteration'] },
      interpolation:  { fa: 'درونیابی', en: 'Interpolation', keywords: ['lagrange interpolation','newton interpolation','spline','hermite','polynomial interpolation'] },
      numerical_int:  { fa: 'انتگرال‌گیری عددی', en: 'Numerical Integration', keywords: ['simpson','gaussian quadrature','romberg','adaptive quadrature'] },
      numerical_ode:  { fa: 'حل عددی ODE', en: 'Numerical ODE', keywords: ['euler method','runge-kutta','adams','stiff ode','stability analysis'] },
      numerical_linalg:{ fa: 'جبر خطی عددی', en: 'Numerical Linear Algebra', keywords: ['gaussian elimination','lu decomposition','qr algorithm','conjugate gradient','krylov'] },
      finite_element: { fa: 'روش اجزای محدود', en: 'Finite Element Method', keywords: ['finite element','FEM','weak formulation','galerkin','FEniCS','mesh'] },
    },
  },

  optimization: {
    fa: 'بهینه‌سازی', en: 'Optimization',
    parent: 'applied',
    searchTerms: ['mathematical optimization', 'convex optimization', 'بهینه‌سازی'],
    arxivCats: ['math.OC'],
    books: ['Boyd & Vandenberghe Convex Optimization', 'Nocedal & Wright Numerical Optimization'],
    subtopics: {
      convex:     { fa: 'بهینه‌سازی محدب', en: 'Convex Optimization', keywords: ['convex','cvxpy','dual','kkt','lagrangian','duality gap','semidefinite programming'] },
      linear_prog:{ fa: 'برنامه‌ریزی خطی', en: 'Linear Programming', keywords: ['linear programming','simplex','LP','دوگان','feasible region','pivot'] },
      nonlinear:  { fa: 'بهینه‌سازی غیرخطی', en: 'Nonlinear Optimization', keywords: ['gradient descent','newton method optim','quasi-newton','BFGS','trust region','line search'] },
      integer_prog:{ fa: 'برنامه‌ریزی عددصحیح', en: 'Integer Programming', keywords: ['integer programming','branch and bound','cutting plane','mixed integer','combinatorial optimization'] },
      stochastic: { fa: 'بهینه‌سازی تصادفی', en: 'Stochastic Optimization', keywords: ['stochastic gradient','SGD','ADAM','reinforcement learning','dynamic programming bellman'] },
    },
  },

  probability_stat: {
    fa: 'احتمال و آمار', en: 'Probability & Statistics',
    parent: 'applied',
    searchTerms: ['probability theory', 'statistics', 'احتمال آمار'],
    arxivCats: ['math.PR', 'stat.TH'],
    books: ['Billingsley Probability and Measure', 'Durrett Probability Theory', 'Casella & Berger Statistical Inference'],
    subtopics: {
      measure_prob:  { fa: 'احتمال اندازه‌ای', en: 'Measure-Theoretic Probability', keywords: ['probability space','measure probability','random variable','expectation','sigma field','law of large numbers'] },
      stochastic_proc:{ fa: 'فرآیندهای تصادفی', en: 'Stochastic Processes', keywords: ['markov chain','brownian motion','martingale','wiener process','poisson process','stationary'] },
      statistical_inf:{ fa: 'استنتاج آماری', en: 'Statistical Inference', keywords: ['MLE','hypothesis testing','confidence interval','bayesian','sufficient statistic','exponential family'] },
      regression:    { fa: 'رگرسیون', en: 'Regression Analysis', keywords: ['linear regression','logistic','OLS','generalized linear','multicollinearity','ANOVA'] },
      time_series:   { fa: 'سری زمانی', en: 'Time Series', keywords: ['ARIMA','autocorrelation','stationarity','spectral analysis','forecasting','GARCH'] },
    },
  },

  dynamical_systems: {
    fa: 'سیستم‌های دینامیکی', en: 'Dynamical Systems',
    parent: 'applied',
    searchTerms: ['dynamical systems', 'chaos theory', 'سیستم‌های دینامیکی'],
    arxivCats: ['math.DS'],
    books: ['Strogatz Nonlinear Dynamics and Chaos', 'Perko Differential Equations and Dynamical Systems'],
    subtopics: {
      chaos:       { fa: 'نظریه آشوب', en: 'Chaos Theory', keywords: ['chaos','strange attractor','lorenz','lyapunov exponent','bifurcation diagram','fractal'] },
      stability:   { fa: 'نظریه پایداری', en: 'Stability Theory', keywords: ['lyapunov stability','asymptotic stability','equilibrium point','linearization','center manifold'] },
      ergodic:     { fa: 'نظریه ارگودیک', en: 'Ergodic Theory', keywords: ['ergodic','invariant measure','mixing','entropy','birkhoff'] },
    },
  },

  // ══════════════════════════════════════════════════════════════
  // ریاضی المپیاد تخصصی
  // ══════════════════════════════════════════════════════════════
  olympiad_nt: {
    fa: 'نظریه اعداد المپیاد', en: 'Olympiad Number Theory',
    parent: 'olympiad',
    searchTerms: ['olympiad number theory', 'competition math number theory'],
    arxivCats: [],
    books: ['Andreescu & Andrica Number Theory', 'Niven et al. Introduction to Number Theory', 'AoPS Volume 2'],
    subtopics: {
      modular:   { fa: 'حساب پیمانه‌ای', en: 'Modular Arithmetic', keywords: ['modular arithmetic','پیمانه','congruence','fermat little','euler theorem olympiad','primitive root','order','LTE'] },
      diophantine:{ fa: 'معادلات دیوفانتوسی', en: 'Diophantine Equations', keywords: ['diophantine','vieta jumping','infinite descent','pell equation','pythagorean triple'] },
      primes_oly: { fa: 'اعداد اول المپیاد', en: 'Primes in Olympiad', keywords: ['zsygmondy','bertrand postulate','prime factorization olympiad','primitive prime divisor','cauchy-schwarz','نامساوی.*المپیاد'] },
    },
  },

  olympiad_geo: {
    fa: 'هندسه المپیاد', en: 'Olympiad Geometry',
    parent: 'olympiad',
    searchTerms: ['olympiad geometry', 'competition geometry', 'هندسه المپیاد'],
    arxivCats: [],
    books: ['Prasolov Problems in Plane Geometry', 'Evan Chen EGMO', 'Zeitz The Art and Craft of Problem Solving'],
    subtopics: {
      triangle_geo: { fa: 'هندسه مثلث', en: 'Triangle Geometry', keywords: ['incircle','circumcircle','altitude','median','symmedian','euler line','nine-point circle','orthocenter'] },
      circle_geo:   { fa: 'هندسه دایره', en: 'Circle Geometry', keywords: ['radical axis','power of a point','cyclic quadrilateral','inscribed angle','tangent circle','coaxial circles'] },
      projective:   { fa: 'هندسه تصویری', en: 'Projective Geometry', keywords: ['cross ratio','projective','harmonic conjugate','pascal','desargues','cevian','menelaus'] },
      inversion:    { fa: 'وارون‌سازی', en: 'Inversion', keywords: ['inversion','pole and polar','inversive distance','spiral similarity'] },
    },
  },

  olympiad_combi: {
    fa: 'ترکیبیات المپیاد', en: 'Olympiad Combinatorics',
    parent: 'olympiad',
    searchTerms: ['olympiad combinatorics', 'competition combinatorics'],
    arxivCats: ['math.CO'],
    books: ['Alon & Spencer Probabilistic Method', 'Stanley Enumerative Combinatorics', 'van Lint & Wilson Course in Combinatorics'],
    subtopics: {
      extremal:    { fa: 'ترکیبیات اکسترمال', en: 'Extremal Combinatorics', keywords: ['extremal','ramsey','turán','erdős','hypergraph','zarankiewicz','cauchy-schwarz olympiad','cauchy schwarz المپیاد'] },
      graph_theory:{ fa: 'نظریه گراف', en: 'Graph Theory', keywords: ['graph coloring','planar graph','matching','hall theorem','chromatic','eulerian','hamiltonian'] },
      counting:    { fa: 'شمارش پیشرفته', en: 'Advanced Counting', keywords: ['generating function','inclusion-exclusion','burnside','polya','bijection olympiad','catalan'] },
      probabilistic:{ fa: 'روش احتمالاتی', en: 'Probabilistic Method', keywords: ['probabilistic method','lovász local lemma','random graph','expectation argument'] },
    },
  },

  // ══════════════════════════════════════════════════════════════
  // ریاضی مالی تخصصی
  // ══════════════════════════════════════════════════════════════
  financial_math: {
    fa: 'ریاضیات مالی', en: 'Financial Mathematics',
    parent: 'financial',
    searchTerms: ['financial mathematics', 'quantitative finance', 'ریاضیات مالی'],
    arxivCats: ['q-fin.MF', 'q-fin.PR'],
    books: ['Hull Options Futures Derivatives', 'Shreve Stochastic Calculus for Finance', 'Bjork Arbitrage Theory'],
    subtopics: {
      derivatives:  { fa: 'مشتقات مالی', en: 'Financial Derivatives', keywords: ['option','black-scholes','derivative pricing','put-call parity','greeks','volatility'] },
      stoch_finance:{ fa: 'مالی تصادفی', en: 'Stochastic Finance', keywords: ['ito calculus','brownian finance','martingale measure','risk neutral','feynman-kac'] },
      interest_rate:{ fa: 'نرخ بهره', en: 'Interest Rate Models', keywords: ['yield curve','duration','convexity','vasicek','CIR model','HJM','swap','bond pricing'] },
      portfolio:    { fa: 'نظریه پورتفولیو', en: 'Portfolio Theory', keywords: ['markowitz','efficient frontier','CAPM','sharpe ratio','diversification','VaR'] },
    },
  },
};

// ── الگوریتم شناخت موضوع دقیق ─────────────────────────────────
export function recognizeTopic(query) {
  const q = query.toLowerCase();
  let bestMatch = null;
  let bestScore = 0;

  for (const [topicId, topic] of Object.entries(TOPIC_TREE)) {
    // امتیاز از subtopics
    for (const [subId, sub] of Object.entries(topic.subtopics || {})) {
      let score = 0;
      for (const kw of (sub.keywords || [])) {
        if (q.includes(kw.toLowerCase())) score += 2;
      }
      // نام موضوع فارسی/انگلیسی
      if (q.includes(sub.fa?.toLowerCase() || '')) score += 3;
      if (q.includes(sub.en?.toLowerCase() || '')) score += 3;

      if (score > bestScore) {
        bestScore = score;
        bestMatch = { topicId, subId, topic, sub, score };
      }
    }

    // امتیاز از نام اصلی موضوع
    let topicScore = 0;
    if (q.includes(topic.fa?.toLowerCase() || '')) topicScore += 4;
    if (q.includes(topic.en?.toLowerCase() || '')) topicScore += 4;
    for (const st of (topic.searchTerms || [])) {
      if (q.includes(st.toLowerCase())) topicScore += 3;
    }

    if (topicScore > bestScore) {
      bestScore = topicScore;
      bestMatch = { topicId, subId: null, topic, sub: null, score: topicScore };
    }
  }

  if (!bestMatch || bestScore < 2) return null;

  return {
    topicId: bestMatch.topicId,
    subtopicId: bestMatch.subId,
    nameFa: bestMatch.sub?.fa || bestMatch.topic.fa,
    nameEn: bestMatch.sub?.en || bestMatch.topic.en,
    domain: bestMatch.topic.parent,
    searchTerms: bestMatch.topic.searchTerms,
    arxivCats: bestMatch.topic.arxivCats,
    books: bestMatch.topic.books,
    score: bestScore,
    topic: bestMatch.topic,
    subtopic: bestMatch.sub,
  };
}

// ── منابع جستجو برای یک موضوع ─────────────────────────────────
export function getSearchSources(topicResult) {
  if (!topicResult) return [];
  const { topic, subtopic, searchTerms } = topicResult;
  const mainQuery = subtopic?.en || topic.en || searchTerms[0];

  return [
    {
      name: 'MathStackExchange',
      type: 'qa_forum',
      url: `https://api.stackexchange.com/2.3/search/advanced?order=desc&sort=relevance&q=${encodeURIComponent(mainQuery)}&accepted=True&site=math`,
    },
    {
      name: 'Wikipedia',
      type: 'encyclopedia',
      url: `https://en.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(mainQuery)}&format=json&srlimit=3`,
      urlFa: `https://fa.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(topicResult.nameFa)}&format=json&srlimit=2`,
    },
    {
      name: 'arXiv',
      type: 'research_papers',
      url: `https://export.arxiv.org/api/query?search_query=${encodeURIComponent(mainQuery)}&max_results=3&sortBy=relevance`,
      cats: topic.arxivCats,
    },
    {
      name: 'MathWorld',
      type: 'reference',
      url: `https://mathworld.wolfram.com/search/?q=${encodeURIComponent(mainQuery.replace(/\s+/g, '+'))}`,
    },
    {
      name: 'nLab',
      type: 'formal_math',
      url: `https://ncatlab.org/nlab/search?query=${encodeURIComponent(mainQuery)}`,
      relevant: ['topology','algebraic_geometry','category','homotopy'].some(t => topicResult.topicId.includes(t)),
    },
    {
      name: 'ProofWiki',
      type: 'proofs',
      url: `https://proofwiki.org/w/index.php?search=${encodeURIComponent(mainQuery)}`,
    },
    {
      name: 'AoPS',
      type: 'olympiad_forum',
      url: `https://artofproblemsolving.com/community/c6h_search?q=${encodeURIComponent(mainQuery)}`,
      relevant: topicResult.domain === 'olympiad',
    },
    {
      name: 'DLMF',
      type: 'functions_reference',
      url: `https://dlmf.nist.gov/search/search?q=${encodeURIComponent(mainQuery)}`,
      relevant: ['bessel','legendre','gamma','hypergeometric','special function'].some(kw => topicResult.nameEn?.toLowerCase().includes(kw)),
    },
    // به‌درخواستِ صریحِ کاربر (۲۰۲۶-۰۹-۰۶) — هر دو API رایگان و بدونِ کلید
    {
      name: 'SemanticScholar',
      type: 'research_papers',
      url: `https://api.semanticscholar.org/graph/v1/paper/search?query=${encodeURIComponent(mainQuery)}&limit=3&fields=title,abstract,year,url`,
    },
    {
      name: 'OpenAlex',
      type: 'research_papers',
      // mailto اختیاریه ولی OpenAlex به درخواست‌هایِ دارایِ ایمیلِ تماس
      // («polite pool») سهمیه‌ی بیشتر و پایداریِ بهتر می‌ده
      url: `https://api.openalex.org/works?search=${encodeURIComponent(mainQuery)}&per-page=3${process.env.ADMIN_EMAIL ? `&mailto=${encodeURIComponent(process.env.ADMIN_EMAIL)}` : ''}`,
    },
  ].filter(s => s.relevant !== false);
}

export default { recognizeTopic, getSearchSources, TOPIC_TREE };
