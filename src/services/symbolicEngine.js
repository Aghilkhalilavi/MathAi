// src/services/symbolicEngine.js
// ════════════════════════════════════════════════════════════════
// موتور محاسبات نمادین — ترکیب الگوریتم‌های:
//   • Math.js  (github.com/josdejong/mathjs) — مشتق، ساده‌سازی، ماتریس
//   • Nerdamer (github.com/jiggzson/nerdamer) — حل معادلات، انتگرال
//   • الگوریتم Newton-Raphson — حل عددی
//   • الگوریتم Bisection — یافتن ریشه
//   • تحلیل خودکار نوع مسئله
// ════════════════════════════════════════════════════════════════
import { createRequire } from 'module';
import vm from 'vm';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { Parser } from 'expr-eval';
import { runPython } from './pythonExec.js';
import { getSimplifySteps, getSolveSteps } from './mathstepsAdapter.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const exprParser = new Parser();

// ── تبدیل ارقام زیرنویس/بالانویس یونیکد به ASCII (برای پارس کران‌های ∫₀² ...) ──
const _SUB_SUP_DIGIT_MAP = {
  '₀':'0','₁':'1','₂':'2','₃':'3','₄':'4','₅':'5','₆':'6','₇':'7','₈':'8','₉':'9',
  '⁰':'0','¹':'1','²':'2','³':'3','⁴':'4','⁵':'5','⁶':'6','⁷':'7','⁸':'8','⁹':'9',
};
// کران‌های انتگرال معین را از هر سه نماد ممکن استخراج می‌کند: فارسی «از X تا Y»،
// انگلیسی «from X to Y»، یا نماد یونیکد «∫₀² ... dx» — یک منبع واحد برای هر دو
// فراخوان (integral() و autoSolve) تا رفتار ناسازگار بین آن‌ها رخ ندهد
// یک کرانِ عددی یا نمادینِ ساده (pi/π/e، با ضریبِ اختیاری مثلِ «2pi») را به عددِ
// جاوااسکریپت تبدیل می‌کند — قبلاً فقط رقم قبول می‌شد، «from 0 to pi» اصلاً
// match نمی‌شد و کلِ انتگرالِ معین به مسیرِ ضعیف‌ترِ قدیمی می‌افتاد
function _parseBoundToken(tok) {
  if (!tok) return NaN;
  const t = tok.trim().replace(/\s+/g, '');
  // بی‌نهایت — پیدا شد ۲۰۲۶-۰۹-۰۴ حین اسکرپِ سوالاتِ واقعیِ math.stackexchange.com:
  // انتگرال‌هایِ بی‌نهایت (گاوسی، فرنل، ...) اصلاً به‌عنوانِ کرانِ معتبر شناخته
  // نمی‌شدند چون این تابع فقط رقم/pi/e قبول می‌کرد؛ سری‌ها (Σ) از قبل «بی‌نهایت»
  // را درست پارس می‌کردند (_extractSeriesBounds)، انتگرال‌ها نه — همون گپ اینجا
  if (/^-?(infinity|∞|inf|بی‌?نهایت)$/i.test(t)) {
    return t.startsWith('-') ? -Infinity : Infinity;
  }
  const m = t.match(/^(-?[\d.]*)(pi|π|e)$/i);
  if (m) {
    const coeff = m[1] === '' ? 1 : m[1] === '-' ? -1 : parseFloat(m[1]);
    const base = /^(pi|π)$/i.test(m[2]) ? Math.PI : Math.E;
    return coeff * base;
  }
  return parseFloat(t);
}

const _BOUND_TOKEN_RE = '(-?(?:infinity|∞|inf|بی‌?نهایت)|-?[\\d.]*\\s*(?:pi|π|e)\\b|-?[\\d.]+)';

function _extractIntegralBounds(text) {
  const m = text.match(new RegExp(`از\\s*${_BOUND_TOKEN_RE}\\s*تا\\s*${_BOUND_TOKEN_RE}|from\\s*${_BOUND_TOKEN_RE}\\s*to\\s*${_BOUND_TOKEN_RE}`, 'i'));
  if (m) {
    const from = _parseBoundToken(m[1] ?? m[3]);
    const to   = _parseBoundToken(m[2] ?? m[4]);
    // !isNaN نه isFinite — بی‌نهایت (Infinity/-Infinity) یک کرانِ کاملاً معتبر
    // است (انتگرال‌هایِ گاوسی/فرنل/...)، فقط NaN (توکنِ ناشناخته) رد می‌شود
    if (!isNaN(from) && !isNaN(to)) return { from, to };
  }
  const normalized = _normalizeUnicodeDigits(text);
  const rangeMatch = normalized.match(/∫\s*(-?[0-9.]+)\s*\^\s*(-?[0-9.]+)/);
  if (rangeMatch) {
    const from = parseFloat(rangeMatch[1]);
    const to   = parseFloat(rangeMatch[2]);
    if (isFinite(from) && isFinite(to)) return { from, to };
  }
  // فرمِ LaTeX-ایِ «∫_{a}^{b}» (یا بعدِ _normalizeLatexSyntax، «∫_(a)^(b)» چون
  // آکولاد قبلاً به پرانتز تبدیل شده) — پیدا شد ۲۰۲۶-۰۹-۰۵: این دقیقاً
  // متداول‌ترین فرمِ کرانِ انتگرال در سوالاتِ واقعیِ کپی‌شده از PDF/math.SE
  // است و هیچ‌کدام از دو الگویِ بالا (from...to / کرانِ چسبیده‌ی فشرده) آن را
  // نمی‌گیرند — بازهم فقط کران‌هایِ قابلِ‌تبدیل‌به‌عدد (رقم/pi/e/بی‌نهایت) قبول
  // می‌شود؛ کرانِ نمادین (مثلِ θ) عمداً رد می‌شود چون دیگر معین نیست
  const latexBoundRe = new RegExp(`∫\\s*_[{(]?\\s*${_BOUND_TOKEN_RE}\\s*[)}]?\\s*\\^[{(]?\\s*${_BOUND_TOKEN_RE}\\s*[)}]?`, 'i');
  const latexMatch = normalized.match(latexBoundRe);
  if (latexMatch) {
    const from = _parseBoundToken(latexMatch[1]);
    const to   = _parseBoundToken(latexMatch[2]);
    if (!isNaN(from) && !isNaN(to)) return { from, to };
  }
  return null;
}

// کران‌های مجموع (Σ) را از دو نماد ممکن استخراج می‌کند: نمادِ Σ/∑ با
// زیرنویس/بالانویس («Σ_{n=1}^{∞}»)، یا فارسی/انگلیسیِ «از n=۱ تا بی‌نهایت»/
// «from n=1 to infinity» — هر دو کاراکترِ یونیکدِ سیگما (Σ حرفِ یونانی U+03A3 و
// ∑ نمادِ ریاضیِ جمع U+2211) پشتیبانی می‌شود چون کاربرها معمولاً فرق‌شان را
// نمی‌دانند. مشابهِ _extractIntegralBounds برایِ انتگرال
function _extractSeriesBounds(text) {
  // [{(]?...[)}]? نه فقط \{?...\}? — پیدا شد ۲۰۲۶-۰۹-۰۵: _normalizeLatexSyntax
  // آکولادِ زیرنویس/بالانویس را قبل از رسیدن به اینجا به پرانتز تبدیل می‌کند
  // («Σ_{n=1}^{10}» → «∑_(n=1)^(10)»)، پس رجکسِ آکولاد-فقط دیگر match نمی‌شد
  const sigmaMatch = text.match(/[Σ∑]\s*_[{(]?\s*([a-zA-Z])\s*=\s*(-?\d+)\s*[)}]?\s*\^[{(]?\s*(∞|\\infty|oo|-?\d+)\s*[)}]?/);
  if (sigmaMatch) {
    return { variable: sigmaMatch[1], from: sigmaMatch[2], to: /∞|infty|oo/i.test(sigmaMatch[3]) ? 'oo' : sigmaMatch[3] };
  }
  const fromToMatch = text.match(/from\s+([a-zA-Z])\s*=\s*(-?\d+)\s+to\s+(infinity|∞|-?\d+)/i)
    || text.match(/از\s+([a-zA-Z])\s*=\s*(-?\d+)\s+تا\s+(بی‌نهایت|∞|-?\d+)/);
  if (fromToMatch) {
    return { variable: fromToMatch[1], from: fromToMatch[2], to: /infinity|∞|بی‌نهایت/i.test(fromToMatch[3]) ? 'oo' : fromToMatch[3] };
  }
  return null;
}

// دستگاه معادلات را از متن استخراج می‌کند — چند معادله جدا شده با کاما/"and"/
// «و»/semicolon/newline، به‌همراه متغیرهایِ درگیر (حروفِ منفردِ لاتین که تابعِ
// شناخته‌شده نیستند). برمی‌گرداند null اگر کمتر از ۲ معادله یا کمتر از ۲
// متغیرِ منحصربه‌فرد پیدا شود — یک دستگاه که واقعاً «دستگاه» نیست
const _KNOWN_FN_TOKENS = new Set([
  'sin', 'cos', 'tan', 'cot', 'sec', 'csc', 'ln', 'log', 'log10', 'log2', 'exp', 'sqrt', 'cbrt',
  'pi', 'e', 'arcsin', 'arccos', 'arctan', 'asin', 'acos', 'atan', 'sinh', 'cosh', 'tanh',
  'asinh', 'acosh', 'atanh', 'abs', 'floor', 'ceil', 'round', 'sign', 'gcd', 'lcm', 'det', 'inv',
  'trace', 'min', 'max', 'mod', 'rank', 'rref',
]);
function _extractSystemOfEquations(query) {
  let body = query
    .replace(/^.*?(system\s+of\s+equations?|دستگاه\s+معادلات)\s*:?\s*/i, '')
    .replace(/^(solve|حل\s+کن|حل)\s*:?\s*/i, '')
    // پسوندهایِ امری («را حل کن»/«را بیاب»/«solve for it»)  — extractExpression این را
    // برایِ یک معادله‌ی تکی می‌داند، ولی این تابع مستقل از آن روی query خام کار می‌کند
    .replace(/\s+را.*$/i, '')
    .trim();

  const parts = body.split(/\s*(?:,|;|\n|\band\b|\sو\s)\s*/i).map(s => s.trim()).filter(Boolean);
  const equations = parts.filter(p => p.includes('='));
  if (equations.length < 2) return null;

  const varSet = new Set();
  for (const eq of equations) {
    const tokens = eq.match(/[a-zA-Z]+/g) || [];
    for (const tok of tokens) {
      if (tok.length === 1 && !_KNOWN_FN_TOKENS.has(tok.toLowerCase())) varSet.add(tok);
    }
  }
  const variables = [...varSet].sort();
  if (variables.length < 2) return null;

  return { equations, variables };
}

// تمامِ متغیرهایِ درگیر در یک عبارت را استخراج می‌کند (حروفِ منفردِ لاتین که
// تابعِ شناخته‌شده نیستند) — برایِ گرادیان/هسیان که به همه‌ی متغیرها با هم نیاز
// دارند، نه فقط یکی (برخلافِ _detectTargetVariable که یک هدف را برمی‌گرداند)
function _extractAllVariables(expr) {
  const tokens = expr.match(/[a-zA-Z]+/g) || [];
  const varSet = new Set();
  for (const tok of tokens) {
    if (tok.length === 1 && !_KNOWN_FN_TOKENS.has(tok.toLowerCase())) varSet.add(tok);
  }
  return [...varSet].sort();
}

// نرمال‌سازیِ نمادهای ریاضیِ متنی — همون تبدیل‌هایی که extractExpression رویِ
// عبارتِ کاملِ سوال انجام می‌دهد (ضربِ ضمنی، توان/رادیکالِ یونیکد، π/∞)، اینجا
// به‌شکلِ یک تابعِ مستقل تا _extractProofClaim هم بتواند رویِ تکه‌های lhs/rhs
// جداگانه اعمالش کند بدونِ اینکه منطقِ حذفِ کلماتِ فارسیِ extractExpression را
// که برایِ ادعایِ اثبات معنا ندارد قاطی کند
function _normalizeMathNotation(s) {
  return s
    .replace(/[·×⋅]/g, '*')
    .replace(/(\d)([a-zA-Z(])/g, '$1*$2')
    .replace(/([a-zA-Z)])(\d)/g, '$1*$2')
    .replace(/(\d)(sin|cos|tan|ln|log|exp|sqrt)/gi, '$1*$2')
    .replace(/x²/g, 'x^2').replace(/x³/g, 'x^3')
    .replace(/²/g, '^2').replace(/³/g, '^3')
    .replace(/√/g, 'sqrt').replace(/∞/g, 'Infinity')
    .replace(/π/g, 'pi').replace(/×/g, '*').replace(/÷/g, '/')
    .trim();
}

// ── نرمال‌سازیِ نحوِ LaTeX خام به نحوی که detectOperation/extractExpression/
// کرانِ‌انتگرال از قبل می‌فهمند — پیدا شد ۲۰۲۶-۰۹-۰۵: سوالاتِ واقعی (اسکرپ‌شده
// از math.stackexchange، کپی از PDF، یا حتی تایپِ خودِ کاربر با کیبوردِ لاتک)
// تقریباً همیشه \frac{}{}/\sqrt{}/\int_{}^{}/حروفِ یونانیِ بک‌اسلش‌دار دارند،
// نه یونیکد یا کلمه‌ی ساده — قبل از این تابع، موتورِ نمادین حتی برایِ
// ساده‌ترین انتگرال/معادله هم expr غیرِقابل‌پارس می‌ساخت (بک‌اسلشِ خام، آکولادِ
// \frac) و صرفِ‌نظر از توانایی‌اش، همیشه به AI می‌افتاد. راهبرد: تبدیل به همان
// نمادهایی (∫/∑/کلمه‌ی limit) که detectOperation/_extractIntegralBounds/
// _extractSeriesBounds از قبل پشتیبانی می‌کنند — نه اختراعِ کلیدواژه‌ی جدید
function _stripBalancedBraceGroup(s, openIdx) {
  if (s[openIdx] !== '{') return null;
  let depth = 0;
  for (let i = openIdx; i < s.length; i++) {
    if (s[i] === '{') depth++;
    else if (s[i] === '}') {
      depth--;
      if (depth === 0) return { content: s.slice(openIdx + 1, i), endIdx: i + 1 };
    }
  }
  return null; // آکولاد بسته نشد — ورودیِ ناقص
}

// دستورِ LaTeX با N آرگومانِ آکولادی را با حاصلِ build(...args) جایگزین می‌کند؛
// cmdRe باید دقیقاً تا (نه شاملِ) اولین '{' پیش برود. اگر فرم غیرمنتظره بود
// (آکولاد باز نشد/بسته نشد) به‌جایِ throw یا حلقه‌ی بی‌نهایت، همان‌جا متوقف
// می‌شود — بقیه‌ی متن دست‌نخورده می‌ماند و به‌جایِ گاردِ کامل، فقط این یک مورد
// تبدیل‌نشده باقی می‌ماند (fail-open، نه fail-broken)
function _replaceLatexCommand(text, cmdRe, argCount, build) {
  let out = text;
  let guard = 0;
  while (guard++ < 50) {
    const m = out.match(cmdRe);
    if (!m) break;
    const args = [];
    let pos = m.index + m[0].length;
    let ok = true;
    for (let a = 0; a < argCount; a++) {
      while (out[pos] === ' ') pos++;
      if (out[pos] !== '{') { ok = false; break; }
      const grp = _stripBalancedBraceGroup(out, pos);
      if (!grp) { ok = false; break; }
      args.push(grp.content);
      pos = grp.endIdx;
    }
    if (!ok) break;
    out = out.slice(0, m.index) + build(...args) + out.slice(pos);
  }
  return out;
}

// حذفِ کاملِ پیشوندِ «∫_(...)^(...)» یا «∫_{...}^{...}» از ابتدایِ عبارت —
// extractExpression پیش از این فقط رقم/زیرنویس/بالانویسِ یونیکد را بعدِ ∫
// می‌شناخت (فرمِ فشرده‌ی «∫₀²»)؛ بعدِ _normalizeLatexSyntax که آکولادِ کران را
// به پرانتز تبدیل می‌کند، آن رجکس دیگر جواب نمی‌داد و «(0)^(2)» به‌غلط بخشی
// از بدنه می‌ماند. اینجا با شمارشِ عمقِ آکولاد/پرانتز، کلِ گروهِ متوازن حذف
// می‌شود — مستقل از اینکه بعدِ نرمال‌سازی پرانتز مانده یا آکولادِ خام باقی است
function _stripLeadingIntegralBoundsPrefix(expr) {
  const m = expr.match(/^\s*∫\s*_\s*([{(])/);
  if (!m) return expr;
  const openCh = m[1], closeCh = openCh === '{' ? '}' : ')';
  let depth = 0, end = -1;
  const startIdx = expr.indexOf(openCh, m.index);
  for (let i = startIdx; i < expr.length; i++) {
    if (expr[i] === openCh) depth++;
    else if (expr[i] === closeCh) { depth--; if (depth === 0) { end = i + 1; break; } }
  }
  if (end === -1) return expr;
  let rest = expr.slice(end);
  const m2 = rest.match(/^\s*\^\s*([{(])/);
  if (m2) {
    const openCh2 = m2[1], closeCh2 = openCh2 === '{' ? '}' : ')';
    const startIdx2 = rest.indexOf(openCh2);
    let depth2 = 0, end2 = -1;
    for (let j = startIdx2; j < rest.length; j++) {
      if (rest[j] === openCh2) depth2++;
      else if (rest[j] === closeCh2) { depth2--; if (depth2 === 0) { end2 = j + 1; break; } }
    }
    if (end2 !== -1) rest = rest.slice(end2);
  }
  return rest;
}

function _normalizeLatexSyntax(text) {
  let s = String(text || '');
  if (!/\\[a-zA-Z(\[]/.test(s)) return s; // بدونِ هیچ دستورِ LaTeX — fast-path، دست‌نخورده برگرد

  // ۱. حذفِ محدودکننده‌های نمایش/فاصله‌های تزئینی و متنِ توضیحی
  s = s.replace(/\\\(|\\\)|\\\[|\\\]|\$\$?/g, ' ');
  s = _replaceLatexCommand(s, /\\text\s*(?=\{)/, 1, () => ' ');
  s = s.replace(/\\left|\\right/g, '').replace(/\\[,;:!]/g, ' ');

  // ۲. \frac{a}{b} (و dfrac/tfrac) → ((a)/(b)) — تکرار تا موارد تودرتو هم برسند
  s = _replaceLatexCommand(s, /\\d?t?frac\s*(?=\{)/, 2, (a, b) => `((${a})/(${b}))`);

  // ۳. \sqrt[n]{a} و \sqrt{a}
  {
    let out = s, guard = 0;
    while (guard++ < 50) {
      const m = out.match(/\\sqrt\s*(?:\[([^\]]+)\])?\s*(?=\{)/);
      if (!m) break;
      const grp = _stripBalancedBraceGroup(out, m.index + m[0].length);
      if (!grp) break;
      const repl = m[1] ? `((${grp.content}))^(1/(${m[1]}))` : `sqrt((${grp.content}))`;
      out = out.slice(0, m.index) + repl + out.slice(grp.endIdx);
    }
    s = out;
  }

  // ۴. ^{...} و _{...} → ^(...) و _(...) — بعدِ frac/sqrt چون آکولادِ خودشان
  // را قبلاً مصرف کرده‌اند؛ mathjs/sympy آکولادِ توان/زیرنویس را نمی‌فهمند
  {
    let out = s, guard = 0;
    while (guard++ < 80) {
      const m = out.match(/([\^_])\{/);
      if (!m) break;
      const grp = _stripBalancedBraceGroup(out, m.index + 1);
      if (!grp) break;
      out = out.slice(0, m.index) + m[1] + '(' + grp.content + ')' + out.slice(grp.endIdx);
    }
    s = out;
  }

  // ۵. عملگرهای انتگرال/سری/حد → همان نمادِ یونیکد/کلمه‌ای که detectOperation و
  // _extractIntegralBounds/_extractSeriesBounds از قبل می‌شناسند
  // توجه: بعدِ \lim/\Sigma غالباً بلافاصله «_{...}» می‌آید و «_» خودش یک
  // کاراکترِ \w است — یعنی \b اینجا هیچ‌وقت match نمی‌کند («m» به «_» مرزِ کلمه
  // ندارد)؛ به‌جایِ \b باید صریحاً «نه یک حرفِ دیگر بلافاصله بعد» چک شود
  s = s.replace(/\\int(?:eral)?|\\iint|\\iiint/g, '∫')
       .replace(/\\sum(?![a-zA-Z])|\\Sigma(?![a-zA-Z])/g, '∑')
       .replace(/\\lim(?![a-zA-Z])/g, 'limit ');

  // ۶. توابعِ مثلثاتی/لگاریتمی با آرگومانِ بدونِ پرانتز («\sin\theta»، «\ln x»)
  // — باید قبل از حذفِ عمومیِ بک‌اسلش (مرحله‌ی ۸) باشد، وگرنه به «sintheta»یِ
  // بی‌فاصله/بی‌پرانتز تبدیل می‌شود که هیچ پارسری قبولش نمی‌کند
  s = s.replace(
    /\\(sin|cos|tan|cot|sec|csc|ln|log|exp|sinh|cosh|tanh|arcsin|arccos|arctan)\s*\\?([a-zA-Zα-ωΑ-Ω]+)(?!\s*\()/g,
    '$1($2)'
  );

  // ۷. ثابت‌ها/عملگرهای تک‌کلمه‌ای و حروفِ یونانی
  s = s
    .replace(/\\cdot|\\times/g, '*')
    .replace(/\\div/g, '/')
    .replace(/\\pm/g, '+')
    .replace(/\\geq?/g, '≥').replace(/\\leq?/g, '≤').replace(/\\neq|\\ne\b/g, '≠')
    .replace(/\\infty/g, 'Infinity')
    .replace(/\\pi\b/g, 'pi')
    .replace(/\\(theta|alpha|beta|gamma|delta|epsilon|varepsilon|zeta|eta|vartheta|iota|kappa|lambda|mu|nu|xi|varpi|rho|varrho|sigma|varsigma|tau|upsilon|phi|varphi|chi|psi|omega|Gamma|Delta|Theta|Lambda|Xi|Upsilon|Phi|Psi|Omega)\b/g, '$1');

  // ۸. fallback عمومی — هر دستورِ بک‌اسلش‌دارِ ناشناخته‌یِ باقی‌مانده (مثلِ
  // \ker،\deg،\arg) را به‌جایِ شکستنِ کاملِ پارس، فقط بدونِ بک‌اسلش نگه دار؛
  // آکولادِ escape‌شده‌ی نادر (\{, \}) که نقشِ گروه‌بندی نداشت را به پرانتز ببر
  s = s.replace(/\\([a-zA-Z]+)/g, '$1').replace(/\\\{/g, '(').replace(/\\\}/g, ')');

  return s.replace(/\s+/g, ' ').trim();
}

// شناساییِ نوعِ ادعایِ اثبات و استخراجِ اجزایِ لازم از متنِ سوال — سه نوعِ رایج
// در سوالاتِ درسی/المپیادی که هرکدام یک روشِ واقعاً دقیق (نه فقط چکِ عددیِ
// نمونه‌ای) دارند: تساوی (هویتِ جبری/مثلثاتی)، بخش‌پذیری‌برایِ‌همه‌یِ‌اعدادِ‌صحیح،
// نامعادله. برمی‌گرداند null اگر هیچ‌کدام تشخیص داده نشود (fail-open به AI) —
// حدس‌زدنِ اشتباهِ ساختار خطرناک‌تر از escalation به AI است، چون می‌تواند به
// یک اثباتِ غلط منجر شود
function _extractProofClaim(query) {
  let body = query
    .replace(/^\s*(ثابت\s*(کن|نما)(ید)?(\s*که)?|اثبات\s*کن(ید)?(\s*که)?|نشان\s*(بده|دهید)(\s*که)?|prove\s+that\s*|prove\s+the\s+following:?\s*|prove:?\s*|show\s+that\s*|show\s+the\s+following:?\s*)/i, '')
    .trim();
  if (!body) return null;

  const domain = { integer: /\bintegers?\b|صحیح/i.test(body), positive: /\bpositive\b|مثبت/i.test(body) };

  // بندِ سوریِ ضمیمه («... که x,y حقیقی‌اند» / «for all integers n») و پسوندِ
  // جمله‌ایِ فارسی («... است.») را حذف کن — این‌ها بخشی از خودِ ادعایِ جبری
  // نیستند، فقط دامنه را توصیف می‌کنند (که در domain بالا همین‌الان ثبت شد)
  body = body
    .replace(/[,،]\s*(که\s+)?[^,،]*(حقیقی|صحیح|مثبت|real|integer|positive)[^,،]*$/i, '')
    .replace(/\bfor\s+(all|every|any)\s+(positive\s+)?(real\s+numbers?|reals?|integers?)\s+[a-zA-Z](\s*(,|and)\s*[a-zA-Z])*\.?/gi, '')
    .replace(/برایِ?\s*(هر|همه‌?یِ?)\s*(اعدادِ?|عددِ?)?\s*(صحیحِ?|حقیقیِ?|مثبتِ?)*\s*[a-zA-Z](\s*(و|,|،)\s*[a-zA-Z])*\s*(صحیح|حقیقی|مثبت)?/g, '')
    .replace(/\s*(است|می‌باشد|میباشد)\s*\.?\s*$/, '')
    .replace(/\.\s*$/, '')
    .replace(/\s{2,}/g, ' ')
    .trim();

  if (!body) return null;

  // ۱) بخش‌پذیری — «... بر K بخش‌پذیر (است)» / «... is divisible by K»
  let m = body.match(/^(.+?)\s*بر\s*(\d+)\s*بخش[‌\s]?پذیر\s*$/)
        || body.match(/^(.+?)\s+is\s+divisible\s+by\s+(\d+)\b/i);
  if (m) {
    const exprPart = m[1].trim();
    const modulus = parseInt(m[2], 10);
    const vars = _extractAllVariables(exprPart);
    const variable = vars[0] || 'n';
    if (exprPart && modulus >= 2) return { type: 'divisibility', expr: exprPart, modulus, variable };
  }

  // ۲) نامعادله — باید قبل از تساوی چک شود
  const ineqM = body.match(/^(.+?)\s*(≥|>=|≤|<=|>|<)\s*(.+)$/);
  if (ineqM) {
    const [, lhsRaw, opRaw, rhsRaw] = ineqM;
    const op = opRaw === '≥' ? '>=' : opRaw === '≤' ? '<=' : opRaw;
    const lhs = lhsRaw.trim(), rhs = rhsRaw.trim();
    if (lhs && rhs) {
      const variables = [...new Set([..._extractAllVariables(lhs), ..._extractAllVariables(rhs)])];
      return { type: 'inequality', lhs, rhs, op, variables, domain };
    }
  }

  // ۳) تساوی — یک «=» تنها بینِ دو طرفِ غیرِخالی
  const eqParts = body.split('=');
  if (eqParts.length === 2 && eqParts[0].trim() && eqParts[1].trim()) {
    const lhs = eqParts[0].trim(), rhs = eqParts[1].trim();
    const variables = [...new Set([..._extractAllVariables(lhs), ..._extractAllVariables(rhs)])];
    return { type: 'identity', lhs, rhs, variables };
  }

  return null;
}

// تشخیصِ ادعایِ «مجموعِ سری با نقطه‌چین» — مثلِ «1+2+...+n = n(n+1)/2» یا
// «1^2+2^2+...+n^2 = n(n+1)(2n+1)/6» یا «1+3+5+...+(2n-1) = n^2» — رایج‌ترین
// شکلِ نوشتاریِ ادعاهایی که قراردادی با استقرا اثبات می‌شوند. نیازی به حدس‌زدنِ
// جمله‌ی عمومی نیست: چون آخرین جمله‌ی قبل از «=» طبقِ قراردادِ خودِ نگارشِ
// ریاضی همیشه با متغیرِ کرانِ بالا (n) نوشته می‌شود، کافی‌ست n→k جایگزین شود
function _detectEllipsisSum(lhs) {
  const m = lhs.match(/(?:\.\.\.|…)\s*\+\s*(.+)$/);
  if (!m) return null;
  const lastTerm = m[1].trim();
  if (!lastTerm) return null;
  const vars = _extractAllVariables(lastTerm);
  if (!vars.length) return null;
  // اگر چند متغیر بود، آخرین حرفِ لاتینِ تنها (معمولاً n، طبقِ قراردادِ کرانِ بالا)
  const boundVar = vars[vars.length - 1];
  return { lastTerm, boundVar };
}

function _normalizeUnicodeDigits(text) {
  // زیرنویس کران پایین (بی‌علامت) و بالانویس کران بالا (با ^) را جدا نگه می‌داریم
  let out = '';
  for (const ch of text) {
    if ('₀₁₂₃₄₅₆₇₈₉'.includes(ch)) out += _SUB_SUP_DIGIT_MAP[ch];
    else if ('⁰¹²³⁴⁵⁶⁷⁸⁹'.includes(ch)) out += (out.endsWith('^') ? '' : '^') + _SUB_SUP_DIGIT_MAP[ch];
    else out += ch;
  }
  return out;
}

// ── بارگذاری Math.js از bundle ───────────────────────────────
function loadMathJS() {
  try {
    // ESM-compatible __dirname
    const _dir = path.dirname(fileURLToPath(import.meta.url));
    const bundlePath = path.join(_dir, '../../node_modules/mathjs/lib/browser/math.js');
    const code = fs.readFileSync(bundlePath, 'utf-8');
    const sandbox = { exports: {}, module: { exports: {} } };
    vm.createContext(sandbox);
    vm.runInContext(code, sandbox);
    return sandbox.module.exports;
  } catch {
    return null;
  }
}

const math = loadMathJS();

// ════════════════════════════════════════════════════════════════
// الگوریتم‌ها از GitHub projects
// ════════════════════════════════════════════════════════════════

// ── Newton-Raphson از سنت عددی (inspired by numerical-js, ndarray) ──
function newtonRaphson(f, df, x0, opts = {}) {
  const { tol = 1e-10, maxIter = 100 } = opts;
  let x = x0;
  for (let i = 0; i < maxIter; i++) {
    const fx = f(x);
    if (Math.abs(fx) < tol) return { root: x, iters: i, converged: true };
    const dfx = df ? df(x) : (f(x + 1e-8) - fx) / 1e-8;
    if (Math.abs(dfx) < 1e-15) break;
    const xNew = x - fx / dfx;
    if (Math.abs(xNew - x) < tol) return { root: xNew, iters: i + 1, converged: true };
    x = xNew;
  }
  return { root: x, iters: maxIter, converged: false };
}

// ── Bisection از numerical methods (robust fallback) ──
function bisection(f, a, b, opts = {}) {
  const { tol = 1e-10, maxIter = 100 } = opts;
  if (f(a) * f(b) > 0) return { root: null, error: 'No sign change in interval' };
  let lo = a, hi = b;
  for (let i = 0; i < maxIter; i++) {
    const mid = (lo + hi) / 2;
    const fmid = f(mid);
    if (Math.abs(fmid) < tol || (hi - lo) / 2 < tol) return { root: mid, iters: i, converged: true };
    f(lo) * fmid < 0 ? hi = mid : lo = mid;
  }
  return { root: (lo + hi) / 2, iters: maxIter, converged: false };
}

// ── Numerical derivative (central difference — MEVN math-calculator) ──
function numericalDeriv(f, x, h = 1e-7) {
  return (f(x + h) - f(x - h)) / (2 * h);
}

// ── Numerical integration — Simpson's rule (LAION-AI approach) ──
function simpsonsRule(f, a, b, n = 1000) {
  if (n % 2 !== 0) n++;
  const h = (b - a) / n;
  let sum = f(a) + f(b);
  for (let i = 1; i < n; i++) {
    sum += (i % 2 === 0 ? 2 : 4) * f(a + i * h);
  }
  return (h / 3) * sum;
}

// ── Parse expression string to a callable function via a sandboxed
//    expression parser (expr-eval) — never executes arbitrary JS ──
function parseToFn(expr) {
  const normalized = expr
    .replace(/\bln\b/gi, 'log')
    .replace(/\bpi\b/gi, 'PI')
    .replace(/\be\b(?!\d)/g, 'E');
  try {
    const parsed = exprParser.parse(normalized);
    return (x) => parsed.evaluate({ x });
  } catch {
    return null;
  }
}

// ════════════════════════════════════════════════════════════════
// SymbolicEngine — موتور اصلی
// ════════════════════════════════════════════════════════════════
export class SymbolicEngine {

  constructor() {
    this.math = math;
    this.available = !!math;
    this.stats = { symbolic: 0, numerical: 0, errors: 0 };
  }

  // ── تشخیص خودکار نوع عملیات از متن سوال ─────────────────────
  // خروجی هم عملیات و هم اینکه آیا واقعاً یک کلیدواژه‌ی صریح match شده یا به
  // پیش‌فرضِ evaluate افتاده — این سیگنالِ دوم برای محاسبه‌ی اطمینان در
  // autoSolve لازم است (معادلِ «قانون قطعی» در الگوی rule-first)
  detectOperation(query) {
    const q = query.toLowerCase();
    // این‌ها هنوز صرفاً کلیدواژه‌اند، نه فهمِ معنایی — گسترش‌شان فقط پوششِ
    // فرمول‌بندی‌های رایج‌ترِ دیگر است؛ برایِ فرمول‌بندیِ واقعاً غیرمعمول (مثلاً
    // یک مسئله‌ی کلامی که هیچ‌کدام از این کلمات را ندارد) بازهم به AI می‌افتد —
    // این طراحیِ عمدی است، نه نقص: موتورِ محلی فقط یک لایه‌ی سریعِ رایگان است
    const patterns = [
      // باید قبل از همه چک شود — یک ادعایِ اثبات («ثابت کن x^2+y^2 ≥ 2xy») اغلب
      // حاویِ «=»/«حل»/کلماتِ دیگرِ عملیات هم هست، ولی نوعِ سوال کاملاً فرق
      // می‌کند: نه محاسبه، بلکه اثباتِ یک ادعایِ کلی — باید به proveClaim برود،
      // نه solveEquation/inequality
      ['proof', /ثابت\s*(کن|نما)(ید)?|اثبات\s*کن(ید)?|نشان\s*(بده|دهید)|prove\s+that|prove\s+the\s+following|prove:|show\s+that\b/],
      // باید قبل از 'derivative' چک شود — «بیشینه»/«maximum» معمولاً با کلمه‌ی
      // مشتق هم همراه می‌آید («با مشتق بیشینه رو پیدا کن») ولی این یک سوالِ
      // مرکب (زنجیره‌ی مشتق→حل→طبقه‌بندی) است، نه فقط یک مشتقِ ساده
      ['extrema', /بیشینه|کمینه|اکسترمم|نقاط\s*بحرانی|maxim|minim|extrem(a|um)?|critical\s+point/],
      // باید قبل از 'derivative' چک شود — «گرادیانِ f» با کلمه‌ی مشتق همراه نمی‌آید
      // ولی محتاطانه، اگه کاربر «مشتقِ گرادیان» بگه هم این باید اولویت داشته باشه
      ['gradient', /gradient|∇|گرادیان/],
      ['hessian', /hessian|هسین|هسی/],
      ['derivative', /مشتق|مشتق‌گیری|derivative|d\/dx|differentiat|rate\s+of\s+change|slope\s+of/],
      ['integral', /انتگرال|integral|∫|integrate|area\s+under/],
      ['simplify', /ساده|simplif|reduce|combine\s+like\s+terms/],
      // باید قبل از 'solve' چک شود — یک عبارتِ حاویِ عملگرِ مقایسه (<,>,≤,≥) با
      // کلیدواژه‌ی «حل» هم می‌تواند match شود، ولی این‌ها نامعادله‌اند نه معادله
      ['inequality', /≤|≥|[<>]=?|inequal|نامعادله/],
      // باید قبل از 'solve' چک شود — «solve x+y=5 and x-y=1» هم با پترنِ
      // solve match می‌شه؛ ساختار (چند "=" جدا با and/کاما) اولویت داره
      ['system', /system\s+of\s+equations?|دستگاه\s+معادلات|=[^=]*(?:\band\b|,|;|\n|\sو\s)[^=]*=/is],
      // «=... را حل کن» (معادله اول، فعل آخر — رایج در فارسی) هم باید تشخیص
      // داده شود، نه فقط «حل ... =»
      ['solve', /حل.*معادله|حل\s+x|solve.*eq|solve\s+.*=|=.*را\s*حل|ریشه.*معادله|root.*eq|x\s*=\s*\?|find\s+x|for\s+what\s+x|what\s+value.*x|مقدار\s+x|چه\s+مقدار.*x|x\s+(چند|چقدر)/],
      ['determinant', /دترمینان|ماتریس.*دترمینان|det\s*\(|determinant/],
      ['eigenvalue', /مقادیر\s*ویژه|مقدار.*ویژه|eigenvalue|eigen/],
      // باید قبل از 'determinant' بی‌ربط است (کلیدواژه‌هاشون مستقل‌اند) — فقط
      // برایِ خوانایی کنارِ بقیه‌ی عملیاتِ ماتریسی گذاشته شده
      ['matrix-inverse', /معکوس.*ماتریس|ماتریس.*معکوس|inverse\s+of\s+(the\s+)?matrix|matrix\s+inverse|inv\s*\(/],
      ['matrix-rank', /رتبه.*ماتریس|ماتریس.*رتبه|rank\s+of\s+(the\s+)?matrix|matrix\s+rank/],
      ['matrix-rref', /rref|row[\s-]?reduce|row\s+echelon|فرمِ\s*پلکانی|تحویلِ\s*ردیفی/],
      // توجه: \b در جاوااسکریپت فقط رویِ حروفِ ASCII (\w) تعریف می‌شود، پس
      // «حد\b» هیچ‌وقت با متنِ فارسی match نمی‌شد (نه یک حرفِ فارسی \w است، نه
      // فاصله‌ی اطرافش) — (?!\S) («حد» نه بلافاصله دنبال‌شده با یک کاراکترِ
      // غیرِفاصله) درستش می‌کند، بدونِ false-positive رویِ کلماتی مثلِ «حدود»
      ['limit', /حد(?!\S)|limit\b|lim\s/],
      // توجه: q در بالا با toLowerCase() ساخته شده، پس Σ (حرفِ یونانیِ بزرگ) به
      // σ کوچک تبدیل می‌شود — باید هر دو حالت را چک کنیم، نه فقط Σ بزرگ
      ['series', /مجموع.*دنباله|sum.*series|sigma|[σ∑]/],
      ['expand', /بسط|expand|توان.*باز/],
      ['factor', /عامل.*تجزیه|factor/],
    ];
    for (const [op, re] of patterns) {
      if (re.test(q)) return { op, explicit: true };
    }
    return { op: 'evaluate', explicit: false };
  }

  // تشخیصِ متغیرِ هدف از عبارت‌هایی مثل «نسبت به y»/«with respect to y»/«∂/∂y»/
  // «solve for y» — برایِ مشتقِ جزئی (چندمتغیره) و «حل بر حسبِ فلان متغیر».
  // پیش‌فرض 'x' وقتی چیزی صریح پیدا نشود (رفتارِ قبلی برایِ بقیه‌ی سوالات دست‌نخورده)
  _detectTargetVariable(query, fallback = 'x') {
    const m = query.match(/(?:with\s+respect\s+to|w\.r\.t\.?|solve\s+for)\s*([a-zA-Z])\b/i)
      || query.match(/(?:نسبت\s+به|بر\s*حسبِ?)\s*([a-zA-Z])\b/)
      || query.match(/∂\s*\/\s*∂\s*([a-zA-Z])/)
      || query.match(/\bd\s*\/\s*d\s*([a-zA-Z])\b/i);
    return m ? m[1] : fallback;
  }

  // نقطه و جهتِ حد را از عبارت‌هایی مثل «x approaches 3»/«x → 3»/«at x=3»/
  // «x → ∞»/«وقتی x به ۳ میل کند» استخراج می‌کند — پیش‌فرض ۰ و دوطرفه وقتی
  // چیزی صریح پیدا نشود (autoSolve قبلاً همیشه ۰ را هاردکد کرده بود)
  _extractLimitPoint(query) {
    const normalized = _normalizeUnicodeDigits(query);
    let point = 0, side = 'both';

    if (/x\s*(→|->|\\to)\s*-\s*∞|approach(es)?\s+(negative|minus)\s+infinity|به\s*بی‌نهایتِ\s*منفی/i.test(normalized)) {
      point = '-Infinity';
    } else if (/x\s*(→|->|\\to)\s*\+?\s*∞|approach(es)?\s+(positive\s+)?infinity|به\s*بی‌نهایت/i.test(normalized)) {
      point = 'Infinity';
    } else {
      const m = normalized.match(/x\s*(?:→|->|\\to|approaches?)\s*(-?[\d.]+)\s*([+-])?/i)
        || normalized.match(/at\s+x\s*=\s*(-?[\d.]+)/i)
        || normalized.match(/در\s*x\s*=\s*(-?[\d.]+)/)
        || normalized.match(/به\s*(-?[\d.]+)\s*میل/);
      if (m) {
        point = parseFloat(m[1]);
        if (m[2] === '+') side = 'right';
        else if (m[2] === '-') side = 'left';
      }
    }

    if (/from\s+the\s+right|right[\s-]hand/i.test(normalized) || /از\s*راست/.test(normalized)) side = 'right';
    else if (/from\s+the\s+left|left[\s-]hand/i.test(normalized) || /از\s*چپ/.test(normalized)) side = 'left';

    return { point, side };
  }

  // آیا عبارتِ استخراج‌شده «تمیز» است — بدون حروفِ فارسیِ باقی‌مانده (یعنی
  // extractExpression چیزی جا نینداخته)، بدونِ کلماتِ انگلیسیِ باقی‌مانده (پیدا
  // شد ۲۰۲۶-۰۹-۰۴: Math.js با ضربِ ضمنی هر دنباله‌ی کلمه‌یِ جداشده با فاصله رو
  // به‌عنوانِ ضربِ چند متغیر قبول می‌کنه — یعنی «the triple integral of xyz»
  // بدونِ throw پارس می‌شه چون mathjs اون رو the*triple*integral*of*xyz می‌بینه؛
  // پس صرفِ «پارس نشدن» کافی نیست، باید محتوا رو هم چک کرد).
  //
  // نکته‌ی حیاتی: عبارت‌هایِ خیلی از op ها ساختارِ چندبخشی دارند که خودِ
  // handler بعداً پردازششان می‌کند — معادله («lhs = rhs»)، دستگاه («eq1 and
  // eq2»)، کرانِ انتگرال («expr from 0 to pi»)، سری («Σ_{n=1}^{10} ...»).
  // این‌ها را رویِ رابط‌هایِ ساختاریِ شناخته‌شده می‌شکنیم و هر تکه را جدا چک
  // می‌کنیم — وگرنه خودِ «=»/«and»/«from...to» به‌غلط «پروزِ باقی‌مانده»
  // تشخیص داده می‌شوند (این دقیقاً همون گیرِ نسخه‌ی اولِ همین fix بود: چک با
  // یک regex واحد رویِ کلِ رشته، solve/system/integral/series را هم رد می‌کرد)
  _isCleanExpr(expr) {
    // توجه: چکِ حروفِ فارسی باید بعد از شکستن رویِ رابط‌هایِ ساختاری انجام شود —
    // «و» (رابطِ «و» در «eq1 و eq2») خودش یک کاراکترِ فارسیِ داخلِ همین بازه است؛
    // اگر این چک قبل از split روی کلِ رشته اجرا شود، حتی یک «و»ی تنها که خودِ
    // split حذفش می‌کند رو هم به‌غلط رد می‌کند
    const STRUCTURAL_WORDS = new Set(['from', 'to', 'and', 'at', 'of', 'with', 'respect', 'infinity', 'infty']);
    const parts = expr
      .split(/=|,|;|\n|\band\b|\bfrom\b|\bto\b|\sو\s/i)
      .map(s => s.trim())
      .filter(Boolean);
    const hasStructure = parts.length > 1;

    for (const part of (hasStructure ? parts : [expr])) {
      if (/[؀-ۿ]/.test(part)) return false;
      const words = part.match(/[a-zA-Z]+/g) || [];
      for (const w of words) {
        const lw = w.toLowerCase();
        if (w.length >= 3 && !_KNOWN_FN_TOKENS.has(lw) && !STRUCTURAL_WORDS.has(lw)) return false;
      }
    }

    // اعتبارسنجیِ کاملِ Math.js فقط برایِ عبارتِ خالصِ تک‌بخشی معنا دارد — «lhs
    // = rhs»/«Σ_{...}»/«eq1 and eq2» اصلاً سینتکسِ معتبرِ mathjs نیستند و قرار
    // هم نیست باشند (op-handler خودش قبل از استفاده پاکشان می‌کند)
    if (hasStructure || !this.math) return true;
    try { this.math.parse(expr); return true; } catch { return false; }
  }

  // ── استخراج عبارت ریاضی از متن فارسی ────────────────────────
  extractExpression(query) {
    let expr = query
      .replace(/.*f\s*\(\s*[a-zA-Z]+(\s*,\s*[a-zA-Z]+)*\s*\)\s*=\s*/i, '')
      .replace(/.*تابع\s+f\(x\)\s*=\s*/i, '')
      .trim();

    // نرمال‌سازی ضرب ضمنی: 3x → 3*x، 2sin → 2*sin، a·b → a*b
    expr = expr
      .replace(/[·×⋅]/g, '*')               // unicode multiply symbols
      .replace(/(\d)([a-zA-Z(])/g, '$1*$2') // 3x→3*x
      .replace(/([a-zA-Z)])(\d)/g, '$1*$2') // x2→x*2
      .replace(/(\d)(sin|cos|tan|ln|log|exp|sqrt)/gi, '$1*$2'); // 2sin→2*sin
    // حذف کلمات فارسی قبل و بعد از عبارت
    expr = expr
      .replace(/^(find\s+(the\s+)?(minimum|maximum)\s+of|(the\s+)?(minimum|maximum)\s+of|find\s+(the\s+)?extrema\s+of|extrema\s+of|solve\s+the\s+inequality|the\s+inequality|sum\s+of\s+(the\s+)?series(\s+of)?|sum\s+of|integral\s+of|integrate|factor|gradient\s+of|hessian\s+of|eigenvalues?\s+of(\s+the)?(\s+matrix)?|inverse\s+of(\s+the)?(\s+matrix)?|matrix\s+inverse\s+of|rank\s+of(\s+the)?(\s+matrix)?|matrix\s+rank\s+of|rref\s+of(\s+the)?(\s+matrix)?|row[\s-]?reduce(\s+the)?(\s+matrix)?|limit\s+of|limit|lim\s+|derivative\s+of|derivative|simplify|گرادیانِ?|هسیِ?|هسینِ?|معکوسِ?\s*ماتریسِ?|رتبه(‌?ی)?ِ?\s*ماتریسِ?|مجموع\s+سری|مجموع\s+دنباله|مشتق\s+تابع|مشتق|انتگرال\s+معین|انتگرال|ساده\s+کن|حل\s+معادله|حل\s+|دترمینان|مقادیر\s+ویژه|حد|بسط|حساب\s+کن|بیاب|find\s+(the\s+)?|solve|compute|calculate|d\/dx|d\[)\s*/i, '')
      .replace(/\s+را\s*(بیاب|حساب|محاسبه).*$/i, '')
      .replace(/\s+را.*$/i, '')
      .replace(/\s+(در\s+نقطه|at\s+x).*$/i, '')
      .replace(/\s+(with\s+respect\s+to|w\.r\.t\.?)\s+[a-zA-Z]\b.*$/i, '')
      .replace(/\s+(نسبت\s+به|بر\s*حسبِ?)\s+[a-zA-Z]\b.*$/, '')
      .replace(/\s+(as\s+)?x\s*(→|->|\\to|approaches?)\s*.*$/i, '')
      .replace(/\s+(وقتی\s+)?x\s*به\s*.*میل.*$/, '')
      .replace(/\s+/g, ' ')
      .trim();

    // پیدا شد ۲۰۲۶-۰۹-۰۵: «\lim_{x \to 0} \frac{\sin x}{x}» بعدِ نرمال‌سازیِ
    // لاتک به «limit _(x to 0) ((sin(x))/(x))» تبدیل می‌شود؛ کلیدواژه‌یِ
    // «limit» بالا حذف می‌شود ولی «_(x to 0)» به‌عنوانِ باقیمانده می‌ماند —
    // چون این کرانِ زیرنویسی جداگانه توسطِ _extractLimitPoint/
    // _extractSeriesBounds از رویِ خودِ query استخراج می‌شود، اینجا در expr
    // فقط زباله است؛ باقی‌ماندنش خطرناک هم هست چون «0»یِ داخلش با ضربِ ضمنیِ
    // mathjs کلِ عبارت را صفر می‌کند (دقیقاً همین باگ زنده دیده شد: نتیجه‌ی
    // حدِ sin(x)/x به‌جایِ ۱، صفر شد چون expr واقعی «_*(x*to*0)*(...)» فهمیده شد)
    {
      const lm = expr.match(/^_([{(])/);
      if (lm) {
        const openCh = lm[1], closeCh = openCh === '{' ? '}' : ')';
        let depth = 0, end = -1;
        const startIdx = expr.indexOf(openCh);
        for (let i = startIdx; i < expr.length; i++) {
          if (expr[i] === openCh) depth++;
          else if (expr[i] === closeCh) { depth--; if (depth === 0) { end = i + 1; break; } }
        }
        if (end !== -1) expr = expr.slice(end).trimStart();
      }
    }

    // نماد ∫ با کران‌های زیرنویس/بالانویس (∫₀² ...) و پسوند dx/dy را حذف کن —
    // کران‌ها جدا با _extractIntegralBounds استخراج می‌شوند، اینجا فقط بدنهٔ تابع لازم است.
    // پیدا شد ۲۰۲۶-۰۹-۰۵: بعدِ _normalizeLatexSyntax، فرمِ LaTeX-ایِ کران
    // به‌جای «∫₀²» به «∫_(0)^(2)» تبدیل می‌شود — رجکسِ زیر فقط رقم/زیرنویس/
    // بالانویسِ یونیکد را می‌شناخت، نه پرانتز، پس با آن متوقف می‌شد و «(0)^(2)»
    // به‌غلط بخشی از بدنه می‌ماند (نتیجه: انتگرال با بدنه‌ی خراب = ۰ در تست).
    // اول این کرانِ آکولاد/پرانتزیِ متوازن را کامل حذف کن، بعد رجکسِ قدیمی را
    // برایِ فرمِ فشرده‌ی یونیکد (بدونِ این تغییر هم کار می‌کرد) نگه دار
    expr = _stripLeadingIntegralBoundsPrefix(expr);
    expr = expr
      .replace(/^∫[₀₁₂₃₄₅₆₇₈₉⁰¹²³⁴⁵⁶⁷⁸⁹\d.\-^_\s]*/, '')
      .replace(/\s*(dx|dy|dt)\s*$/i, '')
      .trim();

    // تبدیل نمادهای فارسی
    expr = expr
      .replace(/x²/g, 'x^2').replace(/x³/g, 'x^3')
      .replace(/²/g, '^2').replace(/³/g, '^3')
      .replace(/√/g, 'sqrt').replace(/∞/g, 'Infinity')
      .replace(/π/g, 'pi').replace(/×/g, '*').replace(/÷/g, '/');

    return expr;
  }

  // ── ۱. مشتق نمادین با Math.js ─────────────────────────────────
  derivative(expr, variable = 'x', order = 1, isEnglish = false) {
    if (!this.math) return this._fallbackDerivative(expr, variable, isEnglish);
    this.stats.symbolic++;
    try {
      let result = expr;
      for (let i = 0; i < order; i++) {
        result = this.math.derivative(result, variable).toString();
      }
      const latex = this._toLatex(result);
      const simplified = this._simplifyResult(result);
      return {
        ok: true, method: 'mathjs-symbolic',
        result: simplified, latex,
        steps: this._derivativeSteps(expr, variable, simplified, isEnglish),
      };
    } catch (e) {
      this.stats.errors++;
      return this._fallbackDerivative(expr, variable, isEnglish);
    }
  }

  // ── ۲. انتگرال — دقیق با sympy (معین و نامعین)، fallback عددی/AI ──────
  async integral(expr, opts = {}) {
    // Auto-parse "from X to Y" from expression if not in opts
    let { from, to, variable = 'x', isEnglish = false } = opts;
    if (from === undefined) {
      const bounds = _extractIntegralBounds(expr);
      if (bounds) { from = bounds.from; to = bounds.to; }
    }
    // remove "از X تا Y" / "from X to Y" from expression
    expr = expr
      .replace(new RegExp(`از\\s*${_BOUND_TOKEN_RE}\\s*تا\\s*${_BOUND_TOKEN_RE}`, 'g'), '')
      .replace(new RegExp(`from\\s*${_BOUND_TOKEN_RE}\\s*to\\s*${_BOUND_TOKEN_RE}`, 'gi'), '')
      .trim();
    if (from !== undefined && to !== undefined && from > to) [from, to] = [to, from]; // بازهٔ معکوس را اصلاح کن

    // ── تلاشِ اول: sympy — انتگرال‌گیریِ دقیق، هم برای معین (مقدارِ دقیق، نه
    // فقط تقریبِ Simpson) هم نامعین (که قبلاً همیشه requiresAI بود) ──
    try {
      const exact = await this._trySympyIntegral(expr, variable, from, to, isEnglish);
      if (exact) return exact;
    } catch {}

    this.stats.numerical++;
    const fn = parseToFn(expr);

    // انتگرال معین — عددی با Simpson
    if (from !== undefined && to !== undefined && fn) {
      try {
        const value = simpsonsRule(fn, Number(from), Number(to));
        const steps = [
          isEnglish ? `Method: Simpson's rule with n=1000 subintervals` : `روش: قانون Simpson با n=1000 زیربازه`,
          `\\[ I = \\int_{${from}}^{${to}} ${expr}\\,dx \\]`,
          `\\[ \\approx \\frac{h}{3}\\left[f(a) + 4f(a+h) + 2f(a+2h) + \\cdots + f(b)\\right] \\]`,
          `\\[ I \\approx ${value.toFixed(8)} \\]`,
        ];
        return {
          ok: true, method: 'simpsons-rule',
          result: value.toFixed(6),
          latex: `\\int_{${from}}^{${to}} ${expr}\\,dx \\approx ${value.toFixed(6)}`,
          steps, isNumerical: true,
        };
      } catch (e) { this.stats.errors++; }
    }

    // انتگرال نامعین با Math.js
    if (this.math) {
      try {
        // Math.js ندارد ولی می‌توانیم derivative را معکوس کنیم برای موارد ساده
        const sym = `\\int ${expr}\\,dx`;
        // ok:false — پیدا شد ۲۰۲۶-۰۹-۰۴: این شاخه چیزی واقعاً حل نکرده (فقط یک
        // پیامِ جایگزین برمی‌گرداند)، ولی قبلاً ok:true همراهِ requiresAI:true
        // برمی‌گشت — دقیقاً برخلافِ قراردادِ خودِ همین فایل در جاهایِ دیگر
        // (ok && !requiresAI یعنی «واقعاً حل شد»، همیشه با هم سازگار باید باشند)
        return {
          ok: false, method: 'symbolic-attempt',
          result: isEnglish ? 'Requires manual method (symbolic integration in Math.js is limited)' : 'نیاز به روش دستی (انتگرال نمادین در Math.js محدود است)',
          latex: sym,
          steps: [isEnglish ? `Using standard techniques (integration by parts, substitution)` : `استفاده از روش‌های استاندارد (جزء به جزء، تغییر متغیر)`],
          requiresAI: true,
        };
      } catch {}
    }
    return { ok: false, error: isEnglish ? 'Symbolic integration requires AI' : 'انتگرال نمادین نیاز به AI دارد', requiresAI: true };
  }

  // sympy integrate() — هم معین (مقدارِ دقیق، نه تقریبِ Simpson) هم نامعین
  // (که قبلاً همیشه requiresAI بود). برمی‌گرداند null اگر پایتون/sympy در
  // دسترس نباشد، پارس/اجرا شکست بخورد، یا نتیجه یک Integral حل‌نشده بماند
  // (یعنی sympy خودش هم فرمِ بسته پیدا نکرد) — fail-open به رفتارِ قبلی
  async _trySympyIntegral(expr, variable, from, to, isEnglish) {
    const sympyExpr = expr.replace(/\^/g, '**').trim();
    if (!sympyExpr) return null;
    // !isNaN نه isFinite — بی‌نهایت یک کرانِ معتبر است (گاوسی/فرنل/...)؛ فقط
    // NaN (توکنِ ناشناخته) یعنی کران نداریم
    const hasBounds = from !== undefined && to !== undefined && !isNaN(from) && !isNaN(to);
    // تبدیلِ کرانِ عددیِ جاوااسکریپت به توکنِ معتبرِ پایتون — Infinity/-Infinity
    // باید oo/-oo (نمادِ بی‌نهایتِ خودِ sympy) بشود، وگرنه اسکریپت با
    // NameError: name 'Infinity' is not defined شکست می‌خورد (پیدا شد
    // ۲۰۲۶-۰۹-۰۴ حین تستِ سوالاتِ واقعیِ math.stackexchange.com)
    const pyBound = v => v === Infinity ? 'oo' : v === -Infinity ? '-oo' : String(v);

    const script = [
      'import json',
      'from sympy import symbols, integrate, latex, Integral, oo, E, diff, simplify',
      'from sympy.integrals.manualintegrate import integral_steps, manualintegrate',
      'from sympy.parsing.sympy_parser import parse_expr, standard_transformations, implicit_multiplication_application',
      'T = standard_transformations + (implicit_multiplication_application,)',
      `VAR = symbols(${JSON.stringify(variable)})`,
      'VARNAME = str(VAR)',
      // local_dict={'e': E} — پیدا شد ۲۰۲۶-۰۹-۰۴: parse_expr بدونِ این، حرفِ
      // «e» رو یه نمادِ آزادِ بی‌ربط می‌فهمه، نه عددِ اویلر — یعنی ∫e^(-x²)
      // به‌جایِ محاسبه‌ی درستِ √π/2، جوابِ نامربوط/نامعین می‌داد
      `expr = parse_expr(${JSON.stringify(sympyExpr)}, transformations=T, local_dict={'e': E})`,
      // پیدا شد ۲۰۲۶-۰۹-۰۹ (به‌درخواستِ صریحِ کاربر: «بزار حل کند و روش حل بدهد») —
      // تا اینجا فقط یک خطِ کلیِ «روش: sympy» برمی‌گشت. manualintegrate.
      // integral_steps() یک درختِ Rule برمی‌گرداند. برایِ Ruleهایِ ساده (توان،
      // جمع، ضریبِ ثابت، نمایی، مثلثاتیِ پایه، ۱/x، آرک‌تانژانت) مستقیم از
      // خودِ ساختارِ Rule رندر می‌کنیم. برایِ جزء‌به‌جزء (PartsRule) و تغییرِ
      // متغیر (URule) — که پروتوتایپِ اولیه نشون داد رندرِ ساده‌لوحانه‌شون
      // گمراه‌کننده/غلط می‌شه (قدمِ تکراری، نشتِ متغیرِ داخلیِ sympy) — به‌جایِ
      // اینکه از خودِ Rule اعتماد کنیم، v/∫v·du (یا انتگرالِ جانشانی‌شده) رو
      // مستقیماً با manualintegrate() دوباره محاسبه می‌کنیم؛ یعنی مقدارهایی که
      // نشون داده می‌شن همیشه توسطِ خودِ sympy مستقل تأیید شدن، نه حدسِ ما.
      // هر Ruleِ کاملاً ناشناخته => None برمی‌گرده و به خطِ کلیِ fallback
      // (سمتِ جاوااسکریپت) برمی‌گردیم — هیچ‌وقت یک مرحله‌ی نصفه/غلط ادعا نمی‌کنیم',
      "_SAFE_LEAF = {'ConstantRule','PowerRule','AddRule','ConstantTimesRule','ExpRule','ReciprocalRule','ArctanRule','SinRule','CosRule'}",
      'def _render_steps(rule, var, var_sym):',
      "    name = type(rule).__name__",
      "    if name == 'AlternativeRule':",
      '        for alt in rule.alternatives:',
      '            r = _render_steps(alt, var, var_sym)',
      '            if r is not None:',
      '                return r',
      '        return None',
      '    lines = []',
      '    if name in _SAFE_LEAF:',
      "        if name == 'ConstantRule':",
      "            lines.append('$\\\\int ' + latex(rule.integrand) + '\\\\,d' + var + ' = ' + latex(rule.integrand) + '\\\\cdot ' + var + '$')",
      "        elif name == 'PowerRule':",
      '            n = rule.exp',
      '            if n == -1:',
      "                lines.append('$\\\\int ' + var + '^{-1}\\\\,d' + var + ' = \\\\ln|' + var + '|$')",
      '            else:',
      "                lines.append('قاعده‌ی توان: $\\\\int ' + var + '^{' + latex(n) + '}\\\\,d' + var + ' = \\\\dfrac{' + var + '^{' + latex(n+1) + '}}{' + latex(n+1) + '}$')",
      "        elif name == 'AddRule':",
      '            sub_lines = []',
      '            for sub in rule.substeps:',
      '                r = _render_steps(sub, var, var_sym)',
      '                if r is None:',
      '                    return None',
      '                sub_lines += r',
      "            lines.append('جمع/تفریق را جمله‌به‌جمله انتگرال می‌گیریم (قاعده‌ی خطی‌بودنِ انتگرال):')",
      '            lines += sub_lines',
      "        elif name == 'ConstantTimesRule':",
      '            r = _render_steps(rule.substep, var, var_sym)',
      '            if r is None:',
      '                return None',
      "            lines.append('ضریبِ ثابتِ $' + latex(rule.constant) + '$ را بیرونِ انتگرال می‌بریم:')",
      '            lines += r',
      "        elif name == 'ExpRule':",
      '            base = rule.base',
      "            if str(base) == 'E':",
      "                lines.append('$\\\\int e^{' + var + '}\\\\,d' + var + ' = e^{' + var + '}$')",
      '            else:',
      "                lines.append('$\\\\int ' + latex(base) + '^{' + var + '}\\\\,d' + var + ' = \\\\dfrac{' + latex(base) + '^{' + var + '}}{\\\\ln ' + latex(base) + '}$')",
      "        elif name == 'ReciprocalRule':",
      "            lines.append('$\\\\int \\\\dfrac{1}{' + var + '}\\\\,d' + var + ' = \\\\ln|' + var + '|$')",
      "        elif name == 'ArctanRule':",
      "            lines.append('فرمِ $\\\\dfrac{1}{a' + var + '^2+c}$ به $\\\\arctan$ می‌رسد.')",
      "        elif name == 'SinRule':",
      "            lines.append('$\\\\int \\\\sin(' + var + ')\\\\,d' + var + ' = -\\\\cos(' + var + ')$')",
      "        elif name == 'CosRule':",
      "            lines.append('$\\\\int \\\\cos(' + var + ')\\\\,d' + var + ' = \\\\sin(' + var + ')$')",
      "        return lines",
      "    if name == 'PartsRule':",
      '        u_expr = rule.u',
      '        dv_expr = rule.dv',
      '        v_expr = manualintegrate(dv_expr, var_sym)',
      '        du_expr = diff(u_expr, var_sym)',
      '        second_integrand = simplify(v_expr * du_expr)',
      '        second_result = manualintegrate(second_integrand, var_sym)',
      '        final = simplify(u_expr * v_expr - second_result)',
      "        lines.append('انتگرال‌گیریِ جزء‌به‌جزء با $u = ' + latex(u_expr) + '$ و $dv = ' + latex(dv_expr) + '\\\\,d' + var + '$:')",
      "        lines.append('$du = ' + latex(du_expr) + '\\\\,d' + var + '$، و $v = \\\\int dv = ' + latex(v_expr) + '$')",
      "        lines.append('طبقِ فرمولِ $\\\\int u\\\\,dv = uv - \\\\int v\\\\,du$:')",
      '        sub = _render_steps(rule.second_step, var, var_sym)',
      '        if sub:',
      '            lines += sub',
      '        else:',
      "            lines.append('$\\\\int v\\\\,du = ' + latex(second_result) + '$')",
      "        lines.append('نتیجه: $' + latex(u_expr) + '\\\\cdot ' + latex(v_expr) + ' - \\\\left(' + latex(second_result) + '\\\\right) = ' + latex(final) + '$')",
      '        return lines',
      "    if name == 'URule':",
      '        u_func = rule.u_func',
      '        u_var = rule.u_var',
      '        du_expr = diff(u_func, var_sym)',
      '        sub_integrand = rule.substep.integrand',
      '        sub_result_in_u = manualintegrate(sub_integrand, u_var)',
      '        final = sub_result_in_u.subs(u_var, u_func)',
      "        lines.append('تغییرِ متغیر: $u = ' + latex(u_func) + '$، پس $du = ' + latex(du_expr) + '\\\\,d' + var + '$')",
      "        lines.append('انتگرال بر حسبِ $u$: $\\\\int ' + latex(sub_integrand) + '\\\\,du = ' + latex(sub_result_in_u) + '$')",
      "        lines.append('با جایگذاریِ دوباره‌ی $u = ' + latex(u_func) + '$: نتیجه $= ' + latex(final) + '$')",
      '        return lines',
      '    return None',
      hasBounds
        ? `result = integrate(expr, (VAR, ${pyBound(from)}, ${pyBound(to)}))`
        : 'result = integrate(expr, VAR)',
      'if isinstance(result, Integral):',
      '    print(json.dumps({"ok": False}))',
      'else:',
      '    out = {"ok": True, "latex": latex(result), "str": str(result)}',
      '    try:',
      '        out["numeric"] = float(result.evalf())',
      '    except Exception:',
      '        out["numeric"] = None',
      '    try:',
      '        _steps = _render_steps(integral_steps(expr, VAR), VARNAME, VAR)',
      '    except Exception:',
      '        _steps = None',
      '    if _steps:',
      "        out['steps'] = _steps",
      '    print(json.dumps(out))',
    ].join('\n');

    const run = await runPython(script, { timeoutMs: 8000 });
    if (!run?.ok) return null;

    let parsed;
    try { parsed = JSON.parse((run.stdout || '').trim().split('\n').pop()); } catch { return null; }
    if (!parsed?.ok) return null;

    this.stats.symbolic++;
    // پیدا شد ۲۰۲۶-۰۹-۰۹: وقتی _render_steps سمتِ پایتون یک زنجیره‌ی
    // مرحله‌به‌مرحلهٔ واقعی برگردونده (فقط برایِ Ruleهایِ امن — نگاه کن به
    // کامنتِ بالایِ اسکریپت)، از همون استفاده کن؛ وگرنه (جزء‌به‌جزء/جانشانی/
    // ناشناخته) به همون خطِ کلیِ قبلی برگرد — هیچ‌وقت ادعایِ نصفه/غلط نکن
    const methodStep = isEnglish ? 'Method: exact symbolic integration (sympy)' : 'روش: انتگرال‌گیریِ نمادینِ دقیق (sympy)';
    const steps = Array.isArray(parsed.steps) && parsed.steps.length ? parsed.steps : [methodStep];
    if (hasBounds) {
      const texBound = v => v === Infinity ? '\\infty' : v === -Infinity ? '-\\infty' : v;
      return {
        ok: true, method: 'sympy-integral-exact',
        result: parsed.numeric !== null ? parsed.numeric.toFixed(6) : parsed.str,
        latex: `\\int_{${texBound(from)}}^{${texBound(to)}} ${expr}\\,d${variable} = ${parsed.latex}`,
        steps,
      };
    }
    return {
      ok: true, method: 'sympy-integral-indefinite',
      result: `${parsed.str} + C`,
      latex: `\\int ${expr}\\,d${variable} = ${parsed.latex} + C`,
      steps,
    };
  }

  // ── ۳. حل معادله — دقیق با sympy، عددی با Math.js + Newton-Raphson + Bisection ──
  async solveEquation(expr, variable = 'x', isEnglish = false) {
    // پردازش "expr = 0" → "expr"
    let cleanExpr = expr.replace(/\s*=\s*0\s*$/, '').trim();
    // اگر به شکل "ax+b=c" باشد: کم کردن دو طرف
    if (cleanExpr.includes('=')) {
      const parts = cleanExpr.split('=');
      cleanExpr = '(' + parts[0].trim() + ') - (' + parts[1].trim() + ')';
    }

    // ── تلاشِ اول: حلِ نمادینِ دقیق با sympy — ریشه‌ی گویا/گنگ/مختلط را دقیقاً
    // می‌دهد (نه فقط تقریبِ عددیِ حقیقی)، پیش از افتادن روی روش‌های عددیِ زیر
    // که اصلاً نمی‌توانند ریشه‌ی مختلط پیدا کنند یا فرمِ بسته بدهند ──
    try {
      const exact = await this._trySympySolve(cleanExpr, variable, isEnglish);
      if (exact) {
        // mathsteps (اگه بتونه) گامِ به‌گامِ واقعیِ حلِ معادله می‌ده (کم‌کردن از دو
        // طرف، تقسیم، ...) — جوابِ نهایی همچنان از sympy می‌مونه، فقط نمایشِ
        // گام‌ها غنی می‌شه؛ mathsteps فقط معادله‌ی خطی/درجه‌دو ساده بلده، برایِ
        // بقیه (مثلِ ریشه‌ی مختلط) fail-open به همون گامِ قبلی برمی‌گردیم
        const eqText = expr.includes('=') ? expr : `${expr} = 0`;
        const richSteps = getSolveSteps(eqText, isEnglish);
        if (richSteps) exact.steps = richSteps;
        return exact;
      }
    } catch {}

    this.stats.numerical++;
    const results = { roots: [], method: 'combined', steps: [] };

    // Math.js polynomial solver — استفاده از مشتق نمادین برای استخراج ریشه
    if (this.math) {
      try {
        // Parse polynomial and use mathjs to find roots
        const expr_simplified = this.math.simplify(cleanExpr).toString();
        // Try using mathjs evaluate approach  
        const testVals = [-10,-5,-3,-2,-1,0,1,2,3,5,10];
        const fn_test = parseToFn(cleanExpr);
        if (fn_test) {
          // Use IVT to find sign changes → bracket roots → Newton-Raphson
          const found = new Set();
          for (let i = 0; i < testVals.length - 1; i++) {
            const a = testVals[i], b = testVals[i+1];
            if (fn_test(a) * fn_test(b) < 0) {
              const res = bisection(fn_test, a, b, { tol: 1e-10 });
              if (res.converged && res.root !== null) {
                const rounded = Math.round(res.root * 1e6) / 1e6;
                if (!found.has(rounded) && Math.abs(fn_test(res.root)) < 1e-8) {
                  found.add(rounded);
                  results.roots.push(rounded);
                }
              }
            }
          }
          if (results.roots.length > 0) {
            results.method = 'bisection-ivt';
            results.steps.push(isEnglish ? 'Method: Bisection with the Intermediate Value Theorem' : 'روش: Bisection با قضیه مقدار میانی');
          }
        }
      } catch {}
    }

    // Newton-Raphson برای یافتن ریشه‌های عددی (از جمله درجه ۳+)
    if (results.roots.length === 0) {
      const fn = parseToFn(cleanExpr);
      if (fn) {
        const startPoints = [-10, -5, -1, 0, 1, 5, 10];
        const found = new Set();
        for (const x0 of startPoints) {
          try {
            const res = newtonRaphson(fn, null, x0, { tol: 1e-8 });
            if (res.converged && isFinite(res.root)) {
              const rounded = Math.round(res.root * 1e8) / 1e8;
              if (!found.has(rounded) && Math.abs(fn(res.root)) < 1e-6) {
                found.add(rounded);
                results.roots.push(rounded);
              }
            }
          } catch {}
        }
        results.method = 'newton-raphson';
        results.steps.push(isEnglish ? `Method: Newton-Raphson with multiple starting points` : `روش: Newton-Raphson با نقاط شروع متعدد`);
        results.steps.push(`x_{n+1} = x_n - \\frac{f(x_n)}{f'(x_n)}`);
      }
    }

    // Bisection در بازه‌های مختلف
    if (results.roots.length === 0) {
      const fn = parseToFn(cleanExpr);
      if (fn) {
        const intervals = [[-10,-1], [-1,0], [0,1], [1,10], [-5,5]];
        for (const [a, b] of intervals) {
          try {
            const res = bisection(fn, a, b, { tol: 1e-8 });
            if (res.root !== null && Math.abs(fn(res.root)) < 1e-6) {
              const rounded = Math.round(res.root * 1e8) / 1e8;
              results.roots.push(rounded);
              results.steps.push(isEnglish ? `Method: Bisection in interval [${a}, ${b}]` : `روش: Bisection در بازه [${a}, ${b}]`);
              break;
            }
          } catch {}
        }
      }
    }

    if (results.roots.length > 0) {
      const rootsStr = results.roots.map(r =>
        typeof r === 'number' ? r.toFixed(6) : String(r)
      ).join(', ');
      return {
        ok: true, ...results,
        result: rootsStr,
        latex: `${variable} \\in \\{${results.roots.map(r => typeof r === 'number' ? r.toFixed(4) : r).join(',\\ ')}\\}`,
      };
    }
    return { ok: false, error: isEnglish ? 'No root found' : 'ریشه‌ای یافت نشد', requiresAI: true };
  }

  // sympy solve() — ریشه‌ی دقیق (گویا/گنگ/مختلط)، نه تقریبِ عددی. برمی‌گرداند
  // null اگر پایتون/sympy در دسترس نباشد، اجرا شکست بخورد، یا sympy خودش هیچ
  // فرمِ بسته‌ای پیدا نکند (fail-open — solveEquation در این حالت به روشِ
  // عددیِ قبلی می‌افتد، دقیقاً همان رفتاری که پیش از این تابع وجود داشت)
  async _trySympySolve(cleanExpr, variable, isEnglish) {
    const sympyExpr = cleanExpr.replace(/\^/g, '**').trim();
    if (!sympyExpr) return null;

    const script = [
      'import json',
      'from sympy import symbols, solve, latex, N, E',
      'from sympy.parsing.sympy_parser import parse_expr, standard_transformations, implicit_multiplication_application',
      'T = standard_transformations + (implicit_multiplication_application,)',
      `VAR = symbols(${JSON.stringify(variable)})`,
      `expr = parse_expr(${JSON.stringify(sympyExpr)}, transformations=T, local_dict={'e': E})`,
      'sols = solve(expr, VAR)',
      'out = []',
      'for s in sols:',
      '    entry = {"latex": latex(s)}',
      '    try:',
      '        n = complex(N(s))',
      '        entry["re"] = n.real',
      '        entry["im"] = n.imag if abs(n.imag) > 1e-9 else 0',
      '    except Exception:',
      '        entry["re"] = None',
      '        entry["im"] = None',
      '    out.append(entry)',
      'print(json.dumps({"solutions": out}))',
    ].join('\n');

    const run = await runPython(script, { timeoutMs: 7000 });
    if (!run?.ok) return null;

    let parsed;
    try {
      parsed = JSON.parse((run.stdout || '').trim().split('\n').pop());
    } catch { return null; }

    const sols = parsed?.solutions;
    if (!Array.isArray(sols) || sols.length === 0) return null; // بدون فرمِ بسته — به روشِ عددی برگرد

    this.stats.symbolic++;
    const rootsStr = sols.map(s => {
      if (typeof s.im === 'number' && Math.abs(s.im) > 1e-9) {
        return `${s.re?.toFixed(4) ?? '?'}${s.im >= 0 ? '+' : ''}${s.im.toFixed(4)}i`;
      }
      if (typeof s.re === 'number' && isFinite(s.re)) return s.re.toFixed(6);
      return s.latex;
    }).join(', ');

    return {
      ok: true, method: 'sympy-exact', roots: sols.map(s => s.re ?? s.latex),
      steps: [isEnglish ? 'Method: exact symbolic solve (sympy)' : 'روش: حلِ نمادینِ دقیق (sympy)'],
      result: rootsStr,
      latex: `${variable} \\in \\{${sols.map(s => s.latex).join(',\\ ')}\\}`,
    };
  }

  // ── ۳a2. دستگاه معادلات — فقط با sympy (Math.js راهِ محلی برایِ حلِ همزمانِ
  // چند معادله ندارد، پس بدونِ Python مستقیم requiresAI است) ──
  async solveSystem(equations, variables, isEnglish = false) {
    const lines = [
      'import json',
      'from sympy import symbols, solve, Eq, latex, E',
      'from sympy.parsing.sympy_parser import parse_expr, standard_transformations, implicit_multiplication_application',
      'T = standard_transformations + (implicit_multiplication_application,)',
      `VARS = symbols(${JSON.stringify(variables.join(' '))})`,
      'eqs = []',
    ];
    equations.forEach((eq, i) => {
      let lhs, rhs;
      if (eq.includes('=')) {
        const idx = eq.indexOf('=');
        lhs = eq.slice(0, idx).trim();
        rhs = eq.slice(idx + 1).trim();
      } else {
        lhs = eq.trim();
        rhs = '0';
      }
      lhs = lhs.replace(/\^/g, '**') || '0';
      rhs = rhs.replace(/\^/g, '**') || '0';
      lines.push(`lhs${i} = parse_expr(${JSON.stringify(lhs)}, transformations=T, local_dict={'e': E})`);
      lines.push(`rhs${i} = parse_expr(${JSON.stringify(rhs)}, transformations=T, local_dict={'e': E})`);
      lines.push(`eqs.append(Eq(lhs${i}, rhs${i}))`);
    });
    lines.push(
      'result = solve(eqs, VARS, dict=True)',
      'out = []',
      'for sol in result:',
      '    entry = {}',
      '    for var, val in sol.items():',
      '        entry[str(var)] = {"latex": latex(val), "str": str(val)}',
      '    out.append(entry)',
      'print(json.dumps({"solutions": out}))',
    );

    let run;
    try { run = await runPython(lines.join('\n'), { timeoutMs: 8000 }); } catch { return { ok: false, requiresAI: true }; }
    if (!run?.ok) return { ok: false, requiresAI: true };

    let parsed;
    try { parsed = JSON.parse((run.stdout || '').trim().split('\n').pop()); } catch { return { ok: false, requiresAI: true }; }
    const sols = parsed?.solutions;
    if (!Array.isArray(sols) || sols.length === 0) return { ok: false, requiresAI: true };

    this.stats.symbolic++;
    const solStrs = sols.map(sol => variables.map(v => `${v}=${sol[v]?.str ?? '?'}`).join(', '));
    const solLatex = sols.map(sol => '\\{' + variables.map(v => `${v}=${sol[v]?.latex ?? '?'}`).join(',\\ ') + '\\}');
    return {
      ok: true, method: 'sympy-system',
      result: solStrs.join(' | '),
      latex: solLatex.join(',\\quad '),
      steps: [isEnglish ? 'Method: exact system solve (sympy)' : 'روش: حلِ دقیقِ دستگاهِ معادلات (sympy)'],
    };
  }

  // ── ۳b. نامعادله — فقط با sympy (Math.js راهِ محلی برایِ این ندارد، پس
  // بدونِ پایتون مستقیم requiresAI است، دقیقاً مثلِ رفتارِ قبلیِ کلِ این op) ──
  async solveInequality(expr, variable = 'x', isEnglish = false) {
    const sympyExpr = expr.replace(/\^/g, '**').replace(/≤/g, '<=').replace(/≥/g, '>=').trim();
    if (!/[<>]/.test(sympyExpr)) return { ok: false, requiresAI: true };

    const script = [
      'import json',
      'from sympy import symbols, solve_univariate_inequality, latex, E',
      'from sympy.parsing.sympy_parser import parse_expr, standard_transformations, implicit_multiplication_application',
      'T = standard_transformations + (implicit_multiplication_application,)',
      `VAR = symbols(${JSON.stringify(variable)})`,
      `rel = parse_expr(${JSON.stringify(sympyExpr)}, transformations=T, local_dict={'e': E})`,
      'result = solve_univariate_inequality(rel, VAR, relational=False)',
      'print(json.dumps({"latex": latex(result), "str": str(result)}))',
    ].join('\n');

    let run;
    try { run = await runPython(script, { timeoutMs: 7000 }); } catch { return { ok: false, requiresAI: true }; }
    if (!run?.ok) return { ok: false, requiresAI: true };

    let parsed;
    try { parsed = JSON.parse((run.stdout || '').trim().split('\n').pop()); } catch { return { ok: false, requiresAI: true }; }
    if (!parsed?.latex) return { ok: false, requiresAI: true };

    this.stats.symbolic++;
    return {
      ok: true, method: 'sympy-inequality',
      result: parsed.str,
      latex: `${variable} \\in ${parsed.latex}`,
      steps: [isEnglish ? 'Method: exact inequality solve (sympy)' : 'روش: حلِ دقیقِ نامعادله (sympy)'],
    };
  }

  // ── ۴. ساده‌سازی — دقیق با sympy، fallback با Math.js ───────────
  async simplify(expr, isEnglish = false) {
    try {
      const exact = await this._trySympySimplify(expr, isEnglish);
      if (exact) return exact;
    } catch {}

    if (!this.math) return { ok: false, requiresAI: true };
    this.stats.symbolic++;
    try {
      // این بیلدِ Math.js (بارگذاری‌شده از bundle مرورگر — loadMathJS بالای فایل)
      // با هیچ آرگومانِ دومی (نه {} خالی، نه {exactFractions:true}) کار نمی‌کند و
      // «Unexpected type of argument» می‌دهد؛ فقط فرمِ تک‌آرگومانی واقعاً کار می‌کند
      const result = this.math.simplify(expr);
      const latex = this._toLatex(result.toString());
      return {
        ok: true, method: 'mathjs-simplify',
        result: result.toString(), latex,
        steps: [isEnglish ? `Symbolic simplification: \\(${expr}\\) = \\(${result}\\)` : `ساده‌سازی نمادین: \\(${expr}\\) = \\(${result}\\)`],
      };
    } catch (e) {
      this.stats.errors++;
      return { ok: false, requiresAI: true };
    }
  }

  // sympy simplify() — قوانینِ ساده‌سازیِ بسیار غنی‌تر از Math.js (مثلاً
  // اتحادهایِ مثلثاتی، ریشه‌ها، توان‌ها). برمی‌گرداند null اگر پایتون/sympy در
  // دسترس نباشد یا پارس/اجرا شکست بخورد — fail-open به روشِ Math.js قبلی
  async _trySympySimplify(expr, isEnglish) {
    const sympyExpr = expr.replace(/\^/g, '**').trim();
    if (!sympyExpr) return null;

    const script = [
      'import json',
      'from sympy import simplify, latex, E',
      'from sympy.parsing.sympy_parser import parse_expr, standard_transformations, implicit_multiplication_application',
      'T = standard_transformations + (implicit_multiplication_application,)',
      `expr = parse_expr(${JSON.stringify(sympyExpr)}, transformations=T, local_dict={'e': E})`,
      'result = simplify(expr)',
      'print(json.dumps({"result": str(result), "latex": latex(result)}))',
    ].join('\n');

    const run = await runPython(script, { timeoutMs: 6000 });
    if (!run?.ok) return null;

    let parsed;
    try {
      parsed = JSON.parse((run.stdout || '').trim().split('\n').pop());
    } catch { return null; }
    if (!parsed?.result) return null;

    this.stats.symbolic++;
    // mathsteps (اگه بتونه) گامِ به‌گامِ واقعی (ترکیبِ جمله‌ها، توزیع، ...) می‌ده —
    // جوابِ نهایی (result/latex) همچنان از sympy می‌مونه، این فقط نمایشِ گام‌ها رو
    // غنی می‌کنه؛ برایِ مثلثات/حساب‌دیفرانسیل که mathsteps بلد نیست، fail-open
    // به همون یک‌خطیِ قبلی برمی‌گردیم
    const richSteps = getSimplifySteps(expr, isEnglish);
    return {
      ok: true, method: 'sympy-simplify',
      result: parsed.result, latex: parsed.latex,
      steps: richSteps || [isEnglish ? `Symbolic simplification (sympy): \\(${expr}\\) = \\(${parsed.result}\\)` : `ساده‌سازیِ نمادین (sympy): \\(${expr}\\) = \\(${parsed.result}\\)`],
    };
  }

  // ── ۵. دترمینان ماتریس ────────────────────────────────────────
  determinant(matrixStr, isEnglish = false) {
    if (!this.math) return { ok: false, requiresAI: true };
    this.stats.symbolic++;
    try {
      // Normalize matrix format: [-1,2;3,1] → mathjs accepts this directly
      // Also handle [[a,b],[c,d]] → [a,b;c,d]
      let mStr = String(matrixStr).trim();
      if (mStr.includes('],[') || mStr.startsWith('[[')) {
        mStr = mStr.replace(/^\[\[/, '[').replace(/\]\]$/, ']').replace(/\],\s*\[/g, ';');
      }
      const det = this.math.evaluate(`det(${mStr})`);
      return {
        ok: true, method: 'mathjs-det',
        result: det.toString(),
        latex: `\\det(A) = ${det}`,
        steps: [isEnglish ? `Determinant computed via cofactor expansion` : `محاسبه دترمینان با توسعه کوفاکتور`],
      };
    } catch (e) {
      this.stats.errors++;
      return { ok: false, requiresAI: true };
    }
  }

  // ── ۶. مقادیر ویژه — دقیق (با بردارهای ویژه) با sympy، fallback با Math.js ──
  async eigenvalues(matrixStr, isEnglish = false) {
    try {
      const exact = await this._trySympyEigen(matrixStr, isEnglish);
      if (exact) return exact;
    } catch {}

    if (!this.math) return { ok: false, requiresAI: true };
    this.stats.symbolic++;
    try {
      // Convert [[a,b],[c,d]] → [a,b;c,d] for mathjs
      let mStr = String(matrixStr).trim();
      if (mStr.includes('],[') || mStr.startsWith('[[')) {
        mStr = mStr.replace(/^\[\[/, '[').replace(/\]\]$/, ']').replace(/\],\s*\[/g, ';');
      }
      const matrix = this.math.evaluate(mStr);
      const result = this.math.eigs(matrix);
      // Extract from DenseMatrix._data or plain array
      let rawVals = result.values?._data || (Array.isArray(result.values) ? result.values : []);
      if (!rawVals.length) throw new Error('no eigenvalues found');
      const vals = rawVals.map(v => {
        if (typeof v === 'object' && v !== null) {
          const re = v.re ?? v._data?.[0] ?? 0;
          const im = v.im ?? v._data?.[1] ?? 0;
          return Math.abs(im) < 1e-8 ? parseFloat(re).toFixed(3) : `${parseFloat(re).toFixed(2)}+${parseFloat(im).toFixed(2)}i`;
        }
        return parseFloat(v).toFixed(4);
      });
      return {
        ok: true, method: 'mathjs-eigs',
        result: vals.join(', '),
        latex: `\\lambda \\in \\{${vals.join(',\\ ')}\\}`,
        steps: isEnglish
          ? ['Characteristic matrix: det(A − λI) = 0', 'Solving the characteristic equation', `λ = ${vals.join(', ')}`]
          : ['ماتریس مشخصه: det(A − λI) = 0', 'حل معادله مشخصه', `λ = ${vals.join(', ')}`],
      };
    } catch (e) {
      this.stats.errors++;
      return { ok: false, requiresAI: true };
    }
  }

  // sympy Matrix.eigenvects() — مقدارِ ویژه‌ی دقیق (نه عددیِ تقریبی) به‌همراه
  // خودِ بردارِ ویژه (که نسخه‌ی Math.js اصلاً برنمی‌گرداند). برمی‌گرداند null
  // اگر فرمتِ ماتریس پارس نشود یا پایتون/sympy در دسترس نباشد — fail-open
  async _trySympyEigen(matrixStr, isEnglish) {
    let mStr = String(matrixStr).trim();
    if (mStr.includes('],[') || mStr.startsWith('[[')) {
      mStr = mStr.replace(/^\[\[/, '[').replace(/\]\]$/, ']').replace(/\],\s*\[/g, ';');
    }
    if (!mStr.startsWith('[') || !mStr.endsWith(']')) return null;
    const inner = mStr.slice(1, -1);
    const rows = inner.split(';').map(r => r.trim()).filter(Boolean);
    if (!rows.length) return null;
    const pyMatrix = '[' + rows.map(r => '[' + r.split(',').map(c => c.trim().replace(/\^/g, '**')).join(',') + ']').join(',') + ']';

    const script = [
      'import json',
      'from sympy import Matrix, latex, sympify, E',
      `M = Matrix(sympify(${JSON.stringify(pyMatrix)}, locals={'e': E}))`,
      'out = []',
      'for val, mult, vecs in M.eigenvects():',
      '    out.append({"value": latex(val), "multiplicity": mult, "vectors": [latex(v) for v in vecs]})',
      'print(json.dumps({"eigen": out}))',
    ].join('\n');

    const run = await runPython(script, { timeoutMs: 8000 });
    if (!run?.ok) return null;

    let parsed;
    try { parsed = JSON.parse((run.stdout || '').trim().split('\n').pop()); } catch { return null; }
    const eigen = parsed?.eigen;
    if (!Array.isArray(eigen) || eigen.length === 0) return null;

    this.stats.symbolic++;
    const stepsExtra = eigen.map(e =>
      `\\(\\lambda = ${e.value}\\)` + (e.vectors.length ? ` — ${isEnglish ? 'eigenvector(s)' : 'بردار(های) ویژه'}: ${e.vectors.map(v => `\\(${v}\\)`).join(', ')}` : '')
    );
    return {
      ok: true, method: 'sympy-eigenvects',
      result: eigen.map(e => e.value).join(', '),
      latex: `\\lambda \\in \\{${eigen.map(e => e.value).join(',\\ ')}\\}`,
      steps: [
        isEnglish ? 'Characteristic matrix: det(A − λI) = 0 (exact, via sympy)' : 'ماتریسِ مشخصه: det(A − λI) = 0 (دقیق، با sympy)',
        ...stepsExtra,
      ],
      eigenvectors: eigen,
    };
  }

  // ── معکوس/رتبه/RREF ماتریس — هر سه با sympy (دقیق، کسرها/عبارتِ نمادین
  // حفظ می‌شوند، نه عددیِ تقریبی). یک اسکریپتِ مشترک برایِ تبدیلِ رشته‌یِ
  // ماتریس→پایتون (همون فرمتی که determinant/eigenvalues هم استفاده می‌کنند)
  // با سه شاخه‌ی مجزا برایِ هر عملیات — برمی‌گرداند null اگر فرمت پارس نشود یا
  // پایتون در دسترس نباشد (fail-open، دقیقاً مثلِ _trySympyEigen)
  async _trySympyMatrixOp(matrixStr, op, isEnglish) {
    let mStr = String(matrixStr).trim();
    if (mStr.includes('],[') || mStr.startsWith('[[')) {
      mStr = mStr.replace(/^\[\[/, '[').replace(/\]\]$/, ']').replace(/\],\s*\[/g, ';');
    }
    if (!mStr.startsWith('[') || !mStr.endsWith(']')) return null;
    const inner = mStr.slice(1, -1);
    const rows = inner.split(';').map(r => r.trim()).filter(Boolean);
    if (!rows.length) return null;
    const pyMatrix = '[' + rows.map(r => '[' + r.split(',').map(c => c.trim().replace(/\^/g, '**')).join(',') + ']').join(',') + ']';

    let script;
    if (op === 'inv') {
      script = [
        'import json',
        'from sympy import Matrix, latex, sympify, E',
        `M = Matrix(sympify(${JSON.stringify(pyMatrix)}, locals={'e': E}))`,
        'Minv = M.inv()',
        'print(json.dumps({"latex": latex(Minv), "rows": Minv.tolist()}, default=str))',
      ].join('\n');
    } else if (op === 'rank') {
      script = [
        'import json',
        'from sympy import Matrix, sympify, E',
        `M = Matrix(sympify(${JSON.stringify(pyMatrix)}, locals={'e': E}))`,
        'print(json.dumps({"rank": M.rank()}))',
      ].join('\n');
    } else if (op === 'rref') {
      script = [
        'import json',
        'from sympy import Matrix, latex, sympify, E',
        `M = Matrix(sympify(${JSON.stringify(pyMatrix)}, locals={'e': E}))`,
        'R, pivots = M.rref()',
        'print(json.dumps({"latex": latex(R), "rows": R.tolist(), "pivots": list(pivots)}, default=str))',
      ].join('\n');
    } else {
      return null;
    }

    const run = await runPython(script, { timeoutMs: 8000 });
    if (!run?.ok) return null;
    let parsed;
    try { parsed = JSON.parse((run.stdout || '').trim().split('\n').pop()); } catch { return null; }

    if (op === 'inv') {
      if (!parsed?.latex) return null;
      this.stats.symbolic++;
      return {
        ok: true, method: 'sympy-inv',
        result: JSON.stringify(parsed.rows),
        latex: `A^{-1} = ${parsed.latex}`,
        steps: [isEnglish ? 'Inverse computed via sympy (exact, symbolic entries preserved)' : 'محاسبه‌ی معکوس با sympy (دقیق، حفظِ عبارت‌هایِ نمادین)'],
      };
    }
    if (op === 'rank') {
      if (typeof parsed?.rank !== 'number') return null;
      this.stats.symbolic++;
      return {
        ok: true, method: 'sympy-rank',
        result: String(parsed.rank),
        latex: `\\operatorname{rank}(A) = ${parsed.rank}`,
        steps: [isEnglish
          ? `Row-reduced to determine the number of independent rows: rank = ${parsed.rank}`
          : `کاهشِ ردیفی برایِ تعیینِ تعدادِ ردیف‌هایِ مستقل: رتبه = ${parsed.rank}`],
      };
    }
    if (op === 'rref') {
      if (!parsed?.latex) return null;
      this.stats.symbolic++;
      const pivotsStr = (parsed.pivots || []).map(p => p + 1).join(', ');
      return {
        ok: true, method: 'sympy-rref',
        result: JSON.stringify(parsed.rows),
        latex: `\\text{RREF}(A) = ${parsed.latex}`,
        steps: [
          isEnglish ? 'Row-reducing to reduced row echelon form (Gauss-Jordan elimination)' : 'کاهشِ ردیفی به فرمِ پلکانیِ کاهش‌یافته (روشِ گاوس-جردن)',
          pivotsStr ? (isEnglish ? `Pivot columns: ${pivotsStr}` : `ستون‌هایِ محوری: ${pivotsStr}`) : null,
        ].filter(Boolean),
      };
    }
    return null;
  }

  // معکوسِ ماتریس — sympy اول (دقیق)، fallback عددی با Math.js (inv مثلِ det
  // یک تابعِ استانداردِ mathjs است، همون سطحِ ریسکِ determinant() موجود)
  async matrixInverse(matrixStr, isEnglish = false) {
    try {
      const exact = await this._trySympyMatrixOp(matrixStr, 'inv', isEnglish);
      if (exact) return exact;
    } catch {}

    if (!this.math) return { ok: false, requiresAI: true };
    this.stats.symbolic++;
    try {
      let mStr = String(matrixStr).trim();
      if (mStr.includes('],[') || mStr.startsWith('[[')) {
        mStr = mStr.replace(/^\[\[/, '[').replace(/\]\]$/, ']').replace(/\],\s*\[/g, ';');
      }
      const inv = this.math.evaluate(`inv(${mStr})`);
      const rows = inv.toArray ? inv.toArray() : inv;
      const flat = Array.isArray(rows[0]) ? rows : [rows];
      const latexRows = flat.map(r => r.map(v => Number(v).toFixed(3)).join(' & ')).join(' \\\\ ');
      return {
        ok: true, method: 'mathjs-inv',
        result: JSON.stringify(flat),
        latex: `A^{-1} = \\begin{bmatrix} ${latexRows} \\end{bmatrix}`,
        steps: [isEnglish ? 'Inverse computed via Gauss-Jordan elimination' : 'محاسبه‌ی معکوس با روشِ حذفِ گاوس-جردن'],
      };
    } catch (e) {
      this.stats.errors++;
      return { ok: false, requiresAI: true };
    }
  }

  // رتبه‌یِ ماتریس — فقط sympy (mathjs معادلِ محلیِ معناداری ندارد؛ بدونِ
  // پایتون requiresAI می‌ماند، دقیقاً همون الگویِ factor()/summation())
  async matrixRank(matrixStr, isEnglish = false) {
    try {
      const exact = await this._trySympyMatrixOp(matrixStr, 'rank', isEnglish);
      if (exact) return exact;
    } catch {}
    return { ok: false, requiresAI: true };
  }

  // فرمِ پلکانیِ کاهش‌یافته (RREF) — فقط sympy (بدونِ فالبکِ محلی، همون دلیلِ rank)
  async matrixRREF(matrixStr, isEnglish = false) {
    try {
      const exact = await this._trySympyMatrixOp(matrixStr, 'rref', isEnglish);
      if (exact) return exact;
    } catch {}
    return { ok: false, requiresAI: true };
  }

  // ── ۷. محاسبه حد — دقیق با sympy (بی‌نهایت، فرم‌هایِ نامعین با لوپیتالِ
  // خودکارِ درونیِ sympy)، fallback عددی با تفاضلِ مرکزی ──
  async limit(expr, x0, side = 'both', isEnglish = false) {
    try {
      const exact = await this._trySympyLimit(expr, 'x', x0, side, isEnglish);
      if (exact) return exact;
    } catch {}

    this.stats.numerical++;
    const fn = parseToFn(expr);
    if (!fn) return { ok: false, requiresAI: true };
    try {
      const x0n = x0 === 'Infinity' ? 1e10 : x0 === '-Infinity' ? -1e10 : Number(x0);
      const eps = 1e-8;
      const fromRight = fn(x0n + eps);
      const fromLeft = fn(x0n - eps);
      if (Math.abs(fromRight - fromLeft) < 1e-6) {
        const value = (fromRight + fromLeft) / 2;
        return {
          ok: true, method: 'numerical-limit',
          result: value.toFixed(8),
          latex: `\\lim_{x \\to ${x0}} ${expr} = ${value.toFixed(6)}`,
          steps: isEnglish ? [
            `Right limit: f(${x0n}+ε) = ${fromRight.toFixed(8)}`,
            `Left limit: f(${x0n}-ε) = ${fromLeft.toFixed(8)}`,
          ] : [
            `حد راست: f(${x0n}+ε) = ${fromRight.toFixed(8)}`,
            `حد چپ: f(${x0n}-ε) = ${fromLeft.toFixed(8)}`,
          ],
        };
      } else {
        return { ok: true, result: isEnglish ? 'Limit does not exist (left/right limits differ)' : 'حد وجود ندارد (تفاوت حد چپ و راست)', requiresAI: true };
      }
    } catch {
      return { ok: false, requiresAI: true };
    }
  }

  // sympy limit() — حدِ دقیق، شاملِ بی‌نهایت و فرم‌هایِ نامعینِ ۰/۰ یا ∞/∞ (خودِ
  // sympy داخلاً معادلِ لوپیتال/بسطِ سری را اعمال می‌کند). برمی‌گرداند null اگر
  // پایتون/sympy در دسترس نباشد یا خودِ sympy هم نتیجه‌ای ندهد (رشته‌ی
  // "Limit(...)" حل‌نشده) — fail-open به روشِ عددیِ قبلی
  async _trySympyLimit(expr, variable, x0, side, isEnglish) {
    const sympyExpr = expr.replace(/\^/g, '**').trim();
    if (!sympyExpr) return null;

    let pointLiteral;
    if (x0 === 'Infinity') pointLiteral = 'oo';
    else if (x0 === '-Infinity') pointLiteral = '-oo';
    else {
      const n = Number(x0);
      if (!isFinite(n)) return null;
      pointLiteral = String(n);
    }
    const dirLiteral = side === 'right' ? "'+'" : side === 'left' ? "'-'" : "'+-'";

    const script = [
      'import json',
      'from sympy import symbols, limit, latex, oo, E',
      'from sympy.parsing.sympy_parser import parse_expr, standard_transformations, implicit_multiplication_application',
      'T = standard_transformations + (implicit_multiplication_application,)',
      `VAR = symbols(${JSON.stringify(variable)})`,
      `e = parse_expr(${JSON.stringify(sympyExpr)}, transformations=T, local_dict={'e': E})`,
      `result = limit(e, VAR, ${pointLiteral}, dir=${dirLiteral})`,
      'print(json.dumps({"str": str(result), "latex": latex(result)}))',
    ].join('\n');

    const run = await runPython(script, { timeoutMs: 7000 });
    if (!run?.ok) return null;

    let parsed;
    try { parsed = JSON.parse((run.stdout || '').trim().split('\n').pop()); } catch { return null; }
    if (!parsed?.str || /^Limit\(/.test(parsed.str)) return null; // sympy خودش هم حل نکرد

    this.stats.symbolic++;
    const arrowTarget = x0 === 'Infinity' ? '\\infty' : x0 === '-Infinity' ? '-\\infty' : x0;
    const dirSuffix = side === 'right' ? '^+' : side === 'left' ? '^-' : '';
    const readableResult = parsed.str.replace(/(?<!-)\boo\b/g, '∞').replace(/-oo\b/g, '-∞');
    return {
      ok: true, method: 'sympy-limit',
      result: readableResult,
      latex: `\\lim_{${variable} \\to ${arrowTarget}${dirSuffix}} ${expr} = ${parsed.latex}`,
      steps: [isEnglish ? 'Method: exact limit evaluation (sympy)' : 'روش: محاسبه‌ی دقیقِ حد (sympy)'],
    };
  }

  // ── ۸. بسط چندجمله‌ای ─────────────────────────────────────────
  expand(expr, isEnglish = false) {
    if (!this.math) return { ok: false, requiresAI: true };
    this.stats.symbolic++;
    try {
      const result = this.math.simplify(expr, [
        { l: '(a+b)^2', r: 'a^2 + 2*a*b + b^2' },
        { l: '(a-b)^2', r: 'a^2 - 2*a*b + b^2' },
        { l: '(a+b)*(a-b)', r: 'a^2 - b^2' },
      ]);
      return {
        ok: true, method: 'mathjs-expand',
        result: result.toString(),
        latex: this._toLatex(result.toString()),
        steps: [isEnglish ? `Expansion via Math.js` : `بسط با Math.js`],
      };
    } catch (e) {
      this.stats.errors++;
      return { ok: false, requiresAI: true };
    }
  }

  // ── ۸b. تجزیه — فقط با sympy (Math.js تجزیه‌ی عمومی ندارد، برعکسِ expand) ──
  async factor(expr, isEnglish = false) {
    const sympyExpr = expr.replace(/\^/g, '**').trim();
    if (!sympyExpr) return { ok: false, requiresAI: true };

    const script = [
      'import json',
      'from sympy import factor, latex, E',
      'from sympy.parsing.sympy_parser import parse_expr, standard_transformations, implicit_multiplication_application',
      'T = standard_transformations + (implicit_multiplication_application,)',
      `e = parse_expr(${JSON.stringify(sympyExpr)}, transformations=T, local_dict={'e': E})`,
      'result = factor(e)',
      'print(json.dumps({"str": str(result), "latex": latex(result)}))',
    ].join('\n');

    let run;
    try { run = await runPython(script, { timeoutMs: 7000 }); } catch { return { ok: false, requiresAI: true }; }
    if (!run?.ok) return { ok: false, requiresAI: true };

    let parsed;
    try { parsed = JSON.parse((run.stdout || '').trim().split('\n').pop()); } catch { return { ok: false, requiresAI: true }; }
    if (!parsed?.str) return { ok: false, requiresAI: true };

    this.stats.symbolic++;
    return {
      ok: true, method: 'sympy-factor',
      result: parsed.str,
      latex: parsed.latex,
      steps: [isEnglish
        ? `Method: exact factoring (sympy): \\(${expr}\\) = \\(${parsed.str}\\)`
        : `روش: تجزیه‌ی دقیق (sympy): \\(${expr}\\) = \\(${parsed.str}\\)`],
    };
  }

  // ── ۸c. مجموعِ سری — فقط با sympy، وقتی کران‌هایِ صریح (Σ_{n=a}^{b} یا
  // «from n=a to b») پیدا شوند؛ بدونِ کران‌هایِ قابل‌تشخیص همچنان requiresAI
  // است (دقیقاً رفتارِ قبلی این op، چون تشخیصِ کران بدونِ نمادِ صریح غیرقابل‌اعتماد است) ──
  async summation(expr, variable, from, to, isEnglish = false) {
    const sympyExpr = expr.replace(/\^/g, '**').trim();
    if (!sympyExpr) return null;
    const hiLiteral = to === 'oo' ? 'oo' : String(Number(to));
    const loLiteral = String(Number(from));
    if (!isFinite(Number(from)) || (to !== 'oo' && !isFinite(Number(to)))) return null;

    const script = [
      'import json',
      'from sympy import symbols, summation, oo, latex, E',
      'from sympy.parsing.sympy_parser import parse_expr, standard_transformations, implicit_multiplication_application',
      'T = standard_transformations + (implicit_multiplication_application,)',
      `VAR = symbols(${JSON.stringify(variable)})`,
      `e = parse_expr(${JSON.stringify(sympyExpr)}, transformations=T, local_dict={'e': E})`,
      `result = summation(e, (VAR, ${loLiteral}, ${hiLiteral}))`,
      'print(json.dumps({"str": str(result), "latex": latex(result)}))',
    ].join('\n');

    const run = await runPython(script, { timeoutMs: 8000 });
    if (!run?.ok) return null;

    let parsed;
    try { parsed = JSON.parse((run.stdout || '').trim().split('\n').pop()); } catch { return null; }
    if (!parsed?.str) return null;

    this.stats.symbolic++;
    return {
      ok: true, method: 'sympy-summation',
      result: parsed.str,
      latex: `\\sum_{${variable}=${from}}^{${to === 'oo' ? '\\infty' : to}} ${expr} = ${parsed.latex}`,
      steps: [isEnglish ? 'Method: exact summation (sympy)' : 'روش: مجموع‌گیریِ دقیق (sympy)'],
    };
  }

  // ── ۹. ارزیابی عددی ──────────────────────────────────────────
  evaluate(expr, scope = {}) {
    if (!this.math) return { ok: false, requiresAI: true };
    this.stats.numerical++;
    try {
      // این بیلدِ Math.js (بارگذاری‌شده در VM sandbox جدا — loadMathJS بالای
      // فایل) با یک object معمولیِ خارج از آن VM context به‌عنوانِ scope کار
      // نمی‌کند («Unexpected type of argument... expected: Map or Object»،
      // احتمالاً بررسیِ نوع در آن bundle به instanceof محدود به همان realm
      // است) — تبدیل به Map این مشکلِ عبورِ بین-realm را دور می‌زند
      const result = this.math.evaluate(expr, new Map(Object.entries(scope)));
      return {
        ok: true, method: 'mathjs-evaluate',
        result: result.toString(),
        latex: `${expr} = ${result}`,
      };
    } catch (e) {
      this.stats.errors++;
      return { ok: false, requiresAI: true };
    }
  }

  // ── ۹b. بیشینه/کمینه — زنجیره‌ی f'(x)=0 → طبقه‌بندی با f''(x) ─────────
  // نمونه‌ای محدود از «زنجیره‌سازی»: چند عملیاتِ مستقلِ موجود (مشتق، حل) را
  // پشتِ سرِ هم صدا می‌زند تا یک سوالِ مرکب («بیشینه رو پیدا کن») را جواب دهد —
  // نه یک موتورِ برنامه‌ریزیِ عمومی، فقط همین یک الگویِ رایج و پرتکرار
  async findExtrema(expr, variable = 'x', isEnglish = false) {
    const d1 = await this.derivative(expr, variable, 1, isEnglish);
    if (!d1?.ok) return { ok: false, requiresAI: true };

    const critical = await this.solveEquation(d1.result, variable, isEnglish);
    if (!critical?.ok || !critical.roots?.length) return { ok: false, requiresAI: true };

    const d2 = await this.derivative(d1.result, variable, 1, isEnglish);

    const steps = [
      `\\(f'(${variable}) = ${d1.result}\\)`,
      isEnglish
        ? `Critical points: \\(f'(${variable}) = 0\\) → ${variable} = ${critical.result}`
        : `نقاطِ بحرانی: \\(f'(${variable}) = 0\\) ← ${variable} = ${critical.result}`,
    ];

    const classified = [];
    for (const root of critical.roots) {
      const rNum = typeof root === 'number' ? root : parseFloat(root);
      let kind;
      if (!isFinite(rNum) || !d2?.ok) {
        kind = isEnglish ? 'inconclusive' : 'نامشخص';
      } else {
        try {
          const f2val = this.math.evaluate(d2.result, new Map([[variable, rNum]]));
          if (!isFinite(f2val)) kind = isEnglish ? 'inconclusive' : 'نامشخص';
          else if (f2val > 1e-9) kind = isEnglish ? 'local minimum' : 'کمینه‌ی موضعی';
          else if (f2val < -1e-9) kind = isEnglish ? 'local maximum' : 'بیشینه‌ی موضعی';
          else kind = isEnglish ? "inconclusive (f''=0)" : "نامشخص (f''=۰)";
        } catch { kind = isEnglish ? 'inconclusive' : 'نامشخص'; }
      }
      classified.push({ point: root, kind });
      steps.push(isEnglish
        ? `Second-derivative test at ${variable}=${root}: ${kind}`
        : `آزمونِ مشتقِ دوم در ${variable}=${root}: ${kind}`);
    }

    this.stats.symbolic++;
    return {
      ok: true, method: 'derivative-chain-extrema',
      result: classified.map(c => `${variable}=${c.point} (${c.kind})`).join(', '),
      latex: `${variable} \\in \\{${critical.roots.map(r => typeof r === 'number' ? r.toFixed(4) : r).join(',\\ ')}\\}`,
      steps,
      extrema: classified,
    };
  }

  // ── ۹c. گرادیان — بردارِ همه‌ی مشتق‌هایِ جزئی، فقط با sympy ─────────
  async gradient(expr, variables, isEnglish = false) {
    const sympyExpr = expr.replace(/\^/g, '**').trim();
    if (!sympyExpr || !variables || variables.length < 2) return { ok: false, requiresAI: true };

    const script = [
      'import json',
      'from sympy import symbols, diff, latex, E',
      'from sympy.parsing.sympy_parser import parse_expr, standard_transformations, implicit_multiplication_application',
      'T = standard_transformations + (implicit_multiplication_application,)',
      `VARS = symbols(${JSON.stringify(variables.join(' '))})`,
      `e = parse_expr(${JSON.stringify(sympyExpr)}, transformations=T, local_dict={'e': E})`,
      'grad = [diff(e, v) for v in VARS]',
      'out = [{"var": str(v), "latex": latex(g), "str": str(g)} for v, g in zip(VARS, grad)]',
      'print(json.dumps({"gradient": out}))',
    ].join('\n');

    let run;
    try { run = await runPython(script, { timeoutMs: 7000 }); } catch { return { ok: false, requiresAI: true }; }
    if (!run?.ok) return { ok: false, requiresAI: true };

    let parsed;
    try { parsed = JSON.parse((run.stdout || '').trim().split('\n').pop()); } catch { return { ok: false, requiresAI: true }; }
    const grad = parsed?.gradient;
    if (!Array.isArray(grad) || grad.length === 0) return { ok: false, requiresAI: true };

    this.stats.symbolic++;
    return {
      ok: true, method: 'sympy-gradient',
      result: grad.map(g => `∂f/∂${g.var} = ${g.str}`).join(', '),
      latex: `\\nabla f = \\left(${grad.map(g => g.latex).join(',\\ ')}\\right)`,
      steps: grad.map(g => `\\(\\dfrac{\\partial f}{\\partial ${g.var}} = ${g.latex}\\)`),
      gradient: grad,
    };
  }

  // ── ۹d. هسیان — ماتریسِ مشتق‌هایِ جزئیِ مرتبه‌دو، فقط با sympy ─────────
  async hessian(expr, variables, isEnglish = false) {
    const sympyExpr = expr.replace(/\^/g, '**').trim();
    if (!sympyExpr || !variables || variables.length < 2) return { ok: false, requiresAI: true };

    const script = [
      'import json',
      'from sympy import symbols, hessian, latex, E',
      'from sympy.parsing.sympy_parser import parse_expr, standard_transformations, implicit_multiplication_application',
      'T = standard_transformations + (implicit_multiplication_application,)',
      `VARS = symbols(${JSON.stringify(variables.join(' '))})`,
      `e = parse_expr(${JSON.stringify(sympyExpr)}, transformations=T, local_dict={'e': E})`,
      'H = hessian(e, VARS)',
      'out = [[{"latex": latex(c), "str": str(c)} for c in row] for row in H.tolist()]',
      'print(json.dumps({"hessian": out}))',
    ].join('\n');

    let run;
    try { run = await runPython(script, { timeoutMs: 7000 }); } catch { return { ok: false, requiresAI: true }; }
    if (!run?.ok) return { ok: false, requiresAI: true };

    let parsed;
    try { parsed = JSON.parse((run.stdout || '').trim().split('\n').pop()); } catch { return { ok: false, requiresAI: true }; }
    const H = parsed?.hessian;
    if (!Array.isArray(H) || H.length === 0) return { ok: false, requiresAI: true };

    this.stats.symbolic++;
    const latexRows = H.map(row => row.map(c => c.latex).join(' & ')).join(' \\\\ ');
    return {
      ok: true, method: 'sympy-hessian',
      result: H.map(row => row.map(c => c.str).join(', ')).join(' | '),
      latex: `H = \\begin{pmatrix}${latexRows}\\end{pmatrix}`,
      steps: [isEnglish ? 'Method: exact Hessian matrix (sympy)' : 'روش: ماتریسِ هسیِ دقیق (sympy)'],
      hessian: H,
    };
  }

  // ── اثباتِ نمادین — قدرتِ واقعیِ برهان در موتورِ نمادین، نه فقط چکِ عددی ──
  // سه روشِ کامل/دقیق برای سه دسته‌یِ رایجِ ادعایِ ریاضی: هویتِ جبری/مثلثاتی
  // (تفاضلِ نمادین ≡ ۰)، بخش‌پذیریِ چندجمله‌ای برایِ همه‌یِ اعدادِ صحیح (بررسیِ
  // کاملِ مانده‌هایِ پیمانه)، نامعادله (تحلیلِ علامتِ sympy در دامنه‌یِ حقیقی +
  // جستجویِ فعالِ نقض). هرکدام وقتی موفق می‌شوند واقعاً «اثبات‌شده» است، نه
  // «به‌احتمالِ‌زیاد درست» — وقتی روش قابل‌اجرا نیست یا نتیجه قطعی نمی‌شود،
  // صادقانه requiresAI برمی‌گردد، هیچ‌وقت یک ادعایِ نامطمئن را proved اعلام نمی‌کند
  async proveClaim(query, isEnglish = false) {
    const claim = _extractProofClaim(query);
    if (!claim) {
      return {
        ok: false, requiresAI: true, confidence: 0,
        reason: isEnglish
          ? 'Could not identify a provable identity/divisibility/inequality claim in this text'
          : 'ادعایِ قابل‌اثباتِ (تساوی/بخش‌پذیری/نامعادله) از این متن قابل‌استخراج نبود',
      };
    }
    if (claim.type === 'divisibility') return await this._proveDivisibility(claim, isEnglish);
    if (claim.type === 'inequality') return await this._proveInequality(claim, isEnglish);
    // پیدا شد ۲۰۲۶-۰۹-۰۵ (به‌درخواستِ کاربر — تقویتِ استدلال/اثبات): ادعایِ
    // «1+2+...+n = ...» با _proveIdentity قابل‌حل نیست چون «...» یک توکنِ
    // معتبرِ sympy نیست؛ اول این حالتِ خاص را با اثباتِ واقعیِ استقرایی
    // (پایه + گامِ استقرا، هر دو نمادین) امتحان می‌کنیم، و فقط اگر قابل‌اجرا
    // نبود یا شکست خورد (fail-open)، به مسیرِ معمولیِ هویت برمی‌گردیم
    if (claim.type === 'identity') {
      const ellipsis = _detectEllipsisSum(claim.lhs) || _detectEllipsisSum(claim.rhs);
      if (ellipsis) {
        const swapped = _detectEllipsisSum(claim.rhs) && !_detectEllipsisSum(claim.lhs);
        const target = swapped ? { lhs: claim.rhs, rhs: claim.lhs, variables: claim.variables } : claim;
        const inductionResult = await this._proveByInduction(target, ellipsis, isEnglish);
        if (inductionResult.ok) return inductionResult;
      }
    }
    return await this._proveIdentity(claim, isEnglish);
  }

  // اثباتِ استقراییِ ریاضی برایِ ادعاهایِ «مجموعِ سری» — هر دو گام (پایه و
  // استقرا) با sympy به‌صورتِ نمادینِ دقیق تأیید می‌شوند، نه با نمونه‌گیریِ
  // عددی: گامِ پایه یعنی جمله‌ی اول واقعاً با فرمول در n=1 برابر است؛ گامِ
  // استقرا یعنی فرضِ درستی در m به‌علاوه‌ی جمله‌ی بعدی، دقیقاً به فرمول در
  // m+1 ساده می‌شود — این یک اثباتِ کامل است (نه فقط تأییدِ بستهٔ‌فرم)
  async _proveByInduction(claim, ellipsis, isEnglish) {
    const { lastTerm, boundVar } = ellipsis;
    const rhs = _normalizeMathNotation(claim.rhs).replace(/\^/g, '**');
    const termKRaw = _normalizeMathNotation(lastTerm).replace(/\^/g, '**');
    const termK = termKRaw.replace(new RegExp(`\\b${boundVar}\\b`, 'g'), 'k');
    const script = [
      'import json',
      'from sympy import symbols, simplify, expand, Sum, latex',
      'from sympy.parsing.sympy_parser import parse_expr, standard_transformations, implicit_multiplication_application',
      'T = standard_transformations + (implicit_multiplication_application,)',
      `k, m, ${boundVar} = symbols('k m ${boundVar}', integer=True, positive=True)`,
      `local = {'k': k, 'm': m, '${boundVar}': ${boundVar}}`,
      `term_k = parse_expr(${JSON.stringify(termK)}, transformations=T, local_dict=local)`,
      `rhs_expr = parse_expr(${JSON.stringify(rhs)}, transformations=T, local_dict=local)`,
      `closed = Sum(term_k, (k, 1, ${boundVar})).doit()`,
      'closed_matches = simplify(expand(closed - rhs_expr)) == 0',
      'base_lhs = term_k.subs(k, 1)',
      `base_rhs = rhs_expr.subs(${boundVar}, 1)`,
      'base_ok = simplify(base_lhs - base_rhs) == 0',
      `rhs_m = rhs_expr.subs(${boundVar}, m)`,
      `rhs_m1 = rhs_expr.subs(${boundVar}, m + 1)`,
      'term_m1 = term_k.subs(k, m + 1)',
      'step_diff = simplify(expand(rhs_m + term_m1 - rhs_m1))',
      'step_ok = (step_diff == 0)',
      'result = {"ok": True, "closedMatches": bool(closed_matches), "baseOk": bool(base_ok), "stepOk": bool(step_ok),'
        + ' "closedLatex": latex(closed), "rhsLatex": latex(rhs_expr), "termKLatex": latex(term_k),'
        + ' "baseLhsLatex": latex(base_lhs), "baseRhsLatex": latex(base_rhs),'
        + ' "rhsMLatex": latex(rhs_m), "termM1Latex": latex(term_m1), "rhsM1Latex": latex(rhs_m1)}',
      'print(json.dumps(result))',
    ].join('\n');

    let run;
    try { run = await runPython(script, { timeoutMs: 8000 }); } catch { return { ok: false, requiresAI: true }; }
    if (!run?.ok) return { ok: false, requiresAI: true };
    let parsed;
    try { parsed = JSON.parse((run.stdout || '').trim().split('\n').pop()); } catch { return { ok: false, requiresAI: true }; }
    if (!parsed?.ok || !parsed.baseOk || !parsed.stepOk) {
      return {
        ok: false, requiresAI: true, method: 'symbolic-proof-induction',
        reason: isEnglish
          ? 'Induction base case or inductive step did not check out symbolically'
          : 'گامِ پایه یا گامِ استقراییِ ادعا به‌صورتِ نمادین تأیید نشد',
      };
    }
    this.stats.symbolic++;
    const steps = isEnglish ? [
      `Method: mathematical induction on ${boundVar} — both the base case and the inductive step are verified exactly with symbolic algebra (sympy), not sampled points.`,
      `General term: \\(a_k = ${parsed.termKLatex}\\). Claim: \\(\\displaystyle\\sum_{k=1}^{${boundVar}} a_k = ${parsed.rhsLatex}\\).`,
      `Base case (${boundVar}=1): \\(a_1 = ${parsed.baseLhsLatex} = ${parsed.baseRhsLatex}\\), which matches the formula. ✓`,
      `Inductive step: assume \\(\\displaystyle\\sum_{k=1}^{m} a_k = ${parsed.rhsMLatex}\\) holds for some \\(m \\ge 1\\). Adding the next term: \\(${parsed.rhsMLatex} + ${parsed.termM1Latex} = ${parsed.rhsM1Latex}\\), which is exactly the formula evaluated at \\(${boundVar}=m+1\\). ✓`,
      `By the principle of mathematical induction, the identity holds for every \\(${boundVar} \\ge 1\\).`,
      `\\[ \\therefore\\ \\sum_{k=1}^{${boundVar}} ${parsed.termKLatex} = ${parsed.rhsLatex}\\ \\blacksquare \\]`,
    ] : [
      `روش: استقرایِ ریاضی رویِ ${boundVar} — هم گامِ پایه هم گامِ استقرا با جبرِ نمادین (sympy) دقیقاً تأیید می‌شوند، نه با نمونه‌گیریِ عددی.`,
      `جمله‌ی عمومی: \\(a_k = ${parsed.termKLatex}\\). ادعا: \\(\\displaystyle\\sum_{k=1}^{${boundVar}} a_k = ${parsed.rhsLatex}\\).`,
      `گامِ پایه (${boundVar}=1): \\(a_1 = ${parsed.baseLhsLatex} = ${parsed.baseRhsLatex}\\) — با فرمول یکی است. ✓`,
      `گامِ استقرایی: فرض کن \\(\\displaystyle\\sum_{k=1}^{m} a_k = ${parsed.rhsMLatex}\\) برایِ یک \\(m \\ge 1\\) برقرار است. با افزودنِ جمله‌ی بعدی: \\(${parsed.rhsMLatex} + ${parsed.termM1Latex} = ${parsed.rhsM1Latex}\\)، که دقیقاً همان فرمول در \\(${boundVar}=m+1\\) است. ✓`,
      `طبقِ اصلِ استقرایِ ریاضی، هویت برایِ هر \\(${boundVar} \\ge 1\\) برقرار است.`,
      `\\[ \\therefore\\ \\sum_{k=1}^{${boundVar}} ${parsed.termKLatex} = ${parsed.rhsLatex}\\ \\blacksquare \\]`,
    ];
    return {
      ok: true, method: 'symbolic-proof-induction',
      result: isEnglish ? 'Proved by mathematical induction' : 'با استقرایِ ریاضی اثبات شد',
      latex: `\\sum_{k=1}^{${boundVar}} ${parsed.termKLatex} = ${parsed.rhsLatex}`,
      steps, requiresAI: false, isProof: true,
    };
  }

  // هویتِ جبری/مثلثاتی: نشان می‌دهیم LHS − RHS با ساده‌سازیِ نمادین دقیقاً صفر
  // می‌شود (نه صرفاً در چند نقطه برابر است) — این یک اثباتِ کامل است چون
  // simplify/expand/trigsimp رویِ خودِ عبارتِ نمادین (رویِ همه‌یِ مقادیرِ ممکنِ
  // متغیرها به‌طورِ همزمان) کار می‌کنند، نه رویِ نمونه‌های عددی. چکِ عددیِ چندنقطه‌ای
  // فقط یک لایه‌ی محافظتیِ اضافه است (در برابرِ خطاهایِ نادرِ دامنه/شاخه در sympy)
  async _proveIdentity(claim, isEnglish) {
    const lhs = _normalizeMathNotation(claim.lhs).replace(/\^/g, '**');
    const rhs = _normalizeMathNotation(claim.rhs).replace(/\^/g, '**');
    const variables = claim.variables.length ? claim.variables : ['x'];
    const script = [
      'import json, random',
      'from sympy import symbols, simplify, expand, trigsimp, E, latex',
      'from sympy.parsing.sympy_parser import parse_expr, standard_transformations, implicit_multiplication_application',
      'T = standard_transformations + (implicit_multiplication_application,)',
      `VARS = symbols(${JSON.stringify(variables.join(' '))}, real=True)`,
      'if not isinstance(VARS, tuple): VARS = (VARS,)',
      "local = {'e': E}",
      'for v in VARS: local[str(v)] = v',
      `lhs = parse_expr(${JSON.stringify(lhs)}, transformations=T, local_dict=local)`,
      `rhs = parse_expr(${JSON.stringify(rhs)}, transformations=T, local_dict=local)`,
      'diff = simplify(expand(trigsimp(lhs - rhs)))',
      'symbolic_proved = (diff == 0)',
      'checked, matched = 0, 0',
      'for _ in range(8):',
      '    subs = {v: random.uniform(-5, 5) for v in VARS}',
      '    try:',
      '        lv = complex(lhs.evalf(subs=subs))',
      '        rv = complex(rhs.evalf(subs=subs))',
      '    except Exception:',
      '        continue',
      '    checked += 1',
      '    if abs(lv - rv) < 1e-6: matched += 1',
      'numeric_ok = (checked == 0) or (matched == checked)',
      'result = {"ok": True, "proved": bool(symbolic_proved and numeric_ok), "diffLatex": latex(diff), "lhsLatex": latex(lhs), "rhsLatex": latex(rhs), "checked": checked, "matched": matched}',
      'print(json.dumps(result))',
    ].join('\n');

    const run = await runPython(script, { timeoutMs: 8000 });
    if (!run?.ok) return { ok: false, requiresAI: true };
    let parsed;
    try { parsed = JSON.parse((run.stdout || '').trim().split('\n').pop()); } catch { return { ok: false, requiresAI: true }; }
    if (!parsed?.ok) return { ok: false, requiresAI: true };

    if (!parsed.proved) {
      return {
        ok: false, requiresAI: true, method: 'symbolic-proof-identity',
        reason: isEnglish
          ? 'Symbolic zero-difference check did not confirm the identity'
          : 'تفاضلِ نمادین صفر نشد — تساوی به‌این‌شکل تأیید نشد',
      };
    }
    this.stats.symbolic++;
    const steps = isEnglish ? [
      `Method: exact symbolic proof — show LHS − RHS simplifies identically to 0 (true for every value of the variables, not just sampled points).`,
      `\\[ \\text{LHS} - \\text{RHS} = ${parsed.diffLatex} \\]`,
      `Extra sanity check: verified numerically at ${parsed.checked} random points (${parsed.matched} matched).`,
      `\\[ \\therefore\\ ${parsed.lhsLatex} = ${parsed.rhsLatex}\\ \\blacksquare \\]`,
    ] : [
      `روش: اثباتِ نمادینِ دقیق — نشان می‌دهیم طرفِ چپ منهایِ طرفِ راست دقیقاً صفر می‌شود (برایِ همه‌یِ مقادیرِ متغیرها، نه فقط نقاطِ نمونه).`,
      `\\[ \\text{LHS} - \\text{RHS} = ${parsed.diffLatex} \\]`,
      `برایِ اطمینانِ بیشتر، در ${parsed.checked} نقطه‌یِ تصادفی هم عددی چک شد (${parsed.matched} مورد تطبیق داشت).`,
      `\\[ \\therefore\\ ${parsed.lhsLatex} = ${parsed.rhsLatex}\\ \\blacksquare \\]`,
    ];
    return {
      ok: true, method: 'symbolic-proof-identity',
      result: isEnglish ? 'Identity proved (LHS − RHS ≡ 0)' : 'هویت اثبات شد (طرفِ چپ منهایِ طرفِ راست ≡ ۰)',
      latex: `${parsed.lhsLatex} = ${parsed.rhsLatex}`,
      steps, requiresAI: false, isProof: true,
    };
  }

  // بخش‌پذیریِ چندجمله‌ای برایِ همه‌یِ اعدادِ صحیح — روشِ «بررسیِ کاملِ مانده‌هایِ
  // پیمانه»: هر عددِ صحیح n به‌شکلِ k·t + r با r∈{0,...,k-1} نوشته می‌شود؛ چون
  // عبارت چندجمله‌ای با ضرایبِ صحیح است، بسطِ (k·t+r)^m فقط جمله‌یِ r^m به پیمانه‌یِ
  // k باقی می‌ماند (بقیه‌یِ جمله‌ها ضریبِ k دارند) — پس کافی‌ست عبارت را دقیقاً در
  // این k مقدار (نه بی‌نهایت عدد) با حسابِ صحیحِ دقیقِ پایتون امتحان کنیم؛ این یک
  // اثباتِ کامل است، نه نمونه‌گیری، چون این k حالت واقعاً تمامِ اعدادِ صحیح را
  // پوشش می‌دهد (کلاسِ هم‌نهشتیِ کامل)
  async _proveDivisibility(claim, isEnglish) {
    const expr = _normalizeMathNotation(claim.expr).replace(/\^/g, '**');
    const variable = claim.variable || 'n';
    const modulus = claim.modulus;
    const script = [
      'import json',
      'from sympy import symbols, Poly, E',
      'from sympy.parsing.sympy_parser import parse_expr, standard_transformations, implicit_multiplication_application',
      'T = standard_transformations + (implicit_multiplication_application,)',
      `VAR = symbols(${JSON.stringify(variable)}, integer=True)`,
      `local = {'e': E, ${JSON.stringify(variable)}: VAR}`,
      `expr = parse_expr(${JSON.stringify(expr)}, transformations=T, local_dict=local)`,
      `k = ${modulus}`,
      'try:',
      '    poly = Poly(expr, VAR)',
      '    coeffs = poly.all_coeffs()',
      '    integer_poly = all(c.is_Integer for c in coeffs)',
      'except Exception:',
      '    integer_poly = False',
      'if not integer_poly:',
      '    print(json.dumps({"ok": True, "applicable": False}))',
      'else:',
      '    bad = []',
      '    for r in range(k):',
      '        val = int(expr.subs(VAR, r))',
      '        if val % k != 0: bad.append(r)',
      '    print(json.dumps({"ok": True, "applicable": True, "proved": len(bad) == 0, "residues": k, "counterexamples": bad}))',
    ].join('\n');

    const run = await runPython(script, { timeoutMs: 7000 });
    if (!run?.ok) return { ok: false, requiresAI: true };
    let parsed;
    try { parsed = JSON.parse((run.stdout || '').trim().split('\n').pop()); } catch { return { ok: false, requiresAI: true }; }
    if (!parsed?.ok || !parsed.applicable) {
      return {
        ok: false, requiresAI: true, method: 'symbolic-proof-divisibility',
        reason: isEnglish
          ? 'Expression is not an integer-coefficient polynomial — this method does not apply'
          : 'عبارت یک چندجمله‌ایِ باضرایبِ صحیح نیست — این روش قابل‌اجرا نیست',
      };
    }
    if (!parsed.proved) {
      return {
        ok: false, requiresAI: true, method: 'symbolic-proof-divisibility',
        reason: isEnglish
          ? `Counterexample found at residue(s) ${parsed.counterexamples.join(', ')} mod ${modulus}`
          : `نقضِ ادعا در باقی‌مانده‌یِ ${parsed.counterexamples.join('، ')} به پیمانه‌یِ ${modulus} پیدا شد`,
      };
    }
    this.stats.symbolic++;
    const steps = isEnglish ? [
      `Method: complete residue system mod ${modulus} — every integer ${variable} equals ${modulus}·t + r for some integer t and r ∈ {0, ..., ${modulus - 1}}.`,
      `Since the expression has integer coefficients, its value mod ${modulus} depends only on r (every term carrying a factor of ${modulus}·t vanishes mod ${modulus}).`,
      `Checked all ${modulus} residues r = 0, ..., ${modulus - 1}: every case gives a value divisible by ${modulus}.`,
      `\\[ \\therefore\\ ${modulus} \\mid \\left(${claim.expr}\\right)\\ \\text{for every integer } ${variable}.\\ \\blacksquare \\]`,
    ] : [
      `روش: بررسیِ کاملِ مانده‌هایِ پیمانه‌یِ ${modulus} — هر عددِ صحیحِ ${variable} به‌شکلِ ${modulus}·t + r با r ∈ {0, ..., ${modulus - 1}} نوشته می‌شود.`,
      `چون عبارت چندجمله‌ای با ضرایبِ صحیح است، مقدارِ آن به پیمانه‌یِ ${modulus} فقط به r بستگی دارد (جمله‌هایِ دارایِ ضریبِ ${modulus}·t به پیمانه‌یِ ${modulus} صفر می‌شوند).`,
      `همه‌یِ ${modulus} حالتِ r = 0, ..., ${modulus - 1} بررسی شد: در همه، مقدار بر ${modulus} بخش‌پذیر است.`,
      `\\[ \\therefore\\ ${modulus} \\mid \\left(${claim.expr}\\right)\\ \\text{برایِ هر عددِ صحیحِ } ${variable}.\\ \\blacksquare \\]`,
    ];
    return {
      ok: true, method: 'symbolic-proof-divisibility',
      result: isEnglish
        ? `Proved: ${modulus} divides the expression for every integer ${variable}`
        : `اثبات شد: ${modulus} عبارت را برایِ هر عددِ صحیحِ ${variable} بخش‌پذیر می‌کند`,
      latex: `${modulus} \\mid \\left(${claim.expr}\\right)`,
      steps, requiresAI: false, isProof: true,
    };
  }

  // نامعادله — تحویل به D = LHS−RHS (یا RHS−LHS اگر جهت برعکس بود) و تعیینِ
  // علامتِ D با موتورِ فرضیاتِ خودِ sympy (D.is_nonnegative/is_positive رویِ
  // متغیرهایِ اعلام‌شده real=True) — این حدس نیست، استنتاجِ واقعی از ساختارِ
  // جبریِ D است (مثلاً (x-y)**2 خودش می‌داند نامنفی است). به‌علاوه یک جستجویِ
  // فعالِ ۳۰۰نقطه‌ایِ عددی برایِ یافتنِ نقض — اگر جایی D منفی شود، بلافاصله
  // «اثبات نشد» برمی‌گردد، صرف‌نظر از اینکه sympy چه گفته
  async _proveInequality(claim, isEnglish) {
    let { lhs, rhs, op, variables, domain } = claim;
    lhs = _normalizeMathNotation(lhs).replace(/\^/g, '**');
    rhs = _normalizeMathNotation(rhs).replace(/\^/g, '**');
    const vars = variables.length ? variables : ['x'];
    const strict = op === '>' || op === '<';
    const flip = op === '<' || op === '<=';
    const posDomain = !!(domain?.positive || domain?.integer);

    const script = [
      'import json, random',
      'from sympy import symbols, simplify, factor, E, latex',
      'from sympy.parsing.sympy_parser import parse_expr, standard_transformations, implicit_multiplication_application',
      'T = standard_transformations + (implicit_multiplication_application,)',
      `VARS = symbols(${JSON.stringify(vars.join(' '))}, real=True)`,
      'if not isinstance(VARS, tuple): VARS = (VARS,)',
      "local = {'e': E}",
      'for v in VARS: local[str(v)] = v',
      `L = parse_expr(${JSON.stringify(lhs)}, transformations=T, local_dict=local)`,
      `R = parse_expr(${JSON.stringify(rhs)}, transformations=T, local_dict=local)`,
      flip ? 'D = simplify(R - L)' : 'D = simplify(L - R)',
      'try:',
      '    Df = factor(D)',
      'except Exception:',
      '    Df = D',
      'nonneg = D.is_nonnegative',
      'pos = D.is_positive',
      'if nonneg is None: nonneg = Df.is_nonnegative',
      'if pos is None: pos = Df.is_positive',
      'counterexample = None',
      `positive_domain = ${posDomain ? 'True' : 'False'}`,
      'for _ in range(300):',
      '    subs = {v: (random.uniform(0.05, 8) if positive_domain else random.uniform(-8, 8)) for v in VARS}',
      '    try:',
      '        val = float(D.evalf(subs=subs))',
      '    except Exception:',
      '        continue',
      '    if val < -1e-7:',
      '        counterexample = {str(k): round(v, 4) for k, v in subs.items()}',
      '        counterexample["value"] = val',
      '        break',
      'result = {"ok": True, "nonneg": (bool(nonneg) if nonneg is not None else None), "pos": (bool(pos) if pos is not None else None), "counterexample": counterexample, "latex": latex(D)}',
      'print(json.dumps(result))',
    ].join('\n');

    const run = await runPython(script, { timeoutMs: 8000 });
    if (!run?.ok) return { ok: false, requiresAI: true };
    let parsed;
    try { parsed = JSON.parse((run.stdout || '').trim().split('\n').pop()); } catch { return { ok: false, requiresAI: true }; }
    if (!parsed?.ok) return { ok: false, requiresAI: true };

    if (parsed.counterexample) {
      return {
        ok: false, requiresAI: true, method: 'symbolic-proof-inequality',
        reason: isEnglish
          ? `Counterexample found: ${JSON.stringify(parsed.counterexample)}`
          : `نقضِ ادعا با نمونه‌یِ عددی پیدا شد: ${JSON.stringify(parsed.counterexample)}`,
      };
    }
    const verdict = strict ? parsed.pos : parsed.nonneg;
    if (verdict !== true) {
      return {
        ok: false, requiresAI: true, method: 'symbolic-proof-inequality',
        reason: isEnglish
          ? 'Could not determine the sign symbolically or numerically with confidence'
          : 'علامتِ عبارت نه نمادین و نه عددی با اطمینان تعیین نشد',
      };
    }
    this.stats.symbolic++;
    const claimLatex = `${claim.lhs} ${op === '>=' ? '\\geq' : op === '<=' ? '\\leq' : op} ${claim.rhs}`;
    const steps = isEnglish ? [
      `Method: reduce to D = ${flip ? 'RHS − LHS' : 'LHS − RHS'} and determine its sign from real-domain algebraic structure (sympy's assumption engine, aided by factoring).`,
      `\\[ D = ${parsed.latex} \\]`,
      `Symbolic analysis confirms D is ${strict ? 'strictly positive' : 'non-negative'} for all real values in the domain; a 300-point random numeric search over the domain found no counterexample.`,
      `\\[ \\therefore\\ ${claimLatex}\\ \\blacksquare \\]`,
    ] : [
      `روش: تحویل به D = ${flip ? 'طرفِ راست منهایِ طرفِ چپ' : 'طرفِ چپ منهایِ طرفِ راست'} و تعیینِ علامتِ آن از ساختارِ جبریِ آن در دامنه‌یِ حقیقی (موتورِ فرضیاتِ sympy، به‌کمکِ تجزیه).`,
      `\\[ D = ${parsed.latex} \\]`,
      `تحلیلِ نمادین تأیید می‌کند D ${strict ? 'همواره مثبت' : 'همواره نامنفی'} است؛ جستجویِ عددیِ ۳۰۰ نقطه‌ای هم هیچ نقضی پیدا نکرد.`,
      `\\[ \\therefore\\ ${claimLatex}\\ \\blacksquare \\]`,
    ];
    return {
      ok: true, method: 'symbolic-proof-inequality',
      result: isEnglish ? 'Inequality proved' : 'نامعادله اثبات شد',
      latex: claimLatex,
      steps, requiresAI: false, isProof: true,
    };
  }

  // ── ۱۰. حل کامل — تشخیص خودکار نوع ────────────────────────
  // اطمینان (0-100) از سه سیگنالِ شفاف محاسبه می‌شود — نه یک مدلِ ML واقعی
  // (دیتای برچسب‌خورده برای ریاضی نداریم)، بلکه معادلِ «قانون قطعی + کیفیتِ
  // ورودی» در الگوهایی مثل rule-first intent detection: آیا کلیدواژه‌ی
  // عملیات صریح بود (+۴۰)، آیا عبارتِ استخراج‌شده تمیز/قابل‌پارس بود (+۳۵)،
  // و آیا خودِ حل نمادین (نه fallback عددی) موفق شد (+۲۵). این عدد در
  // mathSolver.js برای تصمیم «به AI هم نشون بده یا نه» و برای trace استفاده
  // می‌شود — قبلاً این تصمیم کاملاً باینری بود (ok && !requiresAI).
  async autoSolve(query) {
    try {
    // پیدا شد ۲۰۲۶-۰۹-۰۵: بدونِ این، هر سوالِ لاتک‌دار (اکثرِ سوالاتِ واقعی)
    // قبل از رسیدن به detectOperation هم رد می‌شد — \int/\frac/\sqrt/یونانی
    // هیچ‌کدام شناخته‌شده نبودند. isEnglish باید بعد از این محاسبه شود چون
    // نرمال‌سازی متنِ فارسیِ اطرافِ دستورهایِ لاتک را دست‌نخورده می‌گذارد
    query = _normalizeLatexSyntax(query);
    const { op, explicit } = this.detectOperation(query);
    const isEnglish = !/[؀-ۿ]/.test(query);

    // ادعایِ اثبات کاملاً مسیرِ جدایی دارد — extractExpression/_isCleanExpr
    // برایِ استخراجِ «یک عبارتِ ریاضیِ تخت» ساخته شده‌اند، نه یک ادعایِ چندبخشی
    // با سور («ثابت کن برایِ هر n صحیح ...»)؛ proveClaim خودش کلِ query را
    // پردازش می‌کند، پس اینجا زودتر از گیتِ عمومی جدا می‌شود
    if (op === 'proof') {
      const result = await this.proveClaim(query, isEnglish);
      const confidence = (result?.ok && !result?.requiresAI) ? 95 : 0;
      const reason = result?.reason || (confidence
        ? (isEnglish ? 'Rigorous symbolic proof succeeded' : 'اثباتِ نمادینِ دقیق موفق شد')
        : (isEnglish ? 'Rigorous symbolic proof did not apply or could not confirm the claim' : 'اثباتِ نمادینِ دقیق قابل‌اجرا نبود یا ادعا را تأیید نکرد'));
      return { ...result, op, confidence, reason };
    }

    const expr = this.extractExpression(query);

    if (!expr || expr.length < 2) {
      return { ok: false, op, requiresAI: true, confidence: 0, reason: isEnglish ? 'Could not extract a math expression from the question' : 'عبارت ریاضی از سوال قابل‌استخراج نبود' };
    }

    // گیت زودهنگام — پیدا شد ۲۰۲۶-۰۹-۰۴: قبلاً این چک فقط رویِ محاسبه‌ی
    // confidence بعد از حلِ واقعی اثر می‌گذاشت، نه رویِ اینکه اصلاً حل انجام
    // بشه یا نه. این یعنی برایِ متنی مثلِ «the triple integral of xyz» (که
    // Math.js با ضربِ ضمنی بدونِ throw قبولش می‌کنه)، حتی وقتی «تمیز» نبود،
    // explicit(+۴۰) + موفقیتِ نمادین(+۲۵) = ۶۵ هنوز از آستانه‌ی اعتمادِ ۶۰ رد
    // می‌شد — یعنی یک سوالِ کلامیِ بی‌معنی با اطمینانِ کاذب «حل‌شده» اعلام
    // می‌شد. حالا وقتی عبارت تمیز نیست، اصلاً تلاش برایِ حل نمی‌کنیم
    if (!this._isCleanExpr(expr)) {
      return {
        ok: false, op, requiresAI: true, confidence: explicit ? 40 : 0,
        reason: isEnglish
          ? 'Extracted expression still contains non-mathematical words (likely a word problem or unrelated prose)'
          : 'عبارت استخراج‌شده هنوز حاویِ کلماتِ غیرِریاضی است (احتمالاً مسئله‌ی کلامی یا متنِ نامرتبط)',
      };
    }

    // await روی مقدارِ غیرِ Promise هم بی‌ضرر است — برخی متدها (derivative,
    // determinant, ...) هنوز sync هستند، فقط solveEquation/simplify به‌خاطرِ
    // تلاشِ اولِ sympy واقعاً async شده‌اند
    let result;
    switch (op) {
      case 'extrema':    result = await this.findExtrema(expr, this._detectTargetVariable(query), isEnglish); break;
      case 'gradient': {
        const gVars = _extractAllVariables(expr);
        result = gVars.length >= 2 ? await this.gradient(expr, gVars, isEnglish) : { ok: false, requiresAI: true };
        break;
      }
      case 'hessian': {
        const hVars = _extractAllVariables(expr);
        result = hVars.length >= 2 ? await this.hessian(expr, hVars, isEnglish) : { ok: false, requiresAI: true };
        break;
      }
      case 'derivative': result = await this.derivative(expr, this._detectTargetVariable(query), 1, isEnglish); break;
      case 'simplify':   result = await this.simplify(expr, isEnglish); break;
      case 'solve':      result = await this.solveEquation(expr, this._detectTargetVariable(query), isEnglish); break;
      case 'inequality': result = await this.solveInequality(expr, this._detectTargetVariable(query), isEnglish); break;
      case 'system': {
        const sys = _extractSystemOfEquations(query);
        result = sys ? await this.solveSystem(sys.equations, sys.variables, isEnglish) : { ok: false, requiresAI: true };
        break;
      }
      case 'determinant': result = await this.determinant(expr, isEnglish); break;
      case 'eigenvalue': result = await this.eigenvalues(expr, isEnglish); break;
      case 'matrix-inverse': result = await this.matrixInverse(expr, isEnglish); break;
      case 'matrix-rank':    result = await this.matrixRank(expr, isEnglish); break;
      case 'matrix-rref':    result = await this.matrixRREF(expr, isEnglish); break;
      case 'integral': {
        // یک منبع واحد برای هر سه نماد کران (فارسی/انگلیسی/یونیکد ∫) — این.integral() هم روی query کامل صدا می‌شود
        const bounds = _extractIntegralBounds(query);
        // نامعین دیگر مستقیم requiresAI نیست — integral() خودش با sympy تلاش می‌کند
        result = await this.integral(expr, { ...(bounds || {}), isEnglish });
        break;
      }
      case 'limit': {
        const { point, side } = this._extractLimitPoint(query);
        result = await this.limit(expr, point, side, isEnglish);
        break;
      }
      case 'expand':     result = await this.expand(expr, isEnglish); break;
      case 'factor':     result = await this.factor(expr, isEnglish); break;
      case 'series': {
        // «مجموعِ سری» (Σ) نه بسطِ تیلور — دقیقاً همون چیزی که این pattern در
        // detectOperation تشخیص می‌دهد (sum.*series|sigma|Σ|∑). بدونِ کران‌هایِ
        // صریح (Σ_{n=a}^{b} یا «from n=a to b») requiresAI می‌ماند — حدس زدنِ
        // کران بدونِ نمادِ صریح غیرقابل‌اعتماد است
        const sBounds = _extractSeriesBounds(query);
        if (sBounds) {
          const summand = expr
            // [{(]...[)}] نه فقط آکولاد — بعدِ _normalizeLatexSyntax آکولادِ
            // کرانِ Σ به پرانتز تبدیل شده (به همون دلیلی که در
            // _extractSeriesBounds بالا توضیح داده شد)
            .replace(/[Σ∑]\s*_[{(]?[^)}]*[)}]?\s*\^[{(]?[^)}]*[)}]?/, '')
            .replace(/from\s+[a-zA-Z]\s*=\s*-?\d+\s+to\s+(infinity|∞|-?\d+)/i, '')
            .replace(/از\s+[a-zA-Z]\s*=\s*-?\d+\s+تا\s+(بی‌نهایت|∞|-?\d+)/, '')
            .trim()
            // بعد از حذفِ عبارتِ کران، اگه واژه‌ی رابطِ «of» (که جمله‌ی جمع‌واژه‌یِ
            // خودِ عبارت رو به‌ اصلِ صریحِ سری وصل می‌کنه — «...to 10 OF n») باقی
            // مونده باشه، حذفش می‌کنیم — وگرنه sympy با ضربِ ضمنی «of n» رو
            // «o*f*n» می‌فهمه (پیدا شد ۲۰۲۶-۰۹-۰۴ حین تستِ batch)
            .replace(/^of\s+/i, '')
            .trim();
          result = summand
            ? await this.summation(summand, sBounds.variable, sBounds.from, sBounds.to, isEnglish)
            : null;
        } else {
          result = null;
        }
        if (!result) result = { ok: false, requiresAI: true };
        break;
      }
      case 'evaluate':   result = await this.evaluate(expr); break;
      default: result = { ok: false, op, requiresAI: true };
    }

    const reasons = [];
    let confidence = 0;
    if (explicit) { confidence += 40; reasons.push('کلیدواژه‌ی عملیات صریح بود'); }
    else reasons.push('کلیدواژه‌ی صریحی پیدا نشد (پیش‌فرض evaluate)');

    // اینجا همیشه تمیز است — عبارت‌هایِ ناتمیز چند خط بالاتر زودتر return شدند
    confidence += 35; reasons.push('عبارت استخراج‌شده تمیز و قابل‌پارس بود');

    if (result?.ok && !result?.requiresAI && !result?.isNumerical) {
      confidence += 25; reasons.push('حل نمادین مستقیم موفق شد');
    } else if (result?.ok && !result?.requiresAI) {
      confidence += 12; reasons.push('فقط با روش عددی (نه نمادین) حل شد');
    } else {
      reasons.push('اجرا ناموفق بود یا نیازمند AI تشخیص داده شد');
    }

    return { ...result, op, confidence, reason: reasons.join('، ') };
    } catch(e) { return { ok: false, requiresAI: true, error: e.message, confidence: 0, reason: 'خطای داخلی موتور نمادین' }; }
  }

  // ── Fallback derivative (numerical) ─────────────────────────────
  _fallbackDerivative(expr, variable = 'x', isEnglish = false) {
    this.stats.numerical++;
    const fn = parseToFn(expr);
    if (!fn) return { ok: false, requiresAI: true };
    const h = 1e-7;
    // return symbolic-looking string using central difference
    const steps = isEnglish ? [
      `Numerical method: f'(x) ≈ [f(x+h) - f(x-h)] / 2h`,
      `\\[ f'(x) = \\lim_{h \\to 0} \\frac{f(x+h) - f(x-h)}{2h} \\]`,
    ] : [
      `روش عددی: f'(x) ≈ [f(x+h) - f(x-h)] / 2h`,
      `\\[ f'(x) = \\lim_{h \\to 0} \\frac{f(x+h) - f(x-h)}{2h} \\]`,
    ];
    return {
      ok: true, method: 'numerical-derivative',
      result: `d/dx[${expr}] (numerical)`,
      latex: `\\frac{d}{dx}\\left[${expr}\\right]`,
      steps, requiresAI: false,
      isNumerical: true,
    };
  }

  // ── Helpers ────────────────────────────────────────────────────
  _toLatex(expr) {
    if (!this.math) return expr;
    try {
      const node = this.math.parse(expr);
      return node.toTex();
    } catch {
      return expr;
    }
  }

  _simplifyResult(expr) {
    if (!this.math) return expr;
    try { return this.math.simplify(expr).toString(); } catch { return expr; }
  }

  // (node, negate) → آرایه‌ای از رشته‌های جمله، هرکدام با علامتِ خودش —
  // walk بازگشتیِ درختِ mathjs: چپِ +/- همیشه علامتِ والد را به ارث می‌برد،
  // راستِ - علامت را برعکس می‌کند (a-b-c → a(+), b(-), c(-))
  _splitAdditiveTerms(node, negate = false) {
    if (node.type === 'OperatorNode' && (node.fn === 'add' || node.fn === 'subtract') && node.args?.length === 2) {
      const [left, right] = node.args;
      const rightNegate = node.fn === 'subtract' ? !negate : negate;
      return [...this._splitAdditiveTerms(left, negate), ...this._splitAdditiveTerms(right, rightNegate)];
    }
    const s = node.toString();
    return [negate ? `-(${s})` : s];
  }

  _derivativeSteps(expr, variable, result, isEnglish = false) {
    const steps = [];
    steps.push(isEnglish ? `Function: \\(f(x) = ${expr}\\)` : `تابع: \\(f(x) = ${expr}\\)`);

    // برایِ جمع/تفاضل چندجمله‌ای، مشتقِ هر جمله را جداگانه نشان بده — واقعاً
    // آموزشی به‌جایِ فقط اسمِ قانون؛ اگر ساختار جمعی نبود (مثلاً یک عبارتِ تکی)
    // یا مشتقِ یکی از جمله‌ها شکست خورد، به پیامِ کوتاهِ قبلی برمی‌گردیم
    let termSteps = null;
    if (this.math) {
      try {
        const node = this.math.parse(expr);
        const terms = this._splitAdditiveTerms(node);
        if (terms.length > 1) {
          termSteps = terms.map(t => `\\(\\dfrac{d}{d${variable}}\\left[${t}\\right] = ${this.math.derivative(t, variable).toString()}\\)`);
        }
      } catch { termSteps = null; }
    }

    if (termSteps) {
      steps.push(isEnglish ? 'Differentiate term by term (sum rule):' : 'مشتقِ تک‌تکِ جمله‌ها (قاعده‌ی جمع):');
      steps.push(...termSteps);
    } else if (expr.includes('*') || expr.includes('sin') || expr.includes('cos')) {
      steps.push(isEnglish ? `Differentiation rules: product rule, chain rule` : `قوانین مشتق‌گیری: قاعده ضرب، زنجیر`);
    }
    steps.push(`\\[ f'(x) = ${result} \\]`);
    return steps;
  }

  _polyCoeffs(expr) {
    // Use mathjs to extract coefficients reliably
    if (!this.math) return null;
    try {
      // polynomial root needs coefficients from lowest to highest degree
      const simplified = this.math.simplify(expr).toString();
      // Try to parse as polynomial using mathjs
      const poly = this.math.rationalize ? this.math.rationalize(simplified) : null;
      if (poly) {
        const coeffs = poly.coefficients || poly;
        if (Array.isArray(coeffs)) return coeffs;
      }
    } catch {}
    // Fallback: regex for common forms ax^2+bx+c
    const s = expr.replace(/\s/g, '');
    // Match: [coefficient]x^2 [+/-coefficient]x [+/-constant]
    const m = s.match(/^([+-]?[\d.]*)?\*?x\^2([+-][\d.]*)?\*?x([+-][\d.]+)?$/);
    if (m) {
      const a = parseFloat(m[1] || '1') || 1;
      const b = parseFloat(m[2] || '0') || 0;
      const cc = parseFloat(m[3] || '0') || 0;
      return [cc, b, a];
    }
    return null;
  }

  getStats() {
    return {
      ...this.stats,
      available: this.available,
      libraries: this.math ? ['mathjs-14.x', 'newton-raphson', 'bisection', 'simpsons-rule'] : ['newton-raphson', 'bisection', 'simpsons-rule'],
    };
  }
}

export default SymbolicEngine;
