// src/services/symbolicGapsDb.js
// ════════════════════════════════════════════════════════════════
// «گزارشِ گپ‌هایِ موتورِ نمادین» — یک مکانیزمِ کم‌ریسک برایِ اینکه «AI به
// موتورِ نمادین درس بدهد»: به‌جایِ کدنویسیِ خودکار (که ریسکِ صحت/امنیت داره،
// دقیقاً همون‌جور باگ‌هایی که امروز حتی توی کدِ خودمون پیدا شد)، هر سوالِ
// واقعیِ کاربر که SymbolicAgent روش مطمئن نبود (پس به AI اسکالیت شد) رو ثبت
// می‌کنیم. یک گزارشِ آماریِ دوره‌ای (نه اجرایِ خودکار) نشون می‌ده کدوم نوعِ
// عملیات بیشترین حجمِ اسکالیت‌شده به AI رو داره — دیتایِ واقعیِ کاربرد برایِ
// اولویت‌بندیِ اینکه توسعه‌دهنده بعداً کدوم قابلیت رو دستی به symbolicEngine.js
// اضافه کنه. طراحی‌شده تا به‌عنوان mixin روی DatabaseManager اضافه شود
// (مشابهِ الگویِ teachingDb.js).
// ════════════════════════════════════════════════════════════════

export function attachSymbolicGapsMethods(db) {
  db.recordSymbolicGap = async function ({ op, queryPreview, reason }) {
    try {
      this._getStatement(`
        INSERT INTO symbolic_gaps (op, queryPreview, reason, createdAt)
        VALUES (?, ?, ?, ?)
      `).run(op || 'unknown', (queryPreview || '').slice(0, 300), (reason || '').slice(0, 500), this._now());
    } catch { /* گزارش‌گیری هرگز نباید یک solve موفق را خراب کند — fail-open */ }
  };

  // خلاصه‌ی گروه‌بندی‌شده بر اساسِ op — برایِ نمایشِ «چه چیزی بیشترین حجمِ
  // اسکالیت‌شده به AI رو داره» در پنلِ ادمین
  db.getSymbolicGapsSummary = async function ({ sinceDays = 30, limit = 20 } = {}) {
    return this._getStatement(`
      SELECT op, COUNT(*) as count, MAX(createdAt) as lastSeen
      FROM symbolic_gaps
      WHERE createdAt >= datetime('now', '-' || ? || ' days')
      GROUP BY op
      ORDER BY count DESC
      LIMIT ?
    `).all(sinceDays, limit);
  };

  // چند نمونه‌ی واقعی از یک op خاص — برایِ اینکه توسعه‌دهنده ببینه دقیقاً چه
  // فرمول‌بندی‌هایی شکست خورده، نه فقط یک عدد
  db.getSymbolicGapExamples = async function (op, limit = 10) {
    return this._getStatement(`
      SELECT queryPreview, reason, createdAt
      FROM symbolic_gaps
      WHERE op = ?
      ORDER BY createdAt DESC
      LIMIT ?
    `).all(op, limit);
  };
}

export default { attachSymbolicGapsMethods };
