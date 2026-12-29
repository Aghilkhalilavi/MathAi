// src/community/seImportDb.js
// ════════════════════════════════════════════════════════════════
// دانلودِ موضوعی/تدریجیِ Math StackExchange — به‌درخواستِ صریحِ کاربر
// (۲۰۲۶-۰۹-۰۹). سوالات/جواب‌هایِ پذیرفته‌شده‌ی هر تگ در همان جدولِ
// community_questions/community_answers (پرسش‌وپاسخِ عمومیِ سایت) ذخیره
// می‌شوند — دقیقاً همان جایی که import قبلی هم رفته بود — با چند ستونِ
// اضافه‌یِ ردیابیِ منبع (sourceSeId/sourceTag/sourceScore/sourceUrl/
// sourceUpdatedAt) برایِ dedup و «به‌روزرسانیِ تدریجی». به‌عنوانِ mixin
// روی DatabaseManager اضافه می‌شود (همان الگویِ community/communityDb.js).
// ════════════════════════════════════════════════════════════════

const SE_IMPORT_EMAIL = 'stackexchange-import@system.local';
const SE_IMPORT_NAME = 'Math Stack Exchange (imported)';

export function attachSeImportMethods(db) {
  // ── حسابِ synthetic مشترکِ همه‌ی importها — یک‌بار ساخته می‌شود، بعد
  // همیشه همان استفاده می‌شود (نه یک حسابِ جدید به‌ازایِ هر import) ──
  db.getOrCreateSeImportUser = async function () {
    const existing = await this.getUserByEmail(SE_IMPORT_EMAIL);
    if (existing) return existing;
    return this.createUser({ email: SE_IMPORT_EMAIL, name: SE_IMPORT_NAME });
  };

  db.findCommunityQuestionBySourceId = async function (sourceSeId) {
    return this._getStatement('SELECT * FROM community_questions WHERE sourceSeId = ?').get(String(sourceSeId)) ?? null;
  };

  // ثبت/به‌روزرسانیِ یک سوالِ importشده — اگر قبلاً با همین sourceSeId
  // وجود داشت، فقط فیلدهایِ تغییرپذیر (امتیاز/updatedAt) به‌روز می‌شوند
  db.upsertImportedQuestion = async function ({ sourceSeId, tag, title, body, score, url, sourceUpdatedAt, userId }) {
    const existing = await this.findCommunityQuestionBySourceId(sourceSeId);
    const now = this._now();
    if (existing) {
      this._getStatement(`
        UPDATE community_questions SET title = ?, body = ?, sourceScore = ?, sourceUpdatedAt = ?, updatedAt = ?
        WHERE id = ?
      `).run(title, body, score, sourceUpdatedAt, now, existing.id);
      return existing.id;
    }
    const id = this._genId();
    this._getStatement(`
      INSERT INTO community_questions
        (id, userId, authorName, title, body, status, answerCount, createdAt, updatedAt,
         sourceSeId, sourceTag, sourceScore, sourceUrl, sourceUpdatedAt)
      VALUES (?,?,?,?,?, 'open', 0, ?, ?, ?,?,?,?,?)
    `).run(id, userId, SE_IMPORT_NAME, title, body, now, now, String(sourceSeId), tag, score, url, sourceUpdatedAt);
    return id;
  };

  db.findCommunityAnswerBySourceId = async function (sourceSeId) {
    return this._getStatement('SELECT * FROM community_answers WHERE sourceSeId = ?').get(String(sourceSeId)) ?? null;
  };

  // ثبت/به‌روزرسانیِ پاسخِ پذیرفته‌شده و علامت‌گذاریِ سوال به‌عنوانِ answered
  db.upsertImportedAnswer = async function ({ questionId, sourceSeId, userId, body, score }) {
    const now = this._now();
    const existing = await this.findCommunityAnswerBySourceId(sourceSeId);
    let answerId;
    if (existing) {
      this._getStatement('UPDATE community_answers SET body = ?, sourceScore = ? WHERE id = ?').run(body, score, existing.id);
      answerId = existing.id;
    } else {
      answerId = this._genId();
      this._getStatement(`
        INSERT INTO community_answers (id, questionId, userId, authorName, body, isAccepted, createdAt, sourceSeId, sourceScore)
        VALUES (?,?,?,?,?, 1, ?, ?, ?)
      `).run(answerId, questionId, userId, SE_IMPORT_NAME, body, now, String(sourceSeId), score);
      this._getStatement(`
        UPDATE community_questions SET status = 'answered', acceptedAnswerId = ?, answerCount = answerCount + 1, updatedAt = ? WHERE id = ?
      `).run(answerId, now, questionId);
    }
    return answerId;
  };

  // ── ردیابیِ آخرین sync هر تگ — برایِ «به‌روزرسانیِ تدریجی» ──
  db.getSeImportState = async function (tag) {
    return this._getStatement('SELECT * FROM se_import_state WHERE tag = ?').get(tag) ?? null;
  };

  db.setSeImportState = async function (tag, { lastSyncAt, importedDelta = 0 }) {
    const now = this._now();
    const existing = await this.getSeImportState(tag);
    if (existing) {
      this._getStatement(`
        UPDATE se_import_state SET lastSyncAt = ?, totalImported = totalImported + ?, lastRunAt = ? WHERE tag = ?
      `).run(lastSyncAt, importedDelta, now, tag);
    } else {
      this._getStatement(`
        INSERT INTO se_import_state (tag, lastSyncAt, totalImported, lastRunAt) VALUES (?,?,?,?)
      `).run(tag, lastSyncAt, importedDelta, now);
    }
  };

  db.listSeImportStates = async function () {
    return this._getStatement('SELECT * FROM se_import_state ORDER BY lastRunAt DESC').all();
  };

  return db;
}

export default attachSeImportMethods;
