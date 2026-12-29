// src/routes/support.js — پرسش‌وپاسخ خصوصی کاربر با ادمین (تیکت پشتیبانی)
// دسترسی: کاربر عادی فقط تیکت‌های خودش را می‌بیند/می‌سازد/پاسخ می‌دهد؛
// ادمین همهٔ تیکت‌ها را می‌بیند و می‌تواند به هرکدام پاسخ دهد.
import express from 'express';
import rateLimit from 'express-rate-limit';
import { authenticate } from '../middleware/auth.js';
import { validateAttachmentDataUri } from '../services/attachmentValidation.js';

const postLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 20,
  standardHeaders: true,
  legacyHeaders: false,
  message: { ok: false, error: 'تعداد درخواست‌های شما زیاد است. کمی صبر کنید.' },
});

const MAX_TITLE = 200, MAX_BODY = 3000;

export function createSupportRouter(db) {
  const router = express.Router();
  router.use(authenticate);

  async function authorName(userId) {
    const user = await db.getUser(userId);
    return user?.name || user?.email?.split('@')[0] || 'کاربر';
  }

  // اینجا خصوصی است (فقط صاحب تیکت یا ادمین می‌بیند — کنترل دسترسی در هر روت
  // اعمال شده) پس برخلاف community.js، ایمیل/تلفن هم برای شناسایی کاربر توسط
  // ادمین اضافه می‌شود — لو رفتن عمومی مطرح نیست.
  async function withContact(item) {
    const user = await db.getUser(item.userId).catch(() => null);
    return { ...item, authorAvatar: user?.avatar || null, authorEmail: user?.email || null, authorPhone: user?.phone || null };
  }

  // ── POST /api/support/questions — ثبت تیکت جدید ──────────────
  router.post('/questions', postLimiter, async (req, res) => {
    try {
      const userId = req.user.userId || req.user.id;
      const { title, body, image } = req.body || {};
      if (!title || title.trim().length < 5)
        return res.status(400).json({ ok: false, error: 'عنوان باید حداقل ۵ کاراکتر باشد' });
      if (!body || body.trim().length < 10)
        return res.status(400).json({ ok: false, error: 'متن سوال باید حداقل ۱۰ کاراکتر باشد' });
      let safeImage = null, attachmentType = null;
      if (image) {
        const check = validateAttachmentDataUri(image);
        if (!check.ok) return res.status(400).json({ ok: false, error: check.error });
        safeImage = image;
        attachmentType = check.type;
      }
      const name = await authorName(userId);
      const id = await db.createSupportQuestion({
        userId, authorName: name,
        title: title.trim().substring(0, MAX_TITLE),
        body: body.trim().substring(0, MAX_BODY),
        image: safeImage, attachmentType,
      });
      return res.json({ ok: true, id, message: 'سوال شما برای ادمین ارسال شد' });
    } catch (e) { return res.status(500).json({ ok: false, error: e.message }); }
  });

  // ── GET /api/support/questions — لیست تیکت‌ها ────────────────
  // کاربر عادی: فقط تیکت‌های خودش. ادمین: همه (با فیلتر status اختیاری).
  router.get('/questions', async (req, res) => {
    try {
      const userId = req.user.userId || req.user.id;
      const page = Math.max(1, parseInt(req.query.page) || 1);
      const limit = Math.min(50, Math.max(1, parseInt(req.query.limit) || 20));
      const isAdminView = !!req.user.isAdmin && req.query.all === 'true';

      const result = isAdminView
        ? await db.getAllSupportQuestions({ page, limit, status: req.query.status || null })
        : await db.getSupportQuestionsByUser(userId, { page, limit });
      const items = await Promise.all(result.items.map(withContact));

      return res.json({ ok: true, items, total: result.total, page, limit });
    } catch (e) { return res.status(500).json({ ok: false, error: e.message }); }
  });

  // ── GET /api/support/questions/:id — یک تیکت + پیام‌ها ───────
  router.get('/questions/:id', async (req, res) => {
    try {
      const userId = req.user.userId || req.user.id;
      const question = await db.getSupportQuestion(req.params.id);
      if (!question) return res.status(404).json({ ok: false, error: 'تیکت یافت نشد' });
      if (question.userId !== userId && !req.user.isAdmin)
        return res.status(403).json({ ok: false, error: 'دسترسی ندارید' });

      const messagesRaw = await db.getSupportMessages(req.params.id);
      const [enrichedQuestion, messages] = await Promise.all([
        withContact(question),
        Promise.all(messagesRaw.map(withContact)),
      ]);
      return res.json({ ok: true, question: enrichedQuestion, messages });
    } catch (e) { return res.status(500).json({ ok: false, error: e.message }); }
  });

  // ── POST /api/support/questions/:id/messages — پاسخ/پیام جدید ─
  router.post('/questions/:id/messages', postLimiter, async (req, res) => {
    try {
      const userId = req.user.userId || req.user.id;
      const question = await db.getSupportQuestion(req.params.id);
      if (!question) return res.status(404).json({ ok: false, error: 'تیکت یافت نشد' });
      const isOwner = question.userId === userId;
      if (!isOwner && !req.user.isAdmin)
        return res.status(403).json({ ok: false, error: 'دسترسی ندارید' });

      const { body, image } = req.body || {};
      if (!body || body.trim().length < 1)
        return res.status(400).json({ ok: false, error: 'متن پیام خالی است' });
      let safeImage = null, attachmentType = null;
      if (image) {
        const check = validateAttachmentDataUri(image);
        if (!check.ok) return res.status(400).json({ ok: false, error: check.error });
        safeImage = image;
        attachmentType = check.type;
      }
      const name = await authorName(userId);
      const id = await db.createSupportMessage({
        questionId: req.params.id, userId, authorName: name,
        isAdmin: !!req.user.isAdmin,
        body: body.trim().substring(0, MAX_BODY),
        image: safeImage, attachmentType,
      });
      return res.json({ ok: true, id });
    } catch (e) { return res.status(500).json({ ok: false, error: e.message }); }
  });

  // ── PATCH /api/support/questions/:id/close — بستن تیکت (صاحب یا ادمین) ─
  router.patch('/questions/:id/close', async (req, res) => {
    try {
      const userId = req.user.userId || req.user.id;
      const question = await db.getSupportQuestion(req.params.id);
      if (!question) return res.status(404).json({ ok: false, error: 'تیکت یافت نشد' });
      if (question.userId !== userId && !req.user.isAdmin)
        return res.status(403).json({ ok: false, error: 'دسترسی ندارید' });
      await db.setSupportQuestionStatus(req.params.id, 'closed');
      return res.json({ ok: true });
    } catch (e) { return res.status(500).json({ ok: false, error: e.message }); }
  });

  // ── PATCH /api/support/questions/:id — ویرایش عنوان/متن تیکت (صاحب یا ادمین) ─
  router.patch('/questions/:id', async (req, res) => {
    try {
      const userId = req.user.userId || req.user.id;
      const { title, body } = req.body || {};
      if (title !== undefined && title.trim().length < 5)
        return res.status(400).json({ ok: false, error: 'عنوان باید حداقل ۵ کاراکتر باشد' });
      if (body !== undefined && body.trim().length < 10)
        return res.status(400).json({ ok: false, error: 'متن باید حداقل ۱۰ کاراکتر باشد' });
      const okUpd = await db.updateSupportQuestion(req.params.id, userId, !!req.user.isAdmin, {
        title: title !== undefined ? title.trim().substring(0, MAX_TITLE) : undefined,
        body: body !== undefined ? body.trim().substring(0, MAX_BODY) : undefined,
      });
      if (!okUpd) return res.status(403).json({ ok: false, error: 'اجازه ندارید یا تیکت یافت نشد' });
      const question = await db.getSupportQuestion(req.params.id);
      return res.json({ ok: true, question });
    } catch (e) { return res.status(500).json({ ok: false, error: e.message }); }
  });

  // ── DELETE /api/support/questions/:id — حذف تیکت (صاحب یا ادمین) ─────
  router.delete('/questions/:id', async (req, res) => {
    try {
      const userId = req.user.userId || req.user.id;
      const okDel = await db.deleteSupportQuestion(req.params.id, userId, !!req.user.isAdmin);
      if (!okDel) return res.status(403).json({ ok: false, error: 'اجازه ندارید یا تیکت یافت نشد' });
      return res.json({ ok: true });
    } catch (e) { return res.status(500).json({ ok: false, error: e.message }); }
  });

  // ── PATCH /api/support/questions/:qid/messages/:mid — ویرایش یک پیام (فقط نویسندهٔ همان پیام) ─
  router.patch('/questions/:qid/messages/:mid', async (req, res) => {
    try {
      const userId = req.user.userId || req.user.id;
      const cleanBody = String((req.body || {}).body || '').trim().substring(0, MAX_BODY);
      if (cleanBody.length < 1) return res.status(400).json({ ok: false, error: 'متن پیام خالی است' });
      const okUpd = await db.updateSupportMessage(req.params.mid, userId, { body: cleanBody });
      if (!okUpd) return res.status(403).json({ ok: false, error: 'اجازه ندارید یا پیام یافت نشد' });
      const message = await db.getSupportMessage(req.params.mid);
      return res.json({ ok: true, message });
    } catch (e) { return res.status(500).json({ ok: false, error: e.message }); }
  });

  // ── DELETE /api/support/questions/:qid/messages/:mid — حذف یک پیام (نویسنده یا ادمین) ─
  router.delete('/questions/:qid/messages/:mid', async (req, res) => {
    try {
      const userId = req.user.userId || req.user.id;
      const okDel = await db.deleteSupportMessage(req.params.mid, userId, !!req.user.isAdmin);
      if (!okDel) return res.status(403).json({ ok: false, error: 'اجازه ندارید یا پیام یافت نشد' });
      return res.json({ ok: true });
    } catch (e) { return res.status(500).json({ ok: false, error: e.message }); }
  });

  return router;
}

export default createSupportRouter;
