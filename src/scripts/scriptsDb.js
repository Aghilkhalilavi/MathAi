// src/scripts/scriptsDb.js — اسکریپت‌ساز حل مسئله (ماژول مستقل)
// هر کاربر اسکریپت‌های خصوصی خودش را می‌سازد؛ صاحب اسکریپت یا ادمین
// می‌تواند ویرایش/حذف کند. مثل supportDb.js، این فایل فقط CRUD خام
// است — کنترل دسترسی نهایی (403 در برابر 200) در لایهٔ route انجام می‌شود.
export function attachScriptsMethods(db) {
  db.createScript = async function ({ userId, title }) {
    const id = this._genId();
    const now = this._now();
    this._getStatement(`
      INSERT INTO scripts (id, userId, title, isActive, createdAt, updatedAt)
      VALUES (?,?,?,1,?,?)
    `).run(id, userId, title, now, now);
    return id;
  };

  // channels به‌صورت JSON آرایه (["solve","community","support"]) ذخیره می‌شود؛
  // اینجا برای مصرف‌کننده به آرایهٔ واقعی JS تبدیل می‌شود
  const parseChannels = (row) => {
    if (!row) return row;
    let channels = [];
    try { channels = JSON.parse(row.channels || '[]'); } catch { channels = []; }
    return { ...row, channels: Array.isArray(channels) ? channels : [], alwaysApply: !!row.alwaysApply };
  };

  db.getScript = async function (id) {
    const row = this._getStatement('SELECT * FROM scripts WHERE id = ?').get(id) ?? null;
    return parseChannels(row);
  };

  db.getScriptsByUser = async function (userId) {
    const items = this._getStatement(`
      SELECT s.*, (SELECT COUNT(*) FROM script_stages WHERE scriptId = s.id) as stageCount
      FROM scripts s WHERE s.userId = ? ORDER BY s.updatedAt DESC
    `).all(userId);
    return items.map(parseChannels);
  };

  // اسکریپت‌های فعال کاربر که برای یک کانال مشخص (مثلاً «solve») تگ خورده‌اند،
  // همراه با مراحلشان — برای تزریق واقعی به پرامپت حل استفاده می‌شود
  // (mathSolver.js). channels روی SQL قابل فیلتر نیست (JSON متنی است)،
  // پس فیلتر نهایی در JS انجام می‌شود — تعداد اسکریپت هر کاربر همیشه کم است
  db.getActiveScriptsForChannel = async function (userId, channel) {
    const all = await this.getScriptsByUser(userId);
    const active = all.filter(s => s.isActive && s.channels.includes(channel));
    const result = [];
    for (const s of active) {
      const stages = await this.getStages(s.id);
      result.push({ ...s, stages });
    }
    return result;
  };

  // صاحب اسکریپت یا ادمین می‌تواند نام/وضعیت فعال‌بودن/کانال‌ها/متن پرامپت/همیشه‌اعمال‌شود را تغییر دهد
  db.updateScript = async function (id, requestingUserId, isAdmin, { title, isActive, channels, promptText, alwaysApply }) {
    const s = await this.getScript(id);
    if (!s || (s.userId !== requestingUserId && !isAdmin)) return false;
    this._getStatement('UPDATE scripts SET title = ?, isActive = ?, channels = ?, promptText = ?, alwaysApply = ?, updatedAt = ? WHERE id = ?')
      .run(
        title ?? s.title,
        isActive === undefined ? s.isActive : (isActive ? 1 : 0),
        channels === undefined ? JSON.stringify(s.channels || []) : JSON.stringify(Array.isArray(channels) ? channels : []),
        promptText === undefined ? s.promptText : (promptText === null ? null : String(promptText).substring(0, 8000)),
        alwaysApply === undefined ? (s.alwaysApply ? 1 : 0) : (alwaysApply ? 1 : 0),
        this._now(), id
      );
    return true;
  };

  // صاحب اسکریپت یا ادمین می‌تواند کل اسکریپت را حذف کند (مراحل cascade می‌شوند)
  db.deleteScript = async function (id, requestingUserId, isAdmin) {
    const s = await this.getScript(id);
    if (!s || (s.userId !== requestingUserId && !isAdmin)) return false;
    this._getStatement('DELETE FROM scripts WHERE id = ?').run(id);
    return true;
  };

  db.getStages = async function (scriptId) {
    return this._getStatement('SELECT * FROM script_stages WHERE scriptId = ? ORDER BY orderIndex ASC').all(scriptId);
  };

  // جایگزینی کامل و اتمیک مراحل — UI یک دکمهٔ «ذخیره تغییرات» دارد
  // (ویرایش گروهی، نه autosave تکی)، پس حذف‌همه+درج‌دوباره در یک
  // تراکنش، ساده‌تر و امن‌تر از CRUD تک‌مرحله‌ای با id موقت است
  db.replaceStages = async function (scriptId, requestingUserId, isAdmin, stages) {
    const script = await this.getScript(scriptId);
    if (!script || (script.userId !== requestingUserId && !isAdmin)) return false;
    const now = this._now();
    const del = this._getStatement('DELETE FROM script_stages WHERE scriptId = ?');
    const ins = this._getStatement(`
      INSERT INTO script_stages (id, scriptId, orderIndex, title, saveInstruction, createdAt)
      VALUES (?,?,?,?,?,?)
    `);
    const tx = this.db.transaction((rows) => {
      del.run(scriptId);
      rows.forEach((s, i) => {
        ins.run(this._genId(), scriptId, i, String(s.title || '').trim().substring(0, 200),
          s.saveInstruction ? String(s.saveInstruction).trim().substring(0, 500) : null, now);
      });
    });
    tx(Array.isArray(stages) ? stages : []);
    this._getStatement('UPDATE scripts SET updatedAt = ? WHERE id = ?').run(now, scriptId);
    return true;
  };

  // ── رسانه‌ها — هر آپلود یک عمل جدا است (نه bulk-replace مثل مراحل)
  // چون فایل base64 حجیم است و دوباره‌فرستادن فایل‌های دست‌نخورده در هر
  // ذخیره منطقی نیست
  db.addMedia = async function (scriptId, requestingUserId, isAdmin, { dataUri, mediaType, caption }) {
    const script = await this.getScript(scriptId);
    if (!script || (script.userId !== requestingUserId && !isAdmin)) return false;
    const id = this._genId();
    const now = this._now();
    this._getStatement(`
      INSERT INTO script_media (id, scriptId, dataUri, mediaType, caption, createdAt)
      VALUES (?,?,?,?,?,?)
    `).run(id, scriptId, dataUri, mediaType || null, caption ? String(caption).substring(0, 200) : null, now);
    this._getStatement('UPDATE scripts SET updatedAt = ? WHERE id = ?').run(now, scriptId);
    return id;
  };

  db.getMedia = async function (scriptId) {
    return this._getStatement('SELECT id, scriptId, mediaType, caption, createdAt, learnedFactsCount, dataUri FROM script_media WHERE scriptId = ? ORDER BY createdAt ASC').all(scriptId);
  };

  db.deleteMedia = async function (mediaId, requestingUserId, isAdmin) {
    const media = this._getStatement('SELECT * FROM script_media WHERE id = ?').get(mediaId);
    if (!media) return false;
    const script = await this.getScript(media.scriptId);
    if (!script || (script.userId !== requestingUserId && !isAdmin)) return false;
    this._getStatement('DELETE FROM script_media WHERE id = ?').run(mediaId);
    return true;
  };

  // بعد از استخراج متن PDF و یادگیری نکات، تعداد نکات روی خودِ رسانه ثبت
  // می‌شود — فقط برای نمایش شفاف «از این فایل چند نکته یاد گرفتیم» در UI
  db.setMediaLearnedCount = async function (mediaId, count) {
    this._getStatement('UPDATE script_media SET learnedFactsCount = ? WHERE id = ?').run(count, mediaId);
  };

  // ── جواب‌های آماده — جایگزینی کامل، دقیقاً مثل replaceStages
  db.getReplies = async function (scriptId) {
    return this._getStatement('SELECT * FROM script_replies WHERE scriptId = ? ORDER BY orderIndex ASC').all(scriptId);
  };

  db.replaceReplies = async function (scriptId, requestingUserId, isAdmin, replies) {
    const script = await this.getScript(scriptId);
    if (!script || (script.userId !== requestingUserId && !isAdmin)) return false;
    const now = this._now();
    const del = this._getStatement('DELETE FROM script_replies WHERE scriptId = ?');
    const ins = this._getStatement(`
      INSERT INTO script_replies (id, scriptId, orderIndex, title, text, createdAt)
      VALUES (?,?,?,?,?,?)
    `);
    const tx = this.db.transaction((rows) => {
      del.run(scriptId);
      rows.forEach((r, i) => {
        ins.run(this._genId(), scriptId, i, String(r.title || '').trim().substring(0, 150),
          String(r.text || '').trim().substring(0, 2000), now);
      });
    });
    tx(Array.isArray(replies) ? replies : []);
    this._getStatement('UPDATE scripts SET updatedAt = ? WHERE id = ?').run(now, scriptId);
    return true;
  };

  return db;
}

export default attachScriptsMethods;
