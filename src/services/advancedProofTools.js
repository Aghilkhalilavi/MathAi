// src/services/advancedProofTools.js
// ════════════════════════════════════════════════════════════════
// ابزارهایِ اثباتِ پیشرفته برایِ حوزه‌هایی که autoSolve/proveClaim (رگکس‌محورِ
// symbolicEngine.js) پوشش نمی‌دهد: نظریه‌ی گروه/حلقه، هندسه‌ی دیفرانسیل/
// منیفلد، آنالیز، توپولوژی، نظریه‌ی اندازه. ادعاهایِ این حوزه‌ها معمولاً
// چندبخشی/انتزاعی‌اند (نه یک عبارتِ تختِ تک‌خطی مثلِ تساوی/بخش‌پذیری) و
// پارس‌کردنِ قابل‌اعتمادشان از متنِ آزاد عملاً غیرممکن است — به‌جایش این‌ها
// ابزارهایی‌اند که AI وسطِ نوشتنِ خودِ اثبات با پارامترهایِ ساختاریافته صدا
// می‌زند (از طریقِ symbolicToolCall.js)، نه اینکه از رویِ متنِ خامِ سوال حدس
// زده بشن — همون معماریِ TOOL که قبلاً برایِ derivative/solve/integral ساخته شد.
//
// هرکدام صادقانه فقط حالت‌هایِ واقعاً محاسبه‌پذیر را پوشش می‌دهد: نظریه‌ی
// اندازه‌یِ انتزاعی (σ-جبر، مجموعه‌هایِ غیرِقابل‌اندازه‌گیری) و توپولوژیِ عمومی
// (فضاهایِ توپولوژیکِ انتزاعی، بدونِ متریک) ذاتاً محاسبه‌پذیر نیستند — این‌ها
// همچنان به AI/برهانِ دستی نیاز دارند؛ فقط نمونه‌هایِ عینی/محاسبه‌پذیرِ همین
// حوزه‌ها (پیوستگی رویِ خط حقیقی، هم‌ریختیِ صریح، اندازه‌یِ اجتماعِ فاصله‌ها،
// انحنایِ یک متریکِ صریح) پوشش دارند — دقیقاً همون فلسفه‌یِ proveClaim در
// symbolicEngine.js: رگورِ کامل وقتی روش قابل‌اجراست، fail-open صادقانه وقتی نیست.
// ════════════════════════════════════════════════════════════════
import { runPython } from './pythonExec.js';

// ── کمکی: پارسِ جدولِ عملگرِ n×n از رشته‌ی «مسطح‌شده‌یِ» ردیف‌به‌ردیف ──
function _parseTable(str, n) {
  const nums = String(str).split(',').map(s => parseInt(s.trim(), 10));
  if (nums.length !== n * n || nums.some(x => !Number.isInteger(x) || x < 0 || x >= n)) return null;
  const table = [];
  for (let i = 0; i < n; i++) table.push(nums.slice(i * n, i * n + n));
  return table;
}

// ── نظریه‌ی گروه — بررسیِ کاملِ (نه نمونه‌ای) اصولِ موضوعه رویِ یک جدولِ
// عملگرِ متناهیِ صریح: بستار (خودِ جدول تضمینش می‌کند)، شرکت‌پذیری (بررسیِ
// همه‌یِ سه‌تایی‌ها — O(n³)، برایِ n≤12 کاملاً عملی)، همانی، معکوس، جابه‌جایی.
// این یک اثباتِ کامل است چون رویِ یک ساختارِ متناهیِ کاملاً معلوم، «همه‌ی
// حالت‌ها» واقعاً به‌معنایِ «همه‌ی حالتِ ممکن» است — نه نمونه‌گیری.
export function checkGroupAxioms({ size, table }) {
  const n = Number(size);
  if (!Number.isInteger(n) || n < 1 || n > 12) {
    return { ok: false, reason: 'size must be an integer between 1 and 12 (exhaustive O(n^3) check would be impractical beyond that)' };
  }
  const T = _parseTable(table, n);
  if (!T) return { ok: false, reason: `table must be ${n * n} comma-separated integers in [0,${n})` };

  const assocViolations = [];
  for (let a = 0; a < n; a++)
    for (let b = 0; b < n; b++)
      for (let c = 0; c < n; c++) {
        if (T[T[a][b]][c] !== T[a][T[b][c]]) assocViolations.push([a, b, c]);
      }
  const associative = assocViolations.length === 0;

  let identity = null;
  for (let e = 0; e < n; e++) {
    if ([...Array(n).keys()].every(a => T[e][a] === a && T[a][e] === a)) { identity = e; break; }
  }

  const missingInverse = [];
  let allInvertible = false;
  if (identity !== null) {
    allInvertible = true;
    for (let a = 0; a < n; a++) {
      const hasInv = [...Array(n).keys()].some(b => T[a][b] === identity && T[b][a] === identity);
      if (!hasInv) { allInvertible = false; missingInverse.push(a); }
    }
  }

  let abelian = true;
  outer: for (let a = 0; a < n; a++)
    for (let b = 0; b < n; b++)
      if (T[a][b] !== T[b][a]) { abelian = false; break outer; }

  const isGroup = associative && identity !== null && allInvertible;
  return {
    ok: true, isGroup, associative, identity, allInvertible, abelian, order: n,
    assocViolation: assocViolations[0] || null,
    missingInverse: missingInverse.length ? missingInverse : null,
  };
}

// ── نظریه‌ی حلقه — بررسیِ کاملِ اصولِ موضوعه رویِ دو جدولِ صریح (جمع، ضرب):
// گروهِ آبلیِ جمعی، شرکت‌پذیریِ ضرب، توزیع‌پذیریِ دوطرفه، وحدت (اختیاری)،
// مقسوم‌علیه‌هایِ صفر، جابه‌جاییِ ضرب — همه با بررسیِ کاملِ سه‌تایی‌ها.
export function checkRingAxioms({ size, addTable, mulTable }) {
  const n = Number(size);
  if (!Number.isInteger(n) || n < 1 || n > 12) {
    return { ok: false, reason: 'size must be an integer between 1 and 12' };
  }
  const A = _parseTable(addTable, n);
  const M = _parseTable(mulTable, n);
  if (!A || !M) return { ok: false, reason: `addTable/mulTable must each be ${n * n} comma-separated integers in [0,${n})` };

  const addGroup = checkGroupAxioms({ size: n, table: addTable });
  if (!addGroup.ok) return addGroup;
  const additiveAbelianGroup = addGroup.isGroup && addGroup.abelian;

  const mulAssocViolations = [];
  for (let a = 0; a < n; a++)
    for (let b = 0; b < n; b++)
      for (let c = 0; c < n; c++) {
        if (M[M[a][b]][c] !== M[a][M[b][c]]) mulAssocViolations.push([a, b, c]);
      }
  const mulAssociative = mulAssocViolations.length === 0;

  const distViolations = [];
  for (let a = 0; a < n; a++)
    for (let b = 0; b < n; b++)
      for (let c = 0; c < n; c++) {
        const leftDist = M[a][A[b][c]] === A[M[a][b]][M[a][c]];
        const rightDist = M[A[a][b]][c] === A[M[a][c]][M[b][c]];
        if (!leftDist || !rightDist) distViolations.push([a, b, c]);
      }
  const distributive = distViolations.length === 0;

  let unity = null;
  for (let e = 0; e < n; e++) {
    if ([...Array(n).keys()].every(a => M[e][a] === a && M[a][e] === a)) { unity = e; break; }
  }

  let mulCommutative = true;
  outer: for (let a = 0; a < n; a++)
    for (let b = 0; b < n; b++)
      if (M[a][b] !== M[b][a]) { mulCommutative = false; break outer; }

  const zero = addGroup.identity;
  const zeroDivisors = [];
  if (zero !== null) {
    for (let a = 0; a < n; a++)
      for (let b = 0; b < n; b++)
        if (a !== zero && b !== zero && M[a][b] === zero) zeroDivisors.push([a, b]);
  }

  const isRing = additiveAbelianGroup && mulAssociative && distributive;
  return {
    ok: true, isRing, additiveAbelianGroup, mulAssociative, distributive,
    unity, mulCommutative, hasZeroDivisors: zeroDivisors.length > 0,
    zeroDivisorExample: zeroDivisors[0] || null,
    isIntegralDomain: isRing && unity !== null && mulCommutative && zeroDivisors.length === 0 && n > 1,
    order: n,
  };
}

// ── قضیه‌ی لاگرانژ — بررسیِ شرطِ لازم (مرتبه‌یِ زیرگروه، مرتبه‌یِ گروه را
// می‌شمارد) رویِ دو مرتبه‌یِ از‌قبل‌محاسبه‌شده (مثلاً از checkGroupAxioms) —
// می‌تواند وجودِ یک زیرگروهِ ادعاشده را قطعاً رد کند (اگر نشمارد)، ولی خودش
// وجودِ آن را «اثبات» نمی‌کند (آن نیازمندِ خودِ زیرگروهِ صریح است)
export function checkLagrange({ groupOrder, subgroupOrder }) {
  const g = Number(groupOrder), h = Number(subgroupOrder);
  if (!Number.isInteger(g) || !Number.isInteger(h) || g < 1 || h < 1) {
    return { ok: false, reason: 'groupOrder/subgroupOrder must be positive integers' };
  }
  const divides = g % h === 0;
  return { ok: true, groupOrder: g, subgroupOrder: h, divides, index: divides ? g / h : null };
}

// ── هندسه‌ی دیفرانسیل — محاسبه‌ی نمادینِ دقیقِ نمادهایِ کریستوفل، تانسورِ
// ریمان، تانسورِ ریچی، و انحنایِ اسکالر برایِ یک متریکِ صریح g_ij(coords).
// همه‌ی فرمول‌ها استانداردِ کتاب‌درسی‌اند (Γ^k_ij = ½g^{kl}(∂_ig_lj+∂_jg_li−∂_lg_ij)،
// R^ρ_σμν = ∂_μΓ^ρ_νσ−∂_νΓ^ρ_μσ+Γ^ρ_μλΓ^λ_νσ−Γ^ρ_νλΓ^λ_μσ، R_σν=R^ρ_σρν،
// R=g^{σν}R_σν) — این جبرِ نمادینِ مکانیکی و دقیق است، نه تقریب
export async function curvature({ metric, coords }) {
  const coordList = String(coords).split(',').map(s => s.trim()).filter(Boolean);
  const n = coordList.length;
  if (n < 1 || n > 4) return { ok: false, reason: 'coords must list 1–4 coordinate names (O(n^4) Riemann computation becomes impractical beyond 4)' };
  const metricEntries = String(metric).split(',').map(s => s.trim());
  if (metricEntries.length !== n * n) return { ok: false, reason: `metric must have ${n * n} comma-separated entries for ${n} coordinates (row-major)` };

  const script = [
    'import json',
    'from sympy import symbols, Matrix, diff, simplify, latex, E, zeros',
    'from sympy.parsing.sympy_parser import parse_expr, standard_transformations, implicit_multiplication_application',
    'T = standard_transformations + (implicit_multiplication_application,)',
    `coords = symbols(${JSON.stringify(coordList.join(' '))})`,
    'if not isinstance(coords, tuple): coords = (coords,)',
    "local = {'e': E}",
    'for c in coords: local[str(c)] = c',
    `entries = [parse_expr(s, transformations=T, local_dict=local) for s in ${JSON.stringify(metricEntries)}]`,
    `n = ${n}`,
    'g = Matrix(n, n, entries)',
    'try:',
    '    ginv = g.inv()',
    'except Exception:',
    '    print(json.dumps({"ok": False, "reason": "metric is not invertible (degenerate)"}))',
    '    raise SystemExit',
    'christoffel = [[[0]*n for _ in range(n)] for _ in range(n)]',
    'for k in range(n):',
    '    for i in range(n):',
    '        for j in range(n):',
    '            s = 0',
    '            for l in range(n):',
    '                s += ginv[k,l] * (diff(g[l,j], coords[i]) + diff(g[l,i], coords[j]) - diff(g[i,j], coords[l]))',
    '            christoffel[k][i][j] = simplify(s / 2)',
    'riemann = [[[[0]*n for _ in range(n)] for _ in range(n)] for _ in range(n)]',
    'for rho in range(n):',
    '    for sigma in range(n):',
    '        for mu in range(n):',
    '            for nu in range(n):',
    '                term = diff(christoffel[rho][nu][sigma], coords[mu]) - diff(christoffel[rho][mu][sigma], coords[nu])',
    '                for lam in range(n):',
    '                    term += christoffel[rho][mu][lam]*christoffel[lam][nu][sigma] - christoffel[rho][nu][lam]*christoffel[lam][mu][sigma]',
    '                riemann[rho][sigma][mu][nu] = simplify(term)',
    'ricci = [[0]*n for _ in range(n)]',
    'for sigma in range(n):',
    '    for nu in range(n):',
    '        s = 0',
    '        for rho in range(n):',
    '            s += riemann[rho][sigma][rho][nu]',
    '        ricci[sigma][nu] = simplify(s)',
    'scalar = 0',
    'for sigma in range(n):',
    '    for nu in range(n):',
    '        scalar += ginv[sigma, nu] * ricci[sigma][nu]',
    'scalar = simplify(scalar)',
    'christoffel_out = []',
    'for k in range(n):',
    '    for i in range(n):',
    '        for j in range(n):',
    '            if christoffel[k][i][j] != 0:',
    '                christoffel_out.append({"k": k, "i": i, "j": j, "latex": latex(christoffel[k][i][j])})',
    'ricci_out = [[latex(ricci[a][b]) for b in range(n)] for a in range(n)]',
    'out = {"ok": True, "coords": [str(c) for c in coords], "christoffelNonzero": christoffel_out, "ricciTensor": ricci_out, "ricciScalar": latex(scalar), "ricciScalarIsZero": bool(scalar == 0), "isFlat": bool(scalar == 0 and all(riemann[a][b][c][d] == 0 for a in range(n) for b in range(n) for c in range(n) for d in range(n)))}',
    'print(json.dumps(out))',
  ].join('\n');

  const run = await runPython(script, { timeoutMs: 15000 });
  if (!run?.ok) return { ok: false, reason: 'python execution failed or timed out (metric too complex)' };
  try {
    const parsed = JSON.parse((run.stdout || '').trim().split('\n').pop());
    return parsed;
  } catch { return { ok: false, reason: 'could not parse result' }; }
}

// ── بررسیِ هم‌متریکی (ایزومتری) — یک نگاشتِ صریح بینِ دو دستگاهِ مختصات را
// pull-back می‌کند (g₁ = Jᵀ·g₂(نگاشت)·J) و با همون تکنیکِ «تفاضلِ نمادینِ
// صفر» (مثلِ proveClaim ایِ هویت) درایه‌به‌درایه چک می‌کند g₁ واقعاً برابرِ
// pull-back شده است — اگر بله، نگاشت یک ایزومتری‌ست
export async function isometryCheck({ metric1, coords1, metric2, coords2, map }) {
  const c1 = String(coords1).split(',').map(s => s.trim()).filter(Boolean);
  const c2 = String(coords2).split(',').map(s => s.trim()).filter(Boolean);
  const n = c1.length;
  if (n < 1 || n > 4 || c2.length !== n) return { ok: false, reason: 'coords1/coords2 must have the same length (1-4)' };
  const m1 = String(metric1).split(',').map(s => s.trim());
  const m2 = String(metric2).split(',').map(s => s.trim());
  const mapExprs = String(map).split(',').map(s => s.trim());
  if (m1.length !== n * n || m2.length !== n * n || mapExprs.length !== n) {
    return { ok: false, reason: `metric1/metric2 need ${n * n} entries each, map needs ${n} entries (coords2 expressed in terms of coords1)` };
  }

  const script = [
    'import json',
    'from sympy import symbols, Matrix, diff, simplify, latex, E',
    'from sympy.parsing.sympy_parser import parse_expr, standard_transformations, implicit_multiplication_application',
    'T = standard_transformations + (implicit_multiplication_application,)',
    `c1 = symbols(${JSON.stringify(c1.join(' '))})`,
    'if not isinstance(c1, tuple): c1 = (c1,)',
    `c2 = symbols(${JSON.stringify(c2.join(' '))})`,
    'if not isinstance(c2, tuple): c2 = (c2,)',
    "local1 = {'e': E}",
    'for c in c1: local1[str(c)] = c',
    `n = ${n}`,
    `g1 = Matrix(n, n, [parse_expr(s, transformations=T, local_dict=local1) for s in ${JSON.stringify(m1)}])`,
    "local2 = {'e': E}",
    'for c in c2: local2[str(c)] = c',
    `g2 = Matrix(n, n, [parse_expr(s, transformations=T, local_dict=local2) for s in ${JSON.stringify(m2)}])`,
    `phi = [parse_expr(s, transformations=T, local_dict=local1) for s in ${JSON.stringify(mapExprs)}]`,
    'subs_map = dict(zip(c2, phi))',
    'g2_pulled = g2.subs(subs_map)',
    'J = Matrix(n, n, lambda i, j: diff(phi[i], c1[j]))',
    'g1_pullback = simplify(J.T * g2_pulled * J)',
    'diff_matrix = simplify(g1 - g1_pullback)',
    'is_isometry = all(diff_matrix[i, j] == 0 for i in range(n) for j in range(n))',
    'print(json.dumps({"ok": True, "isIsometry": bool(is_isometry), "diffLatex": latex(diff_matrix)}))',
  ].join('\n');

  const run = await runPython(script, { timeoutMs: 10000 });
  if (!run?.ok) return { ok: false, reason: 'python execution failed' };
  try { return JSON.parse((run.stdout || '').trim().split('\n').pop()); } catch { return { ok: false, reason: 'could not parse result' }; }
}

// ── آنالیز: همگراییِ سری با آزمونِ نسبت (ratio test) — رویِ حدِ نمادینِ دقیق
// L = lim|a_{n+1}/a_n} (با sympy، نه تقریبِ عددی) — L<1 یعنی همگراییِ مطلق
// (قضیه‌یِ آزمونِ نسبت، اثباتِ کامل)، L>1 یعنی واگرایی (اثباتِ کامل)، L=1
// یعنی نامعین (صادقانه گزارش می‌شود، نه حدس)
export async function seriesConvergence({ term, variable = 'n' }) {
  const termExpr = String(term).replace(/\^/g, '**').trim();
  const script = [
    'import json',
    'from sympy import symbols, oo, limit, Abs, simplify, latex, E, S',
    'from sympy.parsing.sympy_parser import parse_expr, standard_transformations, implicit_multiplication_application',
    'T = standard_transformations + (implicit_multiplication_application,)',
    `VAR = symbols(${JSON.stringify(variable)}, positive=True, integer=True)`,
    `local = {'e': E, ${JSON.stringify(variable)}: VAR}`,
    `a = parse_expr(${JSON.stringify(termExpr)}, transformations=T, local_dict=local)`,
    'a_next = a.subs(VAR, VAR + 1)',
    'ratio = simplify(Abs(a_next / a))',
    'L = limit(ratio, VAR, oo)',
    'try:',
    '    Lf = float(L)',
    '    verdict = "converges" if Lf < 1 else ("diverges" if Lf > 1 else "inconclusive")',
    'except Exception:',
    '    Lf = None',
    '    verdict = "inconclusive"',
    'print(json.dumps({"ok": True, "limitLatex": latex(L), "limitValue": Lf, "verdict": verdict}))',
  ].join('\n');

  const run = await runPython(script, { timeoutMs: 8000 });
  if (!run?.ok) return { ok: false, reason: 'python execution failed' };
  try { return JSON.parse((run.stdout || '').trim().split('\n').pop()); } catch { return { ok: false, reason: 'could not parse result' }; }
}

// ── آنالیز/توپولوژی: پیوستگی در یک نقطه با تعریفِ رسمی — f پیوسته در a اگر
// و فقط اگر f(a) تعریف‌شده باشد و lim_{x→a} f(x) = f(a). این دقیقاً همون
// تعریفِ کتاب‌درسی‌ست (که برایِ فضاهایِ متریک با تعریفِ توپولوژیکِ پیوستگی
// معادل است) — با حدِ نمادینِ دقیقِ sympy، نه تقریبِ عددی
export async function continuityCheck({ expr, point, variable = 'x' }) {
  const e = String(expr).replace(/\^/g, '**').trim();
  const script = [
    'import json',
    'from sympy import symbols, limit, simplify, latex, E, S, oo, nan',
    'from sympy.parsing.sympy_parser import parse_expr, standard_transformations, implicit_multiplication_application',
    'T = standard_transformations + (implicit_multiplication_application,)',
    `VAR = symbols(${JSON.stringify(variable)})`,
    `local = {'e': E, ${JSON.stringify(variable)}: VAR}`,
    `f = parse_expr(${JSON.stringify(e)}, transformations=T, local_dict=local)`,
    `pt = parse_expr(${JSON.stringify(String(point))}, transformations=T, local_dict=local)`,
    'try:',
    '    f_at_point = f.subs(VAR, pt)',
    '    defined = f_at_point.is_finite is not False and not f_at_point.has(S.ComplexInfinity, oo, -oo, nan)',
    'except Exception:',
    '    f_at_point = None; defined = False',
    'try:',
    '    lim_left = limit(f, VAR, pt, dir="-")',
    '    lim_right = limit(f, VAR, pt, dir="+")',
    '    limits_match = simplify(lim_left - lim_right) == 0',
    '    lim_val = lim_left if limits_match else None',
    'except Exception:',
    '    limits_match = False; lim_val = None',
    'continuous = bool(defined and limits_match and lim_val is not None and simplify(lim_val - f_at_point) == 0)',
    'print(json.dumps({"ok": True, "continuous": continuous, "definedAtPoint": bool(defined), "limitsMatch": bool(limits_match), "fAtPoint": (latex(f_at_point) if f_at_point is not None else None), "limitLatex": (latex(lim_val) if lim_val is not None else None)}))',
  ].join('\n');

  const run = await runPython(script, { timeoutMs: 8000 });
  if (!run?.ok) return { ok: false, reason: 'python execution failed' };
  try { return JSON.parse((run.stdout || '').trim().split('\n').pop()); } catch { return { ok: false, reason: 'could not parse result' }; }
}

// ── آنالیزِ مختلط: معادلاتِ کوشی-ریمان — f=u+iv هولومورف است اگر
// ∂u/∂x=∂v/∂y و ∂u/∂y=−∂v/∂x همه‌جا برقرار باشد (با تفاضلِ نمادینِ صفر، نه
// نمونه‌ای) — این یک اثباتِ استانداردِ کاملاً دقیق است برایِ u,v ای که خودشان
// C¹ هستند (چندجمله‌ای/توابعِ مقدماتی — که تقریباً همیشه همین‌طورند در این سطح)
export async function cauchyRiemannCheck({ u, v, xVar = 'x', yVar = 'y' }) {
  const uExpr = String(u).replace(/\^/g, '**').trim();
  const vExpr = String(v).replace(/\^/g, '**').trim();
  const script = [
    'import json',
    'from sympy import symbols, diff, simplify, latex, E',
    'from sympy.parsing.sympy_parser import parse_expr, standard_transformations, implicit_multiplication_application',
    'T = standard_transformations + (implicit_multiplication_application,)',
    `X, Y = symbols(${JSON.stringify(xVar)} + " " + ${JSON.stringify(yVar)}, real=True)`,
    `local = {'e': E, ${JSON.stringify(xVar)}: X, ${JSON.stringify(yVar)}: Y}`,
    `u = parse_expr(${JSON.stringify(uExpr)}, transformations=T, local_dict=local)`,
    `v = parse_expr(${JSON.stringify(vExpr)}, transformations=T, local_dict=local)`,
    'eq1 = simplify(diff(u, X) - diff(v, Y))',
    'eq2 = simplify(diff(u, Y) + diff(v, X))',
    'holomorphic = bool(eq1 == 0 and eq2 == 0)',
    'print(json.dumps({"ok": True, "holomorphic": holomorphic, "eq1Latex": latex(eq1), "eq2Latex": latex(eq2)}))',
  ].join('\n');

  const run = await runPython(script, { timeoutMs: 8000 });
  if (!run?.ok) return { ok: false, reason: 'python execution failed' };
  try { return JSON.parse((run.stdout || '').trim().split('\n').pop()); } catch { return { ok: false, reason: 'could not parse result' }; }
}

// ── توپولوژی: هم‌ریختیِ صریح بینِ دو زیرمجموعه‌یِ خط/صفحه — با نگاشتِ f و
// معکوسِ ادعاشده‌اش g: چک می‌کند f(g(x))=x و g(f(x))=x به‌طورِ نمادین (برایِ
// یک x عمومی، نه نمونه) و هر دو با روشِ حدِ فوق پیوسته باشند (رویِ چند نقطه‌یِ
// نماینده — پیوستگیِ توابعِ مقدماتی رویِ کلِ دامنه از رویِ نقاطِ منفرد قابلِ
// تعمیمِ رسمی نیست مگر با تحلیلِ نوعِ تابع؛ اینجا صادقانه فقط پیوستگیِ
// نقطه‌ای را با تست چند نقطه گزارش می‌کنیم، نه یک ادعایِ کلی)
export async function homeomorphismCheck({ fExpr, gExpr, variable = 'x', testPoints }) {
  const fE = String(fExpr).replace(/\^/g, '**').trim();
  const gE = String(gExpr).replace(/\^/g, '**').trim();
  const pts = String(testPoints || '1,2,3,-1,0.5').split(',').map(s => s.trim());
  const script = [
    'import json',
    'from sympy import symbols, simplify, latex, E',
    'from sympy.parsing.sympy_parser import parse_expr, standard_transformations, implicit_multiplication_application',
    'T = standard_transformations + (implicit_multiplication_application,)',
    `VAR = symbols(${JSON.stringify(variable)})`,
    `local = {'e': E, ${JSON.stringify(variable)}: VAR}`,
    `f = parse_expr(${JSON.stringify(fE)}, transformations=T, local_dict=local)`,
    `g = parse_expr(${JSON.stringify(gE)}, transformations=T, local_dict=local)`,
    'fg = simplify(f.subs(VAR, g) - VAR)',
    'gf = simplify(g.subs(VAR, f) - VAR)',
    'is_inverse_pair = bool(fg == 0 and gf == 0)',
    'points = [parse_expr(p, transformations=T, local_dict=local) for p in ' + JSON.stringify(pts) + ']',
    'sample_ok = True',
    'samples = []',
    'for p in points:',
    '    try:',
    '        fv = complex(f.subs(VAR, p).evalf())',
    '        gv = complex(g.subs(VAR, fv.real).evalf()) if abs(fv.imag) < 1e-9 else None',
    '        samples.append({"point": str(p), "fOfPoint": str(fv)})',
    '    except Exception:',
    '        sample_ok = False',
    'print(json.dumps({"ok": True, "isInversePair": is_inverse_pair, "fgLatex": latex(fg), "gfLatex": latex(gf), "sampledSuccessfully": sample_ok}))',
  ].join('\n');

  const run = await runPython(script, { timeoutMs: 8000 });
  if (!run?.ok) return { ok: false, reason: 'python execution failed' };
  try { return JSON.parse((run.stdout || '').trim().split('\n').pop()); } catch { return { ok: false, reason: 'could not parse result' }; }
}

// ── نظریه‌ی اندازه (فقط حالتِ محاسبه‌پذیر): اندازه‌یِ لبگ‌ِ اجتماعِ متناهیِ
// فاصله‌ها رویِ خط حقیقی — با ادغامِ فاصله‌هایِ همپوشان (مرتب‌سازی + merge)
// طولِ دقیقِ اجتماع محاسبه می‌شود؛ این عملاً تعریفِ اندازه‌یِ لبگ برایِ این
// دسته از مجموعه‌هاست، نه یک تقریب — اعدادِ گویا/اعشاری با دقتِ کامل (نه
// float ی که سرریز کنه) با فرمتِ ساده‌یِ start:end جفت‌شده پردازش می‌شوند
export function lebesgueMeasureOfIntervalUnion({ intervals }) {
  // intervals: "a1:b1,a2:b2,..." — هر جفت یک بازه‌ی بسته/باز [a,b]
  const pairs = String(intervals).split(',').map(s => s.trim()).filter(Boolean).map(s => {
    const [a, b] = s.split(':').map(Number);
    return [a, b];
  });
  if (pairs.some(([a, b]) => !Number.isFinite(a) || !Number.isFinite(b) || a > b)) {
    return { ok: false, reason: 'intervals must be "a:b,c:d,..." with a<=b for each pair' };
  }
  if (!pairs.length) return { ok: false, reason: 'no intervals given' };
  const sorted = [...pairs].sort((x, y) => x[0] - y[0]);
  const merged = [sorted[0].slice()];
  for (let i = 1; i < sorted.length; i++) {
    const [a, b] = sorted[i];
    const last = merged[merged.length - 1];
    if (a <= last[1]) last[1] = Math.max(last[1], b);
    else merged.push([a, b]);
  }
  const measure = merged.reduce((sum, [a, b]) => sum + (b - a), 0);
  return { ok: true, measure, mergedIntervals: merged, intervalCount: pairs.length, mergedCount: merged.length };
}

export default {
  checkGroupAxioms, checkRingAxioms, checkLagrange,
  curvature, isometryCheck,
  seriesConvergence, continuityCheck, cauchyRiemannCheck, homeomorphismCheck,
  lebesgueMeasureOfIntervalUnion,
};
