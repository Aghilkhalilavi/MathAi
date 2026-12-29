// src/teaching/teachingDb.js
// ════════════════════════════════════════════════════════════════
// لایه دیتابیس برای سیستم خودآموزی — می‌خواند/می‌نویسد روی جداول
// curriculum / teacher_sessions / learned_facts که در database.js تعریف شده‌اند
// طراحی‌شده تا به‌عنوان mixin روی DatabaseManager اضافه شود
// ════════════════════════════════════════════════════════════════

export function attachTeachingMethods(db) {
  // ── Curriculum ──────────────────────────────────────────────
  db.getCurriculumDay = async function (month, week, day) {
    return this._getStatement(
      'SELECT * FROM curriculum WHERE month=? AND week=? AND day=? ORDER BY id'
    ).all(month, week, day);
  };

  db.getCurriculumByTopic = async function (topic, level) {
    return this._getStatement(
      'SELECT * FROM curriculum WHERE topic=? AND level=? LIMIT 1'
    ).get(topic, level) ?? null;
  };

  db.saveCurriculumEntry = async function ({
    month, week, day, topic, subtopic = null, level, category,
    lessonText = null, examples = null, tokensCost = 0,
  }) {
    const now = this._now();
    const existing = this._getStatement(
      'SELECT id FROM curriculum WHERE topic=? AND level=? AND month=? AND week=? AND day=?'
    ).get(topic, level, month, week, day);

    if (existing) {
      this._getStatement(`
        UPDATE curriculum SET lessonText=?, examples=?, tokensCost=tokensCost+?, isCompleted=1, completedAt=?
        WHERE id=?
      `).run(lessonText, examples, tokensCost, now, existing.id);
      return existing.id;
    }
    const info = this._getStatement(`
      INSERT INTO curriculum
        (month, week, day, topic, subtopic, level, category, lessonText, examples, isCompleted, completedAt, tokensCost, createdAt)
      VALUES (?,?,?,?,?,?,?,?,?,1,?,?,?)
    `).run(month, week, day, topic, subtopic, level, category, lessonText, examples, now, tokensCost, now);
    return info.lastInsertRowid;
  };

  db.getCurriculumStats = async function () {
    return this._getStatement(`
      SELECT
        COUNT(*) as totalLessons,
        SUM(isCompleted) as completedLessons,
        SUM(tokensCost) as totalTokens,
        COUNT(DISTINCT level) as levelsCovered,
        COUNT(DISTINCT topic) as topicsCovered
      FROM curriculum
    `).get();
  };

  // ── Teacher Sessions ────────────────────────────────────────
  db.createTeacherSession = async function ({ sessionDate, month, week, day }) {
    const info = this._getStatement(`
      INSERT INTO teacher_sessions (sessionDate, month, week, day, status, createdAt)
      VALUES (?,?,?,?, 'running', ?)
    `).run(sessionDate, month, week, day, this._now());
    return info.lastInsertRowid;
  };

  db.finishTeacherSession = async function (id, { lessonsCount, questionsLearned, tokensUsed, durationMs, status, summary }) {
    this._getStatement(`
      UPDATE teacher_sessions
      SET lessonsCount=?, questionsLearned=?, tokensUsed=?, durationMs=?, status=?, summary=?
      WHERE id=?
    `).run(lessonsCount, questionsLearned, tokensUsed, durationMs, status, summary, id);
  };

  db.getTodaySession = async function (sessionDate) {
    return this._getStatement(
      'SELECT * FROM teacher_sessions WHERE sessionDate=? ORDER BY id DESC LIMIT 1'
    ).get(sessionDate) ?? null;
  };

  db.getRecentSessions = async function (limit = 30) {
    return this._getStatement(
      'SELECT * FROM teacher_sessions ORDER BY sessionDate DESC LIMIT ?'
    ).all(limit);
  };

  db.getSessionStats = async function () {
    return this._getStatement(`
      SELECT
        COUNT(*) as totalSessions,
        SUM(lessonsCount) as totalLessons,
        SUM(questionsLearned) as totalQuestions,
        SUM(tokensUsed) as totalTokens,
        AVG(durationMs) as avgDurationMs,
        SUM(CASE WHEN status='done' THEN 1 ELSE 0 END) as successfulSessions
      FROM teacher_sessions
    `).get();
  };

  // ── Learned Facts (دانش دائمی فشرده) ───────────────────────
  db.saveLearnedFact = async function ({ category, topic, level, fact, latex = null, examples = null, month = 1, confidence = null }) {
    try {
      const info = this._getStatement(`
        INSERT INTO learned_facts (category, topic, level, fact, latex, examples, month, confidence, createdAt)
        VALUES (?,?,?,?,?,?,?,COALESCE(?,1.0),?)
        ON CONFLICT(category, topic, fact) DO UPDATE SET hitCount = hitCount + 1
      `).run(category, topic, level, fact, latex, examples, month, confidence, this._now());
      return info.lastInsertRowid;
    } catch (e) {
      // Fallback for SQLite versions without ON CONFLICT UPSERT on this combo
      const existing = this._getStatement(
        'SELECT id FROM learned_facts WHERE category=? AND topic=? AND fact=?'
      ).get(category, topic, fact);
      if (existing) {
        this._getStatement('UPDATE learned_facts SET hitCount=hitCount+1 WHERE id=?').run(existing.id);
        return existing.id;
      }
      throw e;
    }
  };

  // به‌روزرسانی مستقیم یک ردیف موجود (به‌جای INSERT جدید) — چون متن fact هر بار
  // که دوباره تدریس می‌شود عوض می‌شود، UNIQUE(category,topic,fact) نمی‌تواند
  // تشخیص دهد که این «همان موضوع» است؛ بدون این متد، هر تدریس مجدد یک ردیف
  // مجزا با hitCount=0 می‌سازد و دانش قبلی (و شمارش مرورها) پراکنده/گم می‌شود
  db.updateLearnedFact = async function (id, { fact, latex = null, examples = null, confidence, month }) {
    this._getStatement(`
      UPDATE learned_facts
      SET fact=?, latex=?, examples=?, confidence=?, month=?, hitCount=hitCount+1
      WHERE id=?
    `).run(fact, latex, examples, confidence, month, id);
    return id;
  };

  db.getLearnedFacts = async function (topic, level = null, limit = 20) {
    if (level) {
      return this._getStatement(
        'SELECT * FROM learned_facts WHERE topic=? AND level=? ORDER BY confidence DESC LIMIT ?'
      ).all(topic, level, limit);
    }
    return this._getStatement(
      'SELECT * FROM learned_facts WHERE topic=? ORDER BY confidence DESC LIMIT ?'
    ).all(topic, limit);
  };

  // جستجوی fuzzy با کلیدواژه (یک یا چند — مثلاً فارسی+انگلیسی) — برای اتصال
  // دانش خودآموخته (topic فارسیِ کامل curriculum) به مسیر حل واقعی که فقط
  // اسلاگ نوع سوال (type) را در اختیار دارد، نه عبارت دقیق topic
  db.getLearnedFactsByKeyword = async function (keywords, limit = 5) {
    const list = (Array.isArray(keywords) ? keywords : [keywords]).filter(Boolean);
    if (!list.length) return [];
    const topicCase = list.map(() => 'topic LIKE ?').join(' OR ');
    const whereClause = list.map(() => '(topic LIKE ? OR fact LIKE ?)').join(' OR ');
    const likeParams = list.map(k => `%${k}%`);
    const pairParams = list.flatMap(k => [`%${k}%`, `%${k}%`]);
    return this._getStatement(`
      SELECT *, (CASE WHEN ${topicCase} THEN 1 ELSE 0 END) AS topicMatch
      FROM learned_facts
      WHERE ${whereClause}
      ORDER BY topicMatch DESC, confidence DESC, hitCount DESC
      LIMIT ?
    `).all(...likeParams, ...pairParams, limit);
  };

  db.findLearnedFact = async function (category, topic, levelKey) {
    return this._getStatement(`
      SELECT * FROM learned_facts
      WHERE category=? AND topic=? AND level=?
      ORDER BY confidence DESC, hitCount DESC
      LIMIT 1
    `).get(category, topic, levelKey) ?? null;
  };

  db.touchLearnedFact = async function (id) {
    this._getStatement('UPDATE learned_facts SET hitCount = hitCount + 1 WHERE id=?').run(id);
  };

  db.getLearnedFactsStats = async function () {
    return this._getStatement(`
      SELECT
        COUNT(*) as totalFacts,
        COUNT(DISTINCT topic) as topicsLearned,
        COUNT(DISTINCT category) as categoriesLearned,
        SUM(hitCount) as totalReuse,
        AVG(confidence) as avgConfidence,
        MAX(month) as currentMonth
      FROM learned_facts
    `).get();
  };

  // همهٔ factهای یادگرفته‌شدهٔ یک سطح (برای خروجی PDF/TeX داشبورد ادمین)
  db.getFactsByLevel = async function (levelKey) {
    return this._getStatement(`
      SELECT * FROM learned_facts WHERE level=? ORDER BY topic ASC, confidence DESC
    `).all(levelKey);
  };

  db.getFactsByCategory = async function () {
    return this._getStatement(`
      SELECT category, COUNT(*) as count, AVG(confidence) as avgConf, SUM(hitCount) as totalHits
      FROM learned_facts GROUP BY category ORDER BY count DESC
    `).all();
  };

  // لیست صفحه‌بندی‌شده و قابل‌جستجوی نکات یادگرفته‌شده — برای مرور واقعی
  // محتوای خودآموزی در پنل ادمین (نه فقط عدد آماری تجمیعی)
  db.getLearnedFactsPage = async function ({ search = null, level = null, category = null, page = 1, limit = 20 } = {}) {
    const offset = (Math.max(page, 1) - 1) * limit;
    const conditions = [];
    const params = [];
    if (search) { conditions.push('(fact LIKE ? OR topic LIKE ?)'); params.push(`%${search}%`, `%${search}%`); }
    if (level) { conditions.push('level = ?'); params.push(level); }
    if (category) { conditions.push('category = ?'); params.push(category); }
    const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
    const items = this._getStatement(`
      SELECT id, category, topic, level, fact, latex, confidence, hitCount, createdAt
      FROM learned_facts
      ${where}
      ORDER BY createdAt DESC
      LIMIT ? OFFSET ?
    `).all(...params, limit, offset);
    const { total } = this._getStatement(`SELECT COUNT(*) as total FROM learned_facts ${where}`).get(...params);
    const levels = this._getStatement('SELECT DISTINCT level FROM learned_facts ORDER BY level').all().map(r => r.level);
    return { items, total, levels };
  };

  db.deleteLearnedFact = async function (id) {
    const info = this._getStatement('DELETE FROM learned_facts WHERE id = ?').run(id);
    return info.changes > 0;
  };

  return db;
}

export default attachTeachingMethods;
