// src/services/mathstepsAdapter.js
// ════════════════════════════════════════════════════════════════
// Google's mathsteps (archived npm package — github.com/google/mathsteps,
// archived by Google 2024-08-29, no longer maintained but still installable
// and verified working) — used ONLY to enrich the step-by-step DISPLAY for
// simplify()/solveEquation() in symbolicEngine.js, never as the source of the
// final answer. sympy remains authoritative for correctness (see
// _trySympySimplify/_trySympySolve there); mathsteps shows the actual
// textbook-style manipulation chain (SUBTRACT_FROM_BOTH_SIDES,
// DIVIDE_FROM_BOTH_SIDES, FACTOR_DIFFERENCE_OF_SQUARES, ...) that sympy's
// solve()/simplify() don't expose — sympy only gives the final closed-form
// result, not the derivation. Fail-open everywhere: if mathsteps throws,
// returns no steps, or can't handle the expression (e.g. trig/calculus —
// it's pure algebraic manipulation only), callers just keep their existing,
// less detailed step text.
// ════════════════════════════════════════════════════════════════
import mathsteps from 'mathsteps';

// نگاشتِ changeType → متنِ خوانا (دوزبانه). فهرستِ کاملِ changeType ها از
// node_modules/mathsteps/lib/ChangeTypes.js گرفته شده؛ هرچه اینجا نباشد با
// _humanize() به‌صورتِ خودکار readable می‌شود (هیچ گامی بی‌صدا حذف نمی‌شود)
const CHANGE_TYPE_TEXT = {
  SIMPLIFY_ARITHMETIC: ['Simplify the arithmetic', 'ساده‌سازیِ محاسبه'],
  DIVISION_BY_NEGATIVE_ONE: ['Divide by -1', 'تقسیم بر ۱-'],
  DIVISION_BY_ONE: ['Divide by 1', 'تقسیم بر ۱'],
  MULTIPLY_BY_ZERO: ['Multiply by 0', 'ضرب در ۰'],
  REARRANGE_COEFF: ['Rearrange the coefficient', 'جابه‌جاییِ ضریب'],
  REMOVE_ADDING_ZERO: ['Remove adding 0', 'حذفِ جمعِ صفر'],
  REMOVE_EXPONENT_BY_ONE: ['Remove the exponent of 1', 'حذفِ توانِ ۱'],
  REMOVE_MULTIPLYING_BY_NEGATIVE_ONE: ['Simplify multiplying by -1', 'ساده‌سازیِ ضرب در ۱-'],
  REMOVE_MULTIPLYING_BY_ONE: ['Remove multiplying by 1', 'حذفِ ضرب در ۱'],
  RESOLVE_DOUBLE_MINUS: ['Resolve the double minus', 'حلِ منفیِ دوگانه'],
  COLLECT_AND_COMBINE_LIKE_TERMS: ['Combine like terms', 'ترکیبِ جمله‌هایِ مشابه'],
  COLLECT_LIKE_TERMS: ['Group like terms', 'گروه‌بندیِ جمله‌هایِ مشابه'],
  ADD_POLYNOMIAL_TERMS: ['Add like terms', 'جمعِ جمله‌هایِ مشابه'],
  MULTIPLY_COEFFICIENTS: ['Multiply the coefficients', 'ضربِ ضرایب'],
  MULTIPLY_POLYNOMIAL_TERMS: ['Multiply the terms', 'ضربِ جمله‌ها'],
  BREAK_UP_FRACTION: ['Split the fraction', 'تجزیه‌ی کسر'],
  CANCEL_TERMS: ['Cancel common terms', 'حذفِ جمله‌هایِ مشترک'],
  SIMPLIFY_FRACTION: ['Simplify the fraction', 'ساده‌سازیِ کسر'],
  SIMPLIFY_SIGNS: ['Simplify the signs', 'ساده‌سازیِ علامت‌ها'],
  FIND_GCD: ['Find the greatest common divisor', 'یافتنِ بزرگ‌ترین مقسوم‌علیهِ مشترک'],
  CANCEL_GCD: ['Cancel the greatest common divisor', 'حذفِ بزرگ‌ترین مقسوم‌علیهِ مشترک'],
  ADD_FRACTIONS: ['Add the fractions', 'جمعِ کسرها'],
  COMMON_DENOMINATOR: ['Find a common denominator', 'یافتنِ مخرجِ مشترک'],
  MULTIPLY_FRACTIONS: ['Multiply the fractions', 'ضربِ کسرها'],
  DISTRIBUTE: ['Distribute', 'توزیع (پخشِ ضرب)'],
  DISTRIBUTE_NEGATIVE_ONE: ['Distribute the negative sign', 'توزیعِ علامتِ منفی'],
  SIMPLIFY_TERMS: ['Simplify the terms', 'ساده‌سازیِ جمله‌ها'],
  EXPAND_EXPONENT: ['Expand the exponent', 'بازنویسیِ توان به‌صورتِ ضرب'],
  ABSOLUTE_VALUE: ['Evaluate the absolute value', 'محاسبه‌ی قدرمطلق'],
  CANCEL_EXPONENT_AND_ROOT: ['Cancel the root and exponent', 'حذفِ ریشه و توان'],
  NTH_ROOT_VALUE: ['Evaluate the root', 'محاسبه‌ی ریشه'],
  ADD_TO_BOTH_SIDES: ['Add to both sides', 'افزودن به دو طرف'],
  SUBTRACT_FROM_BOTH_SIDES: ['Subtract from both sides', 'کم‌کردن از دو طرف'],
  DIVIDE_FROM_BOTH_SIDES: ['Divide both sides', 'تقسیمِ دو طرف'],
  MULTIPLY_TO_BOTH_SIDES: ['Multiply both sides', 'ضربِ دو طرف'],
  MULTIPLY_BOTH_SIDES_BY_INVERSE_FRACTION: ['Multiply both sides by the reciprocal', 'ضربِ دو طرف در معکوس'],
  MULTIPLY_BOTH_SIDES_BY_NEGATIVE_ONE: ['Multiply both sides by -1', 'ضربِ دو طرف در ۱-'],
  SIMPLIFY_LEFT_SIDE: ['Simplify the left side', 'ساده‌سازیِ طرفِ چپ'],
  SIMPLIFY_RIGHT_SIDE: ['Simplify the right side', 'ساده‌سازیِ طرفِ راست'],
  SWAP_SIDES: ['Swap sides', 'جابه‌جاییِ دو طرف'],
  FIND_ROOTS: ['Find the roots', 'یافتنِ ریشه‌ها'],
  STATEMENT_IS_TRUE: ['This statement is always true', 'این عبارت همیشه درست است'],
  STATEMENT_IS_FALSE: ['This statement is never true', 'این عبارت هیچ‌وقت درست نیست'],
  FACTOR_SYMBOL: ['Factor out the common symbol', 'تجزیه‌ی عاملِ مشترک'],
  FACTOR_DIFFERENCE_OF_SQUARES: ['Factor as a difference of squares', 'تجزیه به‌صورتِ تفاضلِ مربعات'],
  FACTOR_PERFECT_SQUARE: ['Factor as a perfect square', 'تجزیه به‌صورتِ مربعِ کامل'],
  FACTOR_SUM_PRODUCT_RULE: ['Factor using the sum-product rule', 'تجزیه با روشِ حاصل‌جمع-حاصل‌ضرب'],
};

function _humanize(changeType, isEnglish) {
  const known = CHANGE_TYPE_TEXT[changeType];
  if (known) return isEnglish ? known[0] : known[1];
  const words = changeType.toLowerCase().replace(/_/g, ' ');
  return isEnglish ? words.charAt(0).toUpperCase() + words.slice(1) : words;
}

// mathsteps.simplifyExpression(exprString) fails open on its own (returns []
// on parse failure or when it has no applicable rule, e.g. trig/calculus) —
// we just mirror that contract with null instead of [].
export function getSimplifySteps(exprString, isEnglish = false) {
  let raw;
  try { raw = mathsteps.simplifyExpression(exprString); } catch { return null; }
  if (!Array.isArray(raw) || raw.length === 0) return null;
  return raw.map(s => {
    const label = _humanize(s.changeType, isEnglish);
    const after = s.newNode?.toString();
    return after ? `${label}: \\(${after}\\)` : label;
  });
}

const _CONCLUSIVE_CHANGE_TYPES = new Set(['FIND_ROOTS', 'STATEMENT_IS_TRUE', 'STATEMENT_IS_FALSE']);

// آیا آخرین گام واقعاً به یک نتیجه رسیده (متغیر تنها در یک طرف، یا یک
// changeType قطعی مثلِ FIND_ROOTS)؟ mathsteps فقط جبرِ خالص بلده — برایِ
// معادله‌ای که نیاز به ریشه‌ی مختلط/غیرِ-جبری داره، چند گام پیش می‌ره و بعد
// بی‌صدا متوقف می‌شه (مثلاً رویِ "x^2 = -1" برایِ x^2+1=0) — نمایشِ این ردِ
// نیمه‌کاره گمراه‌کننده‌ست (میره تا x^2=-1 و بعد جوابِ نهایی از جایِ دیگه‌ای
// می‌پره)، پس فقط وقتی گام‌ها را قبول می‌کنیم که واقعاً به نتیجه برسند
function _isConclusive(lastStep) {
  if (_CONCLUSIVE_CHANGE_TYPES.has(lastStep.changeType)) return true;
  const eq = lastStep.newEquation?.ascii?.();
  if (!eq) return false;
  return /^[a-zA-Z]\s*=\s*\S|\S\s*=\s*[a-zA-Z]$/.test(eq.trim());
}

// equationString باید شکلِ خامِ "lhs = rhs" را حفظ کرده باشد (نه فرمِ
// بازآرایی‌شده‌ی داخلیِ solveEquation مثلِ "(lhs)-(rhs)" که دیگر "=" ندارد)
export function getSolveSteps(equationString, isEnglish = false) {
  let raw;
  try { raw = mathsteps.solveEquation(equationString); } catch { return null; }
  if (!Array.isArray(raw) || raw.length === 0) return null;
  if (!_isConclusive(raw[raw.length - 1])) return null; // ردِ نیمه‌کاره — fail-open
  return raw.map(s => {
    const label = _humanize(s.changeType, isEnglish);
    const after = s.newEquation?.ascii?.();
    return after ? `${label}: \\(${after}\\)` : label;
  });
}

export default { getSimplifySteps, getSolveSteps };
