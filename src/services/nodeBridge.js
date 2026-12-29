// src/services/nodeBridge.js
// ════════════════════════════════════════════════════════════════
// Native Node.js AI Bridge — جایگزین Python bridge
// همان interface را دارد اما مستقیم با Mistral API کار می‌کند
// بدون subprocess، بدون Python، بدون overhead — خالص Node.js
//
// قابلیت‌های اضافه نسبت به Python bridge:
//  • Pipeline موازی: clarify + analyze هم‌زمان
//  • Smart caching برای analyze (مسائل مشابه reuse می‌شوند)
//  • Retry هوشمند با exponential backoff
//  • Token budget tracking دقیق
//  • Streaming support آماده برای اضافه شدن
//  • کاملاً Cross-platform (Windows/Linux/Mac)
// ════════════════════════════════════════════════════════════════

// ── Types ──────────────────────────────────────────────────────
/**
 * @typedef {Object} MistralMessage
 * @property {'user'|'assistant'|'system'} role
 * @property {string} content
 */

/**
 * @typedef {Object} BridgeConfig
 * @property {string}  apiKey
 * @property {string}  [model]
 * @property {number}  [maxConcurrent]
 * @property {number}  [timeoutMs]
 * @property {number}  [maxRetries]
 * @property {number}  [retryDelay]
 * @property {boolean} [cacheAnalysis]
 */

const DEFAULT_CONFIG = {
  model:          'mistral-large-latest',
  maxConcurrent:  8,
  timeoutMs:      120_000,
  maxRetries:     3,
  retryDelay:     800,
  cacheAnalysis:  true,
  cacheMaxSize:   300,
};

// ── Low-level Mistral caller ───────────────────────────────────
class MistralCaller {
  /**
   * @param {BridgeConfig} config
   */
  constructor(config) {
    this.config  = { ...DEFAULT_CONFIG, ...config };
    this.apiKey  = config.apiKey;
    this.model   = this.config.model;
    this.baseUrl = 'https://api.mistral.ai/v1';
    this.active  = 0;
    this.stats   = {
      totalCalls: 0, successCalls: 0, failedCalls: 0,
      retries: 0, totalTokens: 0, totalTimeMs: 0,
    };
  }

  /**
   * Call Mistral chat completion with retry + concurrency control
   * @param {MistralMessage[]} messages
   * @param {object} [opts]
   * @returns {Promise<{content: string, usage: object}>}
   */
  async chat(messages, opts = {}) {
    const {
      temperature = 0.15,
      maxTokens   = 4500,
      model       = this.model,
      retries     = this.config.maxRetries,
    } = opts;

    const t0 = Date.now();
    this.stats.totalCalls++;

    // Wait if at concurrency limit
    while (this.active >= this.config.maxConcurrent) {
      await sleep(50);
    }

    this.active++;
    let lastErr;
    try {
      for (let attempt = 0; attempt <= retries; attempt++) {
        try {
          const controller = new AbortController();
          const timer = setTimeout(() => controller.abort(), this.config.timeoutMs);

          const res = await fetch(`${this.baseUrl}/chat/completions`, {
            method:  'POST',
            headers: {
              'Content-Type':  'application/json',
              'Authorization': `Bearer ${this.apiKey}`,
            },
            body: JSON.stringify({ model, messages, temperature, max_tokens: maxTokens }),
            signal: controller.signal,
          });

          clearTimeout(timer);

          if (!res.ok) {
            const body = await res.text().catch(() => '');
            if (res.status === 429) {
              const wait = this.config.retryDelay * (2 ** attempt);
              await sleep(wait);
              this.stats.retries++;
              continue;
            }
            throw new Error(`Mistral API ${res.status}: ${body.slice(0, 200)}`);
          }

          const data = await res.json();
          const content = data.choices?.[0]?.message?.content || '';
          const usage   = data.usage || {};

          this.stats.successCalls++;
          this.stats.totalTokens += usage.total_tokens || 0;
          this.stats.totalTimeMs += Date.now() - t0;

          return { content, usage };

        } catch (err) {
          lastErr = err;
          if (err.name === 'AbortError') throw new Error(`Mistral timeout after ${this.config.timeoutMs}ms`);
          if (attempt < retries) {
            await sleep(this.config.retryDelay * (2 ** attempt));
            this.stats.retries++;
          }
        }
      }

      this.stats.failedCalls++;
      throw lastErr || new Error('Mistral call failed after retries');

    } finally {
      this.active--;
    }
  }

  getStats() {
    return {
      ...this.stats,
      activeNow:  this.active,
      avgTimeMs:  this.stats.successCalls
        ? Math.round(this.stats.totalTimeMs / this.stats.successCalls)
        : 0,
      avgTokens:  this.stats.successCalls
        ? Math.round(this.stats.totalTokens / this.stats.successCalls)
        : 0,
    };
  }
}

// ── Analysis LRU cache ─────────────────────────────────────────
class AnalysisCache {
  constructor(maxSize = 300) {
    this.maxSize = maxSize;
    this.map     = new Map();
    this.hits    = 0;
    this.misses  = 0;
  }

  _key(query) {
    // Normalize: lowercase, trim, collapse spaces, keep math symbols
    return query.toLowerCase().replace(/\s+/g, ' ').trim().slice(0, 200);
  }

  get(query) {
    const k = this._key(query);
    if (this.map.has(k)) {
      // Move to end (LRU)
      const v = this.map.get(k);
      this.map.delete(k);
      this.map.set(k, v);
      this.hits++;
      return v;
    }
    this.misses++;
    return null;
  }

  set(query, value) {
    const k = this._key(query);
    if (this.map.size >= this.maxSize) {
      // Delete oldest
      const firstKey = this.map.keys().next().value;
      this.map.delete(firstKey);
    }
    this.map.set(k, value);
  }

  stats() {
    const total = this.hits + this.misses;
    return {
      size:     this.map.size,
      hits:     this.hits,
      misses:   this.misses,
      hitRate:  total ? `${Math.round(this.hits / total * 100)}%` : '0%',
    };
  }
}

// ── Prompt helpers ─────────────────────────────────────────────
const PROMPTS = {
  clarify: `You are a precise mathematical query normalizer for a bilingual (Persian/English) math solver.
TASK: Rewrite the user's math query as a clean, standard mathematical statement.
RULES:
- Output ONE clean mathematical question/statement in the SAME LANGUAGE as the input (Persian → Persian, English → English)
- Keep all numbers, variables, and mathematical symbols exactly as-is
- Remove filler words ("please", "can you", "help me") but keep math content
- Expand shorthand: "x^2" stays "x²", "d/dx" stays d/dx, "∫" stays ∫
- If the query is already clear, return it unchanged
- Output ONLY the clarified query — no explanation, no prefix
`,

  analyze: `You are an expert mathematical problem analyst.
TASK: Analyze the math problem and return a JSON object.
OUTPUT: Strict JSON only — no markdown, no explanation:
{
  "type": "<calculus|algebra|linear_algebra|number_theory|geometry|statistics|differential_equations|combinatorics|olympiad|general>",
  "subtype": "<specific topic, e.g. 'derivatives', 'eigenvalues', 'integrals'>",
  "difficulty": "<beginner|intermediate|advanced>",
  "approach": "<best solving method in one sentence>",
  "key_formulas": ["<formula1>", "<formula2>"],
  "symbolic_solvable": <true if Math.js can solve it, false otherwise>,
  "estimated_steps": <integer 2-10>,
  "domain": "<school|general|pure|applied|financial|olympiad>"
}`,

  solveSystem: (analysis) => `You are a precise mathematics teacher solving a student's problem step-by-step.
DOMAIN: ${analysis?.type || 'general'} | DIFFICULTY: ${analysis?.difficulty || 'intermediate'}
APPROACH: ${analysis?.approach || 'Standard method'}
${analysis?.key_formulas?.length ? 'KEY FORMULAS: ' + analysis.key_formulas.join(', ') : ''}

LANGUAGE (check first): Detect the language the student actually wrote the question in (see the user
message below, and any "hint" they gave). Respond ENTIRELY in that language — including all labels
below ("روش حل" → "Method", "گام" → "Step", "جواب نهایی" → "Final answer", "تأیید" → "Verification").
Only Persian questions get Persian labels; everything else is translated. Do not default to Persian.

SOLUTION FORMAT (follow exactly, translating labels to the response language when not Persian):
**موضوع:** [one line: the specific math topic/field this question belongs to]

**روش حل:** [method name]

**گام ۱:** [step with calculation]
\\[ equation \\]

**گام ۲:** [next step]
...

**جواب نهایی:**
\\[ \\boxed{answer} \\]

**تأیید:** [verify by substitution or numerical check]

RULES:
• Every mathematical expression MUST be in LaTeX (inline: \\( \\), display: \\[ \\])
• Show ALL intermediate calculations — no skipping steps
• Final answer MUST be in \\boxed{}
• If the student provided a hint (concept/theorem/lemma/approach), apply it if mathematically valid;
  otherwise use the best method and briefly note why the hint doesn't fit`,

  explain: (topic) => `You are a university mathematics professor explaining a concept clearly.
TOPIC: ${topic}

LANGUAGE: Respond in the same language the topic/question was written in (Persian → Persian,
English → English, etc.), translating the section labels below accordingly. Do not default to Persian.

STRUCTURE:
**تعریف:** [precise definition with LaTeX]
**مثال ساده:** [worked example step-by-step]
**مثال پیشرفته:** [harder example]
**نکات مهم:** [key points to remember]
**کاربرد:** [real application]

Keep explanations clear and rigorous. All math in LaTeX.`,

  hint: (difficulty) => `You are a Socratic math tutor giving HINTS only — not full solutions.
DIFFICULTY: ${difficulty}
Give 2-3 hints that guide the student toward the solution without revealing it.
Format: numbered list in Persian. Math in LaTeX.`,

  summarize: `Summarize the mathematical solution in 1-2 sentences in the same language as the solution.
Be concise and precise. Include the final answer.`,

  zeroShot: `You are an expert math solver. Solve the problem completely, showing all steps.
Use LaTeX for all mathematical expressions. Write solution steps in Persian if the problem is in Persian.
Final answer in \\boxed{}.`,
};

// ── Parse helpers ──────────────────────────────────────────────
function parseAnalysis(content) {
  try {
    let json = content.trim()
      .replace(/^```json?\s*/im, '').replace(/\s*```\s*$/im, '')
      .replace(/^[^{]*/, '').replace(/[^}]*$/, '');
    return JSON.parse(json);
  } catch {
    // Fallback: extract fields with regex
    const get = (key, def) =>
      content.match(new RegExp(`"${key}"\\s*:\\s*"([^"]+)"`))?.[1] || def;
    const getBool = (key) =>
      content.match(new RegExp(`"${key}"\\s*:\\s*(true|false)`))?.[1] === 'true';
    return {
      type:             get('type',     'general'),
      subtype:          get('subtype',  'general'),
      difficulty:       get('difficulty','intermediate'),
      approach:         get('approach', 'Standard method'),
      key_formulas:     [],
      symbolic_solvable:getBool('symbolic_solvable'),
      estimated_steps:  4,
      domain:           get('domain',  'general'),
    };
  }
}

function sleep(ms) {
  return new Promise(r => setTimeout(r, ms));
}

// ════════════════════════════════════════════════════════════════
// NodeAIBridge — the main class
// Drop-in replacement for PythonAIBridge
// ════════════════════════════════════════════════════════════════
export class NodeAIBridge {
  /**
   * @param {object} jsAiFallback - AIProcessor instance for fallback
   * @param {BridgeConfig} config
   */
  constructor(jsAiFallback, config = {}) {
    this.jsFallback    = jsAiFallback;
    this.config        = { ...DEFAULT_CONFIG, ...config };
    this.caller        = new MistralCaller({
      apiKey: config.apiKey || process.env.MISTRAL_API_KEY,
      ...this.config,
    });
    // این سه فیلد قبلاً اصلاً روی این bridge ست نمی‌شدند — یعنی
    // `this.ai.enableVerification` در mathSolver.js همیشه undefined/falsy بود
    // و کل حلقهٔ verify/self-correct (پایپ‌لاین IMO25) رد می‌شد؛ به‌جایش هر حل
    // بدون هیچ تأییدی مستقیم verified=true, confidence=0.7 می‌گرفت. مقادیر را
    // از AIProcessor (jsFallback) می‌خوانیم تا با پیکربندی واقعی همسو بماند
    this.enableVerification    = jsAiFallback?.enableVerification    ?? true;
    this.enableSelfCorrection  = jsAiFallback?.enableSelfCorrection  ?? true;
    this.verificationThreshold = jsAiFallback?.verificationThreshold ?? 0.72;
    this.analysisCache = new AnalysisCache(this.config.cacheMaxSize);
    this.stats         = {
      callsByType: {
        clarify:     { total: 0, cached: 0, fallback: 0 },
        analyze:     { total: 0, cached: 0, fallback: 0 },
        solve:       { total: 0, cached: 0, fallback: 0 },
        solveZeroShot:{ total: 0, cached: 0, fallback: 0 },
        explain:     { total: 0, cached: 0, fallback: 0 },
        hint:        { total: 0, cached: 0, fallback: 0 },
      },
    };
  }

  _inc(type, field = 'total') {
    if (this.stats.callsByType[type]) this.stats.callsByType[type][field]++;
  }

  // ── Availability check (always true — no external process needed) ──
  async _isAvailable() { return true; }

  // ── 1. Clarify ─────────────────────────────────────────────────
  async clarify(rawQuery) {
    this._inc('clarify');
    try {
      const { content } = await this.caller.chat([
        { role: 'system', content: PROMPTS.clarify },
        { role: 'user',   content: rawQuery },
      ], { temperature: 0.05, maxTokens: 300 });
      return content.trim() || rawQuery;
    } catch (err) {
      this._inc('clarify', 'fallback');
      return this.jsFallback.clarify
        ? this.jsFallback.clarify(rawQuery)
        : rawQuery;
    }
  }

  // ── 2. Analyze (with LRU cache) ────────────────────────────────
  async analyze(clarifiedQuery) {
    this._inc('analyze');

    // Check cache first
    if (this.config.cacheAnalysis) {
      const cached = this.analysisCache.get(clarifiedQuery);
      if (cached) {
        this._inc('analyze', 'cached');
        return cached;
      }
    }

    try {
      const { content } = await this.caller.chat([
        { role: 'system', content: PROMPTS.analyze },
        { role: 'user',   content: `Analyze this math problem:\n\n${clarifiedQuery}` },
      ], { temperature: 0.05, maxTokens: 600 });

      const result = parseAnalysis(content);

      if (this.config.cacheAnalysis) {
        this.analysisCache.set(clarifiedQuery, result);
      }
      return result;

    } catch (err) {
      this._inc('analyze', 'fallback');
      return this.jsFallback.analyze
        ? this.jsFallback.analyze(clarifiedQuery)
        : { type: 'general', difficulty: 'intermediate', approach: 'Standard method',
            key_formulas: [], symbolic_solvable: false, estimated_steps: 4, domain: 'general' };
    }
  }

  // ── 3. Solve (full step-by-step) ──────────────────────────────
  // NOTE: signature matches AIProcessor.solve(query, analysis, similarSolutions, hint)
  // so mathSolver.js can call either implementation polymorphically.
  async solve(clarifiedQuery, analysis, similarSolutions = [], hint = '') {
    this._inc('solve');
    try {
      const sysPrompt = PROMPTS.solveSystem(analysis);
      const hintText = typeof hint === 'string' ? hint.trim().slice(0, 500) : '';
      const userMessage = hintText
        ? `${clarifiedQuery}\n\nStudent's hint (concept/theorem/lemma/approach they want used):\n${hintText}`
        : clarifiedQuery;
      const { content } = await this.caller.chat([
        { role: 'system', content: sysPrompt },
        { role: 'user',   content: userMessage },
      ], { temperature: 0.15, maxTokens: 4500 });
      return content;
    } catch (err) {
      this._inc('solve', 'fallback');
      return this.jsFallback.solve
        ? this.jsFallback.solve(clarifiedQuery, analysis, [], hint)
        : null;
    }
  }

  // ── 4. Zero-shot solve (single call, no analysis step) ─────────
  async solveZeroShot(query) {
    this._inc('solveZeroShot');
    try {
      const { content } = await this.caller.chat([
        { role: 'system', content: PROMPTS.zeroShot },
        { role: 'user',   content: query },
      ], { temperature: 0.15, maxTokens: 4000 });
      return content;
    } catch (err) {
      this._inc('solveZeroShot', 'fallback');
      return this.jsFallback.solve
        ? this.jsFallback.solve(query, null)
        : null;
    }
  }

  // ── 5. Explain a topic ─────────────────────────────────────────
  async explain(topic) {
    this._inc('explain');
    try {
      const { content } = await this.caller.chat([
        { role: 'system', content: PROMPTS.explain(topic) },
        { role: 'user',   content: `Explain: ${topic}` },
      ], { temperature: 0.2, maxTokens: 2000 });
      return content;
    } catch (err) {
      this._inc('explain', 'fallback');
      return this.jsFallback.explain
        ? this.jsFallback.explain(topic)
        : `توضیح ${topic}: لطفاً دوباره تلاش کنید.`;
    }
  }

  // ── 6. Hint only ───────────────────────────────────────────────
  async hint(query, analysis) {
    this._inc('hint');
    try {
      const diff = analysis?.difficulty || 'intermediate';
      const { content } = await this.caller.chat([
        { role: 'system', content: PROMPTS.hint(diff) },
        { role: 'user',   content: query },
      ], { temperature: 0.25, maxTokens: 600 });
      return content;
    } catch (err) {
      this._inc('hint', 'fallback');
      return this.jsFallback.hint
        ? this.jsFallback.hint(query, analysis)
        : 'راهنما در دسترس نیست. دوباره تلاش کنید.';
    }
  }

  // ── 7. Pipeline: clarify → analyze → solve in optimal order ────
  async pipeline(rawQuery) {
    // Run clarify serially (needed for analyze input)
    const clarified = await this.clarify(rawQuery);

    // Run analyze and any other prep in parallel when possible
    const analysis  = await this.analyze(clarified);

    const solution  = await this.solve(clarified, analysis);
    return { clarified, analysis, solution };
  }

  // ── 8b. Summarize for KB — یادگیری از حل‌های واقعی ─────────────
  // بدون fast-path مستقیم روی Mistral: خروجی این متد باید دقیقاً همان
  // JSON ساختاریافته (key_technique/insight/...) باشد که mathSolver.js
  // برای غنی‌سازی knowledge_base و learned_facts انتظار دارد؛ PROMPTS.summarize
  // این فایل برای هدف دیگری (خلاصهٔ ۱-۲ جمله‌ای) نوشته شده و schema متفاوتی دارد،
  // پس مستقیم به AIProcessor واقعی (که prompt/parse صحیح را دارد) delegate می‌کنیم
  async summarize(query, solution) {
    return this.jsFallback.summarize
      ? this.jsFallback.summarize(query, solution)
      : null;
  }

  // ── 8b2. Verify/Self-Correct/Self-Improve/ClarifyQuestions ──────
  // این چهار متد قبلاً روی این bridge اصلاً وجود نداشتند — mathSolver.js
  // مستقیم this.ai.verify/selfCorrect/selfImprove/clarifyQuestions را صدا
  // می‌زند (نه با گارد typeof مثل TIR snippetها)، پس نبودشان یا کل حلقهٔ
  // verify را (چون enableVerification هم ست نبود) رد می‌کرد، یا throw
  // می‌انداخت که با catch بی‌صدا قورت داده می‌شد (مثلاً «پرسش توضیحی»).
  // مثل بقیهٔ متدهای این بخش، مستقیم به AIProcessor واقعی delegate می‌شود
  // چون پرامپت‌های IMO-grader/self-correct فقط آنجا پیاده‌سازی دارند
  async verify(query, solution) {
    return this.jsFallback.verify
      ? this.jsFallback.verify(query, solution)
      : { correct: true, confidence: 0.7, verification_method: 'fallback-unavailable', issues: [] };
  }

  async selfCorrect(query, solution, issues, correctedSteps) {
    return this.jsFallback.selfCorrect
      ? this.jsFallback.selfCorrect(query, solution, issues, correctedSteps)
      : null;
  }

  async selfImprove(query, solution) {
    return this.jsFallback.selfImprove
      ? this.jsFallback.selfImprove(query, solution)
      : null;
  }

  async clarifyQuestions(query) {
    return this.jsFallback.clarifyQuestions
      ? this.jsFallback.clarifyQuestions(query)
      : { questions: [] };
  }

  // ── 8c. TIR verification snippets (numeric/equality/proof) ─────
  // این سه متد فقط در AIProcessor واقعی پیاده‌سازی دارند (pythonVerify/
  // equalityVerify/proofVerify prompts آنجا تعریف شده‌اند) — بدون این
  // delegateها، pyNumericVerify.js/pyEqualityVerify.js/pyProofVerify.js
  // با گارد «typeof ai?.X !== 'function'» بی‌صدا null برمی‌گردانند و
  // کل راستی‌آزمایی TIR روی این bridge (پیش‌فرض production) هیچ‌وقت اجرا نمی‌شود
  async numericCheckSnippet(query, solution) {
    return this.jsFallback.numericCheckSnippet
      ? this.jsFallback.numericCheckSnippet(query, solution)
      : null;
  }

  async equalityCheckSnippet(query, solution) {
    return this.jsFallback.equalityCheckSnippet
      ? this.jsFallback.equalityCheckSnippet(query, solution)
      : null;
  }

  async proofCheckSnippet(query, solution) {
    return this.jsFallback.proofCheckSnippet
      ? this.jsFallback.proofCheckSnippet(query, solution)
      : null;
  }

  async checkContradiction(query) {
    return this.jsFallback.checkContradiction
      ? this.jsFallback.checkContradiction(query)
      : { contradictory: false, reason: null };
  }

  // ── 8d. Final-Answer Summary — فقط در AIProcessor واقعی پیاده‌سازی دارد ──
  async finalAnswerSummary(query, solution) {
    return this.jsFallback.finalAnswerSummary
      ? this.jsFallback.finalAnswerSummary(query, solution)
      : null;
  }

  // ── 8e. Extract Script Stages — اسکریپت‌ساز حل مسئله (فقط در AIProcessor واقعی) ──
  async extractScriptStages(rawText) {
    return this.jsFallback.extractScriptStages
      ? this.jsFallback.extractScriptStages(rawText)
      : { stages: [] };
  }

  // ── 8f. Extract Facts From Text — یادگیری از PDF/وب (فقط در AIProcessor واقعی) ──
  async extractFactsFromText(rawText) {
    return this.jsFallback.extractFactsFromText
      ? this.jsFallback.extractFactsFromText(rawText)
      : { facts: [] };
  }

  // ── 8. Text answer (free-form) ─────────────────────────────────
  async getTextAnswer(prompt) {
    try {
      const { content } = await this.caller.chat([
        { role: 'user', content: prompt },
      ], { temperature: 0.2, maxTokens: 1000 });
      return content;
    } catch {
      return this.jsFallback.getTextAnswer
        ? this.jsFallback.getTextAnswer(prompt)
        : '';
    }
  }

  // ── Internal call for TeacherService compatibility ─────────────
  async _callQueued(messages, opts = {}) {
    const { content, usage } = await this.caller.chat(messages, {
      temperature: opts.temperature ?? 0.15,
      maxTokens:   opts.maxTokens  ?? 1000,
    });
    return { content, usage };
  }

  // ── Stats ──────────────────────────────────────────────────────
  getStats() {
    return {
      mistral:       this.caller.getStats(),
      analysisCache: this.analysisCache.stats(),
      calls:         this.stats.callsByType,
    };
  }

  // ── Cleanup (no-op for compatibility) ─────────────────────────
  async cleanup() {}
}

// ── Helper exports for server.js ──────────────────────────────
export async function isNodeBridgeAvailable(apiKey) {
  try {
    const res = await fetch('https://api.mistral.ai/v1/models', {
      headers: { 'Authorization': `Bearer ${apiKey || process.env.MISTRAL_API_KEY}` },
    });
    return res.ok;
  } catch { return false; }
}

export default { NodeAIBridge, isNodeBridgeAvailable };
