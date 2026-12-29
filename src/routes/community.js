// src/routes/community.js — Community Q&A (users post problems, other users answer)
// کاملاً جدا از مسیر حل با AI — شبیه math.stackexchange.com
import express from 'express';
import rateLimit from 'express-rate-limit';
import { authenticate } from '../middleware/auth.js';
import { validateAttachmentDataUri } from '../services/attachmentValidation.js';

// محدودیت ارسال سوال/پاسخ برای جلوگیری از اسپم
const postLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
  message: { ok: false, error: 'تعداد ارسال‌های شما زیاد است. کمی صبر کنید.' },
});

function sanitizeText(s, maxLen) {
  return String(s || '').trim().replace(/\x00/g, '').replace(/[\x01-\x08\x0B\x0C\x0E-\x1F]/g, '').slice(0, maxLen);
}

export function createCommunityRouter(db) {
  const router = express.Router();
  const auth = (req, res, next) => authenticate(req, res, next);

  // این صفحه عمومی است — فقط آواتار (نه ایمیل/تلفن) به آیتم اضافه می‌شود تا
  // اطلاعات تماس خصوصی کاربران به همهٔ بازدیدکنندگان لو نرود.
  async function withAvatar(item) {
    const user = await db.getUser(item.userId).catch(() => null);
    return { ...item, authorAvatar: user?.avatar || null };
  }

  // ── GET /api/community/questions — فهرست سوالات (عمومی) ─────────────
  router.get('/questions', async (req, res) => {
    try {
      const page = Math.max(1, parseInt(req.query.page) || 1);
      const limit = Math.min(50, Math.max(1, parseInt(req.query.limit) || 20));
      const status = ['open', 'answered'].includes(req.query.status) ? req.query.status : null;
      const { items, total } = await db.getCommunityQuestions({ page, limit, status });
      const enriched = await Promise.all(items.map(withAvatar));
      res.json({ ok: true, items: enriched, total, page, limit });
    } catch (e) {
      res.status(500).json({ ok: false, error: e.message });
    }
  });

  // ── GET /api/community/questions/:id — جزئیات سوال + پاسخ‌ها (عمومی) ─
  router.get('/questions/:id', async (req, res) => {
    try {
      const question = await db.getCommunityQuestion(req.params.id);
      if (!question) return res.status(404).json({ ok: false, error: 'سوال یافت نشد' });
      const answersRaw = await db.getCommunityAnswers(req.params.id);
      const [enrichedQuestion, answers] = await Promise.all([
        withAvatar(question),
        Promise.all(answersRaw.map(withAvatar)),
      ]);
      res.json({ ok: true, question: enrichedQuestion, answers });
    } catch (e) {
      res.status(500).json({ ok: false, error: e.message });
    }
  });

  // ── POST /api/community/questions — ثبت سوال جدید ────────────────────
  router.post('/questions', auth, postLimiter, async (req, res) => {
    try {
      const userId = req.user?.userId || req.user?.id;
      const { title, body, image } = req.body || {};

      const cleanTitle = sanitizeText(title, 200);
      const cleanBody = sanitizeText(body, 3000);
      if (cleanTitle.length < 5) return res.status(400).json({ ok: false, error: 'عنوان باید حداقل ۵ کاراکتر باشد' });
      if (cleanBody.length < 10) return res.status(400).json({ ok: false, error: 'متن سوال باید حداقل ۱۰ کاراکتر باشد' });

      let imageToStore = null, attachmentType = null;
      if (image) {
        const check = validateAttachmentDataUri(image);
        if (!check.ok) return res.status(400).json({ ok: false, error: check.error });
        imageToStore = image;
        attachmentType = check.type;
      }

      const user = await db.getUser(userId);
      const authorName = user?.name || user?.email?.split('@')[0] || 'کاربر';

      const id = await db.createCommunityQuestion({ userId, authorName, title: cleanTitle, body: cleanBody, image: imageToStore, attachmentType });
      const question = await db.getCommunityQuestion(id);
      res.json({ ok: true, question });
    } catch (e) {
      res.status(500).json({ ok: false, error: e.message });
    }
  });

  // ── PATCH /api/community/questions/:id — ویرایش سوال خود کاربر ───────
  router.patch('/questions/:id', auth, async (req, res) => {
    try {
      const userId = req.user?.userId || req.user?.id;
      const { title, body } = req.body || {};
      const cleanTitle = title !== undefined ? sanitizeText(title, 200) : undefined;
      const cleanBody = body !== undefined ? sanitizeText(body, 3000) : undefined;
      if (cleanTitle !== undefined && cleanTitle.length < 5) return res.status(400).json({ ok: false, error: 'عنوان باید حداقل ۵ کاراکتر باشد' });
      if (cleanBody !== undefined && cleanBody.length < 10) return res.status(400).json({ ok: false, error: 'متن سوال باید حداقل ۱۰ کاراکتر باشد' });
      const okUpd = await db.updateCommunityQuestion(req.params.id, userId, { title: cleanTitle, body: cleanBody });
      if (!okUpd) return res.status(403).json({ ok: false, error: 'اجازه ندارید یا سوال یافت نشد' });
      const question = await db.getCommunityQuestion(req.params.id);
      res.json({ ok: true, question });
    } catch (e) {
      res.status(500).json({ ok: false, error: e.message });
    }
  });

  // ── DELETE /api/community/questions/:id — حذف سوال خود کاربر ─────────
  router.delete('/questions/:id', auth, async (req, res) => {
    try {
      const userId = req.user?.userId || req.user?.id;
      const okDel = await db.deleteCommunityQuestion(req.params.id, userId);
      if (!okDel) return res.status(403).json({ ok: false, error: 'اجازه ندارید یا سوال یافت نشد' });
      res.json({ ok: true });
    } catch (e) {
      res.status(500).json({ ok: false, error: e.message });
    }
  });

  // ── POST /api/community/questions/:id/answers — ثبت پاسخ ─────────────
  router.post('/questions/:id/answers', auth, postLimiter, async (req, res) => {
    try {
      const userId = req.user?.userId || req.user?.id;
      const { body, image } = req.body || {};

      const cleanBody = sanitizeText(body, 4000);
      if (cleanBody.length < 5) return res.status(400).json({ ok: false, error: 'متن پاسخ باید حداقل ۵ کاراکتر باشد' });

      let imageToStore = null, attachmentType = null;
      if (image) {
        const check = validateAttachmentDataUri(image);
        if (!check.ok) return res.status(400).json({ ok: false, error: check.error });
        imageToStore = image;
        attachmentType = check.type;
      }

      const user = await db.getUser(userId);
      const authorName = user?.name || user?.email?.split('@')[0] || 'کاربر';

      const id = await db.createCommunityAnswer({ questionId: req.params.id, userId, authorName, body: cleanBody, image: imageToStore, attachmentType });
      if (!id) return res.status(404).json({ ok: false, error: 'سوال یافت نشد' });
      const answer = await db.getCommunityAnswer(id);
      res.json({ ok: true, answer });
    } catch (e) {
      res.status(500).json({ ok: false, error: e.message });
    }
  });

  // ── PATCH /api/community/answers/:id — ویرایش پاسخ خود کاربر ─────────
  router.patch('/answers/:id', auth, async (req, res) => {
    try {
      const userId = req.user?.userId || req.user?.id;
      const cleanBody = sanitizeText((req.body || {}).body, 4000);
      if (cleanBody.length < 5) return res.status(400).json({ ok: false, error: 'متن پاسخ باید حداقل ۵ کاراکتر باشد' });
      const okUpd = await db.updateCommunityAnswer(req.params.id, userId, { body: cleanBody });
      if (!okUpd) return res.status(403).json({ ok: false, error: 'اجازه ندارید یا پاسخ یافت نشد' });
      const answer = await db.getCommunityAnswer(req.params.id);
      res.json({ ok: true, answer });
    } catch (e) {
      res.status(500).json({ ok: false, error: e.message });
    }
  });

  // ── DELETE /api/community/answers/:id — حذف پاسخ خود کاربر ───────────
  router.delete('/answers/:id', auth, async (req, res) => {
    try {
      const userId = req.user?.userId || req.user?.id;
      const okDel = await db.deleteCommunityAnswer(req.params.id, userId);
      if (!okDel) return res.status(403).json({ ok: false, error: 'اجازه ندارید یا پاسخ یافت نشد' });
      res.json({ ok: true });
    } catch (e) {
      res.status(500).json({ ok: false, error: e.message });
    }
  });

  // ── POST /api/community/questions/:id/accept — پذیرفتن یک پاسخ (فقط صاحب سوال) ─
  router.post('/questions/:id/accept', auth, async (req, res) => {
    try {
      const userId = req.user?.userId || req.user?.id;
      const { answerId } = req.body || {};
      if (!answerId) return res.status(400).json({ ok: false, error: 'answerId الزامی است' });
      const okAccept = await db.acceptCommunityAnswer(req.params.id, answerId, userId);
      if (!okAccept) return res.status(403).json({ ok: false, error: 'اجازه ندارید یا داده نامعتبر است' });
      res.json({ ok: true });
    } catch (e) {
      res.status(500).json({ ok: false, error: e.message });
    }
  });

  return router;
}

export default createCommunityRouter;
