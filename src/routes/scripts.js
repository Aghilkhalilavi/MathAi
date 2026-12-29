// src/routes/scripts.js — اسکریپت‌ساز حل مسئله (ماژول مستقل، خصوصی هر کاربر)
// دسترسی: کاربر عادی فقط اسکریپت‌های خودش را می‌بیند/می‌سازد/ویرایش می‌کند؛
// ادمین به همهٔ اسکریپت‌ها دسترسی دارد (همان الگوی support.js).
import express from 'express';
import rateLimit from 'express-rate-limit';
import { createRequire } from 'module';
import { authenticate } from '../middleware/auth.js';
import { validateAttachmentDataUri } from '../services/attachmentValidation.js';
import { WebSearchService } from '../services/webSearchService.js';
import { TYPE_TO_KEYWORDS, mapDomainToCurriculumCategory } from '../teaching/curriculum.js';
import { detectDomain } from '../domains/mathDomains.js';

// pdf-parse نسخهٔ ۲ یک ماژول CommonJS کلاس-محور است (نه تابع سادهٔ نسخهٔ ۱)
// و در ESM این پروژه اینترآپ خودکار default export ندارد؛ createRequire
// همان الگوی استانداردی است که Node برای این مورد پیشنهاد می‌دهد
const require = createRequire(import.meta.url);
const { PDFParse } = require('pdf-parse');

// کانال‌های واقعی این اپ که یک اسکریپت می‌تواند در آن‌ها استفاده شود —
// برخلاف طرح اولیهٔ SalesBot (واتس‌اپ/تلگرام/...)، اینجا یعنی «کجای خودِ
// سایت» از این روش حل استفاده می‌شود
const VALID_CHANNELS = ['solve', 'community', 'support'];

const writeLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 40,
  standardHeaders: true,
  legacyHeaders: false,
  message: { ok: false, error: 'تعداد درخواست‌های شما زیاد است. کمی صبر کنید.' },
});

// جداگانه و سخت‌گیرانه‌تر چون هزینهٔ توکن AI دارد
const extractLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 15,
  standardHeaders: true,
  legacyHeaders: false,
  message: { ok: false, error: 'تعداد درخواست‌های استخراج با AI زیاد است. کمی صبر کنید.' },
});

const MAX_TITLE = 200;

export function createScriptsRouter(db, ai) {
  const router = express.Router();
  router.use(authenticate);
  const webSearch = new WebSearchService({ enabled: process.env.WEB_SEARCH !== 'false', maxSources: 4 });

  // ── نکات استخراج‌شده از متن (PDF یا نتیجهٔ جستجوی وب) را واقعاً وارد
  // سیستم خودآموزی کلی می‌کند (learned_facts) — نه فقط مخصوص این اسکریپت،
  // یعنی از این به بعد در خودآموزی روزانه/دانش مشترک هم قابل‌استفاده است
  async function learnFactsFromText(script, rawText, level) {
    if (typeof ai?.extractFactsFromText !== 'function' || !rawText || rawText.trim().length < 50) return 0;
    const { facts } = await ai.extractFactsFromText(rawText);
    if (!facts?.length || typeof db.saveLearnedFact !== 'function') return 0;
    const category = mapDomainToCurriculumCategory(detectDomain(script.title));
    let saved = 0;
    for (const f of facts) {
      if (!f?.fact) continue;
      try {
        await db.saveLearnedFact({
          category,
          topic: f.topic || script.title,
          level,
          fact: f.fact,
          confidence: typeof f.confidence === 'number' ? f.confidence : 0.6,
        });
        saved++;
      } catch (e) { console.warn('[ScriptLearn] saveLearnedFact failed:', e.message?.substring(0, 150)); }
    }
    return saved;
  }

  // موضوع جستجو را از عنوان اسکریپت حدس می‌زند (همان TYPE_TO_KEYWORDS که
  // در mathSolver.js برای انتخاب اسکریپت مرتبط با نوع سوال استفاده می‌شود)
  function guessTypeFromTitle(title) {
    const t = title.toLowerCase();
    for (const [type, keywords] of Object.entries(TYPE_TO_KEYWORDS)) {
      if (keywords.some(k => t.includes(k.toLowerCase()))) return type;
    }
    return null;
  }

  // ── POST /api/scripts — ساخت اسکریپت جدید ─────────────────
  router.post('/', writeLimiter, async (req, res) => {
    try {
      const userId = req.user.userId || req.user.id;
      const title = String((req.body || {}).title || '').trim();
      if (title.length < 2) return res.status(400).json({ ok: false, error: 'عنوان باید حداقل ۲ کاراکتر باشد' });
      const id = await db.createScript({ userId, title: title.substring(0, MAX_TITLE) });
      const script = await db.getScript(id);
      return res.json({ ok: true, id, script });
    } catch (e) { return res.status(500).json({ ok: false, error: e.message }); }
  });

  // ── GET /api/scripts — لیست اسکریپت‌های خودِ کاربر ────────
  router.get('/', async (req, res) => {
    try {
      const userId = req.user.userId || req.user.id;
      const items = await db.getScriptsByUser(userId);
      return res.json({ ok: true, items });
    } catch (e) { return res.status(500).json({ ok: false, error: e.message }); }
  });

  // ── GET /api/scripts/:id — یک اسکریپت + مراحلش ────────────
  router.get('/:id', async (req, res) => {
    try {
      const userId = req.user.userId || req.user.id;
      const script = await db.getScript(req.params.id);
      if (!script) return res.status(404).json({ ok: false, error: 'اسکریپت یافت نشد' });
      if (script.userId !== userId && !req.user.isAdmin)
        return res.status(403).json({ ok: false, error: 'دسترسی ندارید' });
      const [stages, media, replies] = await Promise.all([
        db.getStages(req.params.id),
        db.getMedia(req.params.id),
        db.getReplies(req.params.id),
      ]);
      return res.json({ ok: true, script, stages, media, replies });
    } catch (e) { return res.status(500).json({ ok: false, error: e.message }); }
  });

  // ── PATCH /api/scripts/:id — تغییر نام/فعال‌سازی/کانال‌ها/متن پرامپت ─
  router.patch('/:id', writeLimiter, async (req, res) => {
    try {
      const userId = req.user.userId || req.user.id;
      const { title, isActive, channels, promptText, alwaysApply } = req.body || {};
      if (title !== undefined && String(title).trim().length < 2)
        return res.status(400).json({ ok: false, error: 'عنوان باید حداقل ۲ کاراکتر باشد' });
      let cleanChannels;
      if (channels !== undefined) {
        if (!Array.isArray(channels)) return res.status(400).json({ ok: false, error: 'فهرست کانال‌ها نامعتبر است' });
        cleanChannels = channels.filter(c => VALID_CHANNELS.includes(c));
      }
      const okUpd = await db.updateScript(req.params.id, userId, !!req.user.isAdmin, {
        title: title !== undefined ? String(title).trim().substring(0, MAX_TITLE) : undefined,
        isActive: isActive !== undefined ? !!isActive : undefined,
        channels: cleanChannels,
        promptText: promptText !== undefined ? (promptText === null ? null : String(promptText)) : undefined,
        alwaysApply: alwaysApply !== undefined ? !!alwaysApply : undefined,
      });
      if (!okUpd) return res.status(403).json({ ok: false, error: 'اجازه ندارید یا اسکریپت یافت نشد' });
      const script = await db.getScript(req.params.id);
      return res.json({ ok: true, script });
    } catch (e) { return res.status(500).json({ ok: false, error: e.message }); }
  });

  // ── DELETE /api/scripts/:id — حذف (مراحل cascade می‌شوند) ─
  router.delete('/:id', async (req, res) => {
    try {
      const userId = req.user.userId || req.user.id;
      const okDel = await db.deleteScript(req.params.id, userId, !!req.user.isAdmin);
      if (!okDel) return res.status(403).json({ ok: false, error: 'اجازه ندارید یا اسکریپت یافت نشد' });
      return res.json({ ok: true });
    } catch (e) { return res.status(500).json({ ok: false, error: e.message }); }
  });

  // ── PUT /api/scripts/:id/stages — جایگزینی کامل مراحل ─────
  router.put('/:id/stages', writeLimiter, async (req, res) => {
    try {
      const userId = req.user.userId || req.user.id;
      const stages = Array.isArray((req.body || {}).stages) ? req.body.stages : null;
      if (!stages) return res.status(400).json({ ok: false, error: 'فهرست مراحل نامعتبر است' });
      if (stages.length > 30) return res.status(400).json({ ok: false, error: 'حداکثر ۳۰ مرحله مجاز است' });
      for (const s of stages) {
        if (!s || !String(s.title || '').trim())
          return res.status(400).json({ ok: false, error: 'هر مرحله باید عنوان داشته باشد' });
      }
      const okRep = await db.replaceStages(req.params.id, userId, !!req.user.isAdmin, stages);
      if (!okRep) return res.status(403).json({ ok: false, error: 'اجازه ندارید یا اسکریپت یافت نشد' });
      const savedStages = await db.getStages(req.params.id);
      return res.json({ ok: true, stages: savedStages });
    } catch (e) { return res.status(500).json({ ok: false, error: e.message }); }
  });

  // ── POST /api/scripts/:id/extract-map — استخراج نقشه با AI ─
  // فقط برمی‌گرداند، چیزی ذخیره نمی‌کند — کاربر قبل از «ذخیره تغییرات» بازبینی می‌کند
  router.post('/:id/extract-map', extractLimiter, async (req, res) => {
    try {
      const userId = req.user.userId || req.user.id;
      const script = await db.getScript(req.params.id);
      if (!script) return res.status(404).json({ ok: false, error: 'اسکریپت یافت نشد' });
      if (script.userId !== userId && !req.user.isAdmin)
        return res.status(403).json({ ok: false, error: 'دسترسی ندارید' });

      const rawText = String((req.body || {}).rawText || '').trim();
      if (rawText.length < 20)
        return res.status(400).json({ ok: false, error: 'متن خام باید حداقل ۲۰ کاراکتر باشد' });

      if (typeof ai?.extractScriptStages !== 'function')
        return res.status(503).json({ ok: false, error: 'سرویس هوش مصنوعی در دسترس نیست' });

      const result = await ai.extractScriptStages(rawText.substring(0, 8000));
      return res.json({ ok: true, stages: result?.stages || [] });
    } catch (e) { return res.status(500).json({ ok: false, error: e.message }); }
  });

  // ── POST /api/scripts/:id/media — پیوست تصویر/PDF نمونه ───
  // برای PDF: متن واقعی داخلش استخراج می‌شود (نه OCR روی عکس) و نکات مفید
  // مستقیماً وارد سیستم خودآموزی کلی (learned_facts) می‌شوند
  router.post('/:id/media', writeLimiter, async (req, res) => {
    try {
      const userId = req.user.userId || req.user.id;
      const { dataUri, caption } = req.body || {};
      const check = validateAttachmentDataUri(dataUri, { maxBytes: 4 * 1024 * 1024 });
      if (!check.ok) return res.status(400).json({ ok: false, error: check.error });
      if (check.type === 'audio') return res.status(400).json({ ok: false, error: 'فقط تصویر یا PDF مجاز است' });
      const id = await db.addMedia(req.params.id, userId, !!req.user.isAdmin, { dataUri, mediaType: check.type, caption });
      if (!id) return res.status(403).json({ ok: false, error: 'اجازه ندارید یا اسکریپت یافت نشد' });

      let learnedCount = 0;
      if (check.type === 'pdf') {
        try {
          const base64 = dataUri.slice(dataUri.indexOf(',') + 1);
          const buffer = Buffer.from(base64, 'base64');
          const parser = new PDFParse({ data: buffer });
          const parsed = await parser.getText();
          const script = await db.getScript(req.params.id);
          learnedCount = await learnFactsFromText(script, parsed.text, 'from_pdf');
          if (learnedCount) await db.setMediaLearnedCount(id, learnedCount);
        } catch (pdfErr) {
          console.warn('[ScriptMedia] PDF text extraction failed:', pdfErr.message?.substring(0, 100));
        }
      }

      const media = await db.getMedia(req.params.id);
      return res.json({ ok: true, id, media, learnedCount });
    } catch (e) { return res.status(500).json({ ok: false, error: e.message }); }
  });

  // ── DELETE /api/scripts/:id/media/:mediaId ─────────────────
  router.delete('/:id/media/:mediaId', async (req, res) => {
    try {
      const userId = req.user.userId || req.user.id;
      const okDel = await db.deleteMedia(req.params.mediaId, userId, !!req.user.isAdmin);
      if (!okDel) return res.status(403).json({ ok: false, error: 'اجازه ندارید یا رسانه یافت نشد' });
      return res.json({ ok: true });
    } catch (e) { return res.status(500).json({ ok: false, error: e.message }); }
  });

  // ── POST /api/scripts/:id/learn-from-web — جستجوی وب و یادگیری ────
  // از همان webSearchService رایگان (StackExchange/Wikipedia/arXiv) استفاده
  // می‌کند که برای صفحهٔ حل مسئله هم به کار می‌رود — نه Google واقعی (کلید
  // API نداریم)، ولی همان ایده: از منابع معتبر وب ایده/نکته بگیر
  router.post('/:id/learn-from-web', extractLimiter, async (req, res) => {
    try {
      const userId = req.user.userId || req.user.id;
      const script = await db.getScript(req.params.id);
      if (!script) return res.status(404).json({ ok: false, error: 'اسکریپت یافت نشد' });
      if (script.userId !== userId && !req.user.isAdmin)
        return res.status(403).json({ ok: false, error: 'دسترسی ندارید' });

      const explicitQuery = String((req.body || {}).query || '').trim();
      const query = explicitQuery || script.title;
      const type = guessTypeFromTitle(query) || guessTypeFromTitle(script.title);
      // نکتهٔ مهم: webSearchService وقتی recognizeTopic (فقط موضوعات پیشرفته)
      // شکست بخورد، به buildFallbackTopic می‌افتد که فقط از type/subtype
      // کلیدواژهٔ عمومی می‌سازد و query را کامل نادیده می‌گیرد — یعنی جستجوی
      // «انتگرال‌گیری جزء به جزء» بدون subtype فقط دنبال «integral» عمومی
      // می‌گشت و نتایج کاملاً نامرتبط (لبگ، Feynman integrals) برمی‌گشت.
      // با دادن عبارت دقیق کاربر به‌عنوان subtype، جستجو واقعاً روی همون
      // عبارت متمرکز می‌شود، نه فقط نوع کلی
      const result = await webSearch.getContext(query, type ? { type, subtype: explicitQuery || null } : null);
      if (!result?.context) {
        return res.json({ ok: true, learnedCount: 0, sources: [], message: 'موضوع قابل‌جستجویی پیدا نشد — یک عنوان دقیق‌تر (مثلاً نام یک تکنیک ریاضی) امتحان کن' });
      }

      const learnedCount = await learnFactsFromText(script, result.context, 'from_web');
      return res.json({
        ok: true,
        learnedCount,
        sources: (result.sources || []).map(s => ({ name: s.source, url: s.url })),
        topicFa: result.topicNameFa,
      });
    } catch (e) { return res.status(500).json({ ok: false, error: e.message }); }
  });

  // ── PUT /api/scripts/:id/replies — جایگزینی کامل جواب‌های آماده ─
  router.put('/:id/replies', writeLimiter, async (req, res) => {
    try {
      const userId = req.user.userId || req.user.id;
      const replies = Array.isArray((req.body || {}).replies) ? req.body.replies : null;
      if (!replies) return res.status(400).json({ ok: false, error: 'فهرست جواب‌های آماده نامعتبر است' });
      if (replies.length > 50) return res.status(400).json({ ok: false, error: 'حداکثر ۵۰ جواب آماده مجاز است' });
      for (const r of replies) {
        if (!r || !String(r.title || '').trim() || !String(r.text || '').trim())
          return res.status(400).json({ ok: false, error: 'هر جواب آماده باید عنوان و متن داشته باشد' });
      }
      const okRep = await db.replaceReplies(req.params.id, userId, !!req.user.isAdmin, replies);
      if (!okRep) return res.status(403).json({ ok: false, error: 'اجازه ندارید یا اسکریپت یافت نشد' });
      const savedReplies = await db.getReplies(req.params.id);
      return res.json({ ok: true, replies: savedReplies });
    } catch (e) { return res.status(500).json({ ok: false, error: e.message }); }
  });

  return router;
}

export default createScriptsRouter;
