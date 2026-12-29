// src/teaching/teacherService.js
// ════════════════════════════════════════════════════════════════
// سرویس خودآموزی روزانه — Mistral به‌عنوان دانش‌آموز، ما معلم
//
// منطق:
//  ۱. هر روز یک‌بار (یا با cron) صدا زده می‌شود — حداکثر ۲ ساعت
//  ۲. سطح فعلی پلکان (LEVELS) را از پیشرفت ماه/هفته قبل می‌خواند
//  ۳. برای هر موضوع سطح فعلی:
//       الف) ابتدا learned_facts را چک می‌کند — اگر دانش قبلاً
//            با اطمینان بالا یاد گرفته شده، AI صدا زده نمی‌شود
//            (همین جا توکن صرفه‌جویی می‌شود)
//       ب)  اگر دانش جدید یا ضعیف بود، یک سوال آموزشی کوتاه
//            می‌سازد و فقط ۱ بار از Mistral می‌خواهد به‌صورت
//            STRUCTURED و فشرده پاسخ دهد (نه مکالمه طولانی)
//       ج)  پاسخ به‌صورت "fact" فشرده در learned_facts ذخیره می‌شود
//            و هم در curriculum به‌عنوان درس امروز ثبت می‌شود
//  ۴. وقتی ⌀ confidence سطح فعلی به حد نصاب رسید (مثلاً ۸۵٪
//     روی همه موضوعات سطح، با حداقل ۲ بار مرور)، سطح بعدی
//     فعال می‌شود — یعنی هر ماه واقعاً «سواد» AI بالا می‌رود.
//  ۵. هر بار جلسه با تمام آمار (توکن مصرفی، تعداد کش‌هیت،
//     مدت زمان) در teacher_sessions ثبت می‌شود.
// ════════════════════════════════════════════════════════════════

import { LEVELS, CURRICULUM, getLevelByKey, getNextLevel, getTopicsForLevel } from './curriculum.js';
import { hasLiveTraffic } from '../services/liveTraffic.js';
import { extractAnyToolCall, executeToolCall, TOOL_INSTRUCTIONS } from '../services/symbolicToolCall.js';
import { SymbolicEngine } from '../services/symbolicEngine.js';

// سطح‌هایی که موضوعاتشان به ابزارهایِ دقیقِ گروه/حلقه/هندسه‌ی دیفرانسیل/
// آنالیز/توپولوژی/اندازه مربوط می‌شوند (advancedProofTools.js) — فقط برایِ
// این سطوح TOOL_INSTRUCTIONS به پرامپتِ معلم اضافه می‌شود، نه همه‌ی ۹ سطح
// (برایِ «جمع دو رقمی» ابزارِ گروه/منیفلد بی‌ربط و فقط اتلافِ توکن است)
const ADVANCED_TOOL_LEVELS = new Set(['L7_analysis_adv', 'L8_algebra_adv', 'L9_research']);

// TEACHING_MAX_DAILY_HOURS در .env مستند بود ولی هیچ‌جا خوانده نمی‌شد — این
// سشن همیشه با عدد هاردکدشده‌ی ۲ ساعت اجرا می‌شد صرف‌نظر از تنظیم کاربر
const SESSION_MAX_MS         = (Number(process.env.TEACHING_MAX_DAILY_HOURS) || 2) * 60 * 60 * 1000;
const MASTERY_THRESHOLD      = 0.85;            // برای ارتقای سطح
const MIN_REVIEWS_FOR_MASTERY = 2;              // حداقل تعداد مرور
// درس کامل (نه fact فشرده) — هدف: هر سطح (۱۲ موضوع) در PDF حداقل ~۱۰۰ صفحه شود،
// یعنی هر موضوع باید چند صفحه محتوا تولید کند.
// نکته حیاتی: MAX_TOKENS_PER_FACT قبلاً ۴۰۰۰ بود و خروجی مدل همیشه دقیقاً همان‌جا
// truncate می‌شد (چون فارسی + ۸ مثالِ کامل به‌راحتی از ۴۰۰۰ توکن رد می‌شود)، JSON
// ناقص/نیمه‌کاره تولید می‌کرد و _parseTeachingResponse برای ۱۰۰٪ موضوعات fail می‌شد —
// یعنی توکن واقعی مصرف می‌شد ولی هیچ‌چیز ذخیره نمی‌شد. حالا سقف بالاتر رفته و
// درخواست محتوا (MIN_FACT_CHARS/تعداد مثال) کمی معقول‌تر شده تا truncation تکرار نشود.
const MAX_TOKENS_PER_FACT    = 8000;
const MIN_FACT_CHARS         = 3000;            // حداقل طول درس هر موضوع (پیش از این ۴۰۰ بود)
const FACT_CHAR_CAP          = 15000;            // سقف امنیتی ذخیره‌سازی (نه هدف)

export class TeacherService {
  /**
   * @param {object} opts
   * @param {import('../aiProcessor.js').AIProcessor} opts.ai
   * @param {object} opts.db - DatabaseManager (با متدهای teachingDb attach شده)
   * @param {import('../logger.js').default} [opts.logger]
   * @param {import('../services/claudeClient.js').ClaudeClient} [opts.claude] - منبع دوم اختیاری برای تأیید متقابل
   */
  constructor({ ai, db, logger = console, claude = null, symbolic = null }) {
    this.ai = ai;
    this.db = db;
    this.logger = logger;
    this.claude = claude;
    // برایِ ابزارِ [[TOOL:...]] (اثباتِ گروه/حلقه/انحنا/...) — از نمونه‌ی
    // موجودِ روی DualAIEngine استفاده کن اگر باشد (یک نمونه‌ی کمتر)، وگرنه
    // خودش یکی می‌سازد (SymbolicEngine بدونِ وابستگیِ خارجی‌ست، ارزان است)
    this.symbolic = symbolic || ai?.symbolic || new SymbolicEngine();
  }

  // ── نقطه ورود اصلی: یک جلسه آموزشی روزانه اجرا کن ───────────
  async runDailySession({ maxDurationMs = SESSION_MAX_MS, force = false } = {}) {
    const sessionDate = this._today();
    const existing = await this.db.getTodaySession(sessionDate);
    if (existing && existing.status === 'done' && !force) {
      this.logger.info?.(`[Teacher] جلسه امروز (${sessionDate}) قبلاً انجام شده — رد شد`);
      return { skipped: true, reason: 'already_done', session: existing };
    }

    const t0 = Date.now();
    const { month, week, day } = this._calendarPosition();
    const sessionId = await this.db.createTeacherSession({ sessionDate, month, week, day });

    let lessonsCount = 0, questionsLearned = 0, tokensUsed = 0, cachedHits = 0;
    let status = 'running', errorMsg = null;
    const log = [];

    try {
      const level = await this._getCurrentLevel();
      const topics = getTopicsForLevel(level.key);
      this.logger.info?.(`[Teacher] 📚 شروع جلسه — سطح: ${level.fa} (${topics.length} موضوع)`);

      for (const topicEntry of topics) {
        if (Date.now() - t0 > maxDurationMs) {
          this.logger.warn?.('[Teacher] ⏰ زمان جلسه (۲ ساعت) تمام شد — متوقف می‌شود');
          break;
        }

        // اگر همین الان یک کاربر واقعی منتظر جواب AI است، قبل از شروع موضوع بعدی
        // صبر کن — کشف‌شده در تست زنده: این سشن و درخواست‌های واقعی روی یک
        // ریت‌لیمیت مشترک Mistral رقابت می‌کردند و باعث «Rate limit exceeded»
        // مکرر و timeout چندین‌دقیقه‌ای برای کاربر واقعی می‌شدند
        while (hasLiveTraffic() && Date.now() - t0 < maxDurationMs) {
          await this._sleep(1000);
        }

        const result = await this._studyTopic({ level, topicEntry, month, week, day });
        lessonsCount++;
        if (result.fromCache) {
          cachedHits++;
        } else {
          questionsLearned += result.conceptsLearned;
          tokensUsed += result.tokensUsed;
        }
        log.push(result.summary);

        // فاصله کوتاه بین درخواست‌ها برای رعایت rate limit
        if (!result.fromCache) await this._sleep(300);
      }

      // بررسی تسلط و ارتقای سطح در صورت لزوم
      const masteryReport = await this._evaluateMasteryAndMaybeAdvance(level);
      log.push(masteryReport.summary);

      status = 'done';
    } catch (err) {
      status = 'error';
      errorMsg = err.message;
      this.logger.error?.('[Teacher] خطا در جلسه آموزشی:', err.message);
    }

    const durationMs = Date.now() - t0;
    await this.db.finishTeacherSession(sessionId, {
      lessonsCount, questionsLearned, tokensUsed, durationMs, status,
      summary: log.join(' | ').substring(0, 2000) + (errorMsg ? ` | ERROR: ${errorMsg}` : ''),
    });

    this.logger.info?.(
      `[Teacher] ✅ جلسه پایان یافت — ${lessonsCount} مبحث، ${questionsLearned} مفهوم جدید، ` +
      `${cachedHits} از کش، ${tokensUsed} توکن، ${Math.round(durationMs / 60000)} دقیقه`
    );

    return {
      skipped: false, sessionId, status, lessonsCount, questionsLearned,
      tokensUsed, cachedHits, durationMs,
    };
  }

  // ── آموزش کامل و یک‌جای همه سطوح/موضوعات (بدون سقف زمانی ۱ ساعته) ──
  // برای بوت‌استرپ اولیه: همه ۹ سطح و همه موضوعات را پشت‌سرهم یاد می‌گیرد
  // و ذخیره می‌کند. بعد از این، cron روزانه (runDailySession) به‌صورت
  // خودکار ادامه می‌دهد و فقط مرور/تقویت انجام می‌دهد (چون همه‌چیز از کش می‌آید).
  async runFullTraining({ onProgress } = {}) {
    const t0 = Date.now();
    let lessonsCount = 0, questionsLearned = 0, tokensUsed = 0, cachedHits = 0, failedTopics = 0;
    const log = [];

    const totalTopics = Object.values(CURRICULUM).reduce((s, a) => s + a.length, 0);
    this.logger.info?.(`[Teacher] 🚀 شروع آموزش کامل — ${LEVELS.length} سطح، ${totalTopics} موضوع`);

    // یک رکورد جلسه ثبت کن تا این اجرا هم در تاریخچه/آمار ادمین قابل مشاهده و ردیابی باشد
    // (قبلاً runFullTraining هیچ session نمی‌ساخت، پس اگر وسط راه fail می‌شد هیچ اثری از آن نمی‌ماند)
    let sessionId = null;
    try {
      const { month, week, day } = this._calendarPosition();
      sessionId = await this.db.createTeacherSession({ sessionDate: this._today(), month, week, day });
    } catch (e) { this.logger.warn?.('[Teacher] ساخت session برای full-training ناموفق: ' + e.message); }

    for (const level of LEVELS) {
      const topics = getTopicsForLevel(level.key);
      const { month, week, day } = this._calendarPosition();
      this.logger.info?.(`[Teacher] 📚 سطح: ${level.fa} (${topics.length} موضوع)`);

      for (const topicEntry of topics) {
        // یک موضوع fail‌شده (AI/DB/network) نباید ~۱۰۰ موضوع باقیمانده را متوقف کند —
        // قبلاً هیچ try/catch‌ای اینجا نبود، پس یک خطای غیرمنتظره کل «آموزش کامل» را
        // بی‌صدا نصفه‌کاره متوقف می‌کرد (دقیقاً همان چیزی که کاربر «خیلی ناقص» می‌دید)
        try {
          const result = await this._studyTopic({ level, topicEntry, month, week, day });
          lessonsCount++;
          if (result.fromCache) {
            cachedHits++;
          } else {
            questionsLearned += result.conceptsLearned;
            tokensUsed += result.tokensUsed;
            if (result.summary?.startsWith('[خطا')) failedTopics++;
          }
          log.push(result.summary);
          onProgress?.({ level: level.fa, topic: topicEntry.topic, ...result });
          if (!result.fromCache) await this._sleep(300);
        } catch (err) {
          failedTopics++;
          lessonsCount++;
          const msg = `[خطای غیرمنتظره] ${topicEntry.topic}: ${err.message?.substring(0, 80)}`;
          this.logger.error?.('[Teacher] ' + msg);
          log.push(msg);
        }
      }

      // بعد از هر سطح، تسلط را بررسی و در صورت لزوم سطح را ارتقا بده
      try {
        const masteryReport = await this._evaluateMasteryAndMaybeAdvance(level);
        log.push(masteryReport.summary);
      } catch (err) {
        this.logger.error?.(`[Teacher] ارزیابی تسلط سطح «${level.fa}» ناموفق: ${err.message}`);
        log.push(`[خطای ارزیابی تسلط] ${level.fa}: ${err.message?.substring(0, 60)}`);
      }
    }

    const durationMs = Date.now() - t0;
    this.logger.info?.(
      `[Teacher] ✅ آموزش کامل پایان یافت — ${lessonsCount} مبحث، ${questionsLearned} مفهوم جدید، ` +
      `${cachedHits} از کش، ${failedTopics} ناموفق، ${tokensUsed} توکن، ${Math.round(durationMs / 1000)}s`
    );

    if (sessionId) {
      try {
        await this.db.finishTeacherSession(sessionId, {
          lessonsCount, questionsLearned, tokensUsed, durationMs,
          status: failedTopics > totalTopics / 2 ? 'error' : 'done',
          summary: log.join(' | ').substring(0, 4000),
        });
      } catch (e) { this.logger.warn?.('[Teacher] finishTeacherSession ناموفق: ' + e.message); }
    }

    return { lessonsCount, questionsLearned, tokensUsed, cachedHits, failedTopics, durationMs, log };
  }

  // ── مطالعه یک موضوع: ابتدا کش، سپس AI فشرده ────────────────
  async _studyTopic({ level, topicEntry, month, week, day }) {
    const { topic, sample } = topicEntry;
    const category = level.domain;

    // ۱. آیا قبلاً با اطمینان بالا و به‌صورت کامل (نه فرمت قدیمی فشرده) یاد گرفته شده؟
    // نکته مهم: قبل از این تغییر، فقط confidence چک می‌شد — یعنی درس‌های قدیمیِ کوتاه
    // (فرمت فشردهٔ ~۴۰۰ کاراکتری قبلی) که از قبل confidence بالا داشتند، برای همیشه
    // «کش‌شده» در نظر گرفته می‌شدند و هرگز به فرمت کامل جدید گسترش پیدا نمی‌کردند.
    const existingFact = await this.db.findLearnedFact(category, topic, level.key);
    if (existingFact && existingFact.confidence >= MASTERY_THRESHOLD && (existingFact.fact?.length || 0) >= MIN_FACT_CHARS) {
      await this.db.touchLearnedFact(existingFact.id);
      await this._bumpProgress(level.key, topic, existingFact.confidence, true);
      return {
        fromCache: true, conceptsLearned: 0, tokensUsed: 0,
        summary: `[کش] ${topic} (اطمینان ${Math.round(existingFact.confidence * 100)}٪)`,
      };
    }

    // ۲. نیاز به یادگیری جدید — یک پرامپت فشرده و ساختاریافته بساز
    const prompt = this._buildTeachingPrompt(level, topic, sample, existingFact);
    const systemPrompt = this._teacherSystemPrompt(level);
    let aiResult;
    try {
      aiResult = await this.ai._callQueued(
        [
          { role: 'system', content: systemPrompt },
          { role: 'user',   content: prompt },
        ],
        { temperature: 0.15, maxTokens: MAX_TOKENS_PER_FACT }
      );
      // اگر این سطح به ابزارهایِ اثباتِ دقیق دسترسی دارد (گروه/حلقه/هندسه‌ی
      // دیفرانسیل/آنالیز/توپولوژی/اندازه) و معلم به‌جایِ JSON یک درخواستِ
      // ابزار نوشته، نتیجه‌ی دقیق را بگیر و یک دورِ پیگیریِ محدود بزن تا
      // درسِ نهایی را با همون نتیجه‌ی تأییدشده بنویسد — دقیقاً همون الگویِ
      // _resolveToolCall در dualAI.js، اینجا برایِ خودآموزی هم فعال شد
      if (ADVANCED_TOOL_LEVELS.has(level.key)) {
        const toolFollowUp = await this._resolveTeachingToolCall(aiResult.content, systemPrompt, prompt);
        if (toolFollowUp?.content) {
          aiResult = {
            content: toolFollowUp.content,
            usage: { total_tokens: (aiResult.usage?.total_tokens || 0) + (toolFollowUp.usage?.total_tokens || 0) },
          };
        }
      }
    } catch (err) {
      return {
        fromCache: false, conceptsLearned: 0, tokensUsed: 0,
        summary: `[خطا] ${topic}: ${err.message?.substring(0, 60)}`,
      };
    }

    let tokensUsed = aiResult.usage?.total_tokens || 0;
    let parsed = this._parseTeachingResponse(aiResult.content);
    let crossVerified = false;

    // ۲-ب. در صورت وجود، از Claude به‌عنوان منبع دوم/تأییدکننده مستقل استفاده کن.
    // این کار دقت را بالا می‌برد: اگر Mistral شکست بخورد Claude جایگزین می‌شود،
    // و اگر هر دو مستقلاً یک درس را یاد بگیرند، اطمینان بالاتری ثبت می‌شود.
    if (this.claude?.isAvailable()) {
      try {
        const claudeResult = await this.claude.call(
          [
            { role: 'system', content: this._teacherSystemPrompt(level) },
            { role: 'user', content: prompt },
          ],
          { temperature: 0.15, maxTokens: MAX_TOKENS_PER_FACT }
        );
        tokensUsed += claudeResult.usage?.total_tokens || 0;
        const claudeParsed = this._parseTeachingResponse(claudeResult.content);
        if (claudeParsed) {
          if (!parsed) {
            parsed = claudeParsed;
          } else {
            crossVerified = true;
            // بین دو پاسخ فشرده‌تر و کامل‌تر (fact طولانی‌تر + مثال بیشتر) را نگه دار
            if ((claudeParsed.examples?.length || 0) > (parsed.examples?.length || 0)) {
              parsed = claudeParsed;
            }
          }
        }
      } catch (err) {
        this.logger.warn?.(`[Teacher] Claude فراخوانی ناموفق برای «${topic}»: ${err.message}`);
      }
    }

    if (!parsed) {
      return {
        fromCache: false, conceptsLearned: 0, tokensUsed,
        summary: `[ناموفق] ${topic}: پاسخ قابل تجزیه نبود`,
      };
    }

    // ۳. ذخیره دانش فشرده — این "حافظه دائمی" است که ماه به ماه رشد می‌کند
    // اگر هر دو مدل مستقلاً به همان نتیجه رسیدند، اطمینان بیشتری داده می‌شود.
    try {
      const boost = crossVerified ? 0.35 : 0.25;
      const confidence = Math.min(crossVerified ? 0.97 : 0.95, (existingFact?.confidence || 0.5) + boost);
      const examplesJson = JSON.stringify(parsed.examples || []);

      if (existingFact) {
        // موضوع قبلاً یک ردیف دارد (با اطمینان پایین) — همان ردیف را به‌روز کن،
        // نه یک INSERT جدید (که باعث پراکندگی hitCount/confidence بین چند ردیف می‌شد)
        await this.db.updateLearnedFact(existingFact.id, {
          fact: parsed.fact, latex: parsed.latex || null, examples: examplesJson, confidence, month,
        });
      } else {
        await this.db.saveLearnedFact({
          category, topic, level: level.key,
          fact: parsed.fact, latex: parsed.latex || null, examples: examplesJson, month,
        });
        // به‌روزرسانی confidence مستقیم چون saveLearnedFact فقط hitCount را افزایش می‌دهد
        await this._setFactConfidence(category, topic, level.key, confidence);
      }

      // ۴. درس را هم در جدول curriculum (سابقه روزانه) ثبت کن
      await this.db.saveCurriculumEntry({
        month, week, day, topic, level: level.key, category,
        lessonText: parsed.fact,
        examples: examplesJson,
        tokensCost: tokensUsed,
      });

      return {
        fromCache: false,
        conceptsLearned: parsed.examples?.length ? parsed.examples.length + 1 : 1,
        tokensUsed,
        summary: `[یادگرفته${crossVerified ? '+تأیید Claude' : ''}] ${topic} (اطمینان ${Math.round(confidence * 100)}٪, ${tokensUsed} توکن)`,
      };
    } catch (err) {
      // خطای ذخیره‌سازی نباید کل جلسه/آموزش کامل را متوقف کند —
      // این موضوع را «ناموفق» علامت بزن و به سراغ موضوع بعدی برو
      this.logger.error?.(`[Teacher] خطای ذخیره‌سازی برای «${topic}»: ${err.message}`);
      return {
        fromCache: false, conceptsLearned: 0, tokensUsed,
        summary: `[خطای ذخیره] ${topic}: ${err.message?.substring(0, 60)}`,
      };
    }
  }

  // ── پرامپت سیستم معلم: حالا یک درس کامل کتاب‌درسی می‌خواهد، نه fact فشرده ───
  // چرا تغییر کرد: قبلاً هر موضوع فقط ~۴۰۰ کاراکتر بود که خروجی PDF هر سطح را
  // به ۳-۴ صفحه محدود می‌کرد. کاربر خواسته هر سطح حداقل ~۱۰۰ صفحه باشد،
  // پس اینجا خودِ پایگاه دانش عمیق‌تر می‌شود (نه فقط رندر PDF).
  _teacherSystemPrompt(level) {
    return `You are teaching yourself mathematics as a structured curriculum, level: "${level.fa}" (${level.difficulty}).
Write a COMPLETE, TEXTBOOK-QUALITY lesson on this topic — this is a full study chapter, not a summary or a quick note.
It will be stored permanently as the definitive reference for this topic and rendered as a multi-page PDF chapter,
so it must be long, thorough, and self-contained (a reader with no other source should be able to master the topic from this alone).

OUTPUT FORMAT — STRICT JSON only, no markdown fences, no commentary:
{
  "fact": "<a full lesson in Persian (فارسی), around ${MIN_FACT_CHARS} characters. Structure it with clear sections separated by blank lines, using these headers written in Persian: تعریف و مفهوم (definition/intuition), فرمول‌ها و قضایا (all relevant formulas/theorems, stated precisely), اشتقاق و اثبات (derivation/proof/reasoning behind the key formula, step by step), نکات و اشتباهات رایج (common mistakes and misconceptions students make), و کاربردها (real-world or cross-topic applications). Every section must be substantial — several paragraphs each, not one-liners.>",
  "latex": "<the single most representative LaTeX formula for this concept, or empty string>",
  "examples": [
    {"q": "<example question in Persian, increasing in difficulty across the list>", "a": "<final answer>", "solution": "<step-by-step worked solution in Persian, the key algebraic/logical steps shown explicitly, LaTeX for all math>"}
  ]
}
Rules:
- "examples" must contain exactly 6 fully worked examples, ordered from easy to hard, each with a complete step-by-step "solution" (not just the final answer).
- Use LaTeX (\\( \\) inline, \\[ \\] display) for every formula, inside both "fact" and "solution" fields.
- Do not repeat the question text verbatim inside "fact" — this is standalone reference material.
- No filler, no greetings, no meta-commentary about being an AI — write exactly like a real textbook chapter.
- CRITICAL: you MUST finish the JSON object completely (all 6 examples, closing braces) within your output budget. If you are running low on space, shorten the "fact" text or later example solutions — an INCOMPLETE/truncated JSON response is useless and wastes the whole lesson, so always leave room to close the JSON properly. A complete, slightly shorter lesson is far better than a longer one that gets cut off.
- This is stored permanently and reused without calling you again, so depth and accuracy both matter, but a complete valid JSON response is the top priority.${ADVANCED_TOOL_LEVELS.has(level.key) ? `

${TOOL_INSTRUCTIONS}
EXCEPTION TO "STRICT JSON only" ABOVE: at least one of your 6 examples in a topic like this should be exactly the kind of concrete, computable claim this tool checks (a finite group/ring's axioms, a metric's curvature, a series' convergence, continuity at a point, Cauchy-Riemann, a homeomorphism, a Lebesgue measure) — when you reach that example, PREFER calling the tool over computing it yourself, the same way you'd prefer it for derivative/solve/integral. Don't wait until you're unsure — reach for it proactively. To do so, STOP and output ONLY the tool-call line — nothing else, no partial JSON. You'll get the exact result back and then write the complete JSON lesson in your next turn, incorporating that verified result into the relevant example.` : ''}`;
  }

  // یک دورِ پیگیریِ محدود وقتی معلم به‌جایِ JSON یک [[TOOL:...]] نوشته —
  // دقیقاً همون الگویِ _resolveToolCall در dualAI.js (که برایِ حل‌کردنِ واقعیِ
  // کاربر استفاده می‌شود)، اینجا برایِ جلسه‌ی خودآموزی: نتیجه‌ی دقیق را از
  // SymbolicEngine/advancedProofTools می‌گیرد، به AI برمی‌گرداند، و یک‌بار
  // دیگر می‌خواهد تا درسِ کاملِ JSON را با همون نتیجه‌ی تأییدشده بنویسد.
  // برمی‌گرداند null اگر [[TOOL:...]] نبود یا پیگیری شکست خورد — caller باید
  // با aiResult اصلی (که خودش هم ممکنه parse نشه و «ناموفق» علامت بخوره) ادامه بده
  async _resolveTeachingToolCall(content, systemPrompt, userPrompt) {
    const toolCall = extractAnyToolCall(content);
    if (!toolCall) return null;
    let toolResult;
    try {
      toolResult = await executeToolCall(this.symbolic, toolCall, false);
    } catch { toolResult = null; }
    this.logger.info?.(`[Teacher] 🔧 ابزارِ اثبات خواسته شد: op=${toolCall.op} → ${toolResult?.ok ? '✅ موفق' : '❌ ناموفق'}`);
    const followUpMsgs = [
      { role: 'system', content: systemPrompt },
      { role: 'user',   content: userPrompt },
      { role: 'assistant', content },
      { role: 'user', content: toolResult?.ok
          ? `TOOL RESULT: ${toolCall.op}(${toolResult.summary}) = ${toolResult.result}${toolResult.latex ? ` (LaTeX: ${toolResult.latex})` : ''}. Now write the complete JSON lesson (the strict format required above), incorporating this exact verified result into the relevant example.`
          : `TOOL ERROR: could not compute ${toolCall.op}(${toolResult?.summary || toolCall.raw}) exactly${toolResult?.error ? ` (${toolResult.error})` : ''}. Work that example out yourself carefully instead, and write the complete JSON lesson now.` },
    ];
    try {
      return await this.ai._callQueued(followUpMsgs, { temperature: 0.15, maxTokens: MAX_TOKENS_PER_FACT });
    } catch (e) {
      this.logger.warn?.(`[Teacher] پیگیریِ ابزار شکست خورد: ${e.message}`);
      return null;
    }
  }

  _buildTeachingPrompt(level, topic, sample, existingFact) {
    if (existingFact) {
      // مرور تقویتی/عمیق‌سازی — یا اطمینان قبلی پایین بوده، یا درس قبلی خیلی کوتاه بوده
      return `Topic: ${topic}
Previous lesson (confidence ${Math.round(existingFact.confidence * 100)}%, length ${existingFact.fact?.length || 0} chars):
${(existingFact.fact || '').substring(0, 500)}...

This lesson is not strong/complete/long enough. Rewrite it as a FULL textbook chapter following the required structure —
clearer, more rigorous, more general, and MUCH longer (at least ${MIN_FACT_CHARS} characters), with at least 8 full worked examples.
Reference question type: ${sample}
Respond with the strict JSON format only.`;
    }
    return `Topic: ${topic}
Reference question type: ${sample}
Write the full textbook chapter for this topic now, following the required structure and length. Respond with the strict JSON format only.`;
  }

  // ── تجزیه پاسخ JSON با fallback های امن ─────────────────────
  // نکته: با محتوای طولانی (چند هزار کاراکتر + ۶ مثال کامل)، حتی با سقف توکن بالاتر
  // امکان truncation باز هم وجود دارد. قبلاً یک truncation یعنی از دست رفتن کامل
  // توکن‌های مصرف‌شده بود (۵۶٬۴۴۶ توکن برای هیچ، در یک جلسهٔ واقعی) — حالا قبل از
  // انصراف کامل، تلاش می‌کنیم JSON بریده‌شده را ترمیم کنیم.
  _parseTeachingResponse(content) {
    const cleaned = content.trim()
      .replace(/^```json?\s*/im, '')
      .replace(/\s*```\s*$/im, '')
      .replace(/^[^{]*/, '');
    // پیدا شد ۲۰۲۶-۰۹-۰۷ (همون باگی که توی lessonReviewer.js پیدا و رفع شد):
    // سیستم‌پرامپتِ این فایل صراحتاً از مدل می‌خواد همه‌جایِ "fact"/"solution"
    // از LaTeXِ خام (\(، \[، \frac، ...) استفاده کنه — یعنی این فایل حتی
    // بیشتر از lessonReviewer در معرضِ همون باگه: بک‌اسلش‌هایِ درست‌اسکیپ‌نشده
    // JSON.parse رو می‌شکنن و یه درسِ کاملاً معتبر رو به «ناموفق» تبدیل می‌کنن.
    // نسخه‌ی اولِ همین فیکس هم خودش یه باگِ بدتر داشت: \times/\frac/\right
    // رو (چون \t\f\r رو escapeِ تک‌کاراکتریِ واقعی می‌دید) به یه کاراکترِ
    // کنترلی+بقیه‌ی حروف تبدیل می‌کرد، و جفتِ از-قبل-معتبرِ «\\» رو هم
    // اشتباهی می‌شکست (چون هر بک‌اسلش رو جدا-جدا با لوک‌اِهد چک می‌کرد، نه
    // یک‌جا). راه‌حل: با matchِ کاملِ escapeِ معتبر (۲ یا ۶ کاراکتری) یه‌جا
    // مصرفش کن تا دوباره دیده نشه
    const fixEscapes = (s) => s.replace(
      /\\u[0-9a-fA-F]{4}|\\["\\/]|\\[bfnrt](?![a-zA-Z])|\\/g,
      (m) => (m.length > 1 ? m : '\\\\')
    );

    try {
      const parsed = JSON.parse(fixEscapes(cleaned.replace(/[^}]*$/, '')));
      const normalized = this._normalizeTeachingResult(parsed);
      if (normalized) return normalized;
    } catch { /* ادامه بده به ترمیم */ }

    try {
      const repaired = this._repairTruncatedJson(cleaned);
      if (repaired) {
        const parsed = JSON.parse(fixEscapes(repaired));
        const normalized = this._normalizeTeachingResult(parsed);
        if (normalized) return normalized;
      }
    } catch { /* ادامه بده به آخرین راه */ }

    // آخرین راه: حتی اگر ساختار JSON قابل ترمیم نبود، حداقل فیلد "fact" را نجات بده
    const factMatch = cleaned.match(/"fact"\s*:\s*"((?:[^"\\]|\\.)*)"/);
    if (factMatch) {
      return this._normalizeTeachingResult({
        fact: factMatch[1].replace(/\\"/g, '"').replace(/\\n/g, '\n'),
        latex: '', examples: [],
      });
    }
    return null;
  }

  _normalizeTeachingResult(parsed) {
    if (!parsed?.fact || typeof parsed.fact !== 'string') return null;
    return {
      fact: parsed.fact.substring(0, FACT_CHAR_CAP),
      latex: typeof parsed.latex === 'string' ? parsed.latex.substring(0, 500) : '',
      examples: Array.isArray(parsed.examples)
        ? parsed.examples.slice(0, 10).map(e => ({
            q: typeof e?.q === 'string' ? e.q.substring(0, 500) : '',
            a: typeof e?.a === 'string' ? e.a.substring(0, 500) : '',
            solution: typeof e?.solution === 'string' ? e.solution.substring(0, 2000) : '',
          }))
        : [],
    };
  }

  // ── ترمیم JSON بریده‌شده به‌خاطر قطع‌شدن خروجی مدل (rate limit/max_tokens) ──
  // براکت‌ها/آکولادهای باز مانده را با یک پشته دنبال می‌کند و در پایان به ترتیب
  // معکوس می‌بندد؛ اگر وسط یک رشته قطع شده باشد، رشته را هم می‌بندد.
  _repairTruncatedJson(json) {
    const stack = [];
    let inString = false, escape = false;
    for (const ch of json) {
      if (escape) { escape = false; continue; }
      if (ch === '\\') { escape = true; continue; }
      if (ch === '"') { inString = !inString; continue; }
      if (inString) continue;
      if (ch === '{') stack.push('}');
      else if (ch === '[') stack.push(']');
      else if (ch === '}' || ch === ']') stack.pop();
    }
    if (stack.length === 0 && !inString) return null; // از قبل کامل بوده — ترمیم لازم/ممکن نیست
    let repaired = json;
    if (inString) repaired += '"';
    repaired = repaired.replace(/,\s*$/, '');
    repaired += stack.reverse().join('');
    return repaired;
  }

  // ── تنظیم دستی confidence (چون UPSERT فقط hitCount را دست می‌زند) ──
  async _setFactConfidence(category, topic, level, confidence) {
    try {
      this.db._getStatement(
        'UPDATE learned_facts SET confidence=? WHERE category=? AND topic=? AND level=?'
      ).run(confidence, category, topic, level);
    } catch { /* جدول ممکنه آماده نباشه در محیط تست */ }
  }

  // ── ردیابی پیشرفت موضوع (برای ارتقای سطح) ───────────────────
  async _bumpProgress(levelKey, topic, confidence, fromCache) {
    // به‌جای جدول جداگانه، از learned_facts.hitCount + confidence خود استفاده می‌کنیم
    // این تابع جای گسترش آینده است (مثلاً جدول جداگانه progress)
    return { levelKey, topic, confidence, fromCache };
  }

  // ── بررسی اینکه آیا سطح فعلی "تسلط" یافته و باید ارتقا یابد ──
  async _evaluateMasteryAndMaybeAdvance(level) {
    const topics = getTopicsForLevel(level.key);
    let masteredCount = 0;
    const scores = [];

    for (const t of topics) {
      const fact = await this.db.findLearnedFact(level.domain, t.topic, level.key);
      if (fact) {
        scores.push(fact.confidence);
        if (fact.confidence >= MASTERY_THRESHOLD && fact.hitCount >= MIN_REVIEWS_FOR_MASTERY - 1) {
          masteredCount++;
        }
      } else {
        scores.push(0);
      }
    }

    const avgConfidence = scores.length ? scores.reduce((a, b) => a + b, 0) / scores.length : 0;
    const masteryRatio = topics.length ? masteredCount / topics.length : 0;

    if (masteryRatio >= 0.8 && avgConfidence >= MASTERY_THRESHOLD) {
      const next = getNextLevel(level.key);
      if (next.key !== level.key) {
        await this._setCurrentLevelKey(next.key);
        return {
          advanced: true, newLevel: next,
          summary: `🎓 سطح "${level.fa}" تکمیل شد (${Math.round(masteryRatio * 100)}٪ تسلط) → ارتقا به "${next.fa}"`,
        };
      }
      return { advanced: false, summary: `🏆 بالاترین سطح (${level.fa}) با تسلط ${Math.round(masteryRatio * 100)}٪ حفظ شد` };
    }

    return {
      advanced: false,
      summary: `📊 سطح "${level.fa}": تسلط ${Math.round(masteryRatio * 100)}٪، اطمینان میانگین ${Math.round(avgConfidence * 100)}٪`,
    };
  }

  // ── سطح فعلی را از تنظیمات بخوان (یا با سطح ۱ شروع کن) ──────
  async _getCurrentLevel() {
    const key = await this._getCurrentLevelKey();
    return getLevelByKey(key);
  }

  async _getCurrentLevelKey() {
    try {
      const row = this.db._getStatement(
        "SELECT data FROM settings WHERE id='teacher_current_level'"
      ).get();
      if (row?.data) return row.data;
    } catch { /* جدول settings ممکنه فرق داشته باشه */ }
    return LEVELS[0].key;
  }

  async _setCurrentLevelKey(key) {
    try {
      // this._now() (not this.db._now()) was a bug: TeacherService never defines
      // _now(), so this threw TypeError on every call and was silently swallowed
      // below — the level never actually advanced past whatever it was when this
      // was introduced, even though every session log claimed it had.
      this.db._getStatement(`
        INSERT INTO settings (id, data, updatedAt) VALUES ('teacher_current_level', ?, ?)
        ON CONFLICT(id) DO UPDATE SET data=excluded.data, updatedAt=excluded.updatedAt
      `).run(key, this.db._now());
    } catch (err) {
      // اگر settings ساختار متفاوتی داشت رد شو، ولی حداقل لاگ کن —
      // یک catch کاملاً بی‌صدا دقیقاً همین باگ (this._now) را هفته‌ها مخفی نگه داشت
      this.logger.error?.(`[Teacher] _setCurrentLevelKey("${key}") failed: ${err.message}`);
    }
  }

  // ── گزارش کامل پیشرفت برای پنل ادمین ────────────────────────
  async getProgressReport() {
    const currentLevel = await this._getCurrentLevel();
    const levelIndex = LEVELS.findIndex(l => l.key === currentLevel.key);
    const factsStats = await this.db.getLearnedFactsStats();
    const sessionStats = await this.db.getSessionStats();
    const curriculumStats = await this.db.getCurriculumStats();
    const byCategory = await this.db.getFactsByCategory();
    const recentSessions = await this.db.getRecentSessions(14);

    const levelProgress = [];
    for (const lvl of LEVELS) {
      const topics = getTopicsForLevel(lvl.key);
      let masteredCount = 0, totalConf = 0, n = 0;
      for (const t of topics) {
        const fact = await this.db.findLearnedFact(lvl.domain, t.topic, lvl.key);
        if (fact) {
          totalConf += fact.confidence;
          n++;
          if (fact.confidence >= MASTERY_THRESHOLD) masteredCount++;
        }
      }
      levelProgress.push({
        key: lvl.key, fa: lvl.fa, difficulty: lvl.difficulty,
        totalTopics: topics.length,
        studiedTopics: n,
        masteredTopics: masteredCount,
        avgConfidence: n ? totalConf / n : 0,
        isCurrent: lvl.key === currentLevel.key,
        isPast: LEVELS.findIndex(l => l.key === lvl.key) < levelIndex,
      });
    }

    return {
      currentLevel: { key: currentLevel.key, fa: currentLevel.fa, index: levelIndex + 1, total: LEVELS.length },
      facts: factsStats,
      sessions: sessionStats,
      curriculum: curriculumStats,
      byCategory,
      recentSessions,
      levelProgress,
    };
  }

  // ── کمکی‌ها ───────────────────────────────────────────────
  _today() {
    return new Date().toISOString().split('T')[0];
  }

  _calendarPosition() {
    const start = new Date('2026-01-01T00:00:00Z'); // مبدأ دلخواه برای شمارش ماه/هفته/روز برنامه
    const now = new Date();
    const diffDays = Math.max(0, Math.floor((now - start) / 86400000));
    const month = Math.floor(diffDays / 30) + 1;
    const week = Math.floor((diffDays % 30) / 7) + 1;
    const day = (diffDays % 7) + 1;
    return { month: Math.min(month, 12), week: Math.min(week, 4), day: Math.min(day, 7) };
  }

  _sleep(ms) {
    return new Promise(r => setTimeout(r, ms));
  }
}

export default TeacherService;
