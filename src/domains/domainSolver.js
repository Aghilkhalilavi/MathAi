// src/domains/domainSolver.js
// ════════════════════════════════════════════════════════════════
// DomainSolver — لایه بین MathSolverService و AI
// هر دامین solve، verify و learn جداگانه دارد
// ════════════════════════════════════════════════════════════════
import { detectDomain, MATH_DOMAINS } from './mathDomains.js';
import { getDomainPrompt } from './prompts.js';

export class DomainSolver {
  constructor(ai) {
    this.ai = ai;
    this.stats = { calls: {}, successes: {}, avgConf: {} };
    for (const d of Object.keys(MATH_DOMAINS)) {
      this.stats.calls[d] = 0;
      this.stats.successes[d] = 0;
      this.stats.avgConf[d] = 0;
    }
  }

  // ── تشخیص دامین و build کردن prompt کامل ────────────────────
  buildSolveMessages(clarifiedQuery, analysis, similarSolutions = [], contextFromKB = '', webContext = null) {
    const domain = detectDomain(clarifiedQuery);
    const domainInfo = MATH_DOMAINS[domain] || MATH_DOMAINS.general;
    const subtype = analysis?.subtype || analysis?.type || 'general';
    const approach = analysis?.approach || 'Standard approach';

    // Context از knowledge base، similar solutions، و academic search
    let kbContext = '';
    if (similarSolutions.length > 0) {
      kbContext = '\n## SIMILAR SOLVED PROBLEMS (domain: ' + domainInfo.nameFa + '):\n' +
        similarSolutions.slice(0, 2).map((s, i) =>
          `Example ${i+1} [${s.category}/${s.difficulty}]:\nQ: ${s.clarifiedQuery}\nMethod: ${s.solutionMethod}\nSolution preview: ${(s.latexSolution||'').substring(0, 300)}...`
        ).join('\n---\n');
    }
    if (contextFromKB) kbContext += '\n## ADDITIONAL CONTEXT:\n' + contextFromKB;

    // Web search context from internet (Wikipedia, arXiv, MathWorld, etc.)
    if (webContext) kbContext += '\n\n## INTERNET SOURCES (Wikipedia/arXiv/MathWorld):\n' + webContext.substring(0, 1500);

    // Lean4 facts
    const lean4Facts = this._getLean4Facts(domain, analysis?.type);
    const lean4Block = lean4Facts.length > 0
      ? '\n## FORMALLY PROVEN (Lean4/Mathlib — use these freely):\n' + lean4Facts.map(f => `✓ ${f}`).join('\n')
      : '';

    // Pattern hints از analysis
    const patternBlock = this._buildPatternBlock(clarifiedQuery, analysis, domain);

    // Assemble final context
    const fullContext = [kbContext, lean4Block, patternBlock].filter(Boolean).join('\n');

    // Domain-specific system prompt
    const systemPrompt = getDomainPrompt(domain, subtype, approach, fullContext || '');

    this.stats.calls[domain] = (this.stats.calls[domain] || 0) + 1;

    return {
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user',   content: `Solve this problem:\n\n${clarifiedQuery}` },
      ],
      domain,
      domainInfo,
    };
  }

  // ── Verify — هر دامین روش تأیید متفاوت دارد ──────────────────
  buildVerifyMessages(clarifiedQuery, solution, domain) {
    const domainInfo = MATH_DOMAINS[domain] || MATH_DOMAINS.general;
    const mode = domainInfo.verificationMode || 'substitution';

    const verifyPrompt = this._getVerifyPrompt(mode, domain);

    return [
      { role: 'system', content: verifyPrompt },
      { role: 'user',   content: `PROBLEM:\n${clarifiedQuery}\n\nSOLUTION:\n${solution}` },
    ];
  }

  // ── Self-correct با آگاهی از دامین ──────────────────────────
  buildCorrectMessages(clarifiedQuery, solution, issues, correctedSteps, domain) {
    const domainInfo = MATH_DOMAINS[domain] || MATH_DOMAINS.general;
    const systemPrompt = `You are correcting a ${domainInfo.nameFa} solution.
Issues found: ${issues.join(' | ')}
${correctedSteps?.length > 0 ? 'Corrections to apply:\n' + correctedSteps.map((s,i) => `${i+1}. ${s}`).join('\n') : ''}

Rewrite the COMPLETE solution from scratch with these corrections.
Use the same output format as the original domain (${domainInfo.outputStyle}).
End with \\[ \\boxed{corrected_answer} \\]`;

    return [
      { role: 'system', content: systemPrompt },
      { role: 'user',   content: `Original problem:\n${clarifiedQuery}\n\nFlawed solution:\n${solution}\n\nWrite the corrected solution:` },
    ];
  }

  // ── آمار ─────────────────────────────────────────────────────
  recordSuccess(domain, confidence) {
    this.stats.successes[domain] = (this.stats.successes[domain] || 0) + 1;
    const prev = this.stats.avgConf[domain] || 0;
    const n = this.stats.successes[domain];
    this.stats.avgConf[domain] = (prev * (n-1) + confidence) / n;
  }

  getStats() {
    return Object.entries(MATH_DOMAINS).map(([id, d]) => ({
      domain: id, nameFa: d.nameFa, emoji: d.emoji,
      calls: this.stats.calls[id] || 0,
      successes: this.stats.successes[id] || 0,
      avgConfidence: Math.round((this.stats.avgConf[id] || 0) * 100),
    }));
  }

  // ── Private helpers ──────────────────────────────────────────
  _getVerifyPrompt(mode, domain) {
    const base = `You are verifying a mathematical solution in the domain of ${MATH_DOMAINS[domain]?.nameFa || 'mathematics'}.
Verification mode: ${mode}

`;
    const modeInstructions = {
      formal_proof: `Check:
1. Every logical step is justified
2. All hypotheses are used
3. No circular reasoning
4. Edge cases handled (empty set, n=0, etc.)
5. Notation is consistent and correct`,

      substitution: `Check:
1. Substitute the answer back into the original equation/expression
2. Verify both sides are equal
3. Check the domain (division by zero? square root of negative?)
4. Try a numerical check with specific values`,

      numerical_check: `Check:
1. Substitute numerical values back
2. Check units — dimensional analysis
3. Check limiting cases (large/small values)
4. Compare with a simpler approximation if possible`,

      elegant_proof: `Check:
1. The key insight is correctly applied
2. Every olympiad-level step is airtight
3. No unjustified "it is easy to see that..."
4. The proof would pass olympiad grader scrutiny
5. Equality conditions are verified`,

      engineering_solution: `Check:
1. Units are consistent throughout
2. Physical interpretation makes sense
3. Boundary conditions satisfied
4. Limiting behavior is correct`,
    };

    return base + (modeInstructions[mode] || modeInstructions.substitution) + `

Return ONLY valid JSON:
{
  "correct": true/false,
  "confidence": 0.0-1.0,
  "issues": ["precise error description"],
  "corrected_steps": ["how to fix each issue"],
  "corrected_answer": "LaTeX of correct answer if wrong, null if correct",
  "verification_method": "${mode}",
  "verification_detail": "show your verification work"
}`;
  }

  _getLean4Facts(domain, category) {
    const facts = {
      pure: {
        number_theory: [
          'Fermat\'s Little Theorem: aᵖ⁻¹ ≡ 1 (mod p) [Mathlib: ZMod.pow_card_sub_one_eq_one]',
          'Chinese Remainder Theorem: if gcd(m,n)=1 → ℤ/mnℤ ≅ ℤ/mℤ × ℤ/nℤ',
          'Euler\'s theorem: a^φ(n) ≡ 1 (mod n) when gcd(a,n)=1',
        ],
        algebra: [
          'Ring axioms, group homomorphism theorems (Lean4: Group, Ring, Field)',
          'Cauchy\'s theorem: if p|#G then G has element of order p',
          'Sylow theorems for prime power subgroups',
        ],
        default: ['AM-GM: proven by nlinarith', 'Cauchy-Schwarz: (ac+bd)²≤(a²+b²)(c²+d²)'],
      },
      olympiad: {
        number_theory: [
          'LTE (Lifting Exponent): vₚ(aⁿ-bⁿ) = vₚ(a-b) + vₚ(n) for odd prime p|a-b',
          'Vieta jumping: works when the sum/product of roots has a recursion',
          'Zsygmondy: aⁿ-bⁿ has a primitive prime divisor for n≥3 (with exceptions)',
        ],
        inequalities: [
          'AM-GM: (a₁+...+aₙ)/n ≥ (a₁·...·aₙ)^(1/n)',
          'Cauchy-Schwarz: (Σaᵢbᵢ)² ≤ (Σaᵢ²)(Σbᵢ²)',
          'Schur: aᵗ(a-b)(a-c) + cyclic ≥ 0 for t≥0, a,b,c≥0',
        ],
        default: ['Pigeonhole principle', 'Double counting', 'Bijection argument'],
      },
      applied: {
        default: [
          'IVT: f continuous, f(a)<0<f(b) → ∃c∈(a,b): f(c)=0 [Mathlib]',
          'Product rule: (fg)\' = f\'g + fg\' [Mathlib: HasDerivAt.mul]',
          'Chain rule: (f∘g)\' = f\'(g(x))·g\'(x) [Mathlib: Differentiable.comp]',
        ],
      },
    };

    const domainFacts = facts[domain] || {};
    return domainFacts[category] || domainFacts.default || [];
  }

  _buildPatternBlock(query, analysis, domain) {
    const patterns = [];
    const q = query.toLowerCase();

    // مشتق
    if (q.match(/مشتق|derivative/)) {
      if (q.match(/ضرب|product/)) patterns.push('Product rule: (fg)\' = f\'g + fg\'');
      if (q.match(/تقسیم|quotient/)) patterns.push('Quotient rule: (f/g)\' = (f\'g-fg\')/g²');
      if (q.match(/زنجیر|chain|ترکیب/)) patterns.push('Chain rule: d/dx[f(g(x))] = f\'(g(x))·g\'(x)');
    }

    // انتگرال
    if (q.match(/انتگرال|integral/)) {
      if (q.match(/جزء.*جزء|by parts|juzء/)) patterns.push('Integration by parts: ∫u dv = uv - ∫v du (LIATE order)');
      if (q.match(/جایگزین|substitution/)) patterns.push('u-substitution: identify inner function and its derivative');
      if (q.match(/کسر.*جزئی|partial|فراکشن/)) patterns.push('Partial fractions: factor denominator, match numerator');
    }

    // المپیاد — امتیازدهی
    if (domain === 'olympiad') {
      if (q.match(/اعداد صحیح|integer|نامساوی|ineq/)) patterns.push('Look for invariants, monovariants, or extremal principle');
      if (q.match(/هندسه|triangle|circle/)) patterns.push('Label all angles, look for cyclic quads or similar triangles');
    }

    // آنالیز
    if (q.match(/ε.*δ|epsilon.*delta|همگرا|converge|پیوسته|continuous/)) {
      patterns.push('ε-δ: for every ε>0, find δ>0 such that |x-a|<δ ⟹ |f(x)-L|<ε');
    }

    // المپیاد نامساوی
    if (q.match(/am.*gm|cauchy|نامساوی.*مثبت|positive.*inequality/)) {
      patterns.push('AM-GM equality holds iff all terms equal | Cauchy equality iff vectors proportional');
    }

    return patterns.length > 0
      ? '\n## KEY MATHEMATICAL PATTERNS (apply these):\n' + patterns.map(p => `• ${p}`).join('\n')
      : '';
  }
}

export default DomainSolver;
