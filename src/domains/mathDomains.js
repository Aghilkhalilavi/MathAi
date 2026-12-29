// src/domains/mathDomains.js — تعریف ۶ دامین ریاضی

export const MATH_DOMAINS = {
  pure:      { id:'pure',      nameFa:'ریاضی محض',      emoji:'🔬', difficulty:['intermediate','advanced'], verificationMode:'formal_proof',    outputStyle:'theorem-proof',       categories:['number_theory','abstract_algebra','real_analysis','complex_analysis','topology','sequences'] },
  applied:   { id:'applied',   nameFa:'ریاضی کاربردی', emoji:'⚙️', difficulty:['intermediate','advanced'], verificationMode:'numerical_check',  outputStyle:'engineering-solution', categories:['differential_equations','optimization','numerical','statistics'] },
  general:   { id:'general',   nameFa:'ریاضی عمومی',   emoji:'📐', difficulty:['beginner','intermediate'],  verificationMode:'substitution',     outputStyle:'step-by-step',         categories:['calculus','algebra','geometry','statistics','trigonometry'] },
  school:    { id:'school',    nameFa:'ریاضی مدرسه',   emoji:'🏫', difficulty:['beginner'],                verificationMode:'substitution',     outputStyle:'educational',          categories:['algebra','geometry','arithmetic','trigonometry'] },
  olympiad:  { id:'olympiad',  nameFa:'ریاضی المپیاد', emoji:'🏆', difficulty:['advanced'],                verificationMode:'elegant_proof',    outputStyle:'olympiad-style',       categories:['number_theory','combinatorics','geometry','inequalities'] },
  financial: { id:'financial', nameFa:'ریاضی مالی',    emoji:'💹', difficulty:['beginner','intermediate'],  verificationMode:'numerical_check',  outputStyle:'financial-solution',   categories:['statistics','probability','algebra'] },
};

export function detectDomain(query) {
  const q = query.toLowerCase();

  // المپیاد — کلمات کلیدی رقابتی
  if (q.match(/المپیاد|olympiad|imo|amc|aime|lte|lifting the exponent|نشان دهید|اثبات كنيد.*برای هر|for all integers|cauchy.*schwarz.*لte|schur|vieta jumping|pigeonhole|زیبا.*اثبات/)) return 'olympiad';

  // مالی
  if (q.match(/بهره|نرخ سود|تنزیل|ارزش فعلی|npv|irr|سرمایه‌گذاری|سود مرکب|وام|اقساط|annuity|bond|portfolio/)) return 'financial';

  // ریاضی محض — نشانه‌های formal
  if (q.match(/اثبات\s*کن|\bprove\b|قضیه|\btheorem\b|لِم|\blemma\b|همگرا|converge|ε-δ|epsilon.?delta|توپولوژی|topology|گروه.*(ابلی|محدود)|abstract algebra|آنالیز حقیقی|real analysis|مختلط.*آنالیز|complex analysis|مشتق.?پذیر.*تعریف|نامتناهی.*عدد اول|اعداد اول.*نامتناهی|اثبات.*اعداد|اعداد.*نامتناهی/)) return 'pure';

  // کاربردی — نشانه‌های فیزیک/مهندسی
  if (q.match(/فیزیک|physics|مهندسی|engineering|بهینه.?سازی|optimization|kkt|lagrang|روش عددی|numerical method|نیوتن.?رافسون|runge.?kutta|finite element|ode.*initial|معادله دیفرانسیل.*application|رشد جمعیت|population growth|انتقال حرارت|شبیه.?سازی/)) return 'applied';

  // مدرسه — ابتدایی/متوسطه
  if (q.match(/دبیرستان|کنکور|مدرسه|کلاس [۱-۹]|پایه [۱-۹]|سال [۱-۹]|دبستان|ابتدایی|مستطیل.*مساحت|مثلث.*محیط|مساحت.*مستطیل|محیط.*مثلث|اعداد طبیعی.*جمع|ضرب.*جدول|با طول.*عرض.*مساحت|محاسبه.*مساحت|پیدا کن.*مساحت/)) return 'school';

  return 'general';
}
