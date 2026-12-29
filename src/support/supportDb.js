// src/support/supportDb.js
// ════════════════════════════════════════════════════════════════
// لایه دیتابیس برای «پرسش‌وپاسخ خصوصی با ادمین» (پشتیبانی) — برخلاف
// community/communityDb.js (عمومی)، اینجا فقط صاحب تیکت و ادمین به
// یک ticket دسترسی دارند. این mixin خودش کنترل دسترسی انجام نمی‌دهد
// (چون DatabaseManager از نقش کاربر خبر ندارد) — چک مالکیت/ادمین‌بودن
// در src/routes/support.js انجام می‌شود؛ اینجا فقط CRUD خام است.
// همان الگوی teaching/lessonsDb.js و community/communityDb.js.
// ════════════════════════════════════════════════════════════════

export function attachSupportMethods(db) {
  db.createSupportQuestion = async function ({ userId, authorName, title, body, image = null, attachmentType = null }) {
    const id = this._genId();
    const now = this._now();
    this._getStatement(`
      INSERT INTO admin_questions (id, userId, authorName, title, body, image, attachmentType, status, messageCount, createdAt, updatedAt)
      VALUES (?,?,?,?,?,?,?, 'open', 0, ?, ?)
    `).run(id, userId, authorName, title, body, image, attachmentType, now, now);
    return id;
  };

  db.getSupportQuestion = async function (id) {
    return this._getStatement('SELECT * FROM admin_questions WHERE id = ?').get(id) ?? null;
  };

  // کاربر عادی: فقط تیکت‌های خودش
  db.getSupportQuestionsByUser = async function (userId, { page = 1, limit = 20 } = {}) {
    const offset = (page - 1) * limit;
    const items = this._getStatement(`
      SELECT * FROM admin_questions WHERE userId = ? ORDER BY updatedAt DESC LIMIT ? OFFSET ?
    `).all(userId, limit, offset);
    const { total } = this._getStatement('SELECT COUNT(*) as total FROM admin_questions WHERE userId = ?').get(userId);
    return { items, total };
  };

  // ادمین: همهٔ تیکت‌ها (با فیلتر اختیاری وضعیت)
  db.getAllSupportQuestions = async function ({ page = 1, limit = 20, status = null } = {}) {
    const offset = (page - 1) * limit;
    let items, total;
    if (status) {
      items = this._getStatement(`
        SELECT * FROM admin_questions WHERE status = ? ORDER BY updatedAt DESC LIMIT ? OFFSET ?
      `).all(status, limit, offset);
      ({ total } = this._getStatement('SELECT COUNT(*) as total FROM admin_questions WHERE status = ?').get(status));
    } else {
      items = this._getStatement(`
        SELECT * FROM admin_questions ORDER BY updatedAt DESC LIMIT ? OFFSET ?
      `).all(limit, offset);
      ({ total } = this._getStatement('SELECT COUNT(*) as total FROM admin_questions').get());
    }
    return { items, total };
  };

  db.createSupportMessage = async function ({ questionId, userId, authorName, isAdmin, body, image = null, attachmentType = null }) {
    const question = await this.getSupportQuestion(questionId);
    if (!question) return null;
    const id = this._genId();
    const now = this._now();
    this._getStatement(`
      INSERT INTO admin_messages (id, questionId, userId, authorName, isAdmin, body, image, attachmentType, createdAt)
      VALUES (?,?,?,?,?,?,?,?,?)
    `).run(id, questionId, userId, authorName, isAdmin ? 1 : 0, body, image, attachmentType, now);

    // پیام ادمین => پاسخ‌داده‌شده؛ پیام کاربر روی تیکت answered/closed => دوباره باز شود
    const newStatus = isAdmin ? 'answered' : (question.status !== 'open' ? 'open' : question.status);
    this._getStatement(`
      UPDATE admin_questions SET messageCount = messageCount + 1, status = ?, updatedAt = ? WHERE id = ?
    `).run(newStatus, now, questionId);

    return id;
  };

  db.getSupportMessages = async function (questionId) {
    return this._getStatement(`
      SELECT * FROM admin_messages WHERE questionId = ? ORDER BY createdAt ASC
    `).all(questionId);
  };

  db.setSupportQuestionStatus = async function (questionId, status) {
    this._getStatement('UPDATE admin_questions SET status = ?, updatedAt = ? WHERE id = ?')
      .run(status, this._now(), questionId);
  };

  // صاحب تیکت یا ادمین می‌تواند عنوان/متن را ویرایش کند
  db.updateSupportQuestion = async function (id, requestingUserId, isAdmin, { title, body }) {
    const q = await this.getSupportQuestion(id);
    if (!q || (q.userId !== requestingUserId && !isAdmin)) return false;
    this._getStatement('UPDATE admin_questions SET title = ?, body = ?, updatedAt = ? WHERE id = ?')
      .run(title ?? q.title, body ?? q.body, this._now(), id);
    return true;
  };

  // صاحب تیکت یا ادمین می‌تواند کل تیکت را حذف کند (پیام‌ها cascade می‌شوند)
  db.deleteSupportQuestion = async function (id, requestingUserId, isAdmin) {
    const q = await this.getSupportQuestion(id);
    if (!q || (q.userId !== requestingUserId && !isAdmin)) return false;
    this._getStatement('DELETE FROM admin_questions WHERE id = ?').run(id);
    return true;
  };

  db.getSupportMessage = async function (id) {
    return this._getStatement('SELECT * FROM admin_messages WHERE id = ?').get(id) ?? null;
  };

  // فقط نویسندهٔ همان پیام (کاربر یا ادمین) می‌تواند متنش را ویرایش کند
  db.updateSupportMessage = async function (id, requestingUserId, { body }) {
    const m = await this.getSupportMessage(id);
    if (!m || m.userId !== requestingUserId) return false;
    this._getStatement('UPDATE admin_messages SET body = ? WHERE id = ?').run(body ?? m.body, id);
    return true;
  };

  // نویسندهٔ پیام یا ادمین می‌تواند یک پیام را حذف کند
  db.deleteSupportMessage = async function (id, requestingUserId, isAdmin) {
    const m = await this.getSupportMessage(id);
    if (!m || (m.userId !== requestingUserId && !isAdmin)) return false;
    this._getStatement('DELETE FROM admin_messages WHERE id = ?').run(id);
    this._getStatement('UPDATE admin_questions SET messageCount = MAX(messageCount - 1, 0) WHERE id = ?').run(m.questionId);
    return true;
  };

  return db;
}

export default attachSupportMethods;
