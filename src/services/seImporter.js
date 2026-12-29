// src/services/seImporter.js
// ════════════════════════════════════════════════════════════════
// دانلودِ موضوعی/تدریجیِ Math StackExchange — به‌درخواستِ صریحِ کاربر
// (۲۰۲۶-۰۹-۰۹). با API رسمیِ Stack Exchange (بدونِ کلید، در سهمیه‌ی رایگان)
// سوالاتِ یک تگ/موضوعِ خاص (نه کلِ سایت — که با نرخِ محدودِ API غیرممکنه)
// را می‌گیرد، فقط پذیرفته‌شده‌ها را نگه می‌دارد، و در community_questions/
// community_answers ذخیره می‌کند. حالتِ «به‌روزرسانی» فقط سوالاتِ جدیدتر از
// آخرین sync (ذخیره‌شده در se_import_state) را دوباره می‌گیرد.
// ════════════════════════════════════════════════════════════════

const safeFetch = typeof fetch === 'function' ? fetch : () => Promise.reject(new Error('fetch not available'));

function htmlToText(html) {
  return String(html || '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&gt;/g, '>').replace(/&lt;/g, '<').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/\s+/g, ' ').trim();
}

function isoToUnix(iso) {
  const t = iso ? Date.parse(iso) : NaN;
  return Number.isFinite(t) ? Math.floor(t / 1000) : null;
}

export class SeImporter {
  constructor({ db }) {
    this.db = db;
  }

  // tag: نامِ تگِ StackExchange (مثلاً "integration"، "calculus"، "abstract-algebra")
  // incremental: true → فقط جدیدتر از آخرین sync؛ false → دانلودِ اولیه بر اساسِ بیشترین امتیاز
  async importTag({ tag, max = 50, minScore = 5, incremental = false }) {
    if (!tag || typeof tag !== 'string') throw new Error('تگ الزامی است');
    const pagesize = Math.min(Math.max(Number(max) || 50, 1), 100);

    let url = `https://api.stackexchange.com/2.3/questions?site=math&filter=withbody&pagesize=${pagesize}&tagged=${encodeURIComponent(tag)}`;
    let sinceUnix = null;
    if (incremental) {
      const state = await this.db.getSeImportState(tag);
      sinceUnix = isoToUnix(state?.lastSyncAt);
      url += `&sort=activity&order=asc${sinceUnix ? `&min=${sinceUnix}` : ''}`;
    } else {
      url += `&sort=votes&order=desc`;
    }

    const res = await safeFetch(url, { headers: { 'User-Agent': 'MathSolverBot/1.0' } });
    if (!res.ok) throw new Error(`Stack Exchange API: HTTP ${res.status}`);
    const data = await res.json();
    if (data.error_id) throw new Error(`Stack Exchange API error: ${data.error_message || data.error_id}`);

    const questions = (data.items || []).filter(q => q.accepted_answer_id && q.score >= minScore);
    if (!questions.length) {
      await this.db.setSeImportState(tag, { lastSyncAt: new Date().toISOString(), importedDelta: 0 });
      return { imported: 0, skipped: (data.items || []).length, quotaRemaining: data.quota_remaining };
    }

    // گرفتنِ همه‌ی پاسخ‌هایِ پذیرفته‌شده در یک درخواستِ batch (نه یکی‌یکی) —
    // API از چند id با «;» جدا در یک مسیر پشتیبانی می‌کند، مصرفِ سهمیه را
    // از N درخواست به ۱ درخواست کاهش می‌دهد
    const answerIds = questions.map(q => q.accepted_answer_id).join(';');
    const aRes = await safeFetch(
      `https://api.stackexchange.com/2.3/answers/${answerIds}?site=math&filter=withbody&pagesize=100`,
      { headers: { 'User-Agent': 'MathSolverBot/1.0' } }
    );
    const aData = aRes.ok ? await aRes.json() : { items: [] };
    const answerById = new Map((aData.items || []).map(a => [a.answer_id, a]));

    const importUser = await this.db.getOrCreateSeImportUser();
    let imported = 0;
    let latestActivity = sinceUnix || 0;

    for (const q of questions) {
      const answer = answerById.get(q.accepted_answer_id);
      if (!answer?.body) continue; // بدونِ متنِ پاسخ، ارزشی برایِ ذخیره ندارد — fail-open، رد شو

      const questionId = await this.db.upsertImportedQuestion({
        sourceSeId: q.question_id,
        tag,
        title: htmlToText(q.title),
        body: htmlToText(q.body),
        score: q.score,
        url: q.link,
        sourceUpdatedAt: new Date(q.last_activity_date * 1000).toISOString(),
        userId: importUser.id,
      });
      await this.db.upsertImportedAnswer({
        questionId,
        sourceSeId: answer.answer_id,
        userId: importUser.id,
        body: htmlToText(answer.body),
        score: answer.score,
      });
      imported++;
      if (q.last_activity_date > latestActivity) latestActivity = q.last_activity_date;
    }

    await this.db.setSeImportState(tag, {
      lastSyncAt: new Date((latestActivity || Math.floor(Date.now() / 1000)) * 1000).toISOString(),
      importedDelta: imported,
    });

    return {
      imported, skipped: questions.length - imported,
      quotaRemaining: data.quota_remaining, hasMore: !!data.has_more,
    };
  }
}

export default SeImporter;
