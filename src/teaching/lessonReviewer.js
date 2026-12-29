// src/teaching/lessonReviewer.js
// ════════════════════════════════════════════════════════════════
// داور خودکار درس‌های کاربران — Mistral صحت ریاضی و کیفیت آموزشی
// هر «درس» ارسالی کاربر را بررسی می‌کند:
//   ۱. آیا از نظر ریاضی صحیح است؟
//   ۲. آیا واقعاً یک نکته/مفهوم آموزنده است (نه اسپم/بی‌ربط)؟
//   ۳. اگر تأیید شد، آن را به یک "fact" فشرده و قابل‌استفاده
//      برای solve()/explain() سایر کاربران تبدیل می‌کند.
// طراحی فشرده: کل داوری در یک تماس API با JSON خروجی انجام می‌شود
// ════════════════════════════════════════════════════════════════

const REVIEW_MAX_TOKENS = 500;
const APPROVAL_THRESHOLD = 0.65; // امتیاز ۰ تا ۱ — کمتر از این رد می‌شود

export class LessonReviewer {
  /**
   * @param {object} opts
   * @param {import('../aiProcessor.js').AIProcessor} opts.ai
   * @param {object} opts.db - DatabaseManager با متدهای lessonsDb attach شده
   * @param {object} [opts.logger]
   */
  constructor({ ai, db, logger = console }) {
    this.ai = ai;
    this.db = db;
    this.logger = logger;
  }

  // ── نقطه ورود: یک درس کاربر را داوری و در صورت تأیید منتشر کن ──
  async reviewLesson(lessonId) {
    const lesson = await this.db.getUserLesson(lessonId);
    if (!lesson) throw new Error('درس یافت نشد');
    if (lesson.status !== 'pending') {
      return { ok: true, alreadyReviewed: true, status: lesson.status };
    }

    let verdict;
    try {
      verdict = await this._judgeWithMistral(lesson);
    } catch (err) {
      this.logger.error?.('[LessonReviewer] خطا در داوری:', err.message);
      await this.db.updateLessonReview(lessonId, {
        status: 'rejected',
        reviewVerdict: `خطای فنی در داوری: ${err.message?.substring(0, 150)}`,
        reviewScore: 0,
      });
      return { ok: false, status: 'rejected', reason: 'review_error', error: err.message };
    }

    const approved = verdict.score >= APPROVAL_THRESHOLD && verdict.isCorrect;

    if (!approved) {
      await this.db.updateLessonReview(lessonId, {
        status: 'rejected',
        reviewVerdict: verdict.reasonFa || 'رد شد توسط داور Mistral',
        reviewScore: verdict.score,
      });
      return { ok: true, status: 'rejected', verdict };
    }

    // تأیید شد — به دانش مشترک اضافه کن
    await this.db.updateLessonReview(lessonId, {
      status: 'approved',
      reviewVerdict: verdict.reasonFa || 'تأیید شد',
      reviewScore: verdict.score,
    });

    const sharedId = await this.db.addSharedKnowledge({
      lessonId: lesson.id,
      authorUserId: lesson.userId,
      authorName: lesson.authorName,
      topic: verdict.topic || lesson.title,
      category: verdict.category || lesson.category,
      difficulty: verdict.difficulty || lesson.difficulty,
      fact: verdict.compressedFact,
      latex: verdict.latex || lesson.latex || '',
      examples: verdict.examples || [],
    });

    this.logger.info?.(`[LessonReviewer] ✅ درس "${lesson.title}" تأیید و منتشر شد (امتیاز ${verdict.score})`);

    return { ok: true, status: 'approved', verdict, sharedKnowledgeId: sharedId };
  }

  // ── فراخوانی Mistral به‌عنوان داور ───────────────────────────
  async _judgeWithMistral(lesson) {
    const systemPrompt = `You are a strict but fair mathematics judge reviewing a lesson submitted by a user to teach an AI system.
Your job: verify mathematical correctness, check it's genuinely educational (not spam/off-topic/duplicate trivia), and compress it into reusable knowledge.

OUTPUT FORMAT — STRICT JSON only, no markdown fences, no commentary:
{
  "isCorrect": true/false,
  "score": <0.0 to 1.0 — overall quality+correctness score>,
  "reasonFa": "<one short sentence in Persian explaining your verdict>",
  "topic": "<canonical topic name in Persian, max 60 chars>",
  "category": "<one of: school, general, pure, applied, financial, olympiad>",
  "difficulty": "<one of: beginner, intermediate, advanced>",
  "compressedFact": "<if approved: rewrite the lesson as one dense, accurate, reusable Persian paragraph, max 400 chars. If rejected, leave empty string.>",
  "latex": "<the single most representative LaTeX formula, or empty string>",
  "examples": [{"q": "<short example question in Persian>", "a": "<short final answer only>"}]
}
Rules:
- Reject (isCorrect:false, score<0.5) if: mathematically wrong, nonsensical, spam, not actually math, or a near-duplicate of common knowledge stated incorrectly.
- A correct but very basic fact (e.g. "2+2=4") still scores low (~0.3) for "genuinely useful" — reserve high scores (>0.7) for facts that add real reusable value.
- "examples" must have 0-2 short items, only if approved.
- Be skeptical: users may submit incorrect math by mistake or intentionally.`;

    const userPrompt = `LESSON TITLE: ${lesson.title}
CATEGORY (user-suggested): ${lesson.category}
DIFFICULTY (user-suggested): ${lesson.difficulty}
CONTENT:
${lesson.content}
${lesson.latex ? `\nLATEX (user-supplied): ${lesson.latex}` : ''}

Review this lesson now. Respond with the strict JSON format only.`;

    const { content, usage } = await this.ai._callQueued(
      [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userPrompt },
      ],
      { temperature: 0.1, maxTokens: REVIEW_MAX_TOKENS }
    );

    const parsed = this._parseVerdict(content);
    if (!parsed) throw new Error('پاسخ داور قابل تجزیه نبود');
    parsed.tokensUsed = usage?.total_tokens || 0;
    return parsed;
  }

  _parseVerdict(content) {
    try {
      let json = content.trim()
        .replace(/^```json?\s*/im, '')
        .replace(/\s*```\s*$/im, '')
        .replace(/^[^{]*/, '')
        .replace(/[^}]*$/, '');
      // پیدا شد ۲۰۲۶-۰۹-۰۷ در تستِ زنده: داور وقتی درسِ کاربر فرمولِ LaTeX
      // داره (مثلِ \left(\frac{...})، همون بک‌اسلش‌هایِ خام رو توی مقدارِ
      // «latex»/«compressedFact» برمی‌گردونه که JSON.parse رو می‌شکنه —
      // همون باگی که قبلاً توی dualAI.js._fixBadJsonEscapes پیدا و رفع شد،
      // ولی این پارسرِ جداگانه اون فیکس رو نداشت. نسخه‌ی اولِ همین فیکس هم
      // خودش یه باگِ بدتر داشت (\times/\frac/\right رو به‌جایِ نگه‌داشتن با
      // یه کاراکترِ کنترلی جایگزین می‌کرد، و جفتِ از-قبل-معتبرِ «\\» رو هم
      // اشتباهی می‌شکست) — همون فیکسِ نهاییِ dualAI.js (match کاملِ escapeِ
      // معتبر، نه فقط لوک‌اِهد) اینجا هم اعمال شده
      json = json.replace(
        /\\u[0-9a-fA-F]{4}|\\["\\/]|\\[bfnrt](?![a-zA-Z])|\\/g,
        (m) => (m.length > 1 ? m : '\\\\')
      );
      const parsed = JSON.parse(json);
      if (typeof parsed.isCorrect !== 'boolean' || typeof parsed.score !== 'number') return null;
      return {
        isCorrect: parsed.isCorrect,
        score: Math.max(0, Math.min(1, parsed.score)),
        reasonFa: String(parsed.reasonFa || '').substring(0, 300),
        topic: String(parsed.topic || '').substring(0, 80),
        category: ['school', 'general', 'pure', 'applied', 'financial', 'olympiad'].includes(parsed.category) ? parsed.category : 'general',
        difficulty: ['beginner', 'intermediate', 'advanced'].includes(parsed.difficulty) ? parsed.difficulty : 'intermediate',
        compressedFact: String(parsed.compressedFact || '').substring(0, 600),
        latex: String(parsed.latex || '').substring(0, 300),
        examples: Array.isArray(parsed.examples) ? parsed.examples.slice(0, 2) : [],
      };
    } catch {
      return null;
    }
  }
}

export default LessonReviewer;
