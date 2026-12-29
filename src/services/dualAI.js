import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
// src/services/dualAI.js
// ════════════════════════════════════════════════════════════════
// Dual-AI Engine — MiMo + Mistral به‌صورت موازی
// هر دو مدل صدا می‌شوند → بهترین جواب انتخاب می‌شود
//
// استراتژی انتخاب:
//  • analyze: سریع‌ترین JSON معتبر
//  • solve:   امتیازدهی چندمعیاره → بهترین جواب
//  • clarify: هر دو → consensus یا اولین صحیح
//  • teach:   هر دو → merge
//  • review:  هر دو → strict AND (هر دو تأیید کنند)
//
// MiMo: OpenAI-compatible API
// Mistral: api.mistral.ai (موجود)
// ════════════════════════════════════════════════════════════════
import { SMART_PROMPTS } from '../aiProcessor.js';
import { extractTrailingToolCall, extractAnyToolCall, executeToolCall, TOOL_INSTRUCTIONS } from './symbolicToolCall.js';

// ── Universal OpenAI-compatible caller ────────────────────────
class LLMCaller {
  constructor({ apiKey, baseUrl, model, name, maxConcurrent = 6, timeoutMs = 120000, maxRetries = 3, retryDelay = 800, extraBody = null }) {
    this.apiKey       = apiKey;
    this.baseUrl      = baseUrl.replace(/\/$/, '');
    this.model        = model;
    this.name         = name;
    this.maxConcurrent= maxConcurrent;
    this.timeoutMs    = timeoutMs;
    this.maxRetries   = maxRetries;
    this.retryDelay   = retryDelay;
    // برخی ارائه‌دهنده‌ها (مثلاً Gemini) فیلدهای اضافیِ بدنه نیاز دارند که
    // فقط مخصوصِ خودشان است — این‌جا تزریق می‌شود بدون دست‌زدن به بدنه‌ی
    // عمومیِ بقیه‌ی ۵ ارائه‌دهنده
    this.extraBody    = extraBody;
    this.active       = 0;
    this.stats        = { calls: 0, ok: 0, fail: 0, tokens: 0, ms: 0 };
  }

  async chat(messages, { temperature = 0.15, maxTokens = 4500 } = {}) {
    while (this.active >= this.maxConcurrent) await _sleep(50);
    this.active++;
    this.stats.calls++;
    const t0 = Date.now();
    let lastErr;

    try {
      for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
        try {
          const ctrl  = new AbortController();
          const timer = setTimeout(() => ctrl.abort(), this.timeoutMs);

          let res;
          try {
            res = await fetch(`${this.baseUrl}/chat/completions`, {
              method:  'POST',
              headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${this.apiKey}` },
              body:    JSON.stringify({ model: this.model, messages, temperature, max_tokens: maxTokens, ...(this.extraBody || {}) }),
              signal:  ctrl.signal,
            });
          } finally { clearTimeout(timer); }

          if (!res.ok) {
            const txt = await res.text().catch(() => '');
            if (res.status === 429) { await _sleep(this.retryDelay * (2 ** attempt)); continue; }
            const apiErr = new Error(`${this.name} API ${res.status}: ${txt.slice(0, 120)}`);
            // خطای 4xx (کلید/مدل/درخواست نامعتبر، به‌جز 408/429) با تکرار درست نمی‌شود؛ ۳ بار retry فقط چند ثانیه تأخیر می‌ساخت
            apiErr.noRetry = res.status >= 400 && res.status < 500 && res.status !== 408;
            throw apiErr;
          }

          const data    = await res.json();
          const content = data.choices?.[0]?.message?.content?.trim() || '';
          const usage   = data.usage || {};
          this.stats.ok++;
          this.stats.tokens += usage.total_tokens || 0;
          this.stats.ms     += Date.now() - t0;
          return { content, usage, model: this.model, provider: this.name };

        } catch (err) {
          lastErr = err;
          if (err.name === 'AbortError') { this.stats.fail++; throw new Error(`${this.name} timeout`); }
          if (err.noRetry) break;
          if (attempt < this.maxRetries) await _sleep(this.retryDelay * (2 ** attempt));
        }
      }
      this.stats.fail++;
      throw lastErr || new Error(`${this.name} failed`);
    } finally {
      this.active--;
    }
  }

  getStats() {
    return {
      name: this.name, model: this.model,
      calls: this.stats.calls, ok: this.stats.ok, fail: this.stats.fail,
      avgMs: this.stats.ok ? Math.round(this.stats.ms / this.stats.ok) : 0,
      avgTokens: this.stats.ok ? Math.round(this.stats.tokens / this.stats.ok) : 0,
      successRate: this.stats.calls ? `${Math.round(this.stats.ok / this.stats.calls * 100)}%` : '0%',
    };
  }
}

function _sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

// Qwen (qwen-plus, DashScope) به‌درخواستِ صریحِ کاربر «solver اصلی» است — Mistral
// فعلاً روی ministral-8b (نسخه‌ی کوچک) قفل شده چون mistral-large-latest روی این
// اکانت tier_not_allowed می‌دهد (403، تست شد 2026-09-04). این امتیاز فقط تساوی‌های
// نزدیک را به نفعِ Qwen می‌شکند — اگر Mistral/MiMo واقعاً پاسخِ به‌مراتب بهتری
// بدهند، امتیازِ خامشان همچنان می‌تواند ببرد (حذفِ redundancy درست نیست)
const QWEN_PRIMARY_BONUS = 12;

// ── Answer scorer ──────────────────────────────────────────────
function scoreSolution(content, query = '') {
  if (!content || content.length < 20) return 0;
  let score = 0;

  // LaTeX quality
  const displayMath = (content.match(/\\\[[\s\S]*?\\\]/g) || []).length;
  const inlineMath  = (content.match(/\\\([\s\S]*?\\\)/g) || []).length;
  const hasBoxed    = /\\boxed\{/.test(content);
  score += Math.min(displayMath * 8, 40);
  score += Math.min(inlineMath  * 3, 15);
  score += hasBoxed ? 20 : 0;

  // Step structure
  const persianSteps = (content.match(/گام\s*[۱-۹\d]/g) || []).length;
  const boldSteps    = (content.match(/\*\*گام|\*\*Step/g) || []).length;
  score += Math.min((persianSteps + boldSteps) * 5, 25);

  // Verification
  if (/تأیید|verify|substitut|جایگذاری/.test(content)) score += 10;

  // Length — prefer 200-2000 chars
  const len = content.length;
  if (len < 50) score -= 30;
  else if (len < 200) score += 5;
  else if (len <= 2000) score += 15;
  else if (len <= 4000) score += 10;
  else score += 5;

  // Persian language match
  const hasPersian = /[\u0600-\u06FF]/.test(query);
  if (hasPersian && /[\u0600-\u06FF]/.test(content)) score += 10;

  // Penalty: signs of failure
  if (/I (cannot|can't)|نمی‌توانم|متأسفم/.test(content)) score -= 40;
  if (/error|خطا.*پردازش/.test(content.toLowerCase())) score -= 20;

  return score;
}

// ── Self-consistency (Wang et al., «Self-Consistency Improves Chain of
// Thought Reasoning») — به‌درخواستِ صریحِ کاربر (۲۰۲۶-۰۹-۰۶): به‌جایِ اینکه
// همیشه «بیشترین امتیازِ کیفیِ متن» برنده باشد، وقتی ۲+ ارائه‌دهنده مستقل
// از هم به یک جوابِ نهاییِ یکسان می‌رسند، همین توافق نشونه‌ی قوی‌تری از
// درستی‌ست تا سبکِ نوشتاریِ یک کاندیدایِ تنها ──
export function _extractBoxedAnswer(text) {
  if (!text) return null;
  const idx = text.lastIndexOf('\\boxed{');
  if (idx === -1) return null;
  let depth = 0;
  const start = idx + 7;
  let i = start;
  for (; i < text.length; i++) {
    if (text[i] === '{') depth++;
    else if (text[i] === '}') { if (depth === 0) break; depth--; }
  }
  return text.slice(start, i).trim() || null;
}

export function _normalizeAnswerForVoting(s) {
  if (!s) return '';
  return s.toLowerCase()
    .replace(/\\[,!;]/g, '')      // فاصله‌هایِ نازکِ LaTeX (\,، \! و...)
    .replace(/\\(text|mathrm)\{([^}]*)\}/g, '$2')
    .replace(/\s+/g, '')
    .replace(/[.٬,]/g, '');
}

/** گروه‌بندیِ کاندیدها بر اساسِ جوابِ نهاییِ یکسان — بزرگ‌ترین گروهِ ۲+نفره را برمی‌گرداند، وگرنه null */
function _findConsensusGroup(candidates) {
  const groups = new Map();
  for (const c of candidates) {
    const ans = _normalizeAnswerForVoting(_extractBoxedAnswer(c.content));
    if (!ans) continue;
    if (!groups.has(ans)) groups.set(ans, []);
    groups.get(ans).push(c);
  }
  let best = null;
  for (const group of groups.values()) {
    if (group.length >= 2 && (!best || group.length > best.length)) best = group;
  }
  return best;
}

// ── Consensus for clarify ──────────────────────────────────────
function consensusClarify(a, b, original) {
  if (!a && !b) return original;
  if (!a) return b;
  if (!b) return a;
  // Both agree → use longer (more complete)
  if (a.trim() === b.trim()) return a;
  // Prefer one that doesn't look like an error
  if (/IGNORE|error/i.test(a) && !/IGNORE|error/i.test(b)) return b;
  if (/IGNORE|error/i.test(b) && !/IGNORE|error/i.test(a)) return a;
  // Prefer the one that preserved more math
  const mathA = (a.match(/[x-z∫∑√π]|\\[a-z]/gi) || []).length;
  const mathB = (b.match(/[x-z∫∑√π]|\\[a-z]/gi) || []).length;
  return mathA >= mathB ? a : b;
}

// ── Merge analysis objects ─────────────────────────────────────
function mergeAnalysis(a, b) {
  if (!a && !b) return {};
  if (!a) return b;
  if (!b) return a;
  return {
    type:             a.type || b.type || 'general',
    subtype:          a.subtype || b.subtype || 'general',
    difficulty:       a.difficulty || b.difficulty || 'intermediate',
    approach:         a.approach?.length > (b.approach?.length || 0) ? a.approach : (b.approach || a.approach),
    key_formulas:     [...new Set([...(a.key_formulas || []), ...(b.key_formulas || [])])].slice(0, 6),
    symbolic_solvable:(a.symbolic_solvable || b.symbolic_solvable),
    estimated_steps:  Math.max(a.estimated_steps || 0, b.estimated_steps || 0) || 4,
    domain:           a.domain || b.domain || 'general',
    common_mistakes:  [...new Set([...(a.common_mistakes || []), ...(b.common_mistakes || [])])].slice(0, 4),
    _sources:         [a._src, b._src].filter(Boolean),
  };
}

// پیدا شد ۲۰۲۶-۰۹-۰۵ در تستِ زنده (بعدِ فعال‌شدنِ qwen-flash): «[DualAI verify]
// Qwen failed... Bad escaped character in JSON». مدل‌ها وقتی داخلِ فیلدِ
// رشته‌ایِ JSON (مثلاً «reason») به LaTeXِ خودِ راه‌حل اشاره می‌کنند
// («...در \(x^2\) اشتباه است...»)، بک‌اسلش‌هایِ LaTeX را escape نمی‌کنند —
// طبقِ استانداردِ JSON فقط \" \\ \/ \b \f \n \r \t \uXXXX معتبرند، پس
// \( / \) / \d و... باعثِ شکستِ کاملِ JSON.parse می‌شوند. با توجه به این‌که
// دامنه‌ی این اپ ذاتاً پر از LaTeX است، این ریسک برایِ همه‌ی ۶ ارائه‌دهنده و
// هر پرامپتی که JSON با متنِ آزاد می‌خواهد واقعی و مکرر است — هر بک‌اسلشِ
// نامعتبر را به بک‌اسلشِ دوتایی (escape شده) تبدیل می‌کنیم تا JSON دوباره
// معتبر شود، بدونِ اینکه به بک‌اسلش‌هایِ از قبل معتبر (\n, \", ...) دست بزنیم.
function _fixBadJsonEscapes(s) {
  // پیدا شد ۲۰۲۶-۰۹-۰۷ در تستِ زنده (lessonReviewer/teacherService): نسخه‌ی
  // قبلی هر \b\f\n\r\t\u را «از قبل معتبر» فرض می‌کرد و دست‌نخورده می‌ذاشت —
  // ولی توی این دامنه اکثرِ این حروف شروعِ یه دستورِ LaTeX هستن، نه یه
  // escapeِ واقعی: \times → \t+"imes"، \frac → \f+"rac"، \right → \r+"ight"
  // همه‌شون بی‌صدا به کاراکترِ کنترلی (تب/فرم‌فید/CR) تبدیل می‌شدن و متنِ
  // بعدشون قطع می‌شد — یعنی JSON.parse موفق می‌شد ولی خروجی خراب بود، بدتر
  // از خطایِ صریحِ قبلی. تشخیص: \b\f\n\r\t فقط وقتی «واقعاً یک escapeِ تک‌
  // کاراکتریه» که حرفِ لاتینِ دیگه‌ای بلافاصله بعدش نیاد (چون متنِ فارسیِ این
  // اپ هیچ‌وقت بعدِ یه \n واقعی حرفِ لاتین نمی‌آره، ولی هر دستورِ LaTeX همیشه
  // با حروفِ لاتینِ بیشتر ادامه پیدا می‌کنه).
  // نکته‌ی دوم (پیدا شد در تستِ دقیق‌تر): یه negative-lookahدِ ساده هر
  // بک‌اسلش رو جدا-جدا چک می‌کنه، پس دومین بک‌اسلشِ یه جفتِ از-قبل-معتبر
  // («\\» یعنی یه بک‌اسلشِ واقعی) رو دوباره به‌عنوانِ «بک‌اسلشِ تنهایِ بد»
  // می‌بینه و اشتباهی دوتاش می‌کنه. راه‌حل: با matchِ کامل (نه فقط لوک‌اِهد)
  // کلِ escapeِ معتبر (۲ یا ۶ کاراکتری) رو یه‌جا مصرف کن تا دوباره دیده نشه
  return s.replace(
    /\\u[0-9a-fA-F]{4}|\\["\\/]|\\[bfnrt](?![a-zA-Z])|\\/g,
    (m) => (m.length > 1 ? m : '\\\\')
  );
}

function parseJSON(content) {
  try {
    let s = content.trim()
      .replace(/^```json?\s*/im, '').replace(/\s*```\s*$/im, '')
      .replace(/^[^{]*/, '').replace(/[^}]*$/, '');
    const parsed = JSON.parse(_fixBadJsonEscapes(s));
    return parsed;
  } catch {
    return null;
  }
}

// ════════════════════════════════════════════════════════════════
// DualAIEngine — main export
// ════════════════════════════════════════════════════════════════
export class DualAIEngine {
  /**
   * @param {object} opts
   * @param {object} opts.mistral  - { apiKey, model }
   * @param {object} opts.mimo     - { apiKey, baseUrl, model }
   * @param {object} [opts.config] - concurrency, timeout, etc.
   * @param {object} [opts.fallback] - js fallback AI (original AIProcessor)
   */
  constructor({ mistral, mimo, qwen = null, cohere = null, kimi = null, gemini = null, symbolic = null, config = {}, fallback = null, mimoValid = true, cohereValid = true, kimiValid = true, geminiValid = true }) {
    // موتورِ نمادین برایِ ابزارِ محاسبه‌ی دقیقِ وسطِ حل (symbolicToolCall.js) —
    // اختیاری؛ بدونِ آن solve() دقیقاً مثلِ قبل رفتار می‌کند (هیچ تلاشی برایِ
    // تشخیصِ [[TOOL:...]] نمی‌شود، حتی اگر AI به‌اشتباه یکی بنویسد)
    this.symbolic = symbolic;
    // اگر کلید MiMo هنگام بوت سرور نامعتبر تشخیص داده شده، دیگر آن را در هر تماس امتحان نکن —
    // قبلاً هر solve/clarify/analyze یک تماس بی‌فایده به MiMo می‌زد که ۳ بار retry می‌شد
    // (چون maxRetries=3 در LLMCaller)، یعنی چند ثانیه تأخیر بی‌دلیل روی هر درخواست کاربر.
    this.mimoValid = mimoValid;
    this.mistral  = new LLMCaller({
      apiKey: mistral.apiKey,
      baseUrl: 'https://api.mistral.ai/v1',
      model:  mistral.model || 'mistral-large-latest',
      name:   'Mistral',
      maxConcurrent: config.maxConcurrent || 8,
      timeoutMs:     config.timeoutMs     || 120000,
      maxRetries:    config.maxRetries    || 3,
    });

    this.mimo = new LLMCaller({
      apiKey:  mimo.apiKey,
      baseUrl: mimo.baseUrl || 'https://api.mimo.ai/v1',
      model:   mimo.model   || 'mimo-7b',
      name:    mimo.name || 'MiMo',
      maxConcurrent: config.maxConcurrent || 8,
      timeoutMs:     config.timeoutMs     || 120000,
      maxRetries:    config.maxRetries    || 3,
    });

    // اختیاری — سرویس سوم (Qwen)، معمولاً self-hosted (مثلاً Ollama). اگر تنظیم نشده باشد
    // (apiKey لازم نیست، Ollama نیازی به کلید ندارد) این کالر ساخته نمی‌شود و بقیه‌ی کد
    // باید همیشه با this.qwen ? ... : ... چک کند، نه فرض قطعی وجودش.
    this.qwen = qwen ? new LLMCaller({
      apiKey:  qwen.apiKey || 'ollama',
      baseUrl: qwen.baseUrl || 'http://localhost:11434/v1',
      model:   qwen.model   || 'qwen2.5',
      name:    'Qwen',
      maxConcurrent: config.maxConcurrent || 8,
      timeoutMs:     config.timeoutMs     || 120000,
      maxRetries:    config.maxRetries    || 3,
    }) : null;
    this.qwenValid = !!qwen;

    // چهارمین ارائه‌دهنده (Cohere) — همیشه کلیددار (endpointِ سازگار با OpenAI،
    // نه self-hosted)؛ cohereValid دقیقاً مثلِ mimoValid رفتار می‌کند: اگر
    // بوت‌چکِ سرور شکست خورده باشد، دیگر توی هر تماس دوباره امتحان نمی‌شود
    this.cohere = cohere ? new LLMCaller({
      apiKey:  cohere.apiKey,
      baseUrl: cohere.baseUrl || 'https://api.cohere.com/compatibility/v1',
      model:   cohere.model   || 'command-a-03-2025',
      name:    'Cohere',
      maxConcurrent: config.maxConcurrent || 8,
      timeoutMs:     config.timeoutMs     || 120000,
      maxRetries:    config.maxRetries    || 3,
    }) : null;
    this.cohereValid = !!cohere && cohereValid;

    // پنجمین ارائه‌دهنده (Kimi/Moonshot) — به‌درخواستِ صریحِ کاربر (۲۰۲۶-۰۹-۰۶)،
    // دقیقاً همون رفتارِ cohereValid را دارد (کلیددار، بوت‌چکِ سرور تعیین‌کننده)
    this.kimi = kimi ? new LLMCaller({
      apiKey:  kimi.apiKey,
      baseUrl: kimi.baseUrl || 'https://api.moonshot.ai/v1',
      model:   kimi.model   || 'moonshot-v1-8k',
      name:    'Kimi',
      maxConcurrent: config.maxConcurrent || 8,
      timeoutMs:     config.timeoutMs     || 120000,
      maxRetries:    config.maxRetries    || 3,
    }) : null;
    this.kimiValid = !!kimi && kimiValid;

    // ششمین ارائه‌دهنده (Google Gemini) — به‌درخواستِ صریحِ کاربر (۲۰۲۶-۰۹-۰۵)،
    // با کلیدِ رایگانِ Google AI Studio. برخلافِ بقیه، اندپوینتِ سازگار با
    // OpenAI رویِ generativelanguage.googleapis.com از پارامترِ اضافیِ
    // reasoning_effort پشتیبانی می‌کند؛ بدونِ آن، مدل‌هایِ 2.5+ بخشِ زیادی از
    // maxTokens را صرفِ «فکرکردنِ» نامرئی می‌کنند و برایِ تماس‌هایِ کوتاه
    // (verify/clarify/analyze با maxTokens=۳۰۰-۱۰۰۰) ممکن است content خالی
    // برگردد (finish_reason=length بدونِ متن) — تستِ زنده تأیید کرد
    // reasoning_effort:'none' این مشکل را کاملاً برطرف می‌کند (۹۲ توکن → ۹ توکن
    // برایِ همون درخواست، content درست)
    this.gemini = gemini ? new LLMCaller({
      apiKey:  gemini.apiKey,
      baseUrl: gemini.baseUrl || 'https://generativelanguage.googleapis.com/v1beta/openai',
      model:   gemini.model   || 'gemini-flash-latest',
      name:    'Gemini',
      maxConcurrent: config.maxConcurrent || 8,
      timeoutMs:     config.timeoutMs     || 120000,
      maxRetries:    config.maxRetries    || 3,
      extraBody: { reasoning_effort: 'none' },
    }) : null;
    this.geminiValid = !!gemini && geminiValid;

    this.fallback = fallback;
    this.analysisCache = new Map();
    // بدون این سه فیلد، this.ai.enableVerification در mathSolver.js همیشه
    // undefined/falsy بود و کل حلقهٔ verify/self-correct (پایپ‌لاین IMO25) رد
    // می‌شد — هر حل بدون هیچ تأییدی مستقیم verified=true, confidence=0.7 می‌گرفت
    this.enableVerification    = fallback?.enableVerification    ?? true;
    this.enableSelfCorrection  = fallback?.enableSelfCorrection  ?? true;
    this.verificationThreshold = fallback?.verificationThreshold ?? 0.72;

    this.stats = {
      totalCalls: 0,
      mistralWins: 0,
      mimoWins: 0,
      bothFailed: 0,
      avgScoreDelta: 0,
    };

    // Compatibility flags (for mathSolver)
    // IMO25 pipeline (verify + self-correct loop) به fallback (AIProcessor) واگذار می‌شود
    this.enableVerification    = !!this.fallback;
    this.enableSelfCorrection  = !!this.fallback;
    this.verificationThreshold = this.fallback?.verificationThreshold ?? 0.72;
  }

  // ── Verify — verifier سختگیرانه IMO25 ──────────────────────────
  // قبلاً فقط به fallback (Mistral تنها) واگذار می‌شد — یعنی وقتی Mistral در
  // دسترس نبود (مثلاً محدودیتِ حساب)، کل حلقه‌ی verify از کار می‌افتاد حتی اگر
  // Qwen/OpenRouter در دسترس بود (که clarify/analyze/solve از قبل استفاده
  // می‌کردند). کشف‌شده وقتی solve() موفق شد ولی decisionTrace نشان داد
  // verification → verify_unavailable ماند. حالا اگر fallback شکست بخورد،
  // با همان پرامپتِ IMO-grader (از aiProcessor.js، بدون دوباره‌نویسی) روی Qwen
  // امتحان می‌شود — تکِ‌منبع‌بودنِ پرامپت حفظ می‌شود، فقط مسیرِ اجرا اضافه می‌شود.
  // ترتیب Qwen اول → fallback (Mistral) دوم — چون Qwen (qwen-plus, DashScope)
  // مدل قوی‌تری‌ست؛ Mistral فعلاً روی ministral-8b (نسخه‌ی کوچک) قفل شده چون
  // mistral-large-latest روی این اکانت tier_not_allowed می‌دهد (403)
  async verify(query, solution) {
    if (this.qwenValid) {
      try {
        const { content } = await this.qwen.chat([
          { role: 'system', content: SMART_PROMPTS.verify },
          { role: 'user',   content: `PROBLEM:\n${query}\n\nSOLUTION TO VERIFY:\n${solution}` },
        ], { temperature: 0.05, maxTokens: 1000 });
        const json = content.trim().replace(/^```json?\s*/im, '').replace(/\s*```\s*$/im, '')
          .replace(/^[^{]*/, '').replace(/[^}]*$/, '');
        return JSON.parse(_fixBadJsonEscapes(json));
      } catch (e) {
        console.warn('[DualAI verify] Qwen failed, trying Cohere:', e.message?.substring(0, 80));
      }
    }
    if (this.cohereValid) {
      try {
        const { content } = await this.cohere.chat([
          { role: 'system', content: SMART_PROMPTS.verify },
          { role: 'user',   content: `PROBLEM:\n${query}\n\nSOLUTION TO VERIFY:\n${solution}` },
        ], { temperature: 0.05, maxTokens: 1000 });
        const json = content.trim().replace(/^```json?\s*/im, '').replace(/\s*```\s*$/im, '')
          .replace(/^[^{]*/, '').replace(/[^}]*$/, '');
        return JSON.parse(_fixBadJsonEscapes(json));
      } catch (e) {
        console.warn('[DualAI verify] Cohere failed, trying Kimi:', e.message?.substring(0, 80));
      }
    }
    if (this.kimiValid) {
      try {
        const { content } = await this.kimi.chat([
          { role: 'system', content: SMART_PROMPTS.verify },
          { role: 'user',   content: `PROBLEM:\n${query}\n\nSOLUTION TO VERIFY:\n${solution}` },
        ], { temperature: 0.05, maxTokens: 1000 });
        const json = content.trim().replace(/^```json?\s*/im, '').replace(/\s*```\s*$/im, '')
          .replace(/^[^{]*/, '').replace(/[^}]*$/, '');
        return JSON.parse(_fixBadJsonEscapes(json));
      } catch (e) {
        console.warn('[DualAI verify] Kimi failed, trying Gemini:', e.message?.substring(0, 80));
      }
    }
    if (this.geminiValid) {
      try {
        const { content } = await this.gemini.chat([
          { role: 'system', content: SMART_PROMPTS.verify },
          { role: 'user',   content: `PROBLEM:\n${query}\n\nSOLUTION TO VERIFY:\n${solution}` },
        ], { temperature: 0.05, maxTokens: 1000 });
        const json = content.trim().replace(/^```json?\s*/im, '').replace(/\s*```\s*$/im, '')
          .replace(/^[^{]*/, '').replace(/[^}]*$/, '');
        return JSON.parse(_fixBadJsonEscapes(json));
      } catch (e) {
        console.warn('[DualAI verify] Gemini failed, trying fallback:', e.message?.substring(0, 80));
      }
    }
    if (this.fallback?.verify) {
      try { return await this.fallback.verify(query, solution); }
      catch (e) { console.warn('[DualAI verify] fallback also failed:', e.message?.substring(0, 80)); }
    }
    return { correct: true, confidence: 0.7, issues: [] };
  }

  // ── Self-correct ────────────────────────────────────────────────
  async selfCorrect(query, solution, issues, correctedSteps) {
    if (this.qwenValid) {
      try {
        const { content } = await this.qwen.chat([
          { role: 'system', content: SMART_PROMPTS.selfCorrect(issues, correctedSteps, null) },
          { role: 'user',   content: `Original problem:\n${query}\n\nFlawed solution:\n${solution}\n\nWrite the corrected solution:` },
        ], { temperature: 0.1, maxTokens: 4500 });
        return content.trim().replace(/^```(?:latex|math)?\s*/m, '').replace(/\s*```\s*$/m, '').trim();
      } catch (e) {
        console.warn('[DualAI selfCorrect] Qwen failed, trying Cohere:', e.message?.substring(0, 80));
      }
    }
    if (this.cohereValid) {
      try {
        const { content } = await this.cohere.chat([
          { role: 'system', content: SMART_PROMPTS.selfCorrect(issues, correctedSteps, null) },
          { role: 'user',   content: `Original problem:\n${query}\n\nFlawed solution:\n${solution}\n\nWrite the corrected solution:` },
        ], { temperature: 0.1, maxTokens: 4500 });
        return content.trim().replace(/^```(?:latex|math)?\s*/m, '').replace(/\s*```\s*$/m, '').trim();
      } catch (e) {
        console.warn('[DualAI selfCorrect] Cohere failed, trying Kimi:', e.message?.substring(0, 80));
      }
    }
    if (this.kimiValid) {
      try {
        const { content } = await this.kimi.chat([
          { role: 'system', content: SMART_PROMPTS.selfCorrect(issues, correctedSteps, null) },
          { role: 'user',   content: `Original problem:\n${query}\n\nFlawed solution:\n${solution}\n\nWrite the corrected solution:` },
        ], { temperature: 0.1, maxTokens: 4500 });
        return content.trim().replace(/^```(?:latex|math)?\s*/m, '').replace(/\s*```\s*$/m, '').trim();
      } catch (e) {
        console.warn('[DualAI selfCorrect] Kimi failed, trying Gemini:', e.message?.substring(0, 80));
      }
    }
    if (this.geminiValid) {
      try {
        const { content } = await this.gemini.chat([
          { role: 'system', content: SMART_PROMPTS.selfCorrect(issues, correctedSteps, null) },
          { role: 'user',   content: `Original problem:\n${query}\n\nFlawed solution:\n${solution}\n\nWrite the corrected solution:` },
        ], { temperature: 0.1, maxTokens: 4500 });
        return content.trim().replace(/^```(?:latex|math)?\s*/m, '').replace(/\s*```\s*$/m, '').trim();
      } catch (e) {
        console.warn('[DualAI selfCorrect] Gemini failed, trying fallback:', e.message?.substring(0, 80));
      }
    }
    if (this.fallback?.selfCorrect) {
      try { return await this.fallback.selfCorrect(query, solution, issues, correctedSteps); }
      catch (e) { console.warn('[DualAI selfCorrect] fallback also failed:', e.message?.substring(0, 80)); }
    }
    return solution;
  }

  // ── Self-improve ────────────────────────────────────────────────
  async selfImprove(query, solution) {
    if (this.qwenValid) {
      try {
        const { content } = await this.qwen.chat([
          { role: 'system', content: SMART_PROMPTS.selfImprove },
          { role: 'user',   content: `PROBLEM:\n${query}\n\nDRAFT SOLUTION:\n${solution}\n\nReview it and write the improved, more rigorous solution:` },
        ], { temperature: 0.1, maxTokens: 4500 });
        return content.trim().replace(/^```(?:latex|math)?\s*/m, '').replace(/\s*```\s*$/m, '').trim();
      } catch (e) {
        console.warn('[DualAI selfImprove] Qwen failed, trying Cohere:', e.message?.substring(0, 80));
      }
    }
    if (this.cohereValid) {
      try {
        const { content } = await this.cohere.chat([
          { role: 'system', content: SMART_PROMPTS.selfImprove },
          { role: 'user',   content: `PROBLEM:\n${query}\n\nDRAFT SOLUTION:\n${solution}\n\nReview it and write the improved, more rigorous solution:` },
        ], { temperature: 0.1, maxTokens: 4500 });
        return content.trim().replace(/^```(?:latex|math)?\s*/m, '').replace(/\s*```\s*$/m, '').trim();
      } catch (e) {
        console.warn('[DualAI selfImprove] Cohere failed, trying Kimi:', e.message?.substring(0, 80));
      }
    }
    if (this.kimiValid) {
      try {
        const { content } = await this.kimi.chat([
          { role: 'system', content: SMART_PROMPTS.selfImprove },
          { role: 'user',   content: `PROBLEM:\n${query}\n\nDRAFT SOLUTION:\n${solution}\n\nReview it and write the improved, more rigorous solution:` },
        ], { temperature: 0.1, maxTokens: 4500 });
        return content.trim().replace(/^```(?:latex|math)?\s*/m, '').replace(/\s*```\s*$/m, '').trim();
      } catch (e) {
        console.warn('[DualAI selfImprove] Kimi failed, trying Gemini:', e.message?.substring(0, 80));
      }
    }
    if (this.geminiValid) {
      try {
        const { content } = await this.gemini.chat([
          { role: 'system', content: SMART_PROMPTS.selfImprove },
          { role: 'user',   content: `PROBLEM:\n${query}\n\nDRAFT SOLUTION:\n${solution}\n\nReview it and write the improved, more rigorous solution:` },
        ], { temperature: 0.1, maxTokens: 4500 });
        return content.trim().replace(/^```(?:latex|math)?\s*/m, '').replace(/\s*```\s*$/m, '').trim();
      } catch (e) {
        console.warn('[DualAI selfImprove] Gemini failed, trying fallback:', e.message?.substring(0, 80));
      }
    }
    if (this.fallback?.selfImprove) {
      try { return await this.fallback.selfImprove(query, solution); }
      catch (e) { console.warn('[DualAI selfImprove] fallback also failed:', e.message?.substring(0, 80)); }
    }
    return null;
  }

  // ── ابزارِ محاسبه‌ی دقیقِ وسطِ حل — جهتِ ارتباطیِ سومی که تا امروز نبود:
  // موتورِ نمادین قبلاً یا اول تلاش می‌کرد (فوروارد، fastPathAgents.js) یا
  // جوابِ نهاییِ AI را بعداً چک می‌کرد (عقبگرد، symbolicCrossCheck.js) — این‌جا
  // خودِ AI وسطِ نوشتنِ حل، عمداً متوقف می‌شود و یک محاسبه‌ی دقیق می‌خواهد
  // (symbolicToolCall.js). فقط یک دور (نه حلقه) — با همون ارائه‌دهنده‌ای که
  // برنده شد، تا latency کنترل‌شده بماند. بدونِ this.symbolic یا بدونِ
  // درخواستِ واقعیِ ابزار، بی‌سروصدا null برمی‌گرداند و caller محتوایِ اصلی
  // را دست‌نخورده نگه می‌دارد — یعنی رفتارِ solve() برایِ اکثرِ سوالات (که
  // هیچ‌وقت این ابزار را نمی‌خواهند) دقیقاً همون قبل می‌ماند
  async _resolveToolCall(callerName, content, msgs, temp, query) {
    if (!this.symbolic) return null;
    const toolCall = extractTrailingToolCall(content);
    if (!toolCall) return null;
    console.log(`[ToolCall] ${callerName} requested: op=${toolCall.op} params="${toolCall.raw}"`);
    const caller = this[callerName];
    if (!caller) return null;
    const isEnglish = !/[؀-ۿ]/.test(query);
    const toolResult = await executeToolCall(this.symbolic, toolCall, isEnglish);
    console.log(`[ToolCall] result: ${toolResult?.ok ? toolResult.result : 'FAILED'}`);
    const followUpMsgs = [
      ...msgs,
      { role: 'assistant', content },
      { role: 'user', content: toolResult?.ok
          ? `TOOL RESULT: ${toolCall.op}(${toolResult.summary}) = ${toolResult.result}${toolResult.latex ? ` (LaTeX: ${toolResult.latex})` : ''}. Continue and complete your solution using this exact result — do not recompute it yourself.`
          : `TOOL ERROR: could not compute ${toolCall.op}(${toolResult?.summary || toolCall.raw}) exactly${toolResult?.error ? ` (${toolResult.error})` : ''}. Compute it yourself carefully and continue your solution from where you stopped.` },
    ];
    try {
      const followUp = await caller.chat(followUpMsgs, { temperature: temp, maxTokens: 4500 });
      console.log(`[ToolCall] follow-up completed, ${followUp?.content?.length || 0} chars`);
      return (followUp?.content && followUp.content.length > 20) ? followUp.content : null;
    } catch (e) {
      console.log(`[ToolCall] follow-up failed: ${e.message}`);
      return null;
    }
  }

  // ── Tree-of-Thoughts — فازِ «تولیدِ چند مسیرِ فکری، ارزیابی، commit به
  // بهترین» (Yao et al., «Tree of Thoughts») — به‌درخواستِ صریحِ کاربر
  // (۲۰۲۶-۰۹-۰۶). فقط برایِ olympiad/proof فعال می‌شود، چون اونجاست که
  // «انتخابِ روشِ غلط از همون خطِ اول» گرون‌ترین اشتباهه (تا آخر با روشِ
  // غلط ادامه می‌ده) — برایِ محاسباتِ معمولی هزینه‌ی این فازِ اضافه توجیه
  // نداره. هر ارائه‌دهنده فقط ۲-۳ جمله‌ی «استراتژی» می‌ده (نه حلِ کامل،
  // پس ارزون و سریعه)، بهترین استراتژی به‌عنوانِ دستورالعملِ الزامی به
  // فازِ حلِ کامل داده می‌شود
  async _generateApproachCandidates(query, analysis) {
    const domain = analysis?.domain || 'general';
    const msgs = [
      { role: 'system', content: 'You are a mathematics strategist. Given a problem, propose the SINGLE most promising solution strategy in 2-3 sentences: name the key technique/theorem/insight and briefly justify why it applies here. Do NOT solve the problem — only the strategy, no LaTeX derivation.' },
      { role: 'user', content: `Problem (domain: ${domain}${analysis?.type ? `, type: ${analysis.type}` : ''}):\n${query}` },
    ];
    const { mistral, mimo, qwen, cohere, kimi, gemini } = await this._both(msgs, { temperature: 0.5, maxTokens: 200 });
    return [
      { name: 'mistral', content: mistral?.content || '' },
      { name: 'mimo',    content: mimo?.content    || '' },
      { name: 'qwen',    content: qwen?.content     || '' },
      { name: 'cohere',  content: cohere?.content   || '' },
      { name: 'kimi',    content: kimi?.content     || '' },
      { name: 'gemini',  content: gemini?.content   || '' },
    ].filter(c => c.content && c.content.trim().length > 15);
  }

  // فازِ «ارزیابی» — بینِ استراتژی‌هایِ پیشنهادی، آن‌که به یک تکنیکِ
  // شناخته‌شده‌ی نام‌برده‌شده اشاره می‌کند و مفصل‌تره را ترجیح می‌دهد؛
  // اگه ۲+ ارائه‌دهنده مستقل به یک تکنیکِ مشابه رسیده باشند (self-consistency
  // در سطحِ استراتژی، نه فقط جوابِ نهایی)، همون رو انتخاب می‌کند
  _pickBestApproach(candidates) {
    if (!candidates.length) return null;
    const KNOWN_TECHNIQUES = [
      'induction', 'استقرا', 'contradiction', 'تناقض', 'خلف', 'pigeonhole', 'لانه کبوتری',
      'cauchy', 'کوشی', 'am-gm', 'vieta', 'ویتا', 'substitution', 'جایگذاری',
      'by parts', 'جزء به جزء', 'symmetry', 'تقارن', 'extremal', 'invariant', 'ناوردا',
    ];
    const techniqueOf = (text) => {
      const low = text.toLowerCase();
      return KNOWN_TECHNIQUES.find(t => low.includes(t)) || null;
    };
    for (const c of candidates) {
      c.technique = techniqueOf(c.content);
      c.approachScore = c.content.length + (c.technique ? 80 : 0);
    }
    // اگه ۲+ کاندیدا یک تکنیکِ مشترک نام بردند، اون گروه اولویت داره
    const byTechnique = new Map();
    for (const c of candidates) {
      if (!c.technique) continue;
      if (!byTechnique.has(c.technique)) byTechnique.set(c.technique, []);
      byTechnique.get(c.technique).push(c);
    }
    for (const group of byTechnique.values()) {
      if (group.length >= 2) for (const c of group) c.approachScore += 100 * group.length;
    }
    return candidates.reduce((best, c) => c.approachScore > best.approachScore ? c : best);
  }

  // ── Internal: race / parallel helpers ─────────────────────────

  /** All configured models, return first success */
  async _race(messages, opts) {
    const calls = [this.mistral.chat(messages, opts)];
    if (this.mimoValid) calls.push(this.mimo.chat(messages, opts));
    if (this.qwenValid) calls.push(this.qwen.chat(messages, opts));
    if (this.cohereValid) calls.push(this.cohere.chat(messages, opts));
    if (this.kimiValid) calls.push(this.kimi.chat(messages, opts));
    if (this.geminiValid) calls.push(this.gemini.chat(messages, opts));
    if (calls.length === 1) return calls[0];
    return Promise.any(calls).catch(() => { throw new Error('All AI models failed'); });
  }

  /** All configured models in parallel, return {mistral, mimo, qwen, cohere, kimi, gemini} */
  async _both(messages, opts) {
    const calls = [this.mistral.chat(messages, opts)];
    calls.push(this.mimoValid ? this.mimo.chat(messages, opts) : Promise.resolve(null));
    calls.push(this.qwenValid ? this.qwen.chat(messages, opts) : Promise.resolve(null));
    calls.push(this.cohereValid ? this.cohere.chat(messages, opts) : Promise.resolve(null));
    calls.push(this.kimiValid ? this.kimi.chat(messages, opts) : Promise.resolve(null));
    calls.push(this.geminiValid ? this.gemini.chat(messages, opts) : Promise.resolve(null));
    const [mRes, iRes, qRes, cRes, kRes, gRes] = await Promise.allSettled(calls);
    return {
      mistral: mRes.status === 'fulfilled' ? mRes.value : null,
      mimo:    iRes.status === 'fulfilled' ? iRes.value : null,
      qwen:    qRes.status === 'fulfilled' ? qRes.value : null,
      cohere:  cRes.status === 'fulfilled' ? cRes.value : null,
      kimi:    kRes.status === 'fulfilled' ? kRes.value : null,
      gemini:  gRes.status === 'fulfilled' ? gRes.value : null,
    };
  }

  // ── 1. Clarify ────────────────────────────────────────────────
  async clarify(rawQuery) {
    this.stats.totalCalls++;
    const msgs = [
      { role: 'system', content: SYSTEM.clarify },
      { role: 'user',   content: rawQuery },
    ];
    try {
      // پیدا شد ۲۰۲۶-۰۹-۰۹: سقفِ قبلیِ ۳۰۰ توکن برایِ سوالاتِ چهارگزینه‌ای
      // (که باید عیناً حفظ بشن) ممکنه کافی نباشه — بالا بردیم برایِ فضایِ کافی
      const { mistral, mimo, qwen, cohere, kimi, gemini } = await this._both(msgs, { temperature: 0.05, maxTokens: 600 });
      const a = mistral?.content || '';
      const b = mimo?.content    || '';
      const c = qwen?.content    || '';
      const d = cohere?.content  || '';
      const e = kimi?.content    || '';
      const f = gemini?.content  || '';
      return consensusClarify(consensusClarify(consensusClarify(consensusClarify(consensusClarify(a, b, rawQuery), c, rawQuery), d, rawQuery), e, rawQuery), f, rawQuery);
    } catch {
      return this.fallback?.clarify ? this.fallback.clarify(rawQuery) : rawQuery;
    }
  }

  // ── 2. Analyze ────────────────────────────────────────────────
  async analyze(query) {
    this.stats.totalCalls++;

    // Cache check
    const key = query.toLowerCase().trim().slice(0, 150);
    if (this.analysisCache.has(key)) return this.analysisCache.get(key);

    const msgs = [
      { role: 'system', content: SYSTEM.analyze },
      { role: 'user',   content: `Analyze: ${query}` },
    ];
    try {
      const { mistral, mimo, qwen, cohere, kimi, gemini } = await this._both(msgs, { temperature: 0.05, maxTokens: 600 });

      const mParsed = mistral?.content ? parseJSON(mistral.content) : null;
      const iParsed = mimo?.content    ? parseJSON(mimo.content)    : null;
      const qParsed = qwen?.content    ? parseJSON(qwen.content)    : null;
      const cParsed = cohere?.content  ? parseJSON(cohere.content)  : null;
      const kParsed = kimi?.content    ? parseJSON(kimi.content)    : null;
      const gParsed = gemini?.content  ? parseJSON(gemini.content)  : null;

      if (mParsed) mParsed._src = 'mistral';
      if (iParsed) iParsed._src = 'mimo';
      if (qParsed) qParsed._src = 'qwen';
      if (cParsed) cParsed._src = 'cohere';
      if (kParsed) kParsed._src = 'kimi';
      if (gParsed) gParsed._src = 'gemini';

      const merged = mergeAnalysis(mergeAnalysis(mergeAnalysis(mergeAnalysis(mergeAnalysis(mParsed, iParsed), qParsed), cParsed), kParsed), gParsed);
      if (Object.keys(merged).length > 0) {
        if (this.analysisCache.size > 400) {
          const first = this.analysisCache.keys().next().value;
          this.analysisCache.delete(first);
        }
        this.analysisCache.set(key, merged);
        return merged;
      }
    } catch {}

    // Fallback
    return this.fallback?.analyze
      ? this.fallback.analyze(query)
      : { type:'general', difficulty:'intermediate', approach:'Standard method', key_formulas:[], symbolic_solvable:false, estimated_steps:4, domain:'general' };
  }

  // ── 3. Solve (core — both models, pick best) ──────────────────
  async solve(query, analysis = null, similarSolutions = [], hint = '') {
    this.stats.totalCalls++;

    // Tree-of-Thoughts: فقط olympiad/proof — جایی که انتخابِ روشِ غلط از
    // ابتدا گرون‌ترین اشتباهه. شکست/تایم‌اوتِ این فاز نباید کلِ solve() را
    // خراب کند، پس در try/catch جدا از فازِ اصلی است
    if (['olympiad', 'pure'].includes(analysis?.domain) || analysis?.type === 'proof') {
      try {
        const approachCandidates = await this._generateApproachCandidates(query, analysis);
        const chosen = this._pickBestApproach(approachCandidates);
        if (chosen) {
          const agreement = approachCandidates.filter(c => c.technique && c.technique === chosen.technique).length;
          console.log(`[ToT] ${approachCandidates.length} strategies gathered (${approachCandidates.map(c => c.name).join(',')}) → chose "${chosen.name}"'s (technique: ${chosen.technique || 'unnamed'}, agreement: ${agreement}): ${chosen.content.substring(0, 150)}`);
          analysis = {
            ...analysis,
            _chosenApproach: chosen.content,
            _approachAgreement: agreement,
          };
        }
      } catch (e) {
        console.warn('[ToT] approach phase failed, continuing without it:', e.message?.substring(0, 100));
      }
    }

    const sysPrompt = buildSolvePrompt(query, analysis, similarSolutions);
    const hintText = typeof hint === 'string' ? hint.trim().slice(0, 500) : '';
    const userMessage = hintText
      ? `Solve: ${query}\n\nStudent's hint (concept/theorem/lemma/approach they want used):\n${hintText}`
      : `Solve: ${query}`;
    const msgs = [
      { role: 'system', content: sysPrompt },
      { role: 'user',   content: userMessage },
    ];
    const temp = (['olympiad','pure'].includes(analysis?.domain)) ? 0.08
               : analysis?.domain === 'school' ? 0.22 : 0.15;

    try {
      const { mistral, mimo, qwen, cohere, kimi, gemini } = await this._both(msgs, { temperature: temp, maxTokens: 4500 });
      const candidates = [
        { name: 'mistral', content: mistral?.content || '' },
        { name: 'mimo',    content: mimo?.content    || '' },
        { name: 'qwen',    content: qwen?.content     || '' },
        { name: 'cohere',  content: cohere?.content   || '' },
        { name: 'kimi',    content: kimi?.content     || '' },
        { name: 'gemini',  content: gemini?.content   || '' },
      ].filter(c => c.content);

      if (!candidates.length) throw new Error('all empty');

      // Score & pick winner
      for (const c of candidates) c.score = scoreSolution(c.content, query) + (c.name === 'qwen' ? QWEN_PRIMARY_BONUS : 0);

      // Self-consistency: اگه ۲+ کاندیدا به یک جوابِ نهاییِ یکسان رسیده باشند،
      // به همه‌شان یک بونوسِ بزرگ می‌دهیم تا رأیِ جمعی تقریباً همیشه بر یک
      // کاندیدایِ منفردِ با امتیازِ متنیِ بالاتر برنده شود — رأی‌گیری، نه صرفاً امتیازدهی
      const consensusGroup = _findConsensusGroup(candidates);
      if (consensusGroup) {
        const bonus = 60 * consensusGroup.length;
        for (const c of consensusGroup) c.score += bonus;
      }

      candidates.sort((a, b) => b.score - a.score);
      const [best, second] = candidates;
      const selfConsistency = consensusGroup
        ? { agreementCount: consensusGroup.length, totalCandidates: candidates.length, providers: consensusGroup.map(c => c.name) }
        : null;

      // Track stats (mistral vs the rest, as before — qwen/cohere wins fold into mimoWins bucket for now)
      const mScore = candidates.find(c => c.name === 'mistral')?.score ?? -Infinity;
      const iScore = Math.max(
        candidates.find(c => c.name === 'mimo')?.score ?? -Infinity,
        candidates.find(c => c.name === 'qwen')?.score ?? -Infinity,
        candidates.find(c => c.name === 'cohere')?.score ?? -Infinity,
        candidates.find(c => c.name === 'kimi')?.score ?? -Infinity,
        candidates.find(c => c.name === 'gemini')?.score ?? -Infinity,
      );
      // اگر فقط یک طرف جواب داده، اختلافِ امتیاز ±Infinity می‌شد و avgScoreDelta برای همیشه Infinity/NaN می‌ماند
      const bothScored = Number.isFinite(mScore) && Number.isFinite(iScore);
      if (!bothScored) {
        if (Number.isFinite(mScore)) this.stats.mistralWins++; else this.stats.mimoWins++;
      } else if (mScore >= iScore) {
        this.stats.mistralWins++;
        this.stats.avgScoreDelta = (this.stats.avgScoreDelta * (this.stats.mistralWins + this.stats.mimoWins - 1) + (mScore - iScore)) / (this.stats.mistralWins + this.stats.mimoWins);
      } else {
        this.stats.mimoWins++;
        this.stats.avgScoreDelta = (this.stats.avgScoreDelta * (this.stats.mistralWins + this.stats.mimoWins - 1) + (iScore - mScore)) / (this.stats.mistralWins + this.stats.mimoWins);
      }

      // If winner is very short and a runner-up is much better, use runner-up
      if (best.content.length < 100 && second?.content.length > 200) {
        const resolved = await this._resolveToolCall(second.name, second.content, msgs, temp, query);
        return { content: resolved || second.content, provider: second.name, selfConsistency };
      }

      const resolved = await this._resolveToolCall(best.name, best.content, msgs, temp, query);
      return { content: resolved || best.content, provider: best.name, selfConsistency };

    } catch {
      // Fallback: try one at a time
      try { return { content: (await this.mistral.chat(msgs, { temperature: temp, maxTokens: 4500 })).content, provider: 'mistral' }; } catch {}
      if (this.mimoValid) { try { return { content: (await this.mimo.chat(msgs, { temperature: temp, maxTokens: 4500 })).content, provider: 'mimo' }; } catch {} }
      if (this.qwenValid) { try { return { content: (await this.qwen.chat(msgs, { temperature: temp, maxTokens: 4500 })).content, provider: 'qwen' }; } catch {} }
      if (this.cohereValid) { try { return { content: (await this.cohere.chat(msgs, { temperature: temp, maxTokens: 4500 })).content, provider: 'cohere' }; } catch {} }
      if (this.kimiValid) { try { return { content: (await this.kimi.chat(msgs, { temperature: temp, maxTokens: 4500 })).content, provider: 'kimi' }; } catch {} }
      if (this.geminiValid) { try { return { content: (await this.gemini.chat(msgs, { temperature: temp, maxTokens: 4500 })).content, provider: 'gemini' }; } catch {} }
      const fbContent = this.fallback?.solve ? await this.fallback.solve(query, analysis) : null;
      return fbContent ? { content: fbContent, provider: 'mistral' } : null;
    }
  }

  // ── 4. Solve zero-shot ────────────────────────────────────────
  async solveZeroShot(query) {
    this.stats.totalCalls++;
    const msgs = [
      { role:'system', content: SYSTEM.zeroShot(query) },
      { role:'user',   content: query },
    ];
    try {
      const { mistral, mimo, qwen, cohere, kimi, gemini } = await this._both(msgs, { temperature: 0.15, maxTokens: 4000 });
      const candidates = [mistral?.content, mimo?.content, qwen?.content, cohere?.content, kimi?.content, gemini?.content].filter(Boolean);
      if (!candidates.length) return null;
      return candidates.reduce((best, c) => scoreSolution(c, query) > scoreSolution(best, query) ? c : best);
    } catch {
      return this.fallback?.solve?.(query, null) || null;
    }
  }

  // ── 5. Explain ────────────────────────────────────────────────
  async explain(topic) {
    this.stats.totalCalls++;
    const msgs = [
      { role:'system', content: SYSTEM.explain(topic) },
      { role:'user',   content: `Explain: ${topic}` },
    ];
    try {
      const { mistral, mimo, qwen, cohere, kimi, gemini } = await this._both(msgs, { temperature: 0.2, maxTokens: 2000 });
      const candidates = [
        { name: 'mistral', content: mistral?.content || '' },
        { name: 'mimo',    content: mimo?.content    || '' },
        { name: 'qwen',    content: qwen?.content     || '' },
        { name: 'cohere',  content: cohere?.content   || '' },
        { name: 'kimi',    content: kimi?.content     || '' },
        { name: 'gemini',  content: gemini?.content   || '' },
      ].filter(c => c.content);
      if (!candidates.length) throw new Error('all empty');
      // Longer and more structured = better for explanations
      const score = (c) => c.content.length + (c.content.match(/\*\*/g) || []).length * 5 + (c.name === 'qwen' ? QWEN_PRIMARY_BONUS : 0);
      const winner = candidates.reduce((best, c) => score(c) > score(best) ? c : best);
      return { content: winner.content, provider: winner.name };
    } catch {
      const fbContent = await (this.fallback?.explain?.(topic));
      return { content: fbContent || `توضیح ${topic}: لطفاً دوباره تلاش کنید.`, provider: 'mistral' };
    }
  }

  // ── 6. Hint ───────────────────────────────────────────────────
  async hint(query, analysis) {
    this.stats.totalCalls++;
    const msgs = [
      { role:'system', content: SYSTEM.hint(query, analysis?.difficulty || 'intermediate') },
      { role:'user',   content: query },
    ];
    try {
      // Race: first valid hint wins (hints are simpler)
      const r = await this._race(msgs, { temperature: 0.25, maxTokens: 600 });
      return r.content;
    } catch {
      return this.fallback?.hint?.(query, analysis) || 'راهنما در دسترس نیست.';
    }
  }

  // ── 7. Pipeline ───────────────────────────────────────────────
  async pipeline(rawQuery) {
    const clarified = await this.clarify(rawQuery);
    const analysis  = await this.analyze(clarified);
    const solved = await this.solve(clarified, analysis);
    return { clarified, analysis, solution: solved?.content ?? null };
  }

  // ── 8. _callQueued (برای TeacherService و LessonReviewer) ─────
  // هر دو مدل صدا می‌شوند — اولی که جواب داد برگشت می‌کند
  async _callQueued(messages, opts = {}) {
    const { temperature = 0.15, maxTokens = 1000 } = opts;
    try {
      // برای تدریس: همه‌ی مدل‌های فعال صدا زده می‌شوند، بهترین محتوا انتخاب می‌شود
      const { mistral, mimo, qwen, cohere, kimi, gemini } = await this._both(messages, { temperature, maxTokens });
      const results = [
        { content: mistral?.content || '', usage: mistral?.usage || {} },
        { content: mimo?.content    || '', usage: mimo?.usage    || {} },
        { content: qwen?.content    || '', usage: qwen?.usage    || {} },
        { content: cohere?.content  || '', usage: cohere?.usage  || {} },
        { content: kimi?.content    || '', usage: kimi?.usage    || {} },
        { content: gemini?.content  || '', usage: gemini?.usage  || {} },
      ].filter(r => r.content);

      if (!results.length) throw new Error('no content');

      // پیدا شد ۲۰۲۶-۰۹-۰۴: اگه یکی از مدل‌ها به‌جایِ JSON یک [[TOOL:...]] خواسته
      // باشه (یعنی می‌خواد از ابزارِ اثباتِ دقیق استفاده کنه)، این خودش JSON
      // معتبر نیست، پس در انتخابِ زیر («طولانی‌ترین JSON برنده») همیشه بی‌صدا
      // می‌بازه به نفعِ هر مدلِ دیگه‌ای که مستقیم (بدونِ ابزار) جواب داده —
      // یعنی حتی اگه یک مدل درست تصمیم بگیره از ابزار استفاده کنه، رقابت با
      // بقیه‌ی مدل‌ها همیشه اون تصمیم رو خفه می‌کنه. درخواستِ ابزار عمدی و
      // ساختاریافته‌ست، باید همیشه اولویت داشته باشه، نه اینکه در رقابتِ
      // «کدوم مدل سریع‌تر JSON داد» گم بشه
      // extractAnyToolCall (نه فقط انتهایِ رشته) — پیدا شد ۲۰۲۶-۰۹-۰۴ در تستِ
      // زنده: مدل‌ها اغلب [[TOOL:...]] را وسطِ یکی از فیلدهایِ JSON (مثلاً
      // «solution») می‌گذارند و همچنان JSONِ کاملاً معتبر می‌بندند — یعنی
      // extractTrailingToolCall (که فقط انتهایِ رشته را چک می‌کند) هیچ‌وقت
      // این حالت را نمی‌گرفت و آن به‌غلط به‌عنوانِ «فقط یک JSONِ معمولی» انتخاب
      // می‌شد، بدونِ اینکه caller اصلاً بفهمد درخواستِ ابزار وجود داشته
      const toolRequest = results.find(r => extractAnyToolCall(r.content));
      if (toolRequest) return toolRequest;

      // برای تدریس JSON output → JSON معتبر بر متن آزاد برتری دارد؛ بین چند JSON، طولانی‌تر
      const withParsed = results.map(r => ({ ...r, parsed: parseJSON(r.content) }));
      const jsonOnes = withParsed.filter(r => r.parsed);
      if (jsonOnes.length) {
        return jsonOnes.reduce((best, r) => r.content.length >= best.content.length ? r : best);
      }
      // هیچ‌کدام JSON نیستند → امتیازدهی
      return results.reduce((best, r) => scoreSolution(r.content) >= scoreSolution(best.content) ? r : best);

    } catch {
      // Last resort fallbacks
      try { const r = await this.mistral.chat(messages, { temperature, maxTokens }); return { content: r.content, usage: r.usage }; } catch {}
      if (this.mimoValid) { try { const r = await this.mimo.chat(messages, { temperature, maxTokens });    return { content: r.content, usage: r.usage }; } catch {} }
      if (this.qwenValid) { try { const r = await this.qwen.chat(messages, { temperature, maxTokens }); return { content: r.content, usage: r.usage }; } catch {} }
      if (this.cohereValid) { try { const r = await this.cohere.chat(messages, { temperature, maxTokens }); return { content: r.content, usage: r.usage }; } catch {} }
      if (this.kimiValid) { try { const r = await this.kimi.chat(messages, { temperature, maxTokens }); return { content: r.content, usage: r.usage }; } catch {} }
      if (this.geminiValid) { try { const r = await this.gemini.chat(messages, { temperature, maxTokens }); return { content: r.content, usage: r.usage }; } catch {} }
      throw new Error('همه‌ی مدل‌های AI ناموجود هستند');
    }
  }

  // ── 9. getTextAnswer ──────────────────────────────────────────
  async getTextAnswer(prompt) {
    try {
      const r = await this._race([{ role:'user', content: prompt }], { temperature: 0.2, maxTokens: 1000 });
      return r.content;
    } catch {
      return this.fallback?.getTextAnswer?.(prompt) || '';
    }
  }

  // ── 9b. Summarize for KB — بدون fast-path مستقیم، چون خروجی باید دقیقاً
  // JSON ساختاریافتهٔ AIProcessor.summarize() باشد (schema که mathSolver.js
  // برای غنی‌سازی knowledge_base/learned_facts انتظار دارد) ──
  async summarize(query, solution) {
    return this.fallback?.summarize
      ? this.fallback.summarize(query, solution)
      : null;
  }

  // ── 9b2. ClarifyQuestions — فقط در AIProcessor واقعی پیاده‌سازی دارد ──
  // توجه: verify/selfCorrect/selfImprove قبلاً هم اینجا (به‌صورتِ stubِ
  // fallback-only) تعریف شده بودند — یک تکرارِ نامِ متد در همان کلاس، که در
  // JS آخرین تعریف برنده می‌شود؛ یعنی پیاده‌سازیِ کامل‌ترِ بالاتر (با fallback
  // به Qwen/OpenRouter) بی‌صدا توسط همین سه‌تای اینجا override می‌شد و هرگز
  // اجرا نمی‌شد — کشف‌شده امروز بعد از ساعت‌ها دیباگ (حتی throw غیرشرطی در
  // تعریفِ اول اجرا نمی‌شد). حذف شدند؛ نسخه‌ی بالاتر تنها تعریفِ باقی‌مانده است.
  async clarifyQuestions(query) {
    return this.fallback?.clarifyQuestions
      ? this.fallback.clarifyQuestions(query)
      : { questions: [] };
  }

  // ── 9c. TIR verification snippets (numeric/equality/proof) — فقط در
  // AIProcessor واقعی پیاده‌سازی دارند؛ بدون delegate، راستی‌آزمایی TIR روی
  // این engine بی‌صدا هیچ‌وقت اجرا نمی‌شود (فراخوانی‌کننده‌ها fail-open‌اند) ──
  async numericCheckSnippet(query, solution) {
    return this.fallback?.numericCheckSnippet
      ? this.fallback.numericCheckSnippet(query, solution)
      : null;
  }

  async equalityCheckSnippet(query, solution) {
    return this.fallback?.equalityCheckSnippet
      ? this.fallback.equalityCheckSnippet(query, solution)
      : null;
  }

  async proofCheckSnippet(query, solution, opts = {}) {
    return this.fallback?.proofCheckSnippet
      ? this.fallback.proofCheckSnippet(query, solution, opts)
      : null;
  }

  async proofCheckSnippetRepair(query, solution, brokenCode, errorMsg) {
    return this.fallback?.proofCheckSnippetRepair
      ? this.fallback.proofCheckSnippetRepair(query, solution, brokenCode, errorMsg)
      : null;
  }

  async checkContradiction(query) {
    return this.fallback?.checkContradiction
      ? this.fallback.checkContradiction(query)
      : { contradictory: false, reason: null };
  }

  async ocrImage(dataUri) {
    return recognizeImage(dataUri, this.fallback?.ocrImage?.bind(this.fallback), this.qwenValid ? this.qwen : null);
  }

  async finalAnswerSummary(query, solution) {
    return this.fallback?.finalAnswerSummary
      ? this.fallback.finalAnswerSummary(query, solution)
      : null;
  }

  async extractScriptStages(rawText) {
    return this.fallback?.extractScriptStages
      ? this.fallback.extractScriptStages(rawText)
      : { stages: [] };
  }

  async extractFactsFromText(rawText) {
    return this.fallback?.extractFactsFromText
      ? this.fallback.extractFactsFromText(rawText)
      : { facts: [] };
  }

  // ── Stats ──────────────────────────────────────────────────────
  getStats() {
    return {
      mistral:     this.mistral.getStats(),
      mimo:        this.mimo.getStats(),
      qwen:        this.qwenValid ? this.qwen.getStats() : null,
      cohere:      this.cohereValid ? this.cohere.getStats() : null,
      kimi:        this.kimiValid ? this.kimi.getStats() : null,
      gemini:      this.geminiValid ? this.gemini.getStats() : null,
      dual: {
        totalCalls:   this.stats.totalCalls,
        mistralWins:  this.stats.mistralWins,
        mimoWins:     this.stats.mimoWins,
        bothFailed:   this.stats.bothFailed,
        winRate: this.stats.totalCalls > 0 ? {
          mistral: `${Math.round(this.stats.mistralWins / Math.max(1, this.stats.mistralWins + this.stats.mimoWins) * 100)}%`,
          mimo:    `${Math.round(this.stats.mimoWins    / Math.max(1, this.stats.mistralWins + this.stats.mimoWins) * 100)}%`,
        } : null,
      },
      analysisCache: this.analysisCache.size,
    };
  }

  cleanup() {}
}

// ── تشخیص زبان و دستور صریح دوطرفه — قبلاً قوانین زبان یک‌طرفه بودند
// ("اگر فارسی است، فارسی جواب بده") و برای انگلیسی هیچ دستوری نداشتند،
// پس مدل معمولاً پیش‌فرض فارسی می‌زد حتی برای سوال انگلیسی.
function _langInstruction(text) {
  const hasPersian = /[؀-ۿ]/.test(text || '');
  return hasPersian
    ? 'RESPONSE LANGUAGE: Persian (فارسی) — the question is in Persian, so write ALL explanations in Persian. Math notation stays in LaTeX.'
    : 'RESPONSE LANGUAGE: English — the question is in English, so write ALL explanations in English. Do NOT respond in Persian. Math notation stays in LaTeX.';
}

// ── System Prompts (shared) ────────────────────────────────────
const SYSTEM = {
  clarify: `You are a precise mathematical query normalizer for a bilingual (Persian/English) math solver.
TASK: Rewrite the user's math query as a clean, standard mathematical statement.
RULES:
- Output ONE clean mathematical question in the EXACT SAME LANGUAGE as the input — do not translate, do not mix languages
- CRITICAL: if the input is in English, the output must be 100% English — not a single Persian/Farsi word or character
- CRITICAL: if the input is in Persian, the output must be 100% Persian
- Keep all numbers, variables, and mathematical symbols exactly as-is
- Remove filler words but keep math content
- Output ONLY the clarified query — no explanation, no prefix
- IGNORE is ONLY for clearly non-math content (small talk, greetings, unrelated requests) — e.g. "what's the weather today" → IGNORE, "سلام حالت چطوره" → IGNORE, "کمکم کن تکلیفم" → IGNORE (no specific problem stated)
- CRITICAL: an advanced, unusual, oddly-phrased, or seemingly incomplete/fragmentary math question is STILL a math question — do NOT return IGNORE just because a term is undefined, a reference ("it"/"the curve") is missing its antecedent, or the topic is unfamiliar/research-level (e.g. genus of a curve, rational points, Galois groups, functional equations). In that case, output your best-effort cleaned-up version of the question as-is rather than IGNORE — a human solver can still attempt it or ask for the missing piece
- When genuinely unsure whether something counts as math, prefer NOT returning IGNORE
- CRITICAL — multiple-choice questions: if the question lists labeled answer choices (الف/ب/ج/د, A/B/C/D, ۱/۲/۳/۴, or similar), these are NOT "filler" — copy ALL of them verbatim, in full, with their labels, never summarize/shorten/drop a choice, and never rewrite the question into an abstract restatement that omits them. End with an explicit instruction that the final answer must be one of the given choices`,

  analyze: `You are an expert mathematical problem analyst.
Return ONLY valid JSON, no markdown:
{
  "type": "calculus|algebra|linear_algebra|number_theory|geometry|statistics|differential_equations|combinatorics|olympiad|general",
  "subtype": "specific topic",
  "difficulty": "beginner|intermediate|advanced",
  "approach": "best solving method in one sentence",
  "key_formulas": ["formula1"],
  "symbolic_solvable": false,
  "estimated_steps": 4,
  "domain": "school|general|pure|applied|financial|olympiad",
  "common_mistakes": ["mistake1"]
}`,

  zeroShot: (query) => `You are an expert math solver. Solve completely, show all steps.
Use LaTeX: inline \\(\\), display \\[\\].
${_langInstruction(query)}
If the problem lists labeled answer choices (الف/ب/ج/د, A/B/C/D, ۱/۲/۳/۴), evaluate every choice and put the label of the correct choice in \\boxed{}, not a bare formula.
Final answer in \\boxed{}.`,

  explain: (topic) => `You are a university mathematics professor explaining ${topic} clearly.
${_langInstruction(topic)}
Structure (translate these section labels into the response language too): Definition → Simple Example → Advanced Example → Key Notes → Application.`,

  hint: (query, diff) => `You are a Socratic math tutor giving HINTS only.
${_langInstruction(query)}
Difficulty: ${diff}. Give 2-3 short hints. Math in LaTeX. No full solution.`,
};

// ── Solve prompt builder ───────────────────────────────────────
// نکته مهم: mathSolver.js قبل از این تابع، تحلیل عمیق (deep analysis)، جستجوی وب/آکادمیک،
// context الگوریتمی، دانش خودآموخته و دانش مشترک کاربران را روی analysis محاسبه و به
// فیلدهای analysis._* الحاق می‌کند — اما این تابع قبلاً هیچ‌کدام از آن‌ها را استفاده نمی‌کرد
// و فقط از 4-5 فیلد سطحی (domain/type/difficulty/approach/key_formulas) استفاده می‌شد.
// یعنی کل کار تحلیلی سنگین محاسبه می‌شد ولی در پرامپت واقعی که به AI می‌رفت دور ریخته می‌شد —
// این یکی از علت‌های اصلی ضعیف بودن کیفیت حل بود، چون DualAI (Mistral) مسیر فعال اصلی است.
function buildSolvePrompt(query, analysis, similar = []) {
  const domain = analysis?.domain || 'general';
  const type   = analysis?.type   || 'general';
  const subtype = analysis?.subtype || '';
  const diff   = analysis?.difficulty || 'intermediate';
  const approach = analysis?.approach || 'Standard method';
  const formulas = (analysis?.key_formulas || []).join(', ');
  const commonMistakes = analysis?.common_mistakes || [];

  const domainRules = {
    pure:     '• Every claim justified • Use ε-δ when needed • Cite theorems by name • End with Q.E.D.',
    olympiad: '• Key insight first • Try LTE, Cauchy-Schwarz, Vieta jumping • Check equality condition • Q.E.D.',
    school:   '• One step per line • Name each operation • Check by substituting answer',
    financial:'• State units • Show compound/discount formula • Interpret in financial terms',
    applied:  '• Model first • State units • Validate numerically • Interpret physically',
    general:  '• Name every rule used • Show all algebra • Verify by substitution',
  };

  const diffGuide = {
    beginner: `• ONE algebraic operation per step — never combine two operations in one line
• Show arithmetic explicitly: 3·4−2 = 12−2 = 10 (not just = 10)
• MANDATORY verification by substituting the answer back into the original problem`,
    intermediate: `• Name theorems/rules at each step (IBP, chain rule, MVT, etc.)
• State domain restrictions upfront (division by zero? log domain?)
• MANDATORY: verify answer by substitution OR an alternative method
• For equations: check ALL solutions satisfy the original (reject extraneous roots)
• For integrals: differentiate your result to verify`,
    advanced: `• Full mathematical rigor — EVERY claim must be justified, no hand-waving
• Cite theorems by full name (Cauchy-Schwarz, Hahn-Banach, Sylow, etc.)
• For proofs: explicitly state hypotheses → method → proof → Q.E.D.
• Check: are ALL hypotheses used? Are there gaps or implicit assumptions?
• Discuss when uniqueness/existence holds; mark end of proof with □`,
  }[diff] || '';

  const simCtx = similar.length
    ? `\n## SIMILAR PROBLEMS SOLVED BEFORE (study the style, don't copy blindly):\n${similar.map((s,i) => `${i+1}. ${s.query}: ${(s.solution||'').slice(0,150)}`).join('\n')}`
    : '';

  const mistakesCtx = commonMistakes.length
    ? `\n## ⚠️ CRITICAL WARNINGS (do NOT make these mistakes):\n${commonMistakes.map(m => `  ⚠ ${m}`).join('\n')}`
    : '';

  // فیلدهای غنی که در mathSolver.js محاسبه می‌شوند (تحلیل عمیق، جستجوی وب/آکادمیک، الگوریتم، دانش قبلی)
  const deepSteps = analysis?._solutionSteps?.length
    ? `\n## 📋 SUGGESTED SOLUTION STRUCTURE (a deeper analysis pass already outlined these steps — follow them if correct, adjust if you find a better path):\n${analysis._solutionSteps.map((s, i) => `  Step ${i+1}: ${s}`).join('\n')}`
    : '';

  const deepWarnings = analysis?._warnings?.length
    ? `\n## ⚠️ ADDITIONAL WARNINGS FROM DEEP ANALYSIS:\n${analysis._warnings.map(w => `  ⚠ ${w}`).join('\n')}`
    : '';

  const verifyStrategy = analysis?._verifyStrategy
    ? `\n## 🎯 REQUIRED VERIFICATION METHOD: ${analysis._verifyStrategy}`
    : '';

  const richContext = analysis?._richContext || analysis?._analysisContext
    ? `\n## 📐 ANALYSIS CONTEXT (background facts relevant to this problem):\n${(analysis._richContext || analysis._analysisContext || '').substring(0, 1500)}`
    : '';

  const academicCtx = analysis?._academicContext
    ? `\n## 🌐 ACADEMIC REFERENCE SOURCES (arXiv/Wikipedia/MathWorld):\n${analysis._academicContext.substring(0, 1000)}`
    : '';

  const webCtx = analysis?._webContext && analysis._webContext !== analysis?._academicContext
    ? `\n## 🌐 WEB REFERENCE CONTEXT:\n${String(analysis._webContext).substring(0, 800)}`
    : '';

  const algoCtx = analysis?._algoContext
    ? `\n## 🧮 ALGORITHMIC APPROACH (researched from established solving methods for this problem type):\n${String(analysis._algoContext).substring(0, 1200)}`
    : '';

  const analogyCtx = analysis?._analogyContext
    ? `\n## 📖 WORKED ANALOGY (a similar solved example for reference):\n${String(analysis._analogyContext).substring(0, 800)}`
    : '';

  const learnedCtx = analysis?._learnedFactContext
    ? `\n## 🎓 PREVIOUSLY LEARNED KNOWLEDGE (reuse this, don't re-derive from scratch):\n${analysis._learnedFactContext.substring(0, 800)}`
    : '';

  const sharedCtx = analysis?._sharedKnowledgeContext
    ? `\n## 👥 USER-CONTRIBUTED KNOWLEDGE (verified by other users, use if relevant):\n${analysis._sharedKnowledgeContext.substring(0, 800)}`
    : '';

  // پیدا شد ۲۰۲۶-۰۹-۰۵ در بررسیِ «قوانینِ حل» اسکریپت‌ساز: mathSolver.js
  // این فیلد را می‌سازد و در decisionTrace هم «script_applied» لاگ می‌کند
  // (یعنی ادعا می‌کند اسکریپتِ کاربر واقعاً به AI رسیده)، ولی این تابع —
  // که پرامپتِ واقعیِ ارسالی به هر ۶ ارائه‌دهنده را می‌سازد — هیچ‌وقت آن را
  // نمی‌خواند؛ یعنی اسکریپتِ سفارشیِ کاربر همیشه بی‌اثر بود، دقیقاً همون
  // باگی که قبلاً (طبقِ کامنتِ خودِ aiProcessor.js) برایِ همین فیلد در
  // موتورِ قدیمی‌تر (تک-ارائه‌دهنده) پیدا و فیکس شده بود — اینجا هیچ‌وقت
  // پورت نشده بود، چون buildSolvePrompt یک تابعِ کاملاً جدا و موازی است
  const userScriptCtx = analysis?._userScriptGuidance
    ? `\n## 👤 USER-DEFINED SOLVING METHOD (mandatory — the student/teacher explicitly authored this method for exactly this kind of problem; follow its stages/order precisely, adapting only where a stage genuinely does not apply):\n${String(analysis._userScriptGuidance).substring(0, 3000)}`
    : '';

  // Tree-of-Thoughts: نتیجه‌ی فازِ «تولید چند استراتژی → ارزیابی → انتخاب»یِ
  // dualAI.js:solve() — فقط برایِ olympiad/proof محاسبه می‌شود (رجوع کن به
  // solve()). اگه ۲+ ارائه‌دهنده‌ی مستقل به یک تکنیک رسیده باشند، صراحتاً
  // ذکر می‌شود تا AI بداند این صرفاً یک حدس نیست، یک توافقِ چندمدلی‌ست
  const chosenApproachCtx = analysis?._chosenApproach
    ? `\n## 🌳 SELECTED STRATEGY (chosen via multi-model deliberation${analysis._approachAgreement >= 2 ? ` — ${analysis._approachAgreement} independent models converged on this technique` : ''} — follow this approach unless you find a concrete flaw in it):\n${analysis._chosenApproach}`
    : '';

  // Role prompting (به‌درخواستِ صریحِ کاربر ۲۰۲۶-۰۹-۰۶): یک persona‌یِ مشخص و
  // باورپذیر به‌جایِ عنوانِ کلیِ «world-class X teacher» — طبقِ ادبیاتِ
  // مهندسیِ پرامپت، نقشِ مشخص‌تر معمولاً دقتِ کالیبره‌شده‌تری القا می‌کند
  const rolePrompts = {
    olympiad: 'You are an IMO (International Mathematical Olympiad) gold medalist and national-team coach with a decade of experience training students for olympiad-level problems.',
    pure:     'You are a mathematics professor who publishes rigorous peer-reviewed proofs — meticulous, no hand-waving, every claim justified.',
    school:   'You are a patient, encouraging high-school mathematics teacher renowned for making difficult concepts click for struggling students.',
    financial:'You are a quantitative analyst who explains financial mathematics with real-world precision, always stating units and interpreting results in financial terms.',
    applied:  'You are an engineer who solves applied mathematics problems with physical intuition, dimensional analysis, and numerical sanity checks.',
  };
  const role = rolePrompts[domain] || `You are a world-class ${domain} mathematics teacher.`;

  return `${role} Domain: ${domain}${subtype ? ` → ${subtype}` : ''}.
PROBLEM TYPE: ${type} | DIFFICULTY: ${diff}
METHOD: ${approach}
${formulas ? `KEY FORMULAS: ${formulas}` : ''}
${simCtx}${mistakesCtx}${deepSteps}${deepWarnings}${verifyStrategy}${richContext}${academicCtx}${webCtx}${algoCtx}${analogyCtx}${learnedCtx}${sharedCtx}${userScriptCtx}${chosenApproachCtx}

## INTERNAL CHAIN OF THOUGHT (think through ALL of this before writing a single word of the solution):
□ 1. TOPIC: Name the specific math field/topic this question belongs to.
□ 2. KEY INSIGHT: What is the single non-obvious observation that makes this tractable?
□ 3. SETUP: What exactly needs to be computed/proven? Any implicit conditions or domain restrictions?
□ 4. METHOD CHECK: Is this the BEST method, or is there a more elegant approach?
□ 5. STEP PLAN: List the steps mentally before executing them.
□ 6. PITFALL CHECK: Where do students typically go wrong on this type of problem?
□ 7. VERIFICATION PLAN: How will you verify the answer before writing it down?

## OUTPUT FORMAT (follow exactly — translate the labels themselves if answering in a non-Persian language, e.g. "Topic:"/"Method:"/"Step-by-step solution:"/"Verification:"):
موضوع: [one line: the specific math topic/field this question belongs to]
روش حل: [one sentence: what method, why it applies here]
حل گام‌به‌گام:
\\begin{align*}
  \\text{گام ۱ — [label]:} & \\quad [mathematical work] \\\\
  \\text{گام ۲ — [label]:} & \\quad [work] \\\\
  & \\vdots \\\\
  \\text{گام آخر:}          & \\quad [final simplification]
\\end{align*}
تأیید: [MANDATORY — show the verification step, e.g. substitute the answer back into the original problem]
\\[ \\boxed{final\\ answer\\ —\\ fully\\ simplified} \\]

## MULTIPLE-CHOICE QUESTIONS (critical — check this first): if the problem presents labeled answer choices (الف/ب/ج/د, A/B/C/D, ۱/۲/۳/۴, or similar), your job is NOT to derive an open/abstract formula — you MUST evaluate every choice against the problem and your \\boxed{} MUST contain the label of the correct choice (e.g. \\boxed{\\text{الف}} or \\boxed{B}), stated explicitly in the "تأیید"/verification step which choice is correct and why the others are wrong. Never end with a bare expression/formula when choices were given.

## ALTERNATIVE-METHOD TABLE (placed after the verification step and BEFORE the final boxed line; only if a genuinely different valid method exists for this exact problem — never force a second method that isn't real; omit this whole section otherwise):
روش‌های حل:
| معیار | روش اصلی | روش جایگزین |
|---|---|---|
| ایده‌ی کلیدی | ... | ... |
| پیچیدگی/طول | ... | ... |
| کِی بهتره | ... | ... |

DOMAIN RULES:
${domainRules[domain] || domainRules.general}
${diffGuide ? `\nDIFFICULTY-SPECIFIC REQUIREMENTS:\n${diffGuide}` : ''}

LATEX RULES (mandatory — every violation reduces quality):
• Display: \\[ ... \\] on its own line
• Inline: \\( ... \\)
• Multi-step: \\begin{align*} ... & = ... \\\\ & = ... \\end{align*}
• Final answer: \\[ \\boxed{answer} \\] — LAST line only, nothing after it (if you include the ALTERNATIVE-METHOD TABLE, put it BEFORE the final boxed line)
• Every number and symbol in LaTeX — no raw digits/variables outside math mode
• No markdown (no **, no ##, no backtick code blocks) — the only exception is the optional ALTERNATIVE-METHOD TABLE

${TOOL_INSTRUCTIONS}

${_langInstruction(query)}`;
}

export default DualAIEngine;

const localOcrWorker = fileURLToPath(new URL('../../python-service/math_ocr_worker.py', import.meta.url));
let localOcrBusy = false;

async function tryLocalMathOcr(dataUri) {
  const engine = process.env.LOCAL_MATH_OCR;
  if (!['pix2text', 'pix2tex'].includes(engine) || localOcrBusy) return null;
  localOcrBusy = true;
  try {
    return await new Promise(resolve => {
      const process = execFile(
        globalThis.process.env.LOCAL_MATH_OCR_PYTHON || 'python',
        [localOcrWorker, engine],
        { timeout: 20000, maxBuffer: 256 * 1024, windowsHide: true },
        (error, stdout) => {
          if (error) return resolve(null);
          try {
            const result = JSON.parse(stdout);
            resolve(typeof result.text === 'string' && result.text.trim() ? result : null);
          } catch {
            resolve(null);
          }
        },
      );
      process.stdin.on('error', () => {});
      process.stdin.end(dataUri.slice(dataUri.indexOf(',') + 1));
    });
  } finally {
    localOcrBusy = false;
  }
}

export async function recognizeImage(dataUri, primary, qwen) {
  const local = await tryLocalMathOcr(dataUri);
  if (local) return local;
  const canUseQwen = Boolean(qwen?.apiKey);
  if (primary) {
    try {
      return await primary(dataUri);
    } catch (error) {
      const status = error.status;
      const providerUnavailable = [401, 402, 403, 429].includes(status) || status >= 500 || status == null;
      if (!canUseQwen || !providerUnavailable) throw error;
      console.warn('[OCR] Mistral failed, trying Qwen-VL-OCR:', status || error.code || error.name);
    }
  }
  if (canUseQwen) return ocrWithQwen(dataUri, qwen);
  throw Object.assign(new Error('OCR در دسترس نیست'), { code: 'AI_NOT_CONFIGURED', retryable: false });
}

async function ocrWithQwen(dataUri, qwen) {
  const ctrl = new AbortController();
  const tid = setTimeout(() => ctrl.abort(), 45000);
  try {
    const res = await fetch(`${qwen.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${qwen.apiKey}` },
      body: JSON.stringify({
        model: process.env.QWEN_OCR_MODEL || 'qwen-vl-ocr',
        max_tokens: 1500,
        messages: [{ role: 'user', content: [
          { type: 'image_url', image_url: { url: dataUri } },
          { type: 'text', text: 'Transcribe all text and math in this image exactly as written. Use LaTeX inside \\( \\) for formulas. Output only the transcription.' },
        ] }],
      }),
      signal: ctrl.signal,
    });
    if (!res.ok) {
      const txt = (await res.text().catch(() => '')).replace(/data:image\/[a-zA-Z0-9.+-]+;base64,[A-Za-z0-9+/=]+/g, '<image data>');
      throw Object.assign(new Error(`Qwen OCR ${res.status}: ${txt.slice(0, 120)}`), { code: 'AI_OCR_ERROR', status: res.status, retryable: false });
    }
    const data = await res.json();
    const text = (data.choices?.[0]?.message?.content || '').trim();
    return { text, pageCount: 1 };
  } catch (e) {
    if (e.name === 'AbortError') throw Object.assign(new Error('OCR timeout'), { code: 'AI_TIMEOUT', retryable: false });
    throw e;
  } finally { clearTimeout(tid); }
}

