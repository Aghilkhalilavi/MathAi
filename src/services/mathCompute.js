// src/services/mathCompute.js
// ════════════════════════════════════════════════════════════════
// Math.js Integration — Symbolic Computation & Evaluation
// Uses mathjs library for exact mathematical operations
// ════════════════════════════════════════════════════════════════

import { createRequire } from 'module';
const require = createRequire(import.meta.url);
const math = require('mathjs');

// ── Evaluate a math expression safely ─────────────────────────
export function evaluate(expr, scope = {}) {
  try {
    const node = math.parse(expr);
    const compiled = node.compile();
    return compiled.evaluate(scope);
  } catch (e) {
    return { error: e.message };
  }
}

// ── Simplify a math expression ─────────────────────────────────
export function simplify(expr) {
  try {
    const simplified = math.simplify(expr);
    return simplified.toString();
  } catch (e) {
    return expr; // Return original if simplification fails
  }
}

// ── Differentiate an expression ────────────────────────────────
export function derivative(expr, variable = 'x') {
  try {
    const d = math.derivative(expr, variable);
    return d.toString();
  } catch (e) {
    return { error: e.message };
  }
}

// ── Compute definite integral numerically ──────────────────────
export function integrate(expr, variable = 'x', a = 0, b = 1) {
  try {
    // Numerical integration using Simpson's rule
    const fn = math.compile(expr);
    const n = 1000; // subintervals (must be even)
    const h = (b - a) / n;
    let sum = fn.evaluate({ [variable]: a }) + fn.evaluate({ [variable]: b });
    
    for (let i = 1; i < n; i++) {
      const x = a + i * h;
      const coeff = i % 2 === 0 ? 2 : 4;
      sum += coeff * fn.evaluate({ [variable]: x });
    }
    
    return (h / 3) * sum;
  } catch (e) {
    return { error: e.message };
  }
}

// ── Solve equations (find roots) ──────────────────────────────
// توجه: math.polynomialRoot() ورودی‌اش ضرایب عددی جداگانه است (const, x¹, x², ...)
// نه یک رشتهٔ عبارت مثل 'x^2-4' — فراخوانی با رشته همیشه throw می‌کند.
export function solveEquation(expr, variable = 'x') {
  try {
    const coeffs = extractPolynomialCoeffs(expr, variable);
    if (coeffs) {
      const solutions = math.polynomialRoot(...coeffs);
      return solutions.map(s => typeof s === 'object' ? s.toString() : s);
    }
  } catch {
    // نه چندجمله‌ای قابل استخراج — به روش عددی چندنقطه‌ای بروید
  }

  // Fallback: Newton-Raphson از چند نقطهٔ شروع مختلف تا ریشه‌های متعدد پیدا شوند
  try {
    const f = math.compile(expr);
    const fPrime = math.derivative(expr, variable).compile();
    const seeds = [-20, -10, -5, -2, -1, -0.5, 0, 0.5, 1, 2, 5, 10, 20];
    const roots = [];
    for (const x0 of seeds) {
      const r = newtonRaphson(f, fPrime, variable, x0);
      if (r === null) continue;
      // فقط ریشهٔ واقعاً معتبر را قبول کن (f(r) واقعاً نزدیک صفر باشد)
      const fr = f.evaluate({ [variable]: r });
      if (!isFinite(fr) || Math.abs(fr) > 1e-6) continue;
      if (!roots.some(existing => Math.abs(existing - r) < 1e-6)) roots.push(r);
    }
    if (roots.length > 0) return roots.sort((a, b) => a - b);
    return { error: 'ریشهٔ واقعی در بازهٔ جستجو یافت نشد.' };
  } catch (e) {
    return { error: 'Cannot solve analytically. Try numerical methods.' };
  }
}

// چندجمله‌ای تک‌متغیره را به آرایهٔ ضرایب [c0, c1, c2, ...] تبدیل می‌کند؛ اگر چندجمله‌ای نباشد null برمی‌گرداند
function extractPolynomialCoeffs(expr, variable = 'x') {
  // با مشتق‌گیری مکرر درجه و ضرایب را استخراج می‌کنیم (کار می‌کند تا زمانی که عبارت واقعاً چندجمله‌ای باشد)
  let current = math.simplify(expr);
  const coeffs = [];
  for (let degree = 0; degree < 12; degree++) {
    const c = current.evaluate({ [variable]: 0 });
    if (typeof c !== 'number' || !isFinite(c)) return null;
    coeffs.push(c / factorial(degree));
    const isZeroNow = math.simplify(current).toString() === '0';
    if (isZeroNow) return coeffs;
    current = math.derivative(current, variable);
  }
  return null; // درجهٔ بالاتر از حد پشتیبانی — چندجمله‌ای فرض نمی‌شود
}

function factorial(n) { let r = 1; for (let i = 2; i <= n; i++) r *= i; return r; }

// ── Newton-Raphson numerical solver — یک ریشه از یک نقطهٔ شروع، یا null اگر همگرا نشد ──
function newtonRaphson(f, fPrime, variable = 'x', x0 = 0, tol = 1e-10, maxIter = 100) {
  let x = x0;
  for (let i = 0; i < maxIter; i++) {
    const fx = f.evaluate({ [variable]: x });
    const fpx = fPrime.evaluate({ [variable]: x });

    if (!isFinite(fx) || !isFinite(fpx)) return null;
    if (Math.abs(fpx) < 1e-15) return null; // مشتق صفر — این نقطه به ریشه همگرا نمی‌شود، x فعلی را به‌عنوان ریشه فرض نکن

    const xNew = x - fx / fpx;
    if (!isFinite(xNew)) return null;
    if (Math.abs(xNew - x) < tol) {
      return Math.round(xNew * 1e10) / 1e10;
    }
    x = xNew;
  }
  return null; // در maxIter همگرا نشد
}

// ── Matrix operations ──────────────────────────────────────────
export function matrixOperation(operation, ...args) {
  try {
    switch (operation) {
      case 'determinant':
        return math.det(math.matrix(args[0]));
      case 'inverse':
        return math.inv(math.matrix(args[0])).toArray();
      case 'eigenvalues':
        return math.eigs(math.matrix(args[0]));
      case 'multiply':
        return math.multiply(math.matrix(args[0]), math.matrix(args[1])).toArray();
      case 'transpose':
        return math.transpose(math.matrix(args[0])).toArray();
      default:
        return { error: `Unknown operation: ${operation}` };
    }
  } catch (e) {
    return { error: e.message };
  }
}

// ── Format result for LaTeX output ─────────────────────────────
export function toLatex(expr) {
  try {
    const node = math.parse(expr);
    return node.toTex();
  } catch {
    return expr;
  }
}

// ── Parse and evaluate a math problem ──────────────────────────
export function computeProblem(problem) {
  const result = {
    input: problem,
    steps: [],
    answer: null,
    latex: null,
    graphable: false,
    graphExpression: null,
  };

  try {
    // Try to parse as expression
    const node = math.parse(problem);
    result.steps.push(`Parsed: ${node.toString()}`);
    
    // Try simplification
    const simplified = math.simplify(node);
    result.steps.push(`Simplified: ${simplified.toString()}`);

    // Try evaluation — عبارت‌های نمادین (با متغیر آزاد مثل x) قابل evaluate() بدون scope نیستند؛
    // این نباید کل نتیجه را error کند، چون parse/simplify/latex قبلاً موفق بوده‌اند
    try {
      const evaluated = simplified.evaluate();
      result.answer = evaluated;
      result.steps.push(`Result: ${evaluated}`);
    } catch {
      result.answer = simplified.toString();
      result.steps.push(`Symbolic result (free variable — cannot evaluate to a number): ${simplified.toString()}`);
    }

    // Generate LaTeX
    result.latex = node.toTex();
    
    // Check if it's a function (graphable)
    if (problem.includes('x') || problem.includes('sin') || problem.includes('cos')) {
      result.graphable = true;
      result.graphExpression = problem;
    }
    
    return result;
  } catch (e) {
    result.error = e.message;
    return result;
  }
}

export default {
  evaluate,
  simplify,
  derivative,
  integrate,
  solveEquation,
  matrixOperation,
  toLatex,
  computeProblem,
};
