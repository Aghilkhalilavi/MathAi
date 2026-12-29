// src/services/numericVerify.js
// ════════════════════════════════════════════════════════════════
// Independent numeric check for definite integrals — catches AI
// hallucinated closed forms that the AI's own self-verify step
// (same model checking itself) fails to catch.
// ════════════════════════════════════════════════════════════════
import { createRequire } from 'module';
const require = createRequire(import.meta.url);
const math = require('mathjs');

const RELATIVE_TOLERANCE = 0.02; // 2%
const ABSOLUTE_TOLERANCE = 0.01;

// Extract the substring inside balanced {...} starting right after `openIdx` (index of the '{')
function extractBraced(str, openIdx) {
  if (str[openIdx] !== '{') return null;
  let depth = 0;
  for (let i = openIdx; i < str.length; i++) {
    if (str[i] === '{') depth++;
    else if (str[i] === '}') {
      depth--;
      if (depth === 0) return { content: str.slice(openIdx + 1, i), endIdx: i };
    }
  }
  return null;
}

// Extract either a braced {...} group or a single bare token (letter/digit/\command) starting at idx
function extractArg(str, idx) {
  if (str[idx] === '{') {
    const b = extractBraced(str, idx);
    return b ? { content: b.content, endIdx: b.endIdx } : null;
  }
  if (str[idx] === '\\') {
    const m = str.slice(idx).match(/^\\[a-zA-Z]+/);
    if (m) return { content: m[0], endIdx: idx + m[0].length - 1 };
    return null;
  }
  if (/[a-zA-Z0-9]/.test(str[idx] || '')) {
    return { content: str[idx], endIdx: idx };
  }
  return null;
}

// Replace all \frac{a}{b} (args may be braced or a single bare token) with (a)/(b)
function replaceFrac(s) {
  let out = s;
  let idx;
  while ((idx = out.indexOf('\\frac')) !== -1) {
    const numStart = idx + '\\frac'.length;
    const num = extractArg(out, numStart);
    if (!num) break;
    const den = extractArg(out, num.endIdx + 1);
    if (!den) break;
    const replacement = `(${replaceFrac(num.content)})/(${replaceFrac(den.content)})`;
    out = out.slice(0, idx) + replacement + out.slice(den.endIdx + 1);
  }
  return out;
}

function replaceSqrt(s) {
  let out = s;
  let idx;
  while ((idx = out.indexOf('\\sqrt{')) !== -1) {
    const start = idx + '\\sqrt'.length;
    const inner = extractBraced(out, start);
    if (!inner) break;
    out = out.slice(0, idx) + `sqrt(${replaceSqrt(inner.content)})` + out.slice(inner.endIdx + 1);
  }
  return out;
}

// \ln^3(1+x) / \sin^2 x  →  (log(1+x))^(3)
function replaceFnPowers(s) {
  const fnList = [
    [/\\ln\^\{?(\d+)\}?\(([^()]*)\)/g, /\\ln\^\{?(\d+)\}?\s*([a-zA-Z0-9]+)/g, 'log'],
    [/\\log\^\{?(\d+)\}?\(([^()]*)\)/g, /\\log\^\{?(\d+)\}?\s*([a-zA-Z0-9]+)/g, 'log10'],
    [/\\sin\^\{?(\d+)\}?\(([^()]*)\)/g, /\\sin\^\{?(\d+)\}?\s*([a-zA-Z0-9]+)/g, 'sin'],
    [/\\cos\^\{?(\d+)\}?\(([^()]*)\)/g, /\\cos\^\{?(\d+)\}?\s*([a-zA-Z0-9]+)/g, 'cos'],
    [/\\tan\^\{?(\d+)\}?\(([^()]*)\)/g, /\\tan\^\{?(\d+)\}?\s*([a-zA-Z0-9]+)/g, 'tan'],
  ];
  let out = s;
  for (const [reParen, reBare, js] of fnList) {
    out = out.replace(reParen, (_m, pow, inner) => `(${js}(${inner}))^(${pow})`);
    out = out.replace(reBare, (_m, pow, inner) => `(${js}(${inner}))^(${pow})`);
  }
  return out;
}

function replacePlainFns(s) {
  return s
    .replace(/\\ln\s*\(/g, 'log(')
    .replace(/\\ln\s*([a-zA-Z0-9]+)/g, 'log($1)')
    .replace(/\\log\s*\(/g, 'log10(')
    .replace(/\\log\s*([a-zA-Z0-9]+)/g, 'log10($1)')
    .replace(/\\sin/g, 'sin')
    .replace(/\\cos/g, 'cos')
    .replace(/\\tan/g, 'tan')
    .replace(/\\arctan/g, 'atan')
    .replace(/\\exp/g, 'exp');
}

function latexExprToMathjs(raw) {
  let e = raw;
  // پیدا شد ۲۰۲۶-۰۹-۰۹: وقتی عبارتِ زیرِ انتگرال با «\(...\)» یا «\[...\]»
  // (دلیمیترِ حالتِ ریاضیِ LaTeX) پیچیده شده — که خیلی رایجه، مخصوصاً وقتیِ
  // نمادِ فشرده‌ی یونیکد ∫₀¹ رو تست کردیم — این کاراکترهایِ خام می‌موندن
  // توی عبارت و math.compile روشون throw می‌کرد؛ چون اون throw توی
  // evalRaw's try/catch قورت داده می‌شه (نه توی parseDefiniteIntegral)،
  // نتیجه یه محاسبه‌ی بی‌صدا-غلط (همیشه ۰) بود، نه fail-openِ درست
  e = e.replace(/\\[[\]()]/g, '');
  e = e.replace(/\\left|\\right/g, '');
  e = e.replace(/\\,|\\!|\\;|\\:/g, ' ');
  e = e.replace(/\\cdot|\\times/g, '*');
  e = e.replace(/\\pi/g, 'pi');
  e = replaceFrac(e);
  e = replaceSqrt(e);
  e = replaceFnPowers(e);
  e = replacePlainFns(e);
  e = e.replace(/\^\{([^{}]+)\}/g, '^($1)');
  e = e.replace(/[{}]/g, '');
  e = e.trim();
  return e;
}

// یه کرانِ بازه رو (که ممکنه یه عددِ معمولی، \pi، یا بی‌نهایت باشه) به عددِ
// جاوااسکریپتی تبدیل می‌کنه — پیدا شد ۲۰۲۶-۰۹-۰۹ در حسابرسیِ زنده: قبلاً
// \infty اصلاً به این تابع نمی‌رسید (خودِ regexِ بالا بک‌اسلش رو از گروهِ
// کرانِ استخراجی کنار می‌ذاشت، پس \infty هیچ‌وقت capture نمی‌شد)، یعنی هر
// انتگرالِ ناسره با بازه‌یِ بی‌نهایت بی‌صدا parse نمی‌شد و چکِ عددی هیچ‌وقت
// روش اجرا نمی‌شد
function evalBound(raw) {
  const t = raw.trim();
  if (/^[+]?\\?infty$/.test(t) || t === '∞' || t === '+∞') return Infinity;
  if (/^-\\?infty$/.test(t) || t === '-∞') return -Infinity;
  return math.evaluate(latexExprToMathjs(t));
}

// بازه/کرانِ خام رو evaluate می‌کنه و اگه معتبر بود {expr,variable,a,b} نهایی
// رو می‌سازه — کدِ مشترکِ بینِ هر سه استراتژیِ parse زیر
function finishBounds(integrandRaw, variable, aRaw, bRaw) {
  if (!integrandRaw) return null;
  let a, b;
  try {
    a = evalBound(aRaw);
    b = evalBound(bRaw);
  } catch { return null; }
  // پیدا شد ۲۰۲۶-۰۹-۰۹: قبلاً هر دو کران باید متناهی می‌بودن — یعنی
  // انتگرال‌هایِ ناسره‌یِ خیلی رایج (∫₁^∞, ∫₋∞^0, ∫₋∞^∞) همیشه fail-open
  // می‌شدن، نه اینکه واقعاً چک بشن. فقط NaN/غیرِعددی رد می‌شه، بی‌نهایت مجازه
  if (typeof a !== 'number' || typeof b !== 'number' || isNaN(a) || isNaN(b) || a === b) return null;
  return { expr: latexExprToMathjs(integrandRaw), variable, a, b };
}

// استراتژیِ ۱: LaTeXِ استانداردِ \int_{a}^{b} ... d x (بازه‌ها می‌تونن
// braced یا bare باشن، متغیرِ دیفرانسیل با \, یا \mathrm{d} یا ساده)
function parseLatexIntegral(cleaned) {
  // پیدا شد ۲۰۲۶-۰۹-۰۹: گروه‌هایِ کرانِ پایین/بالا قبلاً صریحاً بک‌اسلش رو
  // exclude می‌کردن (`[^{}\s\\^]+`) — یعنی حتی اگه چکِ زیر بتونه بی‌نهایت رو
  // بفهمه، خودِ این regex اجازه نمی‌داد «\infty» اصلاً capture بشه. حالا
  // بک‌اسلش هم مجازه (فقط برایِ توکن‌هایِ کوتاهِ کران، بدونِ ریسکِ زیاد چون
  // با \s/{/} همچنان محدود می‌مونه)
  const m = cleaned.match(/\\int[a-zA-Z\\{}]*_\{?([^{}\s^]+)\}?\^\{?([^{}\s]+)\}?/);
  if (!m) return null;
  const [full, aRaw, bRaw] = m;
  const rest = cleaned.slice(cleaned.indexOf(full) + full.length);
  // \\,?\s*d — قبلاً بین \, و d فاصله مجاز نبود، ولی خروجی واقعی clarify() اغلب
  // «\, dx» با یک space صریح تولید می‌کند (نه «\,dx» چسبیده)، پس match شکست می‌خورد
  // پیدا شد ۲۰۲۶-۰۹-۰۸: \\?,? (نه \\,?) — بک‌اسلش هم اختیاری شد، چون
  // SymbolicAgent این تابع رو رویِ متنِ خامِ سوالِ کاربر صدا می‌زنه (نه فقط
  // LaTeXِ تمیزشده‌ی AI) — سوالِ خامِ تایپی معمولاً صرفاً «dx» ساده‌ست، بدونِ
  // هیچ بک‌اسلشی؛ این تغییر فقط match هایِ جدید اضافه می‌کنه، هیچ‌کدوم از
  // الگوهایِ قبلاً-موفق (`\, dx`، `\,dx`) رو نمی‌شکنه
  const diffMatch = rest.match(/\\mathrm\s*\{?\s*d\s*\}?\s*([a-zA-Z])|\\?,?\s*d\s*([a-zA-Z])\b/);
  if (!diffMatch) return null;
  const variable = diffMatch[1] || diffMatch[2] || 'x';
  return finishBounds(rest.slice(0, diffMatch.index).trim(), variable, aRaw, bRaw);
}

// استراتژیِ ۲: نمادِ فشرده‌ی یونیکد «∫₀¹» — مدل گاهی به‌جایِ \int_{}^{} از
// رقم‌هایِ زیرنویس/بالانویسِ یونیکد استفاده می‌کنه (مثلاً «∫₀¹ f(x) dx»).
// پیدا شد ۲۰۲۶-۰۹-۰۹ در حسابرسیِ زنده: قبلاً این فرمت اصلاً شناخته نمی‌شد
const SUB_DIGIT_MAP = { '₀':'0','₁':'1','₂':'2','₃':'3','₄':'4','₅':'5','₆':'6','₇':'7','₈':'8','₉':'9','₋':'-' };
const SUP_DIGIT_MAP = { '⁰':'0','¹':'1','²':'2','³':'3','⁴':'4','⁵':'5','⁶':'6','⁷':'7','⁸':'8','⁹':'9','⁻':'-' };
function parseUnicodeCompactIntegral(cleaned) {
  const subChars = Object.keys(SUB_DIGIT_MAP).join('');
  const supChars = Object.keys(SUP_DIGIT_MAP).join('');
  const m = cleaned.match(new RegExp(`∫([${subChars}]+)([${supChars}]+|∞)`));
  if (!m) return null;
  const aRaw = [...m[1]].map(c => SUB_DIGIT_MAP[c] ?? c).join('');
  const bRaw = m[2] === '∞' ? '\\infty' : [...m[2]].map(c => SUP_DIGIT_MAP[c] ?? c).join('');
  const rest = cleaned.slice(cleaned.indexOf(m[0]) + m[0].length);
  const diffMatch = rest.match(/\\mathrm\s*\{?\s*d\s*\}?\s*([a-zA-Z])|\\?,?\s*d\s*([a-zA-Z])\b/);
  if (!diffMatch) return null;
  const variable = diffMatch[1] || diffMatch[2] || 'x';
  return finishBounds(rest.slice(0, diffMatch.index).trim(), variable, aRaw, bRaw);
}

// استخراجِ محتوایِ داخلِ پرانتزِ متوازن، شروع از openIdx (اندیسِ خودِ «(») —
// همون الگویِ extractBraced بالا، فقط برایِ () به‌جایِ {}
function extractParenBalanced(str, openIdx) {
  if (str[openIdx] !== '(') return null;
  let depth = 0;
  for (let i = openIdx; i < str.length; i++) {
    if (str[i] === '(') depth++;
    else if (str[i] === ')') {
      depth--;
      if (depth === 0) return { content: str.slice(openIdx + 1, i), endIdx: i };
    }
  }
  return null;
}

// استراتژیِ ۳: متنِ سادهٔ تایپی «integral(... dx)» + بازه‌یِ جدا به‌شکلِ
// نامساوی‌زنجیره‌ای «۰<=x<=۱» یا «۱<=x<=infty» — دقیقاً همون سبکی که سوالِ
// خامِ کاربر (نه AI) معمولاً می‌نویسه. پیدا شد ۲۰۲۶-۰۹-۰۹ در حسابرسیِ زنده.
// پیدا شد ۲۰۲۶-۰۹-۰۹ (بعدِ اولین تلاش): عبارتِ زیرِ انتگرال تقریباً همیشه
// خودش پرانتزِ تودرتو داره (مثلِ «ln^3(1+x)»)، پس یه regexِ ساده‌ی
// «[^()]*» که هیچ پرانتزِ داخلی رو قبول نمی‌کنه همون اولین پرانتزِ تودرتو
// رو می‌شکنه — باید با شمارشِ عمق (extractParenBalanced) استخراج بشه
function parsePlainTextIntegral(cleaned) {
  const ineq = cleaned.match(/([+-]?(?:\d+(?:\.\d+)?|infty|\\infty|∞))\s*<=\s*[a-zA-Z]\s*<=\s*([+-]?(?:\d+(?:\.\d+)?|infty|\\infty|∞))/);
  if (!ineq) return null;
  const [, aRaw, bRaw] = ineq;
  const kw = cleaned.match(/integral\s*\(/i);
  if (!kw) return null;
  const braced = extractParenBalanced(cleaned, kw.index + kw[0].length - 1);
  if (!braced) return null;
  const diffSuffix = braced.content.match(/d\s*([a-zA-Z])\s*$/);
  if (!diffSuffix) return null;
  const integrandRaw = braced.content.slice(0, diffSuffix.index).trim();
  return finishBounds(bareFunctionsToLatex(integrandRaw), diffSuffix[1], aRaw, bRaw);
}

// پیدا شد ۲۰۲۶-۰۹-۰۹: سوالِ تایپیِ خام (نه LaTeXِ AI) اسمِ توابع رو بدونِ
// بک‌اسلش می‌نویسه («ln»، «lnx» بدونِ پرانتز به‌معنایِ ln(x)، «log»، «sqrt»)
// — pipelineِ موجودِ replaceFnPowers/replacePlainFns فقط نسخه‌یِ بک‌اسلش‌دار
// رو می‌شناسه (چون از خروجیِ تمیزشده‌ی AI میاد)، پس بدونِ این preprocessing
// «lnx» یه اسمِ متغیرِ ناشناخته برایِ mathjs بود و کلِ چک بی‌صدا fail-open
// می‌شد (نه false — واقعاً نمی‌تونست چک کنه). این preprocessing فقط رویِ
// همین مسیرِ متنِ ساده اعمال می‌شه، به pipelineِ اصلیِ LaTeX دست نمی‌زنه
function bareFunctionsToLatex(s) {
  // نکته: «sqrt(...)» عمداً دست‌نخورده می‌مونه — mathjs خودش این سینتکس رو
  // بومی می‌فهمه (بدونِ نیاز به بک‌اسلش)؛ تبدیلش به «\sqrt(» فقط می‌شکوندش،
  // چون replaceSqrt فقط «\sqrt{...}» (آکولاد) رو می‌شناسه، نه «\sqrt(...)»
  return s
    .replace(/\bln\^(\d+)\(/g, '\\ln^$1(')
    .replace(/\bln\(/g, '\\ln(')
    .replace(/\bln([a-zA-Z])/g, '\\ln($1)')
    .replace(/\blog\(/g, '\\log(')
    .replace(/\blog([a-zA-Z])/g, '\\log($1)');
}

function parseDefiniteIntegral(latex) {
  const cleaned = latex.replace(/\{?\\large\}?|\\displaystyle/g, '');
  return parseLatexIntegral(cleaned)
    || parseUnicodeCompactIntegral(cleaned)
    || parsePlainTextIntegral(cleaned);
}

// سیمپسونِ استانداردِ رویِ یک بازه‌ی متناهیِ [lo, hi] با تابعِ g (که خودِ
// caller مسئولِ ساختنشه — یا خودِ انتگرال‌ده، یا انتگرال‌دهِ جانشینی‌شده)
function simpsonFinite(g, lo, hi) {
  const n = 2000; // even, subintervals
  const h = (hi - lo) / n;
  let sum = g(lo + 1e-9) + g(hi - 1e-9);
  for (let i = 1; i < n; i++) {
    sum += (i % 2 === 0 ? 2 : 4) * g(lo + i * h);
  }
  return (h / 3) * sum;
}

// پیدا شد ۲۰۲۶-۰۹-۰۹ در حسابرسیِ زنده: این تابع اصلاً بازه‌ی بی‌نهایت رو
// نمی‌فهمید (h=(b-a)/n با b=Infinity بی‌معنی می‌شه) — ولی چون
// parseDefiniteIntegral زودتر برایِ \infty صراحتاً null برمی‌گردوند، این
// حالت هیچ‌وقت واقعاً بهش نمی‌رسید. حالا با جانشینیِ استانداردِ
// x = a + t/(1-t) (برایِ [a,∞))، بازه‌ی نیم‌بی‌نهایت به [0,1] تبدیل می‌شه —
// dx = dt/(1-t)²؛ برایِ (-∞,b] با x = b - t/(1-t) (قرینه)؛ برایِ (-∞,∞)
// حولِ صفر به دو تکه‌ی نیم‌بی‌نهایت تقسیم می‌شه
function numericIntegrate(expr, variable, a, b) {
  const fn = math.compile(expr);
  const evalRaw = (x) => {
    try {
      const v = fn.evaluate({ [variable]: x });
      return typeof v === 'number' && isFinite(v) ? v : 0;
    } catch { return 0; }
  };

  if (!isFinite(a) && !isFinite(b)) {
    return numericIntegrate(expr, variable, -Infinity, 0) + numericIntegrate(expr, variable, 0, Infinity);
  }
  if (!isFinite(b)) { // [a, ∞)
    const g = (t) => { const d = 1 - t; return evalRaw(a + t / d) / (d * d); };
    return simpsonFinite(g, 0, 1);
  }
  if (!isFinite(a)) { // (-∞, b]
    const g = (t) => { const d = 1 - t; return evalRaw(b - t / d) / (d * d); };
    return simpsonFinite(g, 0, 1);
  }
  return simpsonFinite(evalRaw, a, b); // بازه‌ی متناهیِ معمولی — رفتارِ اصلی، بدونِ تغییر
}

// Extract the AI's claimed numeric value: prefer numerically evaluating the boxed
// closed-form expression itself (the actual final answer), and only fall back to
// a bare "\approx <num>" / "≈ <num>" scan when boxed{} is missing or unevaluable.
//
// The \approx scan used to run FIRST, which was wrong: a solution's own
// "numeric verification" step often writes something like
// "A \approx 49 \times 3.14159... = 153.938" to spell out an intermediate
// decimal substitution — \approx there precedes a coefficient (49), not the
// final result (153.938), so grabbing "the number right after \approx" silently
// picked up the wrong value and flagged a CORRECT boxed answer (49\pi) as a
// false mismatch against the real numeric result.
export function extractClaimedValue(solutionLatex) {
  // Balanced-brace extraction (not a [^{}]+ regex) so nested constructs like
  // \boxed{\frac{1}{2}} or \boxed{\sqrt{2}+1} are captured in full instead of
  // truncating at the first inner '}'.
  const boxedIdx = solutionLatex.indexOf('\\boxed{');
  if (boxedIdx !== -1) {
    const braced = extractBraced(solutionLatex, boxedIdx + '\\boxed'.length);
    if (braced && !/\\zeta|\\Li\d|\\Gamma|\\psi\b/.test(braced.content)) {
      try {
        const expr = latexExprToMathjs(braced.content);
        const val = math.evaluate(expr);
        if (typeof val === 'number' && isFinite(val)) return val;
      } catch { /* fall through to \approx scan below */ }
    }
  }
  const approxMatches = [...solutionLatex.matchAll(/(?:\\approx|≈)\s*(-?\d+(?:\.\d+)?)/g)];
  if (approxMatches.length > 0) {
    return parseFloat(approxMatches[approxMatches.length - 1][1]);
  }
  return null;
}

// Main entry point. Returns null if the check couldn't be performed (fail-open —
// never blocks a normal solve, only flags a confirmed mismatch).
export function checkDefiniteIntegral(originalQuery, solutionLatex) {
  try {
    const parsed = parseDefiniteIntegral(originalQuery) || parseDefiniteIntegral(solutionLatex);
    if (!parsed) return null;

    const claimed = extractClaimedValue(solutionLatex);
    if (claimed === null) return null;

    const computed = numericIntegrate(parsed.expr, parsed.variable, parsed.a, parsed.b);
    if (!isFinite(computed)) return null;

    const diff = Math.abs(computed - claimed);
    const ok = diff <= ABSOLUTE_TOLERANCE || diff <= RELATIVE_TOLERANCE * Math.abs(computed);

    return { checked: true, ok, computed, claimed, diff };
  } catch {
    return null;
  }
}

// Extract the raw LaTeX content of \boxed{...} without evaluating it — used by
// symbolicCrossCheck.js to hand the exact (possibly symbolic, non-numeric)
// final-answer string to a sympy-based equivalence check.
export function extractBoxedLatex(solutionLatex) {
  const boxedIdx = solutionLatex.indexOf('\\boxed{');
  if (boxedIdx === -1) return null;
  const braced = extractBraced(solutionLatex, boxedIdx + '\\boxed'.length);
  return braced ? braced.content : null;
}

// Same LaTeX→expression normalization as extractClaimedValue's numeric path,
// but left as a plain-syntax expression string (converted to Python/sympy's `**`
// for power instead of mathjs's `^`) rather than evaluated to a lossy JS float.
export function latexExprToSympyStr(raw) {
  return latexExprToMathjs(raw).replace(/\^/g, '**');
}

export const _debug = { parseDefiniteIntegral, latexExprToMathjs, extractClaimedValue, numericIntegrate };
export default { checkDefiniteIntegral };
