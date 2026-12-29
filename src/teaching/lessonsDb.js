// src/teaching/lessonsDb.js
// ════════════════════════════════════════════════════════════════
// لایه دیتابیس برای «درس‌های کاربران» — هر کاربر می‌تواند به AI
// ریاضی یاد بدهد. Mistral به‌عنوان داور خودکار صحت/کیفیت را بررسی
// می‌کند و در صورت تأیید، درس وارد دانش مشترک (shared_knowledge)
// می‌شود که همه کاربران از طریق solve()/explain() از آن بهره می‌برند.
// به‌عنوان mixin روی DatabaseManager اضافه می‌شود.
// ════════════════════════════════════════════════════════════════

export function attachLessonsMethods(db) {
  // ── ثبت درس جدید توسط کاربر ─────────────────────────────────
  db.createUserLesson = async function ({ userId, authorName, title, content, latex = null, category = 'general', difficulty = 'intermediate' }) {
    const id = this._genId();
    const now = this._now();
    this._getStatement(`
      INSERT INTO user_lessons (id, userId, authorName, title, content, latex, category, difficulty, status, createdAt)
      VALUES (?,?,?,?,?,?,?,?, 'pending', ?)
    `).run(id, userId, authorName, title, content, latex, category, difficulty, now);
    return id;
  };

  db.getUserLesson = async function (id) {
    return this._getStatement('SELECT * FROM user_lessons WHERE id = ?').get(id) ?? null;
  };

  db.updateLessonReview = async function (id, { status, reviewVerdict, reviewScore }) {
    this._getStatement(`
      UPDATE user_lessons SET status=?, reviewVerdict=?, reviewScore=?, reviewedAt=?
      WHERE id=?
    `).run(status, reviewVerdict, reviewScore, this._now(), id);
  };

  db.getUserLessons = async function (userId, { page = 1, limit = 10 } = {}) {
    const offset = (page - 1) * limit;
    const items = this._getStatement(`
      SELECT * FROM user_lessons WHERE userId=? ORDER BY createdAt DESC LIMIT ? OFFSET ?
    `).all(userId, limit, offset);
    const { total } = this._getStatement('SELECT COUNT(*) as total FROM user_lessons WHERE userId=?').get(userId);
    return { items, total };
  };

  db.getAllLessons = async function ({ page = 1, limit = 20, status = null } = {}) {
    const offset = (page - 1) * limit;
    let items, total;
    if (status) {
      items = this._getStatement(`
        SELECT * FROM user_lessons WHERE status=? ORDER BY createdAt DESC LIMIT ? OFFSET ?
      `).all(status, limit, offset);
      ({ total } = this._getStatement('SELECT COUNT(*) as total FROM user_lessons WHERE status=?').get(status));
    } else {
      items = this._getStatement(`
        SELECT * FROM user_lessons ORDER BY createdAt DESC LIMIT ? OFFSET ?
      `).all(limit, offset);
      ({ total } = this._getStatement('SELECT COUNT(*) as total FROM user_lessons').get());
    }
    return { items, total };
  };

  db.getLessonsStats = async function () {
    return this._getStatement(`
      SELECT
        COUNT(*) as totalLessons,
        SUM(CASE WHEN status='approved' THEN 1 ELSE 0 END) as approvedCount,
        SUM(CASE WHEN status='rejected' THEN 1 ELSE 0 END) as rejectedCount,
        SUM(CASE WHEN status='pending'  THEN 1 ELSE 0 END) as pendingCount,
        COUNT(DISTINCT userId) as contributorsCount
      FROM user_lessons
    `).get();
  };

  // ── دانش مشترک تأییدشده ─────────────────────────────────────
  db.addSharedKnowledge = async function ({ lessonId, authorUserId, authorName, topic, category, difficulty, fact, latex = null, examples = [] }) {
    const id = this._genId();
    this._getStatement(`
      INSERT INTO shared_knowledge (id, lessonId, authorUserId, authorName, topic, category, difficulty, fact, latex, examples, createdAt)
      VALUES (?,?,?,?,?,?,?,?,?,?,?)
    `).run(id, lessonId, authorUserId, authorName, topic, category, difficulty, fact, latex, JSON.stringify(examples), this._now());
    return id;
  };

  // جستجوی fuzzy با کلیدواژه (یک یا چند — مثلاً فارسی+انگلیسی، چون درس‌های
  // کاربران برخلاف curriculum محدود به فارسی نیستند). قبلاً کل متن سوال کاربر
  // (چند ده کلمه) به‌عنوان «topic» با LIKE %...% به‌کار می‌رفت که یعنی ستون
  // topic باید کل آن جمله را به‌صورت زیررشته دربرمی‌داشت — عملاً هیچ‌وقت match
  // نمی‌شد. category هم قبلاً با اسلاگ classifier (مثل derivative) مقایسه
  // می‌شد در حالی‌که shared_knowledge.category از داور Mistral با واژگان
  // school/general/pure/applied/financial/olympiad پر می‌شود (همان خروجی
  // detectDomain) — تطابق نداشت. حالا category یک AND سخت‌گیرانه نیست (چون
  // تشخیص دامنه در دو طرف مستقل و اکتشافی است و ممکن است جزئی اختلاف داشته
  // باشد) بلکه فقط رتبهٔ نتایج هم‌دامنه را بالاتر می‌برد
  db.findSharedKnowledge = async function (keywords, category = null, limit = 3) {
    const list = (Array.isArray(keywords) ? keywords : [keywords]).filter(Boolean);
    if (!list.length) return [];
    const topicCase = list.map(() => 'topic LIKE ?').join(' OR ');
    const whereKeyword = list.map(() => '(topic LIKE ? OR fact LIKE ?)').join(' OR ');
    const likeParams = list.map(k => `%${k}%`);
    const pairParams = list.flatMap(k => [`%${k}%`, `%${k}%`]);
    const categoryCase = category ? 'category = ?' : '0';
    const params = category
      ? [...likeParams, category, ...pairParams, limit]
      : [...likeParams, ...pairParams, limit];
    return this._getStatement(`
      SELECT *, (CASE WHEN ${topicCase} THEN 1 ELSE 0 END) AS topicMatch,
             (CASE WHEN ${categoryCase} THEN 1 ELSE 0 END) AS categoryMatch
      FROM shared_knowledge
      WHERE ${whereKeyword}
      ORDER BY categoryMatch DESC, topicMatch DESC, confidence DESC, useCount DESC LIMIT ?
    `).all(...params);
  };

  db.touchSharedKnowledge = async function (id) {
    this._getStatement('UPDATE shared_knowledge SET useCount = useCount + 1 WHERE id=?').run(id);
    this._getStatement('UPDATE user_lessons SET useCount = useCount + 1 WHERE id = (SELECT lessonId FROM shared_knowledge WHERE id=?)').run(id);
  };

  db.getSharedKnowledgeList = async function ({ page = 1, limit = 20, search = '' } = {}) {
    const offset = (page - 1) * limit;
    let items, total;
    if (search) {
      items = this._getStatement(`
        SELECT * FROM shared_knowledge WHERE topic LIKE ? OR fact LIKE ? ORDER BY createdAt DESC LIMIT ? OFFSET ?
      `).all(`%${search}%`, `%${search}%`, limit, offset);
      ({ total } = this._getStatement('SELECT COUNT(*) as total FROM shared_knowledge WHERE topic LIKE ? OR fact LIKE ?').get(`%${search}%`, `%${search}%`));
    } else {
      items = this._getStatement(`
        SELECT * FROM shared_knowledge ORDER BY createdAt DESC LIMIT ? OFFSET ?
      `).all(limit, offset);
      ({ total } = this._getStatement('SELECT COUNT(*) as total FROM shared_knowledge').get());
    }
    return { items, total };
  };

  db.deleteSharedKnowledge = async function (id) {
    this._getStatement('DELETE FROM shared_knowledge WHERE id=?').run(id);
  };

  db.getTopContributors = async function (limit = 10) {
    return this._getStatement(`
      SELECT authorUserId, authorName, COUNT(*) as lessonsApproved, SUM(useCount) as totalUseCount
      FROM shared_knowledge
      GROUP BY authorUserId
      ORDER BY lessonsApproved DESC, totalUseCount DESC
      LIMIT ?
    `).all(limit);
  };

  return db;
}

export default attachLessonsMethods;
