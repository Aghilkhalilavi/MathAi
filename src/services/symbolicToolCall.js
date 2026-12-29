// src/services/symbolicToolCall.js
// ════════════════════════════════════════════════════════════════
// ابزارِ محاسبه‌ی دقیق برایِ AI — وسطِ حل‌کردن (نه فقط قبل/بعد). قبلاً ارتباطِ
// موتورِ نمادین↔AI یک‌طرفه بود در هر جهت جداگانه: موتورِ نمادین اول تلاش
// می‌کرد (فوروارد)، جوابِ نهاییِ AI بعداً با موتورِ نمادین چک می‌شد (عقبگرد،
// symbolicCrossCheck.js) — ولی AI هیچ‌وقت نمی‌تونست وسطِ نوشتنِ خودِ اثبات/حل،
// یه محاسبه‌ی دقیق رو مستقیم از موتورِ نمادین بخواد. این فایل دقیقاً همون
// الگویِ TIR ای‌ست که پروژه از قبل برایِ proofCheckSnippet/numericCheckSnippet
// استفاده می‌کنه (AI یه چیزی می‌خواد، ما با ابزارِ قابل‌اعتماد اجراش می‌کنیم،
// نتیجه رو برمی‌گردونیم) — فقط این‌بار به‌جایِ اجرایِ یه اسکریپتِ پایتونِ
// AI-نوشته (که می‌تونه خودش باگ داشته باشه)، مستقیم متدهایِ خودِ
// SymbolicEngine (که با sympy دقیق کار می‌کنن، از قبل تست‌شده) صدا زده
// می‌شن — هیچ ریسکِ «اسکریپتِ خرابِ AI» وجود نداره، فقط پارامترها از AI میان.
// ════════════════════════════════════════════════════════════════

// فرمتِ عمومیِ key=value|key2=value2 — پیدا شد ۲۰۲۶-۰۹-۰۴: فرمتِ قدیمی
// (فقط expr/var/a/b) برایِ ابزارهایِ جدید (گروه/حلقه/هندسه‌ی دیفرانسیل/آنالیز)
// که پارامترهایِ ساختاریِ بیشتر/متفاوت لازم دارند (metric، coords، table، ...)
// کافی نبود؛ این پارسرِ عمومی هر جفتِ key=value را می‌گیرد، هر op-handler
// خودش کلیدهایِ لازمش را از params برمی‌دارد
const TOOL_LINE_RE = /\[\[TOOL:\s*(.+?)\s*\]\]\s*$/is;
const TOOL_ANY_RE = /\[\[TOOL:\s*(.+?)\s*\]\]/is;

function _parseToolBody(body, rawMatch) {
  const params = {};
  for (const part of body.split('|')) {
    const eq = part.indexOf('=');
    if (eq === -1) continue;
    const key = part.slice(0, eq).trim().toLowerCase();
    const val = part.slice(eq + 1).trim();
    if (key) params[key] = val;
  }
  if (!params.op) return null;
  return { op: params.op.toLowerCase(), params, raw: rawMatch };
}

// آخرین چیزی که AI نوشته یک درخواستِ ابزار است؟ باید انتهایِ متن باشد —
// یعنی AI عمداً همینجا متوقف شده تا نتیجه رو بگیرد قبلِ ادامه، نه صرفاً یک
// اشاره‌ی گذرا وسطِ متن (که پارس‌کردنش معنایی نداشت، چون قبل و بعدش هم
// متنِ نهایی‌ست که دیگه قرار نیست جایگزین بشه) — برایِ solve() که AI واقعاً
// باید مکث کند تا نتیجه را بگیرد
export function extractTrailingToolCall(text) {
  if (!text) return null;
  const m = String(text).match(TOOL_LINE_RE);
  if (!m) return null;
  return _parseToolBody(m[1], m[0]);
}

// نسخه‌ی سخاوتمندتر — پیدا شد ۲۰۲۶-۰۹-۰۴ در تستِ زنده‌یِ خودآموزی: مدل‌ها
// (به‌خصوص برایِ لسنِ کامل با فرمتِ JSONِ اجباری) به‌جایِ توقفِ کامل، درخواستِ
// ابزار را وسطِ یکی از فیلدهایِ متنی (مثلاً «solution» یکی از مثال‌ها) جا
// می‌دهند و بعد همچنان JSON را کامل می‌بندند — extractTrailingToolCall
// (که فقط انتهایِ رشته را چک می‌کند) هیچ‌وقت این‌ها را پیدا نمی‌کرد، یعنی
// تلاشِ واقعیِ مدل برایِ استفاده از ابزار بی‌صدا دور ریخته می‌شد. اینجا هر جایِ
// متن که [[TOOL:...]] باشد قبول است — چون caller (TeacherService) در هر
// دو حالت محتوایِ خام را دور می‌ریزد و یک درخواستِ پیگیریِ تازه می‌سازد، مهم
// نیست تکه‌ی اطرافش چقدر ناقص/نامعتبر است
export function extractAnyToolCall(text) {
  if (!text) return null;
  const m = String(text).match(TOOL_ANY_RE);
  if (!m) return null;
  return _parseToolBody(m[1], m[0]);
}

// خلاصه‌یِ خوانا از پارامترها — برایِ پیامِ پیگیری به AI («TOOL RESULT:
// op(...) = ...») صرف‌نظر از اینکه op کدام است (قبلاً هاردکدِ expr بود که
// برایِ ops جدید که expr ندارند بی‌معنا می‌شد)
function _summarizeParams(params) {
  const { op, ...rest } = params;
  return Object.entries(rest).map(([k, v]) => `${k}=${v}`).join(', ');
}

// اجرایِ واقعیِ درخواست رویِ همون SymbolicEngine/advancedProofTools ای که
// موتورِ نمادینِ اصلیِ برنامه ازش استفاده می‌کند — نه یک پیاده‌سازیِ موازیِ
// جدید. برمی‌گرداند null اگر عملیات ناشناخته باشد یا استثنا بخورد (fail-open
// — تماس‌کننده باید با ok:false هم درست رفتار کند، نه فقط null)
export async function executeToolCall(symbolic, toolCall, isEnglish = true) {
  if (!symbolic || !toolCall) return null;
  const { op, params } = toolCall;
  const summary = _summarizeParams(params);
  try {
    // شش عملیاتِ پایه‌ای — روی خودِ SymbolicEngine (فرمتِ قدیمی: expr/var/a/b)
    const { expr, var: variable = 'x' } = params;
    const a = params.a !== undefined ? Number(params.a) : undefined;
    const b = params.b !== undefined ? Number(params.b) : undefined;
    if (['derivative', 'simplify', 'solve', 'factor', 'integral', 'limit'].includes(op)) {
      let result;
      switch (op) {
        case 'derivative': result = await symbolic.derivative(expr, variable, 1, isEnglish); break;
        case 'simplify':   result = await symbolic.simplify(expr, isEnglish); break;
        case 'solve':      result = await symbolic.solveEquation(expr, variable, isEnglish); break;
        case 'factor':     result = await symbolic.factor(expr, isEnglish); break;
        case 'integral':   result = await symbolic.integral(expr, { a, b, isEnglish }); break;
        case 'limit':      result = await symbolic.limit(expr, a ?? 0, 'both', isEnglish); break;
      }
      if (!result?.ok) return { ok: false, op, summary };
      return { ok: true, op, summary, result: result.result, latex: result.latex };
    }

    // ابزارهایِ پیشرفته — نظریه‌ی گروه/حلقه/هندسه‌ی دیفرانسیل/آنالیز/توپولوژی/اندازه
    const adv = await import('./advancedProofTools.js');
    switch (op) {
      case 'group_axioms': {
        const r = adv.checkGroupAxioms({ size: params.size, table: params.table });
        return r.ok ? { ok: true, op, summary, result: JSON.stringify(r) } : { ok: false, op, summary, error: r.reason };
      }
      case 'ring_axioms': {
        const r = adv.checkRingAxioms({ size: params.size, addTable: params.addtable, mulTable: params.multable });
        return r.ok ? { ok: true, op, summary, result: JSON.stringify(r) } : { ok: false, op, summary, error: r.reason };
      }
      case 'lagrange_check': {
        const r = adv.checkLagrange({ groupOrder: params.grouporder, subgroupOrder: params.subgrouporder });
        return r.ok ? { ok: true, op, summary, result: JSON.stringify(r) } : { ok: false, op, summary, error: r.reason };
      }
      case 'curvature': {
        const r = await adv.curvature({ metric: params.metric, coords: params.coords });
        return r.ok ? { ok: true, op, summary, result: JSON.stringify({ ricciScalar: r.ricciScalar, isFlat: r.isFlat, christoffelNonzero: r.christoffelNonzero?.length }), latex: r.ricciScalar } : { ok: false, op, summary, error: r.reason };
      }
      case 'isometry_check': {
        const r = await adv.isometryCheck({ metric1: params.metric1, coords1: params.coords1, metric2: params.metric2, coords2: params.coords2, map: params.map });
        return r.ok ? { ok: true, op, summary, result: JSON.stringify(r) } : { ok: false, op, summary, error: r.reason };
      }
      case 'series_convergence': {
        const r = await adv.seriesConvergence({ term: params.term, variable: params.var || 'n' });
        return r.ok ? { ok: true, op, summary, result: JSON.stringify(r), latex: r.limitLatex } : { ok: false, op, summary, error: r.reason };
      }
      case 'continuity_check': {
        const r = await adv.continuityCheck({ expr: params.expr, point: params.point, variable: params.var || 'x' });
        return r.ok ? { ok: true, op, summary, result: JSON.stringify(r) } : { ok: false, op, summary, error: r.reason };
      }
      case 'cauchy_riemann': {
        const r = await adv.cauchyRiemannCheck({ u: params.u, v: params.v, xVar: params.xvar || 'x', yVar: params.yvar || 'y' });
        return r.ok ? { ok: true, op, summary, result: JSON.stringify(r) } : { ok: false, op, summary, error: r.reason };
      }
      case 'homeomorphism_check': {
        const r = await adv.homeomorphismCheck({ fExpr: params.f, gExpr: params.g, variable: params.var || 'x', testPoints: params.points });
        return r.ok ? { ok: true, op, summary, result: JSON.stringify(r) } : { ok: false, op, summary, error: r.reason };
      }
      case 'lebesgue_measure': {
        const r = adv.lebesgueMeasureOfIntervalUnion({ intervals: params.intervals });
        return r.ok ? { ok: true, op, summary, result: JSON.stringify(r) } : { ok: false, op, summary, error: r.reason };
      }
      default:
        return null;
    }
  } catch {
    return { ok: false, op, summary };
  }
}

// بخشِ پرامپتی که به AI یاد می‌دهد چطور از این ابزار استفاده کند — کوتاه و
// عمداً محدود به عملیاتی که SymbolicEngine واقعاً دقیق پشتیبانی می‌کند
// (همون‌هایی که executeToolCall بالا می‌شناسد)، نه یک ابزارِ عمومی/باز که
// مدل‌هایِ ضعیف‌تر (مثلِ ministral-8b) احتمالِ سوءاستفاده/فرمتِ اشتباه ازش دارن
export const TOOL_INSTRUCTIONS = `## EXACT-COMPUTATION TOOL — PREFER THIS OVER HAND-COMPUTING
You have access to an exact symbolic/computational tool. Whenever your derivation reaches a step matching one of the operations below, PREFER requesting the exact result from the tool over computing it yourself by hand — this guarantees correctness and avoids algebra slips. Don't wait until you're unsure; reach for it proactively for the first qualifying step, the same way you'd reach for a calculator.
Write EXACTLY one line, with NOTHING after it in your response — stop there:
[[TOOL:op=OPNAME|key1=value1|key2=value2|...]]

BASIC CALCULUS/ALGEBRA:
- derivative: |expr=...|var=x  e.g. [[TOOL:op=derivative|expr=x^3+2x|var=x]]
- simplify: |expr=...
- solve: |expr=...|var=x  (equation, e.g. "x^2-4=0")
- factor: |expr=...
- integral: |expr=...  (add |a=0|b=1 for definite bounds)
- limit: |expr=...  (add |a=POINT|var=x)

GROUP THEORY (finite structures given by an EXPLICIT Cayley table — elements are integers 0..size-1, table is row-major, size<=12):
- group_axioms: checks associativity/identity/inverses/abelian exhaustively — a real proof for this exact structure
  e.g. [[TOOL:op=group_axioms|size=4|table=0,1,2,3,1,2,3,0,2,3,0,1,3,0,1,2]]
- lagrange_check: checks M divides N — necessary condition, can definitively disprove a claimed subgroup order
  e.g. [[TOOL:op=lagrange_check|grouporder=12|subgrouporder=5]]

RING THEORY (finite structure given by explicit + and × Cayley tables, same size/format as group_axioms):
- ring_axioms: checks ring axioms, zero divisors, unity, commutativity exhaustively
  e.g. [[TOOL:op=ring_axioms|size=4|addtable=0,1,2,3,1,2,3,0,2,3,0,1,3,0,1,2|multable=0,0,0,0,0,1,2,3,0,2,0,2,0,3,2,1]]

DIFFERENTIAL GEOMETRY / MANIFOLDS (explicit metric tensor, up to 4 coordinates, metric is row-major g_ij entries):
- curvature: exact Christoffel symbols, Ricci tensor, Ricci scalar via tensor calculus
  e.g. [[TOOL:op=curvature|metric=1,0,0,r**2|coords=r,theta]]  (polar-coordinate metric)
- isometry_check: verifies a coordinate map is an isometry via pullback (map = coords2 expressed in terms of coords1)
  e.g. [[TOOL:op=isometry_check|metric1=1,0,0,1|coords1=x,y|metric2=1,0,0,rho**2|coords2=rho,phi|map=rho*cos(phi),rho*sin(phi)]]

ANALYSIS:
- series_convergence: ratio test with an exact symbolic limit — proves convergence/divergence, or honestly reports inconclusive at L=1
  e.g. [[TOOL:op=series_convergence|term=(1/2)**n|var=n]]
- continuity_check: rigorous definition: lim_{x->a}f(x) = f(a), both sides, via exact symbolic limits
  e.g. [[TOOL:op=continuity_check|expr=1/x|point=0|var=x]]
- cauchy_riemann: checks holomorphicity of f=u+iv via exact Cauchy-Riemann equations
  e.g. [[TOOL:op=cauchy_riemann|u=x**2-y**2|v=2*x*y|xvar=x|yvar=y]]

TOPOLOGY (explicit real-valued maps only — general abstract topological spaces are NOT computable this way):
- homeomorphism_check: checks f,g are mutually inverse (reuses continuity_check for continuity of each)
  e.g. [[TOOL:op=homeomorphism_check|f=2*x+1|g=(x-1)/2|var=x|points=1,2,3]]

MEASURE THEORY (only the computable case: finite unions of real intervals):
- lebesgue_measure: exact measure of the union via interval merging
  e.g. [[TOOL:op=lebesgue_measure|intervals=0:1,0.5:2,5:6]]

Every tool is HONEST about its limits: it returns a clear failure/inconclusive result rather than guessing when the claim can't be resolved this way (e.g. table too large, degenerate metric, ratio-test limit exactly 1). If a tool reports failure/inconclusive, fall back to your own careful reasoning for that step — do not treat a tool failure as evidence the claim is false.
You get exactly one tool call per response (the first qualifying step) — after receiving its result you'll continue and finish the rest of the derivation yourself as normal.`;

export default { extractTrailingToolCall, extractAnyToolCall, executeToolCall, TOOL_INSTRUCTIONS };
