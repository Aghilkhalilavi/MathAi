// src/community/communityDb.js
// ════════════════════════════════════════════════════════════════
// لایه دیتابیس برای «پرسش و پاسخ اجتماعی» — کاربران مسئله می‌گذارند،
// کاربران دیگر (نه AI) جواب می‌دهند، صاحب سوال یک جواب را می‌پذیرد.
// شبیه math.stackexchange.com، کاملاً جدا از مسیر حل با AI.
// به‌عنوان mixin روی DatabaseManager اضافه می‌شود (همان الگوی
// teaching/lessonsDb.js).
// ════════════════════════════════════════════════════════════════

export function attachCommunityMethods(db) {
  // ── ثبت سوال جدید ────────────────────────────────────────────
  db.createCommunityQuestion = async function ({ userId, authorName, title, body, image = null, attachmentType = null }) {
    const id = this._genId();
    const now = this._now();
    this._getStatement(`
      INSERT INTO community_questions (id, userId, authorName, title, body, image, attachmentType, status, answerCount, createdAt, updatedAt)
      VALUES (?,?,?,?,?,?,?, 'open', 0, ?, ?)
    `).run(id, userId, authorName, title, body, image, attachmentType, now, now);
    return id;
  };

  db.getCommunityQuestion = async function (id) {
    return this._getStatement('SELECT * FROM community_questions WHERE id = ?').get(id) ?? null;
  };

  db.getCommunityQuestions = async function ({ page = 1, limit = 20, status = null } = {}) {
    const offset = (page - 1) * limit;
    let items, total;
    if (status) {
      items = this._getStatement(`
        SELECT * FROM community_questions WHERE status = ? ORDER BY createdAt DESC LIMIT ? OFFSET ?
      `).all(status, limit, offset);
      ({ total } = this._getStatement('SELECT COUNT(*) as total FROM community_questions WHERE status = ?').get(status));
    } else {
      items = this._getStatement(`
        SELECT * FROM community_questions ORDER BY createdAt DESC LIMIT ? OFFSET ?
      `).all(limit, offset);
      ({ total } = this._getStatement('SELECT COUNT(*) as total FROM community_questions').get());
    }
    return { items, total };
  };

  db.getCommunityQuestionsByUser = async function (userId, { page = 1, limit = 20 } = {}) {
    const offset = (page - 1) * limit;
    const items = this._getStatement(`
      SELECT * FROM community_questions WHERE userId = ? ORDER BY createdAt DESC LIMIT ? OFFSET ?
    `).all(userId, limit, offset);
    const { total } = this._getStatement('SELECT COUNT(*) as total FROM community_questions WHERE userId = ?').get(userId);
    return { items, total };
  };

  db.deleteCommunityQuestion = async function (id, requestingUserId) {
    const q = await this.getCommunityQuestion(id);
    if (!q || q.userId !== requestingUserId) return false;
    this._getStatement('DELETE FROM community_questions WHERE id = ?').run(id); // answers cascade via FK
    return true;
  };

  db.updateCommunityQuestion = async function (id, requestingUserId, { title, body }) {
    const q = await this.getCommunityQuestion(id);
    if (!q || q.userId !== requestingUserId) return false;
    this._getStatement('UPDATE community_questions SET title = ?, body = ?, updatedAt = ? WHERE id = ?')
      .run(title ?? q.title, body ?? q.body, this._now(), id);
    return true;
  };

  // ── پاسخ‌ها ───────────────────────────────────────────────────
  db.createCommunityAnswer = async function ({ questionId, userId, authorName, body, image = null, attachmentType = null }) {
    const question = await this.getCommunityQuestion(questionId);
    if (!question) return null;
    const id = this._genId();
    const now = this._now();
    this._getStatement(`
      INSERT INTO community_answers (id, questionId, userId, authorName, body, image, attachmentType, isAccepted, createdAt)
      VALUES (?,?,?,?,?,?,?, 0, ?)
    `).run(id, questionId, userId, authorName, body, image, attachmentType, now);
    this._getStatement(`
      UPDATE community_questions SET answerCount = answerCount + 1, updatedAt = ? WHERE id = ?
    `).run(now, questionId);
    return id;
  };

  db.getCommunityAnswer = async function (id) {
    return this._getStatement('SELECT * FROM community_answers WHERE id = ?').get(id) ?? null;
  };

  // پاسخ پذیرفته‌شده (اگر باشد) اول، بقیه به ترتیب قدیمی‌ترین اول
  db.getCommunityAnswers = async function (questionId) {
    return this._getStatement(`
      SELECT * FROM community_answers WHERE questionId = ? ORDER BY isAccepted DESC, createdAt ASC
    `).all(questionId);
  };

  // فقط صاحب سوال می‌تواند یک پاسخ را «پذیرفته‌شده» علامت بزند
  db.acceptCommunityAnswer = async function (questionId, answerId, requestingUserId) {
    const question = await this.getCommunityQuestion(questionId);
    if (!question || question.userId !== requestingUserId) return false;
    const answer = await this.getCommunityAnswer(answerId);
    if (!answer || answer.questionId !== questionId) return false;

    const now = this._now();
    this._getStatement('UPDATE community_answers SET isAccepted = 0 WHERE questionId = ?').run(questionId);
    this._getStatement('UPDATE community_answers SET isAccepted = 1 WHERE id = ?').run(answerId);
    this._getStatement(`
      UPDATE community_questions SET status = 'answered', acceptedAnswerId = ?, updatedAt = ? WHERE id = ?
    `).run(answerId, now, questionId);
    return true;
  };

  db.deleteCommunityAnswer = async function (id, requestingUserId) {
    const answer = await this.getCommunityAnswer(id);
    if (!answer || answer.userId !== requestingUserId) return false;
    this._getStatement('DELETE FROM community_answers WHERE id = ?').run(id);
    this._getStatement('UPDATE community_questions SET answerCount = MAX(answerCount - 1, 0) WHERE id = ?').run(answer.questionId);
    if (answer.isAccepted) {
      this._getStatement(`
        UPDATE community_questions SET status = 'open', acceptedAnswerId = NULL WHERE id = ?
      `).run(answer.questionId);
    }
    return true;
  };

  db.updateCommunityAnswer = async function (id, requestingUserId, { body }) {
    const answer = await this.getCommunityAnswer(id);
    if (!answer || answer.userId !== requestingUserId) return false;
    this._getStatement('UPDATE community_answers SET body = ? WHERE id = ?').run(body ?? answer.body, id);
    return true;
  };

  return db;
}

export default attachCommunityMethods;
