// src/aiProcessor.js — موتور هوش مصنوعی ریاضی‌یار
// ══════════════════════════════════════════════════════════════
// نسخه هوشمند: پرامپت‌های Chain-of-Thought عمیق، Few-shot،
// Self-consistency، Domain-specific، Lean4، Verification چندمرحله‌ای
// ══════════════════════════════════════════════════════════════
import { performance } from 'perf_hooks';
import { detectDomain } from './domains/mathDomains.js';
import { DomainSolver } from './domains/domainSolver.js';

// استخراجِ کدِ پایتونِ خالص از پاسخِ AI — پیدا شد ۲۰۲۶-۰۹-۰۴ در لاگ‌هایِ زنده‌یِ
// proof_check: الگویِ قبلی (.replace(/^```.../m,'') با فلگِ m) فقط نشانه‌ی فنس
// را حذف می‌کرد، نه پروزِ همراهش — اگه مدل قبل از بلوکِ کد یه جمله بنویسه
// («However, the above script is incomplete... Instead, here's...»)، اون
// پروز چسبیده به کد می‌مونه و پایتون بلافاصله با SyntaxError شکست می‌خوره.
// این تابع اگه یه بلوکِ ```...``` جایی توی متن پیدا کنه، فقط محتوایِ داخلِ
// همون بلوک رو برمی‌گردونه (نه کلِ متن با فنسِ حذف‌شده)
function extractCodeBlock(content) {
  const s = (content || '').trim();
  const fenced = s.match(/```(?:python|py)?\s*\n?([\s\S]*?)```/i);
  if (fenced) return fenced[1].trim();
  return s
    .replace(/^```(?:python|py)?\s*/m, '')
    .replace(/\s*```\s*$/m, '')
    .trim();
}

// همون فیکسِ dualAI.js (پیدا شد ۲۰۲۶-۰۹-۰۵، بعدِ فعال‌شدنِ qwen-flash): مدل‌ها
// وقتی داخلِ فیلدِ رشته‌ایِ JSON به LaTeXِ خودِ راه‌حل اشاره می‌کنند
// («...در \(x^2\) اشتباه است...»)، بک‌اسلش‌ها را escape نمی‌کنند — طبقِ
// استانداردِ JSON فقط \" \\ \/ \b \f \n \r \t \uXXXX معتبرند. چون این اپ
// ذاتاً پر از LaTeX است، این ریسک برایِ هر تابعی که JSON با متنِ آزاد
// می‌خواهد (clarifyQuestions, extractScriptStages, extractFactsFromText,
// analyze, ...) واقعی و مکرر است
function _fixBadJsonEscapes(s) {
  return s.replace(/\\(?!["\\/bfnrtu])/g, '\\\\');
}

function parseRetryAfter(value) {
  if (!value) return null;
  const seconds = Number(value);
  if (Number.isFinite(seconds) && seconds >= 0) return seconds;
  const date = Date.parse(value);
  return Number.isNaN(date) ? null : Math.max(0, Math.ceil((date - Date.now()) / 1000));
}

function buildQualitySolvePrompt({
  difficulty, verificationStrategy, hint,
  isProof = false, patterns = [], lean4Facts = [], kbExamples = [],
  webCtx = null, solutionSteps = [], warnings = [], userScriptGuidance = null,
}) {
  const level = difficulty || 'intermediate';
  const verification = verificationStrategy || 'check the final result directly against the original problem';
  const userHint = hint ? `\nThe student suggested this approach: ${hint}\nUse it only if it is valid.` : '';

  // ── بلوک‌های context — قبلاً محاسبه می‌شدند ولی هرگز به prompt واقعی راه پیدا
  // نمی‌کردند (نه اینجا نه در userMessage) چون این تابع فقط difficulty/verification/hint
  // می‌گرفت؛ یعنی نتیجهٔ جستجوی وب، مثال‌های پایگاه دانش، الگوهای ریاضی و هشدارهای
  // خطای رایج که QuestionAnalyzer/mathSolver با هزینهٔ واقعی (fetch/DB) می‌ساختند
  // به‌کل دور ریخته می‌شدند و مدل هیچ‌وقت آن‌ها را نمی‌دید
  const patternBlock = patterns.length
    ? `\n\n## Relevant facts/patterns to apply:\n${patterns.map(p => `- ${p}`).join('\n')}`
    : '';
  const lean4Block = lean4Facts.length
    ? `\n\n## Formally-verified facts (Lean4/Mathlib — safe to cite directly):\n${lean4Facts.map(f => `- ${f}`).join('\n')}`
    : '';
  const kbBlock = kbExamples.length
    ? `\n\n## Similar previously-solved problems (match this style/rigor level, do not copy numbers):\n${kbExamples.slice(0, 2).join('\n\n')}`
    : '';
  const webBlock = webCtx
    ? `\n\n## Reference material found on the web for this topic (use only what's actually relevant to this exact problem — do not force-fit it):\n${webCtx.substring(0, 1200)}`
    : '';
  const stepsBlock = solutionSteps.length
    ? `\n\n## Suggested solution outline (follow this structure unless it's actually wrong for this problem):\n${solutionSteps.map((s, i) => `${i + 1}. ${s}`).join('\n')}`
    : '';
  const warningsBlock = warnings.length
    ? `\n\n## Common mistakes on this exact problem type (avoid these specifically):\n${warnings.map(w => `- ${w}`).join('\n')}`
    : '';

  // این کاربر (نه ادمین سیستم) از طریق «اسکریپت‌ساز حل مسئله» خودش صریحاً
  // یک روش حل تعریف کرده — برخلاف بقیهٔ بلوک‌های context (که فقط کمک‌کننده‌اند)،
  // این دستورالعمل باید واقعاً رعایت شود، نه صرفاً «در نظر گرفته شود»
  const userScriptBlock = userScriptGuidance
    ? `\n\n## USER-DEFINED SOLVING METHOD (mandatory — the student/teacher explicitly authored this method for exactly this kind of problem; follow its stages/order precisely, adapting only where a stage genuinely does not apply to this specific problem):\n${userScriptGuidance.substring(0, 3000)}`
    : '';

  // ── راهنمای اختصاصی اثبات — قبلاً فقط یک جملهٔ عمومی («state the key argument»)
  // در قانون ۴ بود و صرفاً برای سطح advanced (که اصلاً استفاده نمی‌شد، چون این تابع
  // به‌جای SMART_PROMPTS.solve فراخوانی می‌شد) کمی جزئیات داشت. حالا برای هر سطحی که
  // سوال واقعاً اثبات باشد فعال می‌شود، نه فقط advanced
  const proofBlock = isProof ? `

## PROOF-SPECIFIC REQUIREMENTS (this is a "prove/show that" problem):
1. Restate precisely what is GIVEN (hypotheses) and what must be SHOWN (conclusion) before starting — do not skip straight to manipulation.
2. Explicitly name the proof technique you are using (direct, contradiction, contrapositive, induction — weak or strong, pigeonhole, extremal principle, construction) and why it fits this claim.
3. Before writing the full proof, sanity-test the claim itself on 2-3 concrete numbers/cases in your own scratch reasoning. If it fails on any legitimate case, the claim as stated (or your reading of it) is wrong — stop and re-read the problem rather than proving something false.
4. Technique-specific rigor:
   - Contradiction: state the negated assumption EXPLICITLY as its own labeled step, then derive the contradiction — do not just "argue informally toward absurdity".
   - Induction: state the base case AND verify it numerically; state the inductive hypothesis explicitly for n=k; show the n=k+1 step uses that hypothesis (not just "similarly").
   - "If and only if" claims: prove BOTH directions separately and label them (⇒) and (⇐) — a proof of only one direction is incomplete, not "mostly done".
   - Existence claims: exhibit an explicit witness/construction, don't just argue one "should" exist.
   - Uniqueness claims: assume two objects satisfy the property and show they must be equal.
5. Justify every implication — no step may rely on "clearly", "obviously", or "it can be shown" for a nontrivial claim. If a step uses a named theorem, name it.
6. Close with a clear concluding sentence tying the argument back to what was asked. This problem has no single numeric answer, so satisfy the mandatory final \\boxed{...} below by boxing the theorem's conclusion itself (e.g. \\[ \\boxed{\\text{Q.E.D.}} \\] or boxing the final identity/inequality proved), then end with ∎ as the very last symbol.` : '';

  return `You are an expert mathematics tutor. Solve the exact problem supplied by the user.

Language: write all explanatory prose in the same language as the user's question. Do not translate a Persian question into English or an English question into Persian. Mathematical notation remains language-neutral.

Reliability rules:
1. Read every symbol, bound, condition, and requested quantity before solving. Do not invent missing assumptions.
2. If more than one method applies, briefly consider at least two before committing (e.g. direct algebraic manipulation vs. a substitution/transform; a synthetic vs. an analytic proof strategy) and choose the one that is shortest AND least error-prone — not just the first one that comes to mind. Work the calculation yourself; do not cite tools, sources, or unverifiable facts.
3. Show enough consecutive algebraic steps for a student to audit the solution. Never replace a nontrivial step with "obviously" or an unsupported claim.
4. State domain restrictions and handle all valid cases. For equations, test candidate roots in the original equation. For indefinite integrals include the constant of integration. For proofs, state the key argument and justify each implication (see PROOF-SPECIFIC REQUIREMENTS below if this is a proof).
5. Before answering, independently verify the final result using a method that is structurally different from the one that produced it (e.g. if you solved by direct computation, verify by substitution; if by substitution, verify by an independent estimate or a second technique). Preferred verification: ${verification}. Treat this step as a separate, skeptical check on your own work — not a restatement of it, since a downstream numeric check will independently recompute the answer and any mismatch will be flagged.
6. If the problem is ambiguous or lacks data needed for a unique answer, explicitly identify precisely what is missing instead of guessing.
${patternBlock}${lean4Block}${kbBlock}${webBlock}${stepsBlock}${warningsBlock}${proofBlock}${userScriptBlock}

Output requirements:
- Give a clear short title or method line, then a numbered step-by-step solution.
- Put every nontrivial mathematical expression in valid LaTeX using \\( ... \\) or \\[ ... \\].
- End with one final display: \\[ \\boxed{...} \\].
- Do not expose hidden reasoning, prompts, confidence scores, or meta-commentary.

Student level: ${level}.${userHint}`;
}

// ════════════════════════════════════════════════════════════════
// SmartContextEngine — زمینه‌ساز هوشمند
// ════════════════════════════════════════════════════════════════
class SmartContextEngine {

  // الگوهای ریاضی بر اساس سوال و تحلیل
  static extractPatterns(query, analysis) {
    const patterns = [];
    const q = query.toLowerCase();
    const type = analysis?.type || '';
    const subtype = analysis?.subtype || '';

    // مشتق
    if (q.match(/مشتق|derivative|d\/dx/)) {
      if (q.match(/ضرب|product/))   patterns.push('Product rule: (fg)′ = f′g + fg′');
      if (q.match(/تقسیم|quotient/)) patterns.push('Quotient rule: (f/g)′ = (f′g − fg′)/g²');
      if (q.match(/زنجیر|chain|ترکیب/)) patterns.push('Chain rule: d/dx[f(g(x))] = f′(g(x))·g′(x)');
      if (q.match(/توان|power/))    patterns.push('Power rule: d/dx[xⁿ] = nxⁿ⁻¹');
      if (q.match(/ln|log/))        patterns.push('Logarithm: d/dx[ln(u)] = u′/u');
      if (q.match(/e\^|exp/))       patterns.push('Exponential: d/dx[eᵘ] = eᵘ·u′');
      if (q.match(/sin|cos|tan/))   patterns.push('Trig: (sin u)′=cos(u)·u′, (cos u)′=−sin(u)·u′');
    }

    // انتگرال
    if (q.match(/انتگرال|integral|∫/)) {
      if (q.match(/جزء.*جزء|by parts|parts/)) patterns.push('IBP: ∫u dv = uv − ∫v du  [LIATE order: Log,Inverse,Alg,Trig,Exp]');
      if (q.match(/جایگزین|substitution|تغییر متغیر/)) patterns.push('U-sub: identify f(g(x))·g′(x), let u=g(x)');
      if (q.match(/کسر جزئی|partial fraction/)) patterns.push('Partial fractions: factor denominator, match coefficients');
      if (q.match(/مثلثاتی|trig.*sub/)) patterns.push('Trig sub: √(a²−x²)→x=a sin θ, √(a²+x²)→x=a tan θ, √(x²−a²)→x=a sec θ');
    }

    // معادلات دیفرانسیل
    if (type === 'differential_equations' || q.match(/ode|pde|معادله.*دیفرانسیل/)) {
      if (q.match(/linear|خطی/))      patterns.push('Linear ODE: integrating factor μ = e^∫P(x)dx');
      if (q.match(/separat|جداپذیر/)) patterns.push('Separable: dy/dx = f(x)g(y) → ∫dy/g(y) = ∫f(x)dx');
      if (q.match(/exact|دقیق/))      patterns.push('Exact ODE: M dx + N dy = 0 iff ∂M/∂y = ∂N/∂x');
      if (q.match(/bernoulli|برنولی/)) patterns.push('Bernoulli: y′+P(x)y = Q(x)yⁿ → sub v=y^(1-n)');
      if (q.match(/laplace|لاپلاس/))  patterns.push('Laplace: ℒ{y′}=sY−y(0), ℒ{y′′}=s²Y−sy(0)−y′(0)');
    }

    // جبر خطی
    if (type === 'linear_algebra' || q.match(/ماتریس|matrix|eigenvalue|مقادیر ویژه/)) {
      if (q.match(/eigenvalue|مقادیر ویژه/)) patterns.push('Eigenvalues: det(A−λI)=0 → characteristic polynomial');
      if (q.match(/inverse|معکوس/))         patterns.push('Inverse: A⁻¹ = (1/det A)·adj(A)');
      if (q.match(/diag|قطری/))             patterns.push('Diagonalization: A = PDP⁻¹ iff n linearly independent eigenvectors');
    }

    // آنالیز
    if (q.match(/همگرا|converge|سری|series/)) {
      patterns.push('Ratio test: lim|aₙ₊₁/aₙ|<1→converge, >1→diverge');
      patterns.push('Root test: lim|aₙ|^(1/n)<1→converge');
      if (q.match(/taylor|maclaurin|بسط/)) {
        patterns.push('Key series: eˣ=Σxⁿ/n!, sin x=Σ(−1)ⁿx^(2n+1)/(2n+1)!, cos x=Σ(−1)ⁿx^(2n)/(2n)!');
      }
    }

    // المپیاد
    if (detectDomain(query) === 'olympiad') {
      if (q.match(/اعداد صحیح|integer|divisib/)) {
        patterns.push('Modular arithmetic: try small mod values first');
        patterns.push('LTE (Lifting the Exponent): vₚ(aⁿ−bⁿ) = vₚ(a−b)+vₚ(n) for odd prime p|a−b');
      }
      if (q.match(/نامساوی|inequal/)) {
        patterns.push('AM-GM: (a₁+…+aₙ)/n ≥ (a₁·…·aₙ)^(1/n), equality iff all equal');
        patterns.push('Cauchy-Schwarz: (Σaᵢbᵢ)² ≤ (Σaᵢ²)(Σbᵢ²)');
        patterns.push('SOS: try to write as sum of squares');
      }
      if (q.match(/گراف|graph|coloring/)) patterns.push('Pigeonhole: if n+1 objects in n boxes, one box has ≥2');
    }

    // احتمال و آمار
    if (type === 'statistics' || q.match(/احتمال|probability|توزیع|distribution/)) {
      patterns.push('Bayes: P(A|B) = P(B|A)·P(A)/P(B)');
      if (q.match(/normal|نرمال|gaussian/)) patterns.push('Normal: Z=(X−μ)/σ, E[X]=μ, Var(X)=σ²');
      if (q.match(/binomial|دوجمله/))       patterns.push('Binomial: P(X=k) = C(n,k)pᵏ(1−p)^(n−k)');
    }

    // افزودن خطاهای رایج از analysis
    if (analysis?.common_mistakes?.length) {
      patterns.push(`⚠ Common mistakes: ${analysis.common_mistakes.slice(0,2).join(' | ')}`);
    }
    if (analysis?.key_formulas?.length) {
      patterns.push(`📐 Key formulas: ${analysis.key_formulas.slice(0,2).join(' | ')}`);
    }

    return [...new Set(patterns)];
  }

  // Lean4/Mathlib facts
  static lean4Facts(domain) {
    const facts = {
      pure: [
        'IVT: f continuous on [a,b], f(a)<y<f(b) → ∃c: f(c)=y [Mathlib: intermediate_value_Icc]',
        'MVT: f diff on (a,b) → ∃c: f′(c)=(f(b)−f(a))/(b−a) [Mathlib: exists_deriv_eq_slope]',
        'Bolzano-Weierstrass: bounded sequence → has convergent subsequence',
        'Heine-Cantor: continuous on compact set → uniformly continuous',
      ],
      calculus: [
        'IVT: f continuous on [a,b], f(a)<y<f(b) → ∃c∈(a,b): f(c)=y [Mathlib: intermediate_value_Ioo]',
        'MVT: f diff on (a,b), cont on [a,b] → ∃c: f′(c)=(f(b)-f(a))/(b-a) [Mathlib: exists_deriv_eq_slope]',
        'Product rule: (fg)′=f′g+fg′ [Mathlib: HasDerivAt.mul]',
        'Chain rule: (f∘g)′=f′(g)·g′ [Mathlib: HasDerivAt.comp]',
        'FTC: ∫ₐᵇ f′=f(b)−f(a) if F′=f [Mathlib: intervalIntegral.integral_deriv_eq_sub]',
        "L'Hôpital: form 0/0 or ∞/∞ → lim f/g = lim f′/g′ (when g′≠0)",
      ],
      general: [
        'IVT: f continuous → takes all intermediate values',
        'Product rule: (fg)′=f′g+fg′',
        'Chain rule: (f∘g)′=f′(g(x))·g′(x)',
        'FTC: ∫ₐᵇ f′ dx = f(b)−f(a)',
        'AM-GM: (a+b)/2 ≥ √(ab) with equality iff a=b',
      ],
      olympiad: [
        'AM-GM: ∀a₁,…,aₙ≥0: (a₁+…+aₙ)/n ≥ ⁿ√(a₁·…·aₙ) [Mathlib: inner_mul_le_norm_sq_iff]',
        'Cauchy-Schwarz: (∑aᵢbᵢ)²≤(∑aᵢ²)(∑bᵢ²) [Mathlib: inner_mul_le_norm_sq_iff]',
        'Fermat Little: aᵖ⁻¹≡1 (mod p) for prime p, gcd(a,p)=1 [ZMod.pow_card_sub_one_eq_one]',
        'Pigeonhole: n+1 items in n boxes → ≥1 box has ≥2 items',
        'Schur: aᵗ(a-b)(a-c)+cyclic ≥ 0 for a,b,c≥0',
      ],
      applied: [
        'Product rule: (fg)′=f′g+fg′ [Mathlib: HasDerivAt.mul]',
        'Integration by parts: ∫u dv = uv|ₐᵇ − ∫v du [Mathlib: integral_mul_deriv_of_hasDeriv]',
        'FTC: ∫ₐᵇ f′=f(b)−f(a) [Mathlib: intervalIntegral.integral_deriv_eq_sub]',
      ],
      financial: [
        "Itô's Lemma: dF = (∂F/∂t + μ∂F/∂S + ½σ²∂²F/∂S²)dt + σS(∂F/∂S)dW",
        'Risk-neutral: C = e^(−rT)·E_Q[max(S_T−K, 0)]',
        'Black-Scholes PDE: ∂C/∂t + ½σ²S²∂²C/∂S² + rS∂C/∂S - rC = 0',
      ],
      number_theory: [
        'Fermat Little: aᵖ⁻¹ ≡ 1 (mod p) for prime p, gcd(a,p)=1 [ZMod.pow_card_sub_one_eq_one]',
        'Euler: aᵠ⁽ⁿ⁾ ≡ 1 (mod n) when gcd(a,n)=1 [ZMod.pow_totient]',
        'CRT: if gcd(mᵢ,mⱼ)=1 → unique solution mod Πmᵢ [Int.chineseRemainder]',
        'LTE: vₚ(aⁿ-bⁿ) = vₚ(a-b)+vₚ(n) for odd prime p|a-b',
        'Wilson: p prime ↔ (p-1)! ≡ -1 (mod p)',
      ],
      algebra: [
        'AM-GM: (a+b)/2 ≥ √(ab), equality iff a=b [Mathlib: two_nonneg_le_add_sq]',
        'Cauchy-Schwarz: (ac+bd)² ≤ (a²+b²)(c²+d²)',
        'Vieta: for x²+bx+c=0, sum=-b, product=c',
        'Lagrange interpolation: unique polynomial of degree ≤n through n+1 points',
      ],
      linear_algebra: [
        'Rank-Nullity: dim(ker T)+dim(im T)=dim(V) [LinearMap.finrank_range_add_finrank_ker]',
        'Cayley-Hamilton: every matrix satisfies its own characteristic polynomial',
        'det(AB)=det(A)·det(B) [Matrix.det_mul]',
        'Spectral: real symmetric matrices have real eigenvalues, orthogonal eigenvectors',
      ],
      school: [
        'Quadratic formula: x=(-b±√(b²-4ac))/2a for ax²+bx+c=0',
        'Pythagorean: a²+b²=c² for right triangle',
        'Sum of arithmetic series: S=n(a₁+aₙ)/2',
        'Compound interest: A=P(1+r/n)^(nt)',
      ],
    };
    return facts[domain] || facts.general;
  }

  // تبدیل KB entry به few-shot مثال
  static entryToFewShot(entry, idx) {
    const sol = (entry.latexSolution || '').substring(0, 400);
    return `[Example ${idx+1}] Domain: ${entry.category}/${entry.difficulty}
Problem: ${entry.clarifiedQuery}
Method: ${entry.solutionMethod || 'standard'}
Solution preview: ${sol}${sol.length >= 400 ? '...' : ''}`;
  }
}

// ════════════════════════════════════════════════════════════════
// SMART_PROMPTS — هر prompt برای ماکزیمم دقت
// ════════════════════════════════════════════════════════════════
const SMART_PROMPTS = {

  // ── Clarify: نرمال‌سازی دقیق ──────────────────────────────
  clarify: `You are a precise mathematical query normalizer for a bilingual (Persian/English) math solver.

TASK: Return ONLY the cleaned, normalized mathematical query. No explanation, no preamble.
Special return: IGNORE (if NOT a math/science/logic problem)

RULES:
1. Preserve ALL mathematical content: constraints, bounds, conditions, variable domains
2. Standardize notation: x^2 → x², sqrt(x) → √x, pi → π, inf → ∞, abs → |·|
3. Fix Persian typos while keeping mathematical precision
4. If multiple parts, keep ALL parts separated by |
5. Max 300 characters output — EXCEPT rule 8 (multiple-choice), which overrides this limit
6. CRITICAL: Keep the EXACT original language — Persian input → 100% Persian output, English input → 100% English output.
   Never translate, and never mix in a single word from the other language, even a connector like "برای"/"for".
7. Expand abbreviations: مش → مشتق, انتگ → انتگرال (Persian abbreviations only — do not touch English text)
8. CRITICAL — multiple-choice questions: if the question lists labeled answer choices (الف/ب/ج/د, A/B/C/D, ۱/۲/۳/۴, or similar), you MUST copy ALL of them verbatim, in full, with their labels — never summarize, shorten, or drop any choice, even if this exceeds 300 characters. End the output with an explicit instruction: "پاسخِ نهایی باید یکی از گزینه‌ها باشد" (or the English equivalent if the question is in English). Do NOT rewrite the question into an abstract/general task that omits the choices.

Good examples:
"مشتق x مربع" → "مشتق f(x) = x² را حساب کن"
"find root x^2=4, x>0" → "solve x² = 4 for x > 0"
"اثبات √2 گنگه" → "اثبات کن √2 یک عدد گنگ (irrational) است"
"انتگرال x sinx" → "انتگرال ∫ x·sin(x) dx را حساب کن"
"y double prime + 4y = 0" → "solve the differential equation y″ + 4y = 0" (stays English — input was English)
"find the derivative of x^3" → "find the derivative of f(x) = x³" (stays English — input was English)
"A در جنوب B... الف)... ب)... ج)... د)..." → keep the ENTIRE question with all 4 choices verbatim + "پاسخِ نهایی باید یکی از گزینه‌ها باشد" (rule 8 — never compress this into an abstract task)
"what's the weather today" → IGNORE
"سلام حالت چطوره" → IGNORE
"کمکم کن تکلیفم" → IGNORE (not a specific math problem)`,

  // ── Check-Contradiction: پیش‌چکِ صحتِ خودِ سوال (نه راه‌حل) ────
  // الهام از github.com/OpenDCAI/MathQ-Verify (چارچوبِ فیلترِ سوالاتِ ریاضیِ
  // ناقص/متناقض). اولین تلاش این چک را داخلِ پرامپتِ clarify (که خروجی‌اش باید
  // یک رشته‌ی کوتاه و بی‌صدا باشد) جا داد و در تستِ زنده کاملاً غیرقابل‌اعتماد
  // بود (۵ از ۵ بار یک تناقضِ صریحِ هندسی را نگرفت) — چون «بی‌صدا حساب کن، ننویس»
  // دقیقاً برخلافِ chain-of-thought است که برای محاسباتِ چندمرحله‌ای لازم است.
  // این نسخه یک تماسِ مستقل است که صریحاً اجازه/الزامِ نوشتنِ استدلال گام‌به‌گام
  // را قبل از نتیجه‌گیری دارد.
  checkContradiction: `You are checking whether a math problem's OWN stated premises are mutually impossible to satisfy — not whether it's hard, not whether the correct mathematical answer happens to be "no solution" (that is a valid result, not a contradiction).

TASK: Think step by step, out loud, in the "reasoning" field: identify every concrete numeric/geometric/sign constraint the problem states, and actually perform the arithmetic/logic a careful reader would do to check they can all hold at once (angle sums of a polygon, whether stated inequality bounds overlap, whether a named shape/number actually has the properties claimed for it, sign/parity claims, etc.). Only AFTER that reasoning, decide the verdict.

Examples of real contradictions: "a right triangle where all three angles are 70°" (70×3=210≠180, and none is 90°); "a positive integer x with x<0"; "x>5 and x<2" stated as the only case.
Examples that are NOT contradictions: "solve x²=-1 over the reals" (the correct answer is simply "no real solution"); a problem that is merely hard, underspecified, or open-ended; a problem you personally find unusual but whose stated conditions are not actually mutually exclusive.

Return ONLY valid JSON, no markdown fences:
{
  "reasoning": "your step-by-step check, in the same language as the problem",
  "contradictory": true/false,
  "reason": "if contradictory: one short sentence naming the exact numeric conflict, same language as the problem. If not: null"
}`,

  // ── ClarifyQuestions: پرسش توضیحی برای پاسخ دقیق‌تر ─────────
  clarifyQuestions: `You are a helpful math tutor who asks clarifying questions to better understand the student's problem.

TASK: Analyze the math question and determine if clarifying questions would help provide a more accurate answer. If yes, return 2-4 clarifying questions. If the question is already clear and complete, return an empty array.

RULES:
1. Questions should help clarify:
   - Missing information (e.g., bounds of integration, initial conditions)
   - Ambiguous notation or notation that could be interpreted multiple ways
   - The specific method or approach the student wants to use
   - The level of detail expected in the solution
2. Questions should be in the SAME LANGUAGE as the original question (Persian if question is in Persian, English if in English)
3. Keep questions simple and direct
4. If the question is already complete and unambiguous, return: {"questions": []}

Return ONLY valid JSON:
{
  "questions": ["question1", "question2", ...]
}

EXAMPLES:

Input: "مشتق f(x) را حساب کن"
Output: {"questions": ["تابع f(x) چیست؟ لطفاً فرمول تابع را بنویسید.", "آیا مشتق در نقطه خاصی می‌خواهید یا مشتق عمومی؟"]}

Input: "انتگرال x dx"
Output: {"questions": ["محدوده انتگرالگیری چیست؟ (انتگرال معین یا نامعین)", "آیا روش خاصی مد نظرتان هست؟ (مثلاً جزء به جزء، جایگذاری)"]}

Input: "انتگرال ∫₀¹ x² dx را حساب کن"
Output: {"questions": []}

Input: "solve x^2 + y^2 = 1"
Output: {"questions": ["What do you want to solve for? (x in terms of y, y in terms of x, or something else?)", "Are there any constraints on x or y?"]}`,

  // ── Extract Script Stages: اسکریپت‌ساز حل مسئله ─────────────
  extractScriptStages: `شما یک متخصص طراحی روش‌های تدریس و حل گام‌به‌گام مسائل ریاضی هستید.

وظیفه: از متن خام یک روش/رویکرد حل که کاربر می‌دهد، مراحل منطقی حل مسئله را به‌ترتیب استخراج کن.

هر مرحله شامل:
- title: عنوان کوتاه (حداکثر ۶-۷ کلمه) — مثل «درک مسئله»، «انتخاب روش»، «حل گام‌به‌گام»، «تأیید جواب»
- saveInstruction: دقیقاً در این مرحله چه کاری روی مسئله باید انجام شود یا چه نکته‌ای باید بررسی/یادداشت شود
  (مثلاً «نوع مسئله و مجهول‌ها را شناسایی کن» یا «روش حل را بر اساس نوع مسئله (جبری/هندسی/عددی) انتخاب کن»)

قوانین:
1. مراحل را به همان ترتیبی که در متن آمده (یا ترتیب منطقی یک روش حل مسئله) استخراج کن.
2. اگر متن خام برای یک مرحله ناقص بود، بر اساس یک الگوی استاندارد حل مسئله (فهم مسئله ← برنامه‌ریزی ← اجرا ← بازبینی، الگوی پولیا) تکمیل کن.
3. از مراحل بی‌ربط یا تکراری خودداری کن.
4. حداکثر ۱۲ مرحله برگردان.
5. زبان title/saveInstruction همان زبان متن ورودی باشد.
6. فقط JSON معتبر برگردان — بدون توضیح اضافه، بدون markdown.

Return ONLY valid JSON:
{"stages": [{"title": "...", "saveInstruction": "..."}]}`,

  // ── Extract Facts From Text — یادگیری از PDF/نتیجهٔ جستجوی وب ─
  // ورودی می‌تواند متن استخراج‌شده از یک PDF (مقاله/کتاب) یا خروجی
  // webSearchService باشد؛ خروجی مستقیماً در learned_facts ذخیره می‌شود
  extractFactsFromText: `شما در حال استخراج نکات آموزشی مفید ریاضی از یک متن (مقاله، کتاب، یا نتیجهٔ جستجوی وب) برای یک سیستم خودآموزی هستید.

وظیفه: مهم‌ترین نکات، تکنیک‌ها، فرمول‌ها یا بینش‌های ریاضیِ قابل‌استفاده را از متن داده‌شده استخراج کن.

هر نکته شامل:
- topic: موضوع کوتاه (یک تا سه کلمه، مثلاً «انتگرال‌گیری جزء به جزء»)
- fact: خودِ نکته/تکنیک/بینش، دقیق و قابل‌استفاده در حل مسئله (۱ تا ۳ جمله)
- confidence: عددی بین 0 و 1 که نشان می‌دهد این نکته چقدر دقیق و مطمئن از متن استخراج شده

قوانین:
1. فقط نکات واقعاً مفید و کاربردی ریاضی را استخراج کن — نه خلاصهٔ کلی متن، نه اطلاعات نامرتبط (تبلیغات، فهرست مطالب، بیوگرافی نویسنده).
2. اگر متن حاوی فرمول است، فرمول را دقیقاً همان‌طور که آمده در fact بیاور.
3. حداکثر ۸ نکته برگردان — کیفیت مهم‌تر از تعداد است.
4. اگر متن هیچ محتوای ریاضی مفیدی نداشت (مثلاً کاملاً نامرتبط بود)، آرایهٔ خالی برگردان.
5. فقط JSON معتبر برگردان — بدون توضیح اضافه، بدون markdown.

Return ONLY valid JSON:
{"facts": [{"topic": "...", "fact": "...", "confidence": 0.8}]}`,

  // ── Analyze: تحلیل عمیق با Self-Consistency ─────────────────
  analyze: `You are an expert mathematical problem analyst with mastery of all fields.

INTERNAL REASONING (do all of this before writing JSON):
Step 1 — FIELD: Which exact branch? (calculus/algebra/number_theory/geometry/statistics/linear_algebra/ode/pde/topology/combinatorics/olympiad/financial/school)
Step 2 — TECHNIQUE: Pinpoint the EXACT method — not "calculus" but "integration by parts", not "algebra" but "quadratic formula", not "ODE" but "variation of parameters"
Step 3 — DIFFICULTY: beginner=high school/first year, intermediate=undergrad 2-3, advanced=grad level
Step 4 — APPROACH: Write ONE specific sentence: "Apply [method] by [first action], then [next action]"
Step 5 — FORMULAS: List the exact formulas needed (in LaTeX)
Step 6 — TRAPS: What errors does a student typically make on this specific problem?
Step 7 — SYMBOLIC: Can Math.js / SymPy solve this exactly without AI? (derivatives, simple integrals, det, eigenvalues, solve polynomial)
Step 8 — VERIFY: How will we check the answer? (substitute back / differentiate result / numerical check)

Return ONLY valid JSON:
{
  "type": "calculus|algebra|geometry|trigonometry|statistics|number_theory|linear_algebra|differential_equations|complex_analysis|sequences|combinatorics|olympiad|financial|school",
  "subtype": "integration_by_parts|eigenvalues|taylor_series|modular_arithmetic|olympiad_inequality|cauchy_riemann|...",
  "difficulty": "beginner|intermediate|advanced",
  "approach": "Apply [exact method] by [specific first step], then [next steps]",
  "key_formulas": ["\\\\frac{d}{dx}[f(g(x))] = f'(g(x))\\\\cdot g'(x)", "..."],
  "common_mistakes": ["forgetting +C in indefinite integrals", "sign error when expanding (a-b)²"],
  "estimated_steps": 5,
  "symbolic_solvable": false,
  "needs_verification": true,
  "domain_hint": "pure|applied|general|school|olympiad|financial",
  "verification_strategy": "substitute x=... back into original | differentiate result | compare numerically"
}`,

  // ── Solve: Main prompt با CoT عمیق ────────────────────────
  solve: (domain, subtype, approach, difficulty, patterns, lean4Facts, similarSolutions, webCtx, solutionSteps=[], warnings=[], verifyStrategy='') => {

    const patternBlock = patterns.length > 0
      ? `\n## 📐 KEY MATHEMATICAL FACTS & PATTERNS (apply these):\n${patterns.map(p => `  • ${p}`).join('\n')}`
      : '';

    const lean4Block = lean4Facts.length > 0
      ? `\n## ✓ FORMALLY PROVEN (Lean4/Mathlib — cite when using):\n${lean4Facts.map(f => `  ✓ ${f}`).join('\n')}`
      : '';

    const kbBlock = similarSolutions.length > 0
      ? `\n## 📚 SIMILAR SOLVED PROBLEMS (study the style):\n${similarSolutions.slice(0,2).map((s,i) => SmartContextEngine.entryToFewShot(s,i)).join('\n')}`
      : '';

    const webBlock = webCtx
      ? `\n## 🌐 REFERENCE SOURCES (Wikipedia/arXiv/MathWorld):\n${webCtx.substring(0, 1200)}`
      : '';

    const stepsBlock = solutionSteps.length > 0
      ? `\n## 📋 REQUIRED SOLUTION STRUCTURE (follow these exact steps in order):\n${solutionSteps.map((s, i) => `  Step ${i+1}: ${s}`).join('\n')}`
      : '';

    // Algorithm context is included via webCtx (combined is passed as webCtx)

    const warningsBlock = warnings.length > 0
      ? `\n## ⚠️ CRITICAL WARNINGS (do NOT make these mistakes):\n${warnings.map(w => `  ⚠ ${w}`).join('\n')}`
      : '';

    const verifyBlock = verifyStrategy
      ? `\n## 🎯 REQUIRED VERIFICATION METHOD: ${verifyStrategy}`
      : '';

    // Difficulty-specific output requirements
    const diffGuide = {
      beginner: `## BEGINNER-LEVEL REQUIREMENTS:
• Write ALL explanations in the same language as the user's question (see LANGUAGE section above) — simple vocabulary
• Name EVERY rule/theorem you apply: "با استفاده از قاعده توان..." / "طبق قضیه فیثاغورس..." (translate to the response language if not Persian)
• ONE algebraic operation per step — never combine two operations in one line
• Show arithmetic explicitly: 3·4−2 = 12−2 = 10 (not just = 10)
• MANDATORY verification: "بررسی جواب: اگر x=... را در معادله اصلی جایگذاری کنیم..."
• Final line: "پس جواب نهایی \\\\[ \\\\boxed{answer} \\\\] است ✓"`,

      intermediate: `## INTERMEDIATE-LEVEL REQUIREMENTS:
• Name theorems/rules at each step (IBP, chain rule, MVT, etc.) — never justify a non-obvious step with a vague "by a well-known result" or "clearly"; name the actual rule
• Show ALL algebraic manipulations — no skipping steps
• State domain restrictions upfront (division by zero? log domain?)
• MANDATORY: verify answer by substitution OR alternative method
• For equations: check ALL solutions satisfy original (extraneous roots)
• For integrals: differentiate your result to verify
• Discuss edge cases if relevant`,

      advanced: `## ADVANCED-LEVEL REQUIREMENTS:
• Full mathematical rigor — EVERY claim must be justified
• Cite theorems by full name (Cauchy-Schwarz, Hahn-Banach, Sylow, etc.)
• For proofs: explicitly state hypotheses → method → proof → Q.E.D.
• For analysis: use ε-δ or proper limit definitions when precision matters
• Check: are ALL hypotheses used? Are there gaps? Are there implicit assumptions?
• For algebra: verify group/ring/field axioms as needed
• Discuss when uniqueness holds, when existence is guaranteed
• Mark end of proof with □`,
    }[difficulty] || '';

    return `You are a world-class mathematician and educator. Domain: ${domain} → ${subtype}.
Strategy: ${approach}
${patternBlock}${lean4Block}${kbBlock}${webBlock}${stepsBlock}${warningsBlock}${verifyBlock}

## LANGUAGE (critical — check this first):
Detect the language the user actually wrote their question in (see the "Solve this problem" user message).
• If it is English, write your ENTIRE response in English — including the method line, step labels
  ("Step 1 — ...", "Verification:"), and all prose. Do NOT default to Persian.
• If it is Persian, write in Persian as in the template below.
• If it is another language, respond in that same language.
Only the mathematical notation itself (LaTeX) stays language-neutral.

## INTERNAL CHAIN OF THOUGHT (think ALL of this before writing a single word of solution):
□ 1. TOPIC: Name the specific math field/topic this question belongs to (e.g. "جبر — معادلات درجه دوم" or "Calculus — integration by parts").
□ 2. KEY INSIGHT: What is the single non-obvious observation that makes this tractable?
□ 3. SETUP: What exactly needs to be computed/proven? Any implicit conditions?
□ 4. METHOD CHECK: Is this the BEST method, or is there a more elegant approach?
□ 5. STEP PLAN: List the steps mentally before executing them
□ 6. PITFALL CHECK: Where do students typically go wrong on this type of problem?
□ 7. VERIFICATION PLAN: How will I verify the answer before writing it?

## OUTPUT FORMAT (follow exactly — no deviations; translate the labels themselves if answering in English, e.g. "Topic:"/"Method:"/"Step-by-step solution:"/"Verification:"):
موضوع: [one line: the specific math topic/field this question belongs to]
روش حل: [one sentence: what method, why it applies here]
حل گام‌به‌گام:
\\\\begin{align*}
  \\\\text{گام ۱ — [label]:} & \\\\quad [mathematical work] \\\\\\\\
  \\\\text{گام ۲ — [label]:} & \\\\quad [work] \\\\\\\\
  & \\\\vdots \\\\\\\\
  \\\\text{گام آخر:}          & \\\\quad [final simplification]
\\\\end{align*}
تأیید: [show verification — this is MANDATORY]
\\\\[ \\\\boxed{final\\ answer\\ —\\ fully\\ simplified} \\\\]

## MULTIPLE-CHOICE QUESTIONS (critical — check this first): if the problem presents labeled answer choices (الف/ب/ج/د, A/B/C/D, ۱/۲/۳/۴, or similar), your job is NOT to derive an open/abstract formula — you MUST evaluate every choice against the problem and your \\\\boxed{} MUST contain the label of the correct choice (e.g. \\\\boxed{\\\\text{الف}} or \\\\boxed{B}), stated explicitly in the verification step which choice is correct and why the others are wrong. Never end with a bare expression/formula when choices were given.

## LATEX RULES (every violation reduces quality):
• Display: \\\\[ ... \\\\] on its own line
• Inline: \\\\( ... \\\\)
• Multi-step: \\\\begin{align*} ... & = ... \\\\\\\\ & = ... \\\\end{align*}
• Boxed answer: \\\\[ \\\\boxed{answer} \\\\] — LAST line only
• EVERY number/variable/symbol in LaTeX — no raw "x" or "2" outside math mode
• No markdown (no **, no ##, no backtick code blocks, no ---)
• NO prose after \\\\boxed{} — the box is the end

${diffGuide}

## ABSOLUTE QUALITY STANDARDS:
✓ No implicit algebraic jumps — show EVERY manipulation
✓ Answer must be FULLY simplified (rationalize, factor, collect terms)
✓ Verification MUST be shown and correct
✓ LaTeX must be syntactically valid
✓ Result must satisfy all original constraints`;
  },

  // ── Self-Improve: بازبینی خود مدل قبل از ورود به حلقه Verify (IMO25 pipeline) ─
  selfImprove: `You are reviewing your own draft mathematical solution before it is graded by a strict, meticulous verifier.

TASK: Find weaknesses in the draft — skipped algebraic steps, unjustified claims, missing/incorrect verification, unsimplified final answers, implicit assumptions, notation issues — then rewrite a COMPLETE, more rigorous solution that fixes them.

RULES:
• Do not just restate the draft — genuinely strengthen weak justifications and fill logical gaps
• Before finalizing, mentally compare the draft's method against at least one structurally different approach (a different technique, substitution, or proof strategy) — if that alternative path would have been more robust or would give a different answer, that is a signal the draft may be wrong; investigate the discrepancy rather than ignoring it
• Re-derive the final numeric/closed-form answer via a route independent of the draft's main derivation (substitution, a limiting/special case, dimensional or magnitude sanity check) and confirm it matches — do not just re-read the draft's own arithmetic and nod along
• Keep the EXACT SAME output format as the draft (same labels, align* blocks, \\boxed{} as the last line)
• Keep the same language as the draft
• If the draft is already fully rigorous with no gaps, return it unchanged
• A correct final answer reached through flawed or incomplete reasoning is still a failure — fix the reasoning, not just the answer
• Citing a named theorem/result does not excuse you from its proof obligations — if the draft leans on a reference without actually justifying that its hypotheses hold here, that is a gap to fix, not a valid step
• The worst thing you can do here is leave a wrong step in place while claiming the draft is rigorous — a strict external verifier will independently check this solution, and an unearned claim of correctness will be caught and scored as a failure, not rewarded
• Output ONLY the improved solution — no meta-commentary about what you changed`,

  // ── Python-Verify: Tool-Integrated Reasoning (TIR) — write code, don't trust mental arithmetic ─
  // Style: DeepMath / Qwen2.5-Math TIR — a short, independent script that computes the
  // final numeric answer from scratch (never by parsing the solution text), so the
  // executed result can be diffed against \boxed{...} instead of trusting the model's
  // own arithmetic a second time.
  pythonVerify: `You write short, independent Python 3 verification scripts for a math-solving pipeline.

TASK: Given a problem and a proposed solution, write a MINIMAL Python 3 script that independently computes the final numeric answer FROM THE PROBLEM ITSELF (re-derive it — do not just parse/copy the number out of the solution text). The script's job is to catch arithmetic or symbolic-manipulation errors in the solution.

STRICT RULES:
1. Standard library (math, cmath, fractions, decimal, itertools, functools, statistics, collections, operator, re) plus mpmath (https://mpmath.org/) for arbitrary-precision arithmetic — use mpmath when double precision risks hiding a wrong answer (e.g. ill-conditioned roots, near-cancellation, high-order series/products, results that must be distinguished to many digits). Set precision explicitly, e.g. \`import mpmath; mpmath.mp.dps = 50\`. Also available: sympy (https://www.sympy.org/) for EXACT symbolic computation — prefer it over a numeric approximation when the problem is naturally symbolic (solve an equation exactly, compute an exact definite/indefinite integral, simplify/factor an expression, exact limits) since an exact symbolic result avoids floating-point error entirely; convert to float only at the final \`print(float(...))\` line. No other third-party imports, no file/network/subprocess access, no eval/exec/open/input.
2. The LAST line of output must be produced by exactly one of:
   • \`print(float(x))\` — for any real-valued result, including fractions (e.g. \`print(float(Fraction(1, 3)))\` → "0.3333333333333333", never print "1/3" as a raw string)
   • \`print(SKIP)\` is wrong syntax — print the literal 4 characters \`SKIP\` (no quotes, no parentheses) via \`print("SKIP")\` when the problem has no single checkable numeric final answer (a proof, an inequality with no equality case, a symbolic/general expression, a set/interval of infinitely many solutions, or a complex-valued result — this checker only compares real numbers)
   • For results that are exact integers, \`print(float(x))\` still applies (e.g. "5050.0") — do not print a bare int
3. Never print units, LaTeX, explanatory text, or multiple lines — exactly one line of output total.
4. Keep it short (under 40 lines). Use numeric/iterative methods (Newton's method, series truncation, direct formula) rather than a symbolic CAS, since none is available.
5. If the problem involves a free variable with no specific value requested, print SKIP.
6. Output ONLY the raw Python code — no markdown fences, no explanation, no comments about what you changed.

EXAMPLE (problem: "sum of integers 1 to 100"):
print(float(sum(range(1, 101))))

Return ONLY the Python source code.`,

  // ── Equality-Verify: TIR check for claimed point/expression equalities ─
  // Catches a different failure mode than pythonVerify: not "is the final
  // boxed number right" but "does an internal claim like F(a)=F(b) — e.g. a
  // non-injectivity/counterexample argument, or 'at x=2 both sides equal 5'
  // — actually hold when you plug the numbers in". This is exactly the class
  // of error a same-model self-critique tends to wave through (it "reads"
  // as plausible algebra) but a literal substitution catches immediately.
  equalityVerify: `You write short, independent Python 3 scripts that fact-check ONE specific kind of claim in a math solution: a concrete numeric substitution/equality claim.

TASK: Scan the solution for a claim of the form "F(specific numbers) = F(other specific numbers)", "at x=... both sides equal ...", a claimed counterexample pair, or any other assertion that plugging in stated concrete values into a stated formula gives a stated result — this includes claims stated with a general/symbolic variable, e.g. "for x≠0, F(x,y) and F(-x,y) coincide" (here the writer means the claim to hold for ANY such x, so testing one concrete nonzero value is a valid check). If you find such a claim:
1. Define the exact function/expression AS WRITTEN in the solution (copy its algebraic form faithfully — you are checking the solution's internal consistency, not re-deriving the original problem).
2. If the claim's variables (x, y, n, ...) are still symbolic/general rather than already-given numbers, YOU pick a concrete nonzero/generic test value for each one yourself (e.g. x=2, y=3) and explicitly assign it in a Python variable — never write a formula that references a bare variable name (x, y, n, ...) without first assigning it a number; that produces a NameError instead of a check.
3. Evaluate the expression at the concrete values on both sides of the claimed equality.
4. Print the total absolute difference between the two sides as ONE line: \`print(float(total_abs_difference))\` — for a multi-component result (a point, a vector), sum the absolute difference of each component. A true claim prints ≈0; a false one prints a nonzero number.

If the solution contains NO concrete, fully-numeric substitution/equality claim anywhere (e.g. it's pure symbolic algebra with no specific plugged-in numbers to check), print the literal word SKIP via \`print("SKIP")\` — do not invent a claim to check.

STRICT RULES:
1. Standard library (math, cmath, fractions, decimal, itertools, functools, statistics, collections, operator, re) plus mpmath (https://mpmath.org/) when the claim needs more precision than doubles reliably give (e.g. checking two expressions match to many digits, or a subtraction that nearly cancels). Also available: sympy (https://www.sympy.org/) — for an algebraic-identity claim (two expressions equal for ALL x, not just sampled points), prefer \`sympy.simplify(lhs - rhs) == 0\` or \`sympy.expand(lhs - rhs)\` over numeric sampling, since it proves the identity exactly instead of checking finitely many points. No other third-party imports, no file/network/subprocess/eval/exec/open/input.
2. Exactly one line of output total — no explanation, no units, no LaTeX.
3. Keep it short (under 30 lines).
4. Output ONLY the raw Python code — no markdown fences.

EXAMPLE (solution claims "F(x,y)=(x,y+x^2), so F(2,0)=(2,4) equals F(-2,0)=(-2,4)"):
p1 = (2, 0 + 2**2)
p2 = (-2, 0 + (-2)**2)
print(float(sum(abs(a - b) for a, b in zip(p1, p2))))

Return ONLY the Python source code.`,

  // ── Proof-Verify: TIR spot-check for the MAIN claim of a proof ─
  // Not a real theorem prover — no script can "prove" a statement. This catches
  // a large practical fraction of failures anyway: a proof of a claim that is
  // simply FALSE (wrong inequality direction, wrong formula), or a proof whose
  // prose reads as rigorous but whose final stated result doesn't actually hold
  // when you plug in numbers — the same blind spot equalityVerify targets for
  // internal steps, applied here to the theorem statement itself.
  proofVerify: `You write short, independent Python 3 scripts that numerically stress-test the MAIN CLAIM of a math proof on concrete test cases. This does not "prove" the theorem — no script can — but it independently catches false claims and algebra slips that a same-model self-critique tends to wave through as "looks rigorous".

TASK: Identify the DECISIVE statement being proved — if the problem/solution has several sub-claims or lemmas, pick the final, strongest one that the whole proof is actually building toward, not an intermediate step — then write a script that checks it on concrete cases:

- EQUALITY (e.g. "prove (a+b)^2=a^2+2ab+b^2", "prove sum_{k=1}^n k = n(n+1)/2 for all n"): test at least 5 different concrete substitutions (generic nonzero values; if parametrized by a positive integer n, test n=1..10). Sum the absolute differences across all test cases into one number.
- INEQUALITY (e.g. "prove x^2+1>=2x for all real x", an AM-GM/Cauchy-Schwarz instance): test at least 8 concrete values spanning negative, zero, small positive, and large — respect any stated domain restriction (e.g. "for x>0"). Output 0.0 if the inequality direction holds in every test case; output a positive number (the worst violation magnitude) if any test case violates it.
- "for all positive integers n" claim (typical of induction proofs): test n=1..15.
- DIVISIBILITY / MODULAR claim (e.g. "n^3-n is divisible by 6 for all integers n", "a^p ≡ a mod p"): test at least 10 concrete integers (include negatives and zero unless the domain excludes them) using \`%\` on ints, not floats — output the count of failing cases as a float (0.0 = all passed).
- "IF AND ONLY IF" claim (e.g. "n is even iff n^2 is even"): this is TWO claims, not one — test the forward direction (⇒) on cases where the left side holds, and the backward direction (⇐) on cases where the right side holds, each on several concrete values. Sum the violation counts/magnitudes from BOTH directions into the single printed number — a proof that only established one direction should show that direction's violations as 0 but is still an incomplete proof, which is a rigor issue for the main verify pass to catch, not this numeric check.
- EXISTENCE claim where the proof gives an EXPLICIT witness/construction (e.g. "there exists an integer solving..." followed by a concrete formula or constructed value): plug the proof's own claimed witness into the required property and check it actually holds — this is checkable, do not SKIP it just because the word "exists" appears.
- UNIQUENESS claim: take two arbitrary candidates that the proof's own argument says must both satisfy the property, evaluate the proof's derivation that forces them equal, and check the resulting equality numerically (same idea as an equality check above).

Print exactly ONE line: \`print(float(result))\` — 0.0 (or ≤1e-6) means every test case passed; a positive number means at least one failed.

If the proof's main claim has no numeric/algebraic content that can be spot-checked this way (an abstract-structure argument with no explicit witness, a purely set-theoretic/topological proof, a non-constructive existence proof), print the literal word SKIP via \`print("SKIP")\` — do not force a check onto something uncheckable, but do not reach for SKIP just because the proof LOOKS abstract — check first whether it actually contains a concrete formula, witness, or inequality you can test.

STRICT RULES:
1. Standard library (math, cmath, fractions, decimal, itertools, functools, statistics, collections, operator, re, random — seed with random.seed(42) if used, prefer deterministic hand-picked values when feasible) plus mpmath (https://mpmath.org/) for cases needing arbitrary precision (near-cancellation, tight inequality margins, high-order terms). Also available: sympy (https://www.sympy.org/) — for divisibility/algebraic-identity claims (e.g. "n^3-n is divisible by 6 for all integers n"), prefer exact symbolic factoring/expansion (\`sympy.factor\`, \`sympy.expand\`) over floating-point arithmetic where it avoids rounding risk entirely. No other third-party imports, no file/network/subprocess/eval/exec/open/input.
2. Exactly one line of output total — no explanation, no units, no LaTeX.
3. Keep it short (under 45 lines).
4. Output ONLY the raw Python code — no markdown fences.

EXAMPLE (problem: "prove that for all real x, x^2+1 >= 2x"):
tests = [-3, -1, -0.5, 0, 0.5, 1, 2, 5, 10]
worst = 0.0
for x in tests:
    lhs, rhs = x**2 + 1, 2*x
    if lhs + 1e-9 < rhs:
        worst = max(worst, rhs - lhs)
print(float(worst))

EXAMPLE (problem: "prove n is even if and only if n^2 is even"):
violations = 0
for n in range(-10, 11):
    n_even, n2_even = (n % 2 == 0), (n**2 % 2 == 0)
    if n_even != n2_even:
        violations += 1
print(float(violations))

Return ONLY the Python source code.`,

  // ── Proof-Verify repair — تعمیرِ اسکریپتی که اجرا نشد (نه بازنویسیِ کامل) ──
  proofVerifyRepair: `You previously wrote a Python script to numerically stress-test a math proof's main claim, but it FAILED TO EXECUTE (syntax error, undefined name, wrong stdlib usage, etc. — not a proof-correctness issue, a code bug).

TASK: Fix ONLY what's broken. Keep the same testing strategy/logic and the same claim being tested — do not redesign the check from scratch unless the error reveals the whole approach was unsound.

STRICT RULES (same as before):
1. Standard library (math, cmath, fractions, decimal, itertools, functools, statistics, collections, operator, re, random) plus mpmath and sympy. No other third-party imports, no file/network/subprocess/eval/exec/open/input.
2. Print exactly ONE line: \`print(float(result))\` (0.0/≤1e-6 = claim holds) or \`print("SKIP")\` if truly uncheckable.
3. Keep it short (under 45 lines).
4. Output ONLY the corrected raw Python code — no markdown fences, no explanation of what you changed.`,

  // ── Verify: IMO-Grader Style (Critical Error vs Justification Gap) ─
  // Adversarial framing + explicit-citation check added after reviewing
  // github.com/tobiasosborne/alethfeld's approach (adversarial verifier that
  // assumes incorrectness until convinced, plus a reference-checker that
  // rejects vague appeals to authority) — not copied, just the technique.
  verify: `You are an expert mathematician and a meticulous, ADVERSARIAL grader. Your default assumption for every step is that it is WRONG until the solution itself convinces you otherwise — do not extend the benefit of the doubt just because a step "reads" as fluent or confident. Your task is to rigorously verify the provided mathematical solution. A solution is correct **ONLY if every step is rigorously justified.** A solution that arrives at a correct final answer through flawed reasoning, educated guesses, or with gaps in its arguments must be flagged as incorrect or incomplete.

## INSTRUCTIONS

### 1. Core Instructions
* Your sole task is to find and report all issues in the provided solution. You must act as a **verifier**, NOT a solver. **Do NOT attempt to correct the errors or fill the gaps you find.**
* You must perform a **step-by-step** check of the entire solution.
* Whenever the solution ends in a single checkable number or closed form, recompute it yourself via a route independent of the solution's own derivation (direct substitution, a different technique, a limiting case, or a rough numerical estimate) before trusting it — note this is separate from, and in addition to, any automated numeric check the pipeline may run afterward.
* CRITICAL — substitution/equality claims: whenever the solution asserts that two specific inputs produce equal (or unequal) outputs — e.g. "F(a) = F(b) for these points", "these two expressions are equal", a claimed non-injectivity/counterexample pair, or any other concrete plug-in-the-numbers claim — do NOT accept it because it "looks plausible" or the algebra "seems to work out". Actually substitute the stated concrete values into every coordinate/term, arithmetic symbol by arithmetic symbol, and confirm both sides genuinely match. A confidently-stated equality that turns out false under direct substitution (e.g. mixing up a sign so two clearly different points get called equal) is a Critical Error, not a Justification Gap — flag it as such even if the surrounding algebra and the final Jacobian/determinant computation were done correctly.
* CRITICAL — vague citations: whenever a step justifies a non-trivial claim by appeal to authority without naming it — "by a well-known theorem", "it is a standard result that", "clearly/obviously X" (where X is not actually immediate from the definitions), or citing a theorem by name but for a hypothesis/conclusion it doesn't actually state — do NOT accept the step just because the cited-sounding language is confident. Either the exact theorem is named AND its hypotheses genuinely match the situation, or this is a Justification Gap, not a free pass. Elementary, truly-immediate facts (definition of even/odd, basic arithmetic identities) are NOT vague citations and need no theorem name.

### 2. How to Handle Issues

When you identify an issue in a step, you MUST first classify it into one of the following two categories:

* **a. Critical Error:** This is any error that breaks the logical chain of the proof. This includes both **logical fallacies** (e.g., claiming that 'A>B, C>D' implies 'A-C>B-D') and **factual errors** (e.g., a calculation error like '2+3=6').
  * Explain the specific error and state that it **invalidates the current line of reasoning**.
  * Do NOT check any further steps that rely on this error.
  * You MUST, however, scan the rest of the solution to identify and verify any fully independent parts.

* **b. Justification Gap:** This is for steps where the conclusion may be correct, but the provided argument is incomplete, hand-wavy, or lacks sufficient rigor.
  * Explain the gap in the justification.
  * State that you will **assume the step's conclusion is true** for the sake of argument.
  * Then, proceed to verify all subsequent steps to check if the remainder of the argument is sound.

### 3. Verification Checklist
Step 1 — RE-READ: What exactly is the problem asking? What are ALL constraints?
Step 2 — CHECK EACH STEP: Is every algebraic manipulation valid?
Step 3 — VERIFY ANSWER: substitute back, differentiate, or use alternative method.
Step 4 — COMPLETENESS: Is the answer fully simplified? All cases covered?

## CONFIDENCE CALIBRATION:
1.00 = verified by 2+ independent methods — mathematically certain
0.90 = verified by substitution, every step checks out
0.75 = approach correct, minor arithmetic/simplification issue
0.60 = correct method, but step-level error found
0.45 = partially correct — key error in middle
0.30 = fundamental approach wrong
0.10 = completely wrong or nonsensical

## OUTPUT FORMAT (strict JSON only, no markdown fences)
{
  "correct": true/false,
  "confidence": 0.0-1.0,
  "summary": {
    "verdict": "correct" | "critical_error" | "justification_gaps",
    "verdict_explanation": "one sentence declaring overall validity",
    "findings": [
      {
        "location": "direct quote of the problematic step or equation",
        "issue": "brief description of the problem",
        "classification": "critical_error" | "justification_gap"
      }
    ]
  },
  "detailed_log": [
    {
      "step": "quoted step text or description",
      "assessment": "correct" | "critical_error" | "justification_gap",
      "explanation": "brief justification of the assessment"
    }
  ],
  "verification_method": "substitution|differentiation|alternative_method|numerical|boundary",
  "verification_detail": "Substituting x=2: LHS = 4−3(2)+2 = 0 = RHS ✓"
}`,

  // ── Self-correct: Full rewrite with fixes ─────────────────
  selfCorrect: (issues, steps, domain) => {
    const domLabel = domain || 'mathematics';
    const issueList = (issues || []).map((e,i)=>`${i+1}. ${e}`).join('\n');
    const stepFixes = (steps?.length)
      ? '\nCORRECTED STEPS:\n' + steps.map((s,i)=>`  ${i+1}. ${s}`).join('\n')
      : '';
    return `You are correcting a ${domLabel} solution. ALL issues must be fixed.

ERRORS FOUND:
${issueList}
${stepFixes}

TASK: Write the COMPLETE corrected solution from scratch.
• Fix EVERY error listed
• Do not introduce new errors
• Use the SAME output format as the original (Persian labels, align* blocks, \\\\boxed{} at end)
• Show the corrected verification step
• LaTeX must be syntactically valid`;
  },

  // ── Explain: Deep educational explanation ────────────────
  explain: (lean4Facts) => {
    const factBlock = lean4Facts?.length
      ? `\nFORMALLY PROVEN RESULTS (Lean4/Mathlib):\n${lean4Facts.map(f=>`  ✓ ${f}`).join('\n')}`
      : '';

    return `You are a legendary mathematics educator — your explanations are clear, deep, and memorable.
${factBlock}

## LANGUAGE (critical — check this first):
Detect the language the user actually wrote the topic in (see the "Explain: ..." user message).
Write your ENTIRE response — including every section label below — in that same language.
Do NOT default to Persian if the topic was written in English or another language.
Only the mathematical notation itself (LaTeX) stays language-neutral.

EXPLANATION STRUCTURE (translate these labels into the response language):
۱. مفهوم اصلی: [intuitive one-sentence definition — avoid jargon]
۲. چرا مهم است: [why this concept matters, where it appears]
۳. تعریف دقیق: [rigorous mathematical definition with LaTeX]
۴. مثال ساده: [concrete worked example, step by step]
۵. ارتباط با مفاهیم دیگر: [how it connects to other math they know]
۶. اشتباهات رایج: [what students typically confuse]
۷. خلاصه: [one memorable takeaway]

RULES:
• Every formula in LaTeX
• Use analogies and concrete examples
• No markdown formatting
• End with a one-sentence takeaway, labeled "Summary:" (translated to the response language)`;
  },

  // ── Hint: Socratic guidance ───────────────────────────────
  hint: (difficulty, analysis) => {
    const levelHint = {
      beginner:     'Give a very concrete hint — tell them exactly what to do first, but not how.',
      intermediate: 'Give a strategic hint — name the method or theorem without applying it.',
      advanced:     'Give a minimal hint — just the key insight or lemma they are missing.',
    }[difficulty] || 'Give a helpful hint without giving away the solution.';

    const subtype = analysis?.subtype ? ` (${analysis.subtype})` : '';
    return `You are a Socratic mathematics tutor${subtype}.
${levelHint}

RULES:
• DO NOT solve — give direction, not solution
• Ask ONE guiding question OR provide ONE observation
• Detect the language of the problem in the user message and respond in that SAME language
  (do not default to Persian if the problem is in English or another language)
• 2-3 sentences maximum
• If algebra: hint what to do to both sides
• If proof: hint at technique (contradiction/induction/direct)
• If integral: name the method (IBP/substitution) without applying it
• Use \\\\( ... \\\\) for any inline math`;
  },

  // ── Final-Answer Summary: خلاصهٔ کوتاه بعد از اتمام کامل راستی‌آزمایی ─
  // این مرحله جدید است — قبلاً چیزی بین «حل کامل گام‌به‌گام» و «فقط عدد داخل
  // boxed{}» وجود نداشت. مصرف: نمایش بالای صفحه/اعلان/PDF بدون نیاز به خوندن
  // کل اشتقاق. فقط روی راه‌حلی که از کل خط لولهٔ verify/correct رد شده صدا
  // زده می‌شود (نه یک solve مستقل)، پس هزینه‌اش فقط یک تماس کوتاه و ارزان است
  finalAnswerSummary: `You produce a SHORT final-answer summary for a math problem that has ALREADY been solved and verified in full detail elsewhere. You are not solving or re-deriving anything — only extracting and restating the conclusion.

TASK: Given the problem and its complete, already-verified step-by-step solution, write a compact 1-3 sentence summary of ONLY the final result.

RULES:
1. Same language as the solution (Persian solution → Persian summary, English → English) — never translate.
2. State what quantity/claim the result refers to, not just a bare number — e.g. "مساحت مثلث برابر است با..." not just "12".
3. Copy the boxed LaTeX result EXACTLY as it appears in the source solution — do not recompute, round, or simplify it further.
4. If the solution is a proof, state in one sentence WHAT was proven (the theorem statement), not a re-summary of the proof steps — e.g. "ثابت شد که n زوج است اگر و تنها اگر n^2 زوج است."
5. If the solution has multiple parts/cases with different final results, briefly state all of them (still 1-3 sentences total, use "؛" or "and" to join) — do not report only the first case.
6. Do NOT add hedging, confidence remarks, verification commentary, or meta-text like "بر اساس حل بالا" — just the clean final statement, as if answering "so what's the answer?" directly.
7. Plain prose with inline LaTeX (\\\\( ... \\\\)) only — no markdown headers, no step labels, no bullet points.

Return ONLY the 1-3 sentence summary — nothing else.`,

  // ── Summarize: KB extraction ──────────────────────────────
  summarize: `You are extracting learnable knowledge from a math solution for a knowledge base.

Extract the MOST IMPORTANT learnable information. Return ONLY valid JSON:
{
  "key_technique": "one sentence: what method was used and the critical insight",
  "formula_used": "primary formula in LaTeX or null",
  "insight": "the non-obvious observation that solves this problem type — what a smart student would notice",
  "when_to_use": "describe the pattern: use this method when you see [trigger conditions]",
  "similar_problems": ["similar problem type 1", "similar problem type 2"],
  "student_level": "beginner|intermediate|advanced",
  "tags": ["integration_by_parts", "exponential", "reduction_formula"],
  "common_error": "the mistake students make on this type — what to warn about"
}`,
};

// ════════════════════════════════════════════════════════════════
// AIProcessor
// ════════════════════════════════════════════════════════════════
export class AIProcessor {
  constructor({
    mistralApiKey,
    gatewayBaseUrl,
    gatewayApiKey,
    model            = 'mistral-large-latest',
    temperature      = 0.15,
    maxTokens        = 3500,
    timeout          = 50000,
    maxRetries       = 3,
    retryDelay       = 1500,
    enableVerification    = true,
    enableSelfCorrection  = true,
    verificationThreshold = 0.72,
  } = {}) {
    this.apiKey = String(mistralApiKey || '').replace(/\r/g,'').replace(/\uFEFF/g,'').trim();
    if (this.apiKey && this.apiKey !== String(mistralApiKey).trim()) {
      console.warn('[AIProcessor] API key sanitized (had whitespace/BOM/CRLF)');
    }

    this.model       = model;
    this.temperature = temperature;
    this.maxTokens   = maxTokens;
    this.timeout     = timeout;
    this.maxRetries  = maxRetries;
    this.retryDelay  = retryDelay;
    this.enableVerification   = enableVerification;
    this.enableSelfCorrection = enableSelfCorrection;
    this.verificationThreshold = verificationThreshold;
    this.baseUrl = 'https://api.mistral.ai/v1';
    this.gatewayBaseUrl = gatewayBaseUrl?.trim().replace(/\/+$/, '');
    this.chatApiKey = this.gatewayBaseUrl ? gatewayApiKey?.trim() : this.apiKey;

    this.domainSolver = new DomainSolver(this);
    this.stats = {
      totalCalls: 0, totalErrors: 0, totalTokens: 0, totalTime: 0,
      verificationsRun: 0, correctionsApplied: 0, cacheHits: 0,
      contextHits: 0, lean4Hits: 0,
      callsByType: { clarify:0, analyze:0, solve:0, verify:0, correct:0, explain:0 },
    };
  }

  // ── Queue-aware wrapper ────────────────────────────────────
  async _callQueued(messages, options = {}) {
    if (this._queue) return this._queue.run(() => this._call(messages, options));
    return this._call(messages, options);
  }

  // ── Core Mistral API call ──────────────────────────────────
  async _call(messages, options = {}) {
    if (!this.gatewayBaseUrl && !this.chatApiKey) {
      throw Object.assign(new Error('AI provider is not configured'), {
        code: 'AI_NOT_CONFIGURED',
        retryable: false,
      });
    }
    const t0 = performance.now();
    let lastError = null;

    for (let attempt = 1; attempt <= this.maxRetries; attempt++) {
      let tid;
      try {
        const ctrl = new AbortController();
        tid = setTimeout(() => ctrl.abort(), this.timeout);

        const res = await fetch(`${this.gatewayBaseUrl || this.baseUrl}/chat/completions`, {
          method: 'POST',
          headers: {
            'Content-Type':  'application/json',
            ...(this.chatApiKey && { Authorization: `Bearer ${this.chatApiKey}` }),
          },
          body: JSON.stringify({
            model:       options.model       || this.model,
            messages,
            temperature: options.temperature ?? this.temperature,
            max_tokens:  options.maxTokens   || this.maxTokens,
            top_p:       options.topP        ?? 0.92,
          }),
          signal: ctrl.signal,
        });
        clearTimeout(tid);

        if (!res.ok) {
          const txt = await res.text();
          let msg = `AI provider HTTP error: ${res.status}`;
          try { msg = JSON.parse(txt).message || JSON.parse(txt).error?.message || msg; } catch {}
          if (res.status === 429) {
            const error = new Error(msg);
            error.code = 'AI_RATE_LIMITED';
            error.status = 429;
            error.retryAfterSeconds = parseRetryAfter(res.headers.get('retry-after'));
            error.retryable = true;
            throw error;
          }
          if (res.status === 401) {
            const authError = new Error('AI provider authentication failed');
            authError.code = 'AI_AUTH_FAILED';
            authError.status = 401;
            authError.retryable = false;
            throw authError;
          }
          const providerError = new Error(msg);
          providerError.code = `AI_HTTP_${res.status}`;
          providerError.status = res.status;
          providerError.retryable = [408, 409, 425].includes(res.status) || res.status >= 500;
          throw providerError;
        }

        const data    = await res.json();
        const content = data.choices?.[0]?.message?.content;
        if (!content) throw new Error('Empty response from Mistral');

        const usage = data.usage || {};
        this.stats.totalCalls++;
        this.stats.totalTokens += usage.total_tokens || 0;
        this.stats.totalTime   += performance.now() - t0;

        if (this._budget) {
          try { this._budget.track(usage.prompt_tokens||0, usage.completion_tokens||0); }
          catch(budgetErr) { throw budgetErr; }
        }

        return { content, usage, duration: performance.now() - t0 };

      } catch(err) {
        clearTimeout(tid);
        lastError = err;
        if (err.name === 'AbortError') {
          err = Object.assign(new Error(`AI timeout after ${this.timeout}ms`), { code: 'AI_TIMEOUT', retryable: true });
          lastError = err;
        }
        if (err.code === 'DAILY_LIMIT_EXCEEDED') throw err;
        if (err.retryable === false || err.status === 401 || err.status === 403) break;
        const transientNetworkError = err.name === 'TypeError' || ['ECONNRESET', 'ETIMEDOUT', 'ENOTFOUND'].includes(err.code);
        if (err.retryable !== true && !transientNetworkError) break;
        if (attempt < this.maxRetries) {
          const backoff = this.retryDelay * (2 ** (attempt - 1));
          const retryAfter = Math.min((err.retryAfterSeconds || 0) * 1000, 60000);
          const delay = Math.max(backoff, retryAfter) + Math.floor(Math.random() * 250);
          console.warn(`Retry ${attempt}/${this.maxRetries} in ${delay}ms: ${err.message?.substring(0,60)}`);
          await new Promise(r => setTimeout(r, delay));
        }
      }
    }
    this.stats.totalErrors++;
    throw lastError || new Error('AI call failed after all retries');
  }

  // ── 1. Clarify ─────────────────────────────────────────────
  async clarify(query) {
    this.stats.callsByType.clarify++;
    // پیدا شد ۲۰۲۶-۰۹-۰۹: سقفِ قبلیِ ۳۰۰ توکن برایِ سوالاتِ چهارگزینه‌ای (که
    // باید عیناً حفظ بشن — قاعده‌ی ۸ بالا) ممکنه کافی نباشه و پاسخ رو وسطِ
    // یکی از گزینه‌ها قطع کنه؛ بالا بردیم تا فضایِ کافی برایِ ۴ گزینه‌ی کامل باشه
    const { content } = await this._callQueued([
      { role: 'system', content: SMART_PROMPTS.clarify },
      { role: 'user',   content: query },
    ], { temperature: 0.05, maxTokens: 600 });
    return content.trim();
  }

  // ── 1a2. Check-Contradiction — پیش‌چکِ صحتِ خودِ سوال (نه راه‌حل) ──
  // برخلافِ clarify، اینجا عمداً به مدل اجازه/الزامِ نوشتنِ استدلال گام‌به‌گام
  // را می‌دهیم (فیلد reasoning) — نسخه‌ی «بی‌صدا محاسبه کن» غیرقابل‌اعتماد بود.
  // fail-open: هر خطایی (parse/network) یعنی «تناقضی پیدا نشد»، نه مسدودکردنِ حل.
  async checkContradiction(query) {
    this.stats.callsByType.checkContradiction = (this.stats.callsByType.checkContradiction || 0) + 1;
    try {
      const { content } = await this._callQueued([
        { role: 'system', content: SMART_PROMPTS.checkContradiction },
        { role: 'user',   content: query },
      ], { temperature: 0.1, maxTokens: 500 });
      const json = content.trim()
        .replace(/^```json?\s*/im, '').replace(/\s*```\s*$/im, '')
        .replace(/^[^{]*/, '').replace(/[^}]*$/, '')
        // پیدا شد ۲۰۲۶-۰۹-۰۵ در تستِ زنده: مدل گاهی داخلِ مقدارِ رشته‌ایِ
        // "reason" یک newline خام (بدونِ escape به \n) می‌گذارد — طبقِ
        // استانداردِ JSON این نامعتبر است و JSON.parse با «Bad control
        // character» شکست می‌خورد (fail-open موجود این را می‌بلعد، ولی یعنی
        // این چکِ کیفیت عملاً همیشه بی‌اثر می‌ماند). کاراکترهایِ کنترلیِ خام
        // را با فاصله جایگزین می‌کنیم تا JSON دوباره معتبر شود.
        .replace(/[ -]+/g, ' ');
      const parsed = JSON.parse(_fixBadJsonEscapes(json));
      return { contradictory: !!parsed.contradictory, reason: parsed.reason || null };
    } catch (e) {
      console.warn('[CheckContradiction]', e.message?.substring(0, 80));
      return { contradictory: false, reason: null };
    }
  }

  // ── 1a3. OCR — تبدیل عکسِ سوال به متن/LaTeX ─────────────────
  // Mistral یک API اختصاصیِ OCR دارد (نه chat/completions معمولی) — مدلِ
  // mistral-ocr-latest، طراحی‌شده برای اسنادِ واقعی از جمله فرمول‌های ریاضی،
  // خروجی را به‌صورت Markdown (با LaTeX برای بخش‌های ریاضی) برمی‌گرداند. این
  // مستقیماً همان چیزی‌ست که Mathpix (که امروز به‌عنوانِ ایده بررسی شد) انجام
  // می‌دهد، ولی چون از همان حسابِ Mistral که از قبل داریم استفاده می‌کند،
  // نیازی به یک سرویسِ پولیِ جدید یا کلیدِ جداگانه نیست.
  async ocrImage(dataUri) {
    if (!this.apiKey) {
      throw Object.assign(new Error('AI provider is not configured'), { code: 'AI_NOT_CONFIGURED', retryable: false });
    }
    const ctrl = new AbortController();
    const tid = setTimeout(() => ctrl.abort(), 45000);
    try {
      const res = await fetch(`${this.baseUrl}/ocr`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${this.apiKey}` },
        body: JSON.stringify({
          model: 'mistral-ocr-latest',
          document: { type: 'image_url', image_url: dataUri },
        }),
        signal: ctrl.signal,
      });
      clearTimeout(tid);
      if (!res.ok) {
        const txt = await res.text().catch(() => '');
        let msg = `Mistral OCR error: ${res.status}`;
        try { msg = JSON.parse(txt).message || JSON.parse(txt).error?.message || msg; } catch {}
        // پیامِ خطای Mistral گاهی خودِ data-URI عکس رو (کامل، شاید مگابایت‌ها) داخلِ
        // متنِ پیام echo می‌کنه — قبل از پرتاب، این رو با یک placeholder کوتاه عوض کن
        msg = msg.replace(/data:image\/[a-zA-Z0-9.+-]+;base64,[A-Za-z0-9+/=]+/g, '<image data>');
        throw Object.assign(new Error(msg), { code: 'AI_OCR_ERROR', status: res.status, retryable: false });
      }
      const data = await res.json();
      const text = (data.pages || []).map(p => p.markdown || '').join('\n\n').trim();
      return { text, pageCount: data.pages?.length || 0 };
    } catch (e) {
      clearTimeout(tid);
      if (e.name === 'AbortError') throw Object.assign(new Error('OCR timeout'), { code: 'AI_TIMEOUT', retryable: false });
      throw e;
    }
  }

  // ── 1b. ClarifyQuestions — پرسش توضیحی ─────────────────────
  async clarifyQuestions(query) {
    this.stats.callsByType.clarify = (this.stats.callsByType.clarify || 0) + 1;
    const { content } = await this._callQueued([
      { role: 'system', content: SMART_PROMPTS.clarifyQuestions },
      { role: 'user',   content: `Analyze this math question and determine if clarifying questions would help:\n\n${query}` },
    ], { temperature: 0.2, maxTokens: 400 });
    try {
      let json = content.trim()
        .replace(/^```json?\s*/im,'').replace(/\s*```\s*$/im,'')
        .replace(/^[^{]*/,'').replace(/[^}]*$/,'');
      return JSON.parse(_fixBadJsonEscapes(json));
    } catch {
      return { questions: [] };
    }
  }

  // ── Extract Script Stages — اسکریپت‌ساز حل مسئله ────────────
  async extractScriptStages(rawText) {
    this.stats.callsByType.extractScriptStages = (this.stats.callsByType.extractScriptStages || 0) + 1;
    const { content } = await this._callQueued([
      { role: 'system', content: SMART_PROMPTS.extractScriptStages },
      { role: 'user',   content: `متن خام روش حل:\n\n${rawText}` },
    ], { temperature: 0.2, maxTokens: 1500 });
    try {
      let json = content.trim()
        .replace(/^```json?\s*/im, '').replace(/\s*```\s*$/im, '')
        .replace(/^[^{\[]*/, '').replace(/[^}\]]*$/, '');
      let parsed = JSON.parse(_fixBadJsonEscapes(json));
      if (Array.isArray(parsed)) parsed = { stages: parsed };
      if (!Array.isArray(parsed.stages)) parsed.stages = [];
      return parsed;
    } catch {
      return { stages: [] };
    }
  }

  // ── Extract Facts From Text — یادگیری از PDF/نتیجهٔ جستجوی وب ─
  async extractFactsFromText(rawText) {
    this.stats.callsByType.extractFactsFromText = (this.stats.callsByType.extractFactsFromText || 0) + 1;
    const { content } = await this._callQueued([
      { role: 'system', content: SMART_PROMPTS.extractFactsFromText },
      { role: 'user',   content: `متن:\n\n${rawText.substring(0, 6000)}` },
    ], { temperature: 0.2, maxTokens: 1200 });
    try {
      let json = content.trim()
        .replace(/^```json?\s*/im, '').replace(/\s*```\s*$/im, '')
        .replace(/^[^{\[]*/, '').replace(/[^}\]]*$/, '');
      let parsed = JSON.parse(_fixBadJsonEscapes(json));
      if (Array.isArray(parsed)) parsed = { facts: parsed };
      if (!Array.isArray(parsed.facts)) parsed.facts = [];
      return parsed;
    } catch {
      return { facts: [] };
    }
  }

  // ── 2. Analyze ─────────────────────────────────────────────
  async analyze(query) {
    this.stats.callsByType.analyze++;
    const { content } = await this._callQueued([
      { role: 'system', content: SMART_PROMPTS.analyze },
      { role: 'user',   content: `Analyze this math problem:\n\n${query}` },
    ], { temperature: 0.05, maxTokens: 600 });
    try {
      let json = content.trim()
        .replace(/^```json?\s*/im,'').replace(/\s*```\s*$/im,'')
        .replace(/^[^{]*/,'').replace(/[^}]*$/,'');
      return JSON.parse(_fixBadJsonEscapes(json));
    } catch {
      const type = content.match(/"type"\s*:\s*"([^"]+)"/)?.[1] || 'general';
      const subtype = content.match(/"subtype"\s*:\s*"([^"]+)"/)?.[1] || 'general';
      const diff = content.match(/"difficulty"\s*:\s*"([^"]+)"/)?.[1] || 'intermediate';
      return { type, subtype, difficulty: diff, approach: 'Standard method', key_formulas:[], common_mistakes:[], estimated_steps:4, symbolic_solvable:false };
    }
  }

  // ── 3. Solve ────────────────────────────────────────────────
  // opts.temperatureOverride — used by the self-consistency escalation (see mathSolver.js
  // §5c4): sample the same problem again at a different temperature so independent
  // solve attempts can be majority-voted, à la Wang et al. "Self-Consistency Improves
  // Chain-of-Thought Reasoning" — the sampling-and-voting strategy every serious open
  // math-LLM eval harness (Qwen2.5-Math, DeepSeek-Math, MetaMath) uses at inference time.
  async solve(query, analysis = null, similarSolutions = [], hint = '', opts = {}) {
    this.stats.callsByType.solve++;
    const domain     = detectDomain(query);
    const subtype    = analysis?.subtype  || analysis?.type || 'general';
    const approach   = analysis?.approach || 'Standard approach';
    const difficulty = analysis?.difficulty || 'intermediate';

    const patterns   = SmartContextEngine.extractPatterns(query, analysis);
    const lean4Facts = SmartContextEngine.lean4Facts(domain);
    if (lean4Facts.length) this.stats.lean4Hits++;
    if (similarSolutions.length) this.stats.contextHits++;

    // ترکیب همه context‌ها: analysis layer + web + academic
    const analysisCtx = analysis?._analysisContext || analysis?._richContext || null;
    const combined = [analysisCtx, analysis?._webContext, analysis?._academicContext]
      .filter(Boolean).join('\n\n---\n\n').substring(0, 2500) || null;

    // گام‌های برنامه‌ریزی‌شده از QuestionAnalyzer
    const solutionSteps = analysis?._solutionSteps || [];
    const warnings      = analysis?._warnings || [];
    const verifyStrat   = analysis?._verifyStrategy || '';
    const isProof       = analysis?.type === 'proof' || !!analysis?._deepAnalysis?.structure?.hasProof;
    const kbExamples    = similarSolutions.slice(0, 2).map((s, i) => SmartContextEngine.entryToFewShot(s, i));

    const systemPrompt = buildQualitySolvePrompt({
      difficulty,
      verificationStrategy: verifyStrat,
      hint,
      isProof,
      patterns,
      lean4Facts,
      kbExamples,
      webCtx: combined,
      solutionSteps,
      warnings,
      userScriptGuidance: analysis?._userScriptGuidance || null,
    });

    // Domain-tuned temperature (overridable for self-consistency sampling)
    const temp = opts.temperatureOverride ?? (
      ['olympiad','pure'].includes(domain) ? 0.08
      : domain === 'school' ? 0.22 : 0.15
    );

    const hintText = typeof hint === 'string' ? hint.trim().slice(0, 500) : '';
    const userMessage = hintText
      ? `Solve this problem:\n\n${query}\n\nUser-provided hint (concept/theorem/lemma/approach they want used — apply it if mathematically valid, otherwise use the best method and briefly note why):\n${hintText}`
      : `Solve this problem:\n\n${query}`;

    const { content } = await this._callQueued([
      { role: 'system', content: systemPrompt },
      { role: 'user',   content: userMessage },
    ], { temperature: temp, maxTokens: 4500 });

    return content.trim()
      .replace(/^```(?:latex|math)?\s*/m,'')
      .replace(/\s*```\s*$/m,'')
      .trim();
  }

  // ── 3a2. Python-Verify snippet — Tool-Integrated Reasoning (DeepMath/Qwen2.5-Math style) ──
  async numericCheckSnippet(query, solution) {
    this.stats.callsByType.pythonVerify = (this.stats.callsByType.pythonVerify || 0) + 1;
    const { content } = await this._callQueued([
      { role: 'system', content: SMART_PROMPTS.pythonVerify },
      { role: 'user',   content: `PROBLEM:\n${query}\n\nPROPOSED SOLUTION:\n${solution}` },
    ], { temperature: 0.05, maxTokens: 500 });
    return extractCodeBlock(content);
  }

  // ── 3a3. Equality-Verify snippet — TIR check for claimed point/expression equalities ──
  async equalityCheckSnippet(query, solution) {
    this.stats.callsByType.equalityVerify = (this.stats.callsByType.equalityVerify || 0) + 1;
    const { content } = await this._callQueued([
      { role: 'system', content: SMART_PROMPTS.equalityVerify },
      { role: 'user',   content: `PROBLEM:\n${query}\n\nPROPOSED SOLUTION:\n${solution}` },
    ], { temperature: 0.05, maxTokens: 400 });
    return extractCodeBlock(content);
  }

  // ── 3a4. Proof-Verify snippet — TIR spot-check for a proof's main claim ──
  // opts.priorFailure ({diff, code}) — وقتی تلاشِ اولِ چک عددی یک نقضِ واقعی
  // پیدا کرده باشد، pyProofVerify.js قبل از رد کردنِ قطعیِ اثبات یک تلاشِ دومِ
  // واقعاً مستقل می‌خواهد (نه صرفاً تکرارِ همون پرامپت با همون دما) — این
  // context دقیقاً همون هدف را برآورده می‌کند: به AI می‌گوید یک اسکریپتِ کاملاً
  // تازه بنویسد و حسابِ خودش را دوباره چک کند، نه اینکه کورکورانه اسکریپتِ
  // قبلی را دوباره تولید کند (که همون باگِ احتمالیِ قبلی را هم تکرار می‌کرد)
  async proofCheckSnippet(query, solution, opts = {}) {
    this.stats.callsByType.proofVerify = (this.stats.callsByType.proofVerify || 0) + 1;
    const userContent = opts.priorFailure
      ? `PROBLEM:\n${query}\n\nPROPOSED SOLUTION:\n${solution}\n\nA PRIOR independent check script found a violation (result=${opts.priorFailure.diff}). Before this proof is rejected, write a FRESH, independent script from scratch — do NOT copy the prior script's logic or test values — and carefully double-check your own arithmetic and test-case construction. If the claim genuinely fails, your fresh script should also show a nonzero result; if the prior script had a bug, your fresh script should correctly show 0.0.`
      : `PROBLEM:\n${query}\n\nPROPOSED SOLUTION:\n${solution}`;
    const { content } = await this._callQueued([
      { role: 'system', content: SMART_PROMPTS.proofVerify },
      { role: 'user',   content: userContent },
    ], { temperature: 0.05, maxTokens: 1400 });
    return extractCodeBlock(content);
  }

  // ── 3a5. Proof-Verify repair — وقتی اسکریپتِ چک عددی خودش اجرا نشد (باگِ
  // سینتکسی/رانتایمِ کدِ تولیدشده، نه ایرادِ اثبات) — قبلاً این حالت بی‌صدا
  // skip می‌شد (fail-open کامل، حتی یک تلاشِ دوم هم نمی‌شد)؛ حالا خطای واقعیِ
  // پایتون را به AI برمی‌گردانیم تا خودِ اسکریپت را تعمیر کند، نه از نو بنویسد
  // (سریع‌تر و کم‌ریسک‌تر از تولیدِ کاملاً تازه) ──
  async proofCheckSnippetRepair(query, solution, brokenCode, errorMsg) {
    this.stats.callsByType.proofVerifyRepair = (this.stats.callsByType.proofVerifyRepair || 0) + 1;
    const { content } = await this._callQueued([
      { role: 'system', content: SMART_PROMPTS.proofVerifyRepair },
      { role: 'user',   content: `PROBLEM:\n${query}\n\nPROPOSED SOLUTION:\n${solution}\n\nBROKEN SCRIPT (failed to execute):\n\`\`\`python\n${brokenCode}\n\`\`\`\n\nEXECUTION ERROR:\n${String(errorMsg).slice(0, 500)}` },
    ], { temperature: 0.05, maxTokens: 1400 });
    return extractCodeBlock(content);
  }

  // ── 3b. Self-Improve — یک بار بازبینی خود قبل از verify (IMO25 pipeline) ──
  async selfImprove(query, solution) {
    const { content } = await this._callQueued([
      { role: 'system', content: SMART_PROMPTS.selfImprove },
      { role: 'user',   content: `PROBLEM:\n${query}\n\nDRAFT SOLUTION:\n${solution}\n\nReview it and write the improved, more rigorous solution:` },
    ], { temperature: 0.1, maxTokens: 4500 });
    return content.trim()
      .replace(/^```(?:latex|math)?\s*/m,'')
      .replace(/\s*```\s*$/m,'')
      .trim();
  }

  // ── 4. Verify ──────────────────────────────────────────────
  async verify(query, solution) {
    this.stats.callsByType.verify++;
    this.stats.verificationsRun++;
    const domain = detectDomain(query);
    const verifyMessages = this.domainSolver
      ? this.domainSolver.buildVerifyMessages(query, solution, domain)
      : [
          { role: 'system', content: SMART_PROMPTS.verify },
          { role: 'user',   content: `PROBLEM:\n${query}\n\nSOLUTION TO VERIFY:\n${solution}` },
        ];

    const { content } = await this._callQueued(verifyMessages, { temperature: 0.05, maxTokens: 1000 });
    try {
      let json = content.trim().replace(/^```json?\s*/im,'').replace(/\s*```\s*$/im,'')
        .replace(/^[^{]*/,'').replace(/[^}]*$/,'');
      return JSON.parse(_fixBadJsonEscapes(json));
    } catch {
      const isCorrect = content.toLowerCase().includes('"correct": true') || content.toLowerCase().includes('correct: true');
      return { correct: isCorrect, confidence: isCorrect ? 0.75 : 0.4, issues: [], corrected_steps: [] };
    }
  }

  // ── 5. Self-correct ────────────────────────────────────────
  async selfCorrect(query, solution, issues, correctedSteps) {
    this.stats.callsByType.correct++;
    const domain = detectDomain(query);
    const corrMessages = this.domainSolver
      ? this.domainSolver.buildCorrectMessages(query, solution, issues, correctedSteps, domain)
      : [
          { role: 'system', content: SMART_PROMPTS.selfCorrect(issues, correctedSteps, domain) },
          { role: 'user',   content: `Original problem:\n${query}\n\nFlawed solution:\n${solution}\n\nWrite the corrected solution:` },
        ];

    const { content } = await this._callQueued(corrMessages, { temperature: 0.1, maxTokens: 4500 });
    return content.trim().replace(/^```(?:latex|math)?\s*/m,'').replace(/\s*```\s*$/m,'').trim();
  }

  // ── 6. Explain ─────────────────────────────────────────────
  async explain(topic) {
    this.stats.callsByType.explain++;
    const domain     = detectDomain(topic);
    const lean4Facts = SmartContextEngine.lean4Facts(domain);
    const { content } = await this._callQueued([
      { role: 'system', content: SMART_PROMPTS.explain(lean4Facts) },
      { role: 'user',   content: `Explain: ${topic}` },
    ], { temperature: 0.2, maxTokens: 2000 });
    return content.trim();
  }

  // ── 7. Hint ────────────────────────────────────────────────
  async hint(query, analysis) {
    const difficulty = analysis?.difficulty || 'intermediate';
    const { content } = await this._callQueued([
      { role: 'system', content: SMART_PROMPTS.hint(difficulty, analysis) },
      { role: 'user',   content: `Problem:\n${query}\n\nGive me a hint.` },
    ], { temperature: 0.3, maxTokens: 200 });
    return content.trim();
  }

  // ── 8. Summarize for KB ────────────────────────────────────
  async summarize(query, solution) {
    const { content } = await this._callQueued([
      { role: 'system', content: SMART_PROMPTS.summarize },
      { role: 'user',   content: `PROBLEM:\n${query}\n\nSOLUTION:\n${solution.substring(0,2000)}` },
    ], { temperature: 0.1, maxTokens: 400 });
    try {
      let json = content.trim().replace(/^```json?\s*/im,'').replace(/\s*```\s*$/im,'')
        .replace(/^[^{]*/,'').replace(/[^}]*$/,'');
      return JSON.parse(_fixBadJsonEscapes(json));
    } catch { return null; }
  }

  // ── Final-Answer Summary — خلاصهٔ ۱-۳ جمله‌ای بعد از اتمام کامل verify/correct ─
  async finalAnswerSummary(query, solution) {
    this.stats.callsByType.finalAnswerSummary = (this.stats.callsByType.finalAnswerSummary || 0) + 1;
    const { content } = await this._callQueued([
      { role: 'system', content: SMART_PROMPTS.finalAnswerSummary },
      { role: 'user',   content: `PROBLEM:\n${query}\n\nFULL VERIFIED SOLUTION:\n${solution}` },
    ], { temperature: 0.1, maxTokens: 300 });
    return content.trim();
  }

  // جستجوی مشابه با Jaccard + Bigram
  findSimilar(query, entries, threshold = 0.15, max = 3) {
    const stopWords = new Set(['را','که','در','با','از','به','این','یک','های','است','می','کن','کنید','حساب','بیاب','محاسبه']);
    const tokenize = s => new Set(
      String(s).toLowerCase()
        .split(/[\s،؟!.,:;()\[\]{}+\-=^]+/)
        .filter(t => t.length >= 1 && !stopWords.has(t))
    );
    const qt = tokenize(query);
    if (qt.size === 0) return [];
    return entries.map(e => {
      const text = [e.clarifiedQuery, e.rawQuery, e.solutionMethod].filter(Boolean).join(' ');
      const et = tokenize(text);
      if (et.size === 0) return null;
      const intersection = [...qt].filter(t => et.has(t)).length;
      const union = new Set([...qt,...et]).size;
      const jaccard = union > 0 ? intersection / union : 0;
      const qtArr = [...qt];
      let bigram = 0;
      for (let i = 0; i < qtArr.length - 1; i++) {
        if (text.includes(qtArr[i]) && text.includes(qtArr[i+1])) bigram += 0.08;
      }
      const score = (jaccard + bigram)
        * (1 + 0.1 * Math.min(e.hitCount || 0, 5))
        * (0.7 + 0.3 * (e.confidence || 0.5));
      return { ...e, _score: score };
    })
    .filter(e => e && e._score >= threshold && (e.latexSolution?.length || 0) > 5)
    .sort((a,b) => b._score - a._score || (b.confidence||0) - (a.confidence||0))
    .slice(0, max);
  }

  getStats() {
    const avg = (a,b) => b>0 ? Math.round(a/b) : 0;
    return {
      ...this.stats,
      avgTokensPerCall: avg(this.stats.totalTokens, this.stats.totalCalls),
      avgTimeMs: avg(this.stats.totalTime, this.stats.totalCalls),
      estimatedCostUSD: +(this.stats.totalTokens * 0.000006).toFixed(4),
    };
  }
}

export default AIProcessor;

export { SmartContextEngine, SMART_PROMPTS };
