// src/routes/api.js — Math solver API (auth-aware, plan-aware)
import express from 'express';
import { createHash } from 'node:crypto';
import { ResponseCache } from '../services/cache.js';
import rateLimit from 'express-rate-limit';
import { authenticate, optionalAuth } from '../middleware/auth.js';
import { getActiveSubscription, getConfiguredPlans } from '../services/auth.js'; // Fix: import PLANS from services/auth.js
import { validateImageDataUri } from '../services/imageValidation.js';
import { StudyService } from '../services/studyService.js';
import { normalizeQueryKey } from '../database.js';
import { markSolveStart, markSolveEnd } from '../services/liveTraffic.js';

export function createApiRouter(solver, authService, db, paymentService) {
  const router = express.Router();
  const ocrCache = new ResponseCache(128);
  const pendingOcr = new Map();
  
  // Helper middleware for auth
  const tryAuth = (req, res, next) => {
    optionalAuth(req, res, next);
  };
  
  const auth = (req, res, next) => {
    authenticate(req, res, next);
  };

  // ── POST /api/solve ────────────────────────────────────────────────
  router.post('/solve', tryAuth, async (req, res) => {
    const { query, pdf = true, hint, clarify = false } = req.body ?? {};

    if (typeof query !== 'string' || !query.trim()) {
      return res.status(400).json({ ok: false, error: 'سوال ریاضی را وارد کنید.' });
    }
    if (query.trim().length < 3) {
      return res.status(400).json({ ok: false, error: 'سوال خیلی کوتاه است.' });
    }
    if (query.trim().length > 2000) {
      return res.status(400).json({ ok: false, error: 'سوال نباید بیشتر از ۲۰۰۰ کاراکتر باشد.' });
    }
    const sanitizedQuery = query.trim().replace(/\x00/g, '').replace(/[\x01-\x08\x0B\x0C\x0E-\x1F]/g, '');
    const sanitizedHint = typeof hint === 'string'
      ? hint.trim().slice(0, 500).replace(/\x00/g, '').replace(/[\x01-\x08\x0B\x0C\x0E-\x1F]/g, '')
      : '';

    const plans = await getConfiguredPlans(db);

    // Determine userId and plan
    let userId, userPlan;
    if (req.user) {
      userId = req.user.userId || req.user.id;
      const sub = await getActiveSubscription(db, userId);
      userPlan = sub?.plan ?? 'free';

      // Admin has NO limits
      const isAdminUser = req.user?.isAdmin || false;
      if (!isAdminUser) {
        const allowed = await authService.checkQueryAllowed(userId);
        if (!allowed.allowed) {
          const plan = plans[userPlan];
          return res.status(429).json({
            ok: false,
            error: `محدودیت روزانه شما (${plan?.dailyLimit || 5} سوال) به پایان رسیده. برای دسترسی بیشتر اشتراک تهیه کنید.`,
            upgradeRequired: true,
          });
        }
      }
      if (isAdminUser) userPlan = 'pro'; // admin always has pro
    } else {
      // Anonymous: limited to 3 solves via IP
      userId = req.ip ?? 'anon';
      userPlan = 'free';
    }

    const planInfo = plans[userPlan];
    const isAdminForPdf = req.user?.isAdmin || false;
    const requestPdf = Boolean(pdf) && (planInfo?.pdfEnabled || isAdminForPdf);

    const queryKey = (await import('../database.js')).normalizeQueryKey(sanitizedQuery);
    markSolveStart();
    let result;
    try {
      result = await solver.solve({ userId, query: sanitizedQuery, requestPdf, hint: sanitizedHint, clarify });
    } finally {
      markSolveEnd();
    }
    if (result.ok) result.queryKey = queryKey;

    if (!result.ok) {
      // 429 for rate limit, 503 for AI unavailable, 400 for bad input
      const err = result.error || 'خطا در پردازش';
      const is401 = err.includes('401') || err.includes('Unauthorized') || err.includes('نامعتبر');
      const isLimit = err.includes('DAILY_LIMIT_EXCEEDED') || err.includes('سقف توکن');
      const status = result.waitSeconds ? 429
                   : is401    ? 503
                   : isLimit  ? 429
                   : err.includes('ریاضی نیست') || err.includes('IGNORE') ? 400
                   : 422;
      return res.status(status).json({
        ok: false,
        error: is401 ? 'سرویس هوش مصنوعی موقتاً در دسترس نیست.' : err,
        waitSeconds: result.waitSeconds,
        errorType: is401 ? 'invalid_api_key' : isLimit ? 'token_limit' : 'general',
        hint: is401   ? 'سرویس هوش مصنوعی موقتاً در دسترس نیست.'
            : isLimit ? 'سقف توکن روزانه تمام شد. فردا دوباره تلاش کنید.'
            : status === 503 ? 'سرویس هوش مصنوعی در دسترس نیست'
            : undefined,
      });
    }

    const response = {
      ok: true,
      queryKey: result.queryKey,
      clarified: result.clarified || result.clarifiedQuery,
      latex: result.solution || result.latex,
      analysis: result.analysis,
      finalAnswerSummary: result.finalAnswerSummary || null,
      method: result.method,
      fromCache: result.fromCache,
      fromKnowledgeBase: result.fromKnowledgeBase ?? false,
      fromSymbolic: result.fromSymbolic ?? false,
      verified: result.verified ?? false,
      confidence: result.confidence,
      mathDomain: result.mathDomain,
      mathDomainFa: result.mathDomainFa,
      topic: result.topic,
      topicEn: result.topicEn,
      references: result.references || [],
      webSources: result.webSources || [],
      // پیدا شد ۲۰۲۶-۰۹-۰۶: mathSolver.js این سه فیلد رو (بعدِ فیکسِ
      // field-nameِ نادرست) واقعاً درست می‌سازه، ولی این آبجکتِ پاسخ —
      // که با فهرستِ صریح ساخته می‌شه، نه با spreadِ کاملِ result — اصلاً
      // شاملشون نمی‌شد؛ یعنی حتی وقتی جستجویِ آکادمیک واقعاً مقاله/کتاب
      // پیدا می‌کرد، هیچ‌وقت به فرانت‌اند نمی‌رسید
      academicTopics: result.academicTopics || [],
      arxivPapers: result.arxivPapers || [],
      recommendedBooks: result.recommendedBooks || [],
      roadmap: result.roadmap || [],
      pdfAvailable: result.pdfAvailable ?? false,
      pdfDisabledReason: !planInfo?.pdfEnabled
        ? 'برای دانلود PDF اشتراک تهیه کنید.'
        : (result.pdfError ? 'خطا در ساخت PDF: ' + result.pdfError : null),
      clarifyingQuestions: result.clarifyingQuestions || null,
    };

    if (result.pdfAvailable && result.pdfBuffer) {
      response.pdfBase64 = result.pdfBuffer.toString('base64');
    }

    // Note: usage tracking is done inside solver.solve() via _logQuery
    // No extra incrementUsage here to avoid double-counting

    return res.json(response);
  });

  // ── POST /api/clarify — پرسش توضیحی برای پاسخ دقیق‌تر ────────────
  router.post('/clarify', tryAuth, async (req, res) => {
    try {
      const { query } = req.body ?? {};

      if (typeof query !== 'string' || !query.trim()) {
        return res.status(400).json({ ok: false, error: 'سوال ریاضی را وارد کنید.' });
      }

      if (query.trim().length < 3) {
        return res.status(400).json({ ok: false, error: 'سوال خیلی کوتاه است.' });
      }

      const sanitizedQuery = query.trim().replace(/\x00/g, '').replace(/[\x01-\x08\x0B\x0C\x0E-\x1F]/g, '');

      // Call AI to generate clarifying questions
      const result = await solver.ai.clarifyQuestions(sanitizedQuery);

      return res.json({
        ok: true,
        questions: result.questions || [],
      });

    } catch (e) {
      console.error('[Clarify API] Error:', e);
      return res.status(500).json({ ok: false, error: 'خطا در پردازش: ' + e.message });
    }
  });

  // ── POST /api/ocr — استخراج متن/LaTeX از عکسِ سوال (آپلود عکس) ────────
  // خروجی مستقیماً حل نمی‌شود — متنِ استخراج‌شده برمی‌گردد تا کاربر قبل از
  // فرستادن به /api/solve آن را ببیند/ویرایش کند (خطاهای OCR رایج‌اند،
  // به‌خصوص برای نمادهای ریاضیِ دست‌نویس یا کیفیتِ پایینِ عکس)
  router.post('/ocr', tryAuth, async (req, res) => {
    try {
      const { image } = req.body ?? {};
      const maxImageBytes = 6 * 1024 * 1024;
      const check = validateImageDataUri(image, { maxBytes: maxImageBytes, measureDecoded: true });
      if (!check.ok) return res.status(400).json({ ok: false, error: check.error });

      if (typeof solver.ai?.ocrImage !== 'function') {
        return res.status(503).json({ ok: false, error: 'استخراج متن از عکس در دسترس نیست.' });
      }
      const comma = image.indexOf(',');
      const key = createHash('sha256')
        .update(JSON.stringify([
          'ocr-v1', process.env.LOCAL_MATH_OCR || '', process.env.QWEN_OCR_MODEL || 'qwen-vl-ocr',
          process.env.QWEN_BASE_URL || '', image.slice(0, comma).toLowerCase(),
        ]))
        .update(Buffer.from(image.slice(comma + 1), 'base64'))
        .digest('hex');
      const cached = ocrCache.get(key);
      if (cached) {
        res.set('X-OCR-Cache', 'HIT');
        return res.json({ ok: true, text: cached });
      }

      let pending = pendingOcr.get(key);
      if (!pending) {
        pending = Promise.resolve().then(() => solver.ai.ocrImage(image)).then(result => {
          const text = typeof result?.text === 'string' ? result.text.trim() : '';
          if (text && text.length <= 16000) ocrCache.set(key, text, 15 * 60);
          return text;
        }).finally(() => pendingOcr.delete(key));
        pendingOcr.set(key, pending);
      }
      const text = await pending;
      if (!text) {
        return res.json({ ok: false, error: 'متنی در عکس پیدا نشد. لطفاً عکسِ واضح‌تری امتحان کنید.' });
      }
      res.set('X-OCR-Cache', 'MISS');
      return res.json({ ok: true, text });
    } catch (e) {
      console.error('[OCR API] Error:', e.code || e.cause?.code || e.name, e.status || '');
      let status = 503;
      let error = 'سرویس استخراج متن از عکس در دسترس نیست. بعداً دوباره تلاش کنید.';
      if (e.code === 'AI_TIMEOUT') {
        status = 504;
        error = 'پردازش عکس زمان‌بر شد. دوباره تلاش کنید.';
      } else if ([400, 413, 415, 422].includes(e.status)) {
        status = 400;
        error = 'سرویس پردازش عکس این فایل را نپذیرفت. یک عکس واضح PNG یا JPEG امتحان کنید.';
      }
      return res.status(status).json({ ok: false, error });
    }
  });

  // ── POST /api/pdf — تولید PDF جداگانه از queryKey یا query ────────────
  router.post('/pdf', auth, async (req, res) => {
    try {
      const userId = req.user?.userId || req.user?.id;
      const { query, queryKey } = req.body || {};

      // Check PDF access
      const sub = await getActiveSubscription(db, userId);
      const userPlan = req.user?.isAdmin ? 'pro' : (sub?.plan ?? 'free');
      const planInfo = (await getConfiguredPlans(db))[userPlan];
      const isAdminUser = req.user?.isAdmin || false;
      if (!planInfo?.pdfEnabled && !isAdminUser) {
        return res.status(403).json({
          ok: false,
          error: 'دسترسی به PDF نیاز به اشتراک پایه یا بالاتر دارد.',
          upgradeRequired: true,
        });
      }

      if (!solver.pdf) {
        return res.status(503).json({
          ok: false,
          error: 'سرویس PDF در دسترس نیست — لطفاً با پشتیبانی تماس بگیرید.',
        });
      }

      // Try to get solution from knowledge base first (faster)
      let solutionText = '', latexText = '';
      if (queryKey) {
        const entry = await db.getKnowledgeEntry(queryKey);
        if (entry) {
          solutionText = entry.latexSolution || entry.clarifiedQuery || query || '';
          latexText    = entry.latexSolution || '';
        }
      }
      if (!solutionText && query) {
        solutionText = query;
      }
      if (!solutionText) {
        return res.status(400).json({ ok: false, error: 'query یا queryKey لازم است.' });
      }

      // Generate PDF
      let pdfBuffer;
      try {
        pdfBuffer = await solver.pdf.generateFromSolution({
          query:    query || solutionText,
          solution: latexText || solutionText,
          title:    'راه‌حل ریاضی',
          author:   'ریاضی‌یار AI',
          metadata: { category: 'math', verified: true },
        });
      } catch (pdfErr) {
        return res.status(500).json({
          ok: false,
          error: 'خطا در ساخت PDF: ' + (pdfErr.message || 'نامشخص'),
          detail: pdfErr.message,
        });
      }

      if (!pdfBuffer || pdfBuffer.length < 100) {
        return res.status(500).json({ ok: false, error: 'PDF خالی تولید شد — دوباره تلاش کنید.' });
      }

      return res.json({
        ok: true,
        pdfBase64: pdfBuffer.toString('base64'),
        sizeByes: pdfBuffer.length,
      });

    } catch(e) {
      return res.status(500).json({ ok: false, error: 'خطای داخلی: ' + e.message });
    }
  });

  // ── POST /api/hint ───────────────────────────────────────────────────
  router.post('/hint', tryAuth, async (req, res) => {
    const { query } = req.body ?? {};
    if (typeof query !== 'string' || !query.trim()) return res.status(400).json({ ok: false, error: 'سوال را وارد کنید' });
    if (query.trim().length > 1000) return res.status(400).json({ ok: false, error: 'سوال خیلی طولانی' });
    try {
      const analysis = await solver.ai?.analyze?.(query.trim());
      const hint = await solver.ai?.hint?.(query.trim(), analysis);
      return res.json({ ok: true, hint: hint || 'راهنمایی در دسترس نیست', difficulty: analysis?.difficulty });
    } catch(e) {
      return res.status(500).json({ ok: false, error: e.message });
    }
  });

  // ── POST /api/explain ─────────────────────────────────────────────
  router.post('/explain', tryAuth, async (req, res) => {
    const { topic } = req.body ?? {};
    if (!topic?.trim()) {
      return res.status(400).json({ ok: false, error: 'موضوع را وارد کنید.' });
    }

    const userId = req.user?.userId ?? req.user?.id ?? (req.ip ?? 'anon');
    const result = await solver.explain({ userId, topic: topic.trim() });

    if (!result.ok) {
      return res.status(422).json({ ok: false, error: result.error });
    }

    const response = {
      ok: true,
      latex: result.explanation || result.latex,
      pdfAvailable: result.pdfAvailable ?? false
    };

    if (result.pdfAvailable && result.pdfBuffer) {
      response.pdfBase64 = result.pdfBuffer.toString('base64');
    }

    return res.json(response);
  });



  // ── GET /api/stats ─────────────────────────────────────────────────
  router.get('/stats', auth, async (req, res) => {
    try {
      const stats = await db.getStats();
      return res.json({ ok: true, stats });
    } catch (e) {
      return res.status(500).json({ ok: false, error: e.message });
    }
  });

  // ── GET /api/user/analytics — موضوعاتی که کاربر یاد گرفته (analytics.html) ──
  // db.getUserLearningStats قبلاً وجود داشت ولی هیچ روتی صداش نمی‌زد — مثل
  // /api/user/stats، فرانت‌اند مسیر نامعادلی (/api/user/analytics) صدا می‌زد
  router.get('/user/analytics', auth, async (req, res) => {
    try {
      const userId = req.user.userId || req.user.id;
      const { topics, totalTokens } = await db.getUserLearningStats(userId);
      return res.json({
        ok: true,
        data: {
          totalTokens,
          topics: topics.map(t => ({ type: t.mathType, difficulty: t.difficulty, cnt: t.cnt, avgConf: t.avgConf, lastSeen: t.lastSeen })),
        },
      });
    } catch (e) {
      return res.status(500).json({ ok: false, error: e.message });
    }
  });

  // ── GET /api/user/stats — نوار محدودیت روزانهٔ کاربر (solve.html) ──
  // قبلاً چنین مسیری اصلاً وجود نداشت؛ فرانت‌اند این نام را صدا می‌زد و
  // بی‌صدا به fallback ایستا (index.html با status 200) می‌خورد، پس خطا
  // فقط در کنسول مرورگر (نه در لاگ سرور) قابل مشاهده بود
  router.get('/user/stats', auth, async (req, res) => {
    try {
      const userId = req.user.userId || req.user.id;

      // dashboard.html's loadStats() reads totalQueries/avgConfidence/topicCount off
      // this response — این endpoint قبلاً هیچ‌کدوم رو برنمی‌گردوند (نه برای ادمین، نه
      // برای کاربر عادی)، پس کارت‌های «کل سوالات»/«سوالات حل شده»/«دقت پاسخ‌ها»/«موضوعات
      // پوشش‌داده» همیشه صفر می‌ماندند حتی برای کاربری با ده‌ها سوالِ واقعیِ حل‌شده —
      // چون فرانت با `|| 0` بی‌صدا fallback می‌کرد. مقادیر را از همان منابعی می‌خوانیم
      // که /api/auth/me (totalQueries) و /api/user/analytics (avgConfidence/topicCount)
      // از قبل استفاده می‌کنند
      const [user, learning] = await Promise.all([
        db.getUser(userId),
        db.getUserLearningStats(userId).catch(() => ({ topics: [] })),
      ]);
      const totalQueries = user?.totalQueries || 0;
      const topics = learning.topics || [];
      const topicCount = new Set(topics.map(t => t.mathType)).size;
      const topicTotalCnt = topics.reduce((s, t) => s + (t.cnt || 0), 0);
      const avgConfidence = topicTotalCnt > 0
        ? topics.reduce((s, t) => s + (t.avgConf || 0) * (t.cnt || 0), 0) / topicTotalCnt
        : 0;

      if (req.user?.isAdmin) {
        // قبلاً queriesToday هم اینجا هاردکد ۰ بود، در حالی که /api/auth/me برای همین
        // کاربر مقدار واقعی رو نشون می‌داد — یعنی دو endpoint برای یک لحظه دو عدد
        // متفاوت برمی‌گردوندن
        return res.json({ ok: true, stats: { plan: 'pro', queriesToday: user?.queriesToday || 0, dailyLimit: 999999, usagePercent: 0, totalQueries, avgConfidence, topicCount } });
      }
      const allowed = await authService.checkQueryAllowed(userId);
      const dailyLimit = allowed.limit ?? 5;
      const usagePercent = dailyLimit > 0 ? Math.round((allowed.queriesToday / dailyLimit) * 100) : 0;
      return res.json({
        ok: true,
        stats: { plan: allowed.plan || 'free', queriesToday: allowed.queriesToday ?? 0, dailyLimit, usagePercent, totalQueries, avgConfidence, topicCount },
      });
    } catch (e) {
      return res.status(500).json({ ok: false, error: e.message });
    }
  });






  // ── GET /api/knowledge/stats ───────────────────────────────────────
  // آمار عمومی پایگاه دانش — برای نمایش در فرانت‌اند («فلان مسئله یاد گرفته شده»)
  router.get('/knowledge/stats', async (_req, res) => {
    try {
      const stats = await db.getKnowledgeStats();
      return res.json({ ok: true, stats });
    } catch (e) {
      return res.status(500).json({ ok: false, error: e.message });
    }
  });

  // ── GET /api/health ────────────────────────────────────────────────
  router.get('/health', (_req, res) => {
    res.json({
      ok: true,
      service: 'math-solver-web',
      time: new Date().toISOString(),
      version: '1.0.0'
    });
  });

  // ── ADMIN ROUTES ──────────────────────────────────────────────────
  // Note: all /api/admin/* routes live in routes/admin.js (mounted at
  // /api/admin before this router), so they are handled there instead.

  router.get('/user/queries', auth, async (req, res) => {
    try {
      const userId = req.user.userId || req.user.id;
      const page = Math.max(1, parseInt(req.query.page) || 1);
      const limit = Math.max(1, Math.min(parseInt(req.query.limit) || 10, 50));
      const search = req.query.search || '';

      let queries = await db.getUserQueries(userId, 500);

      if (search) {
        const s = search.toLowerCase();
        queries = queries.filter(q =>
          (q.rawQuery || '').toLowerCase().includes(s) ||
          (q.clarifiedQuery || '').toLowerCase().includes(s)
        );
      }

      const total = queries.length;
      const items = queries.slice((page - 1) * limit, page * limit).map(q => ({
        id: q.id,
        query: q.clarifiedQuery || q.rawQuery || '',
        status: q.status,
        solved: q.status === 'solved' || q.status === 'cached' || q.status === 'knowledge_base',
        method: q.solutionMethod,
        // type/mathType هر دو ست می‌شوند چون مصرف‌کننده‌های مختلف (profile.html,
        // tools.html) نام فیلد متفاوتی برای همین ستون دیتابیس انتظار دارند
        type: q.mathType,
        mathType: q.mathType,
        difficulty: q.difficulty,
        createdAt: q.timestamp || q.createdAt,
      }));

      return res.json({ ok: true, items, total, page, limit });
    } catch (e) {
      return res.status(500).json({ ok: false, error: e.message });
    }
  });

  // ── PUT /api/user/update ──────────────────────────────────────────
  router.put('/user/update', auth, async (req, res) => {
    try {
      const userId = req.user.userId || req.user.id;
      // SECURITY: never allow isAdmin, passwordHash, status via this route
      const { name, phone } = req.body;

      if (!name || name.trim().length < 2) {
        return res.status(400).json({ ok: false, error: 'نام باید حداقل ۲ کاراکتر باشد.' });
      }

      await db.updateUser(userId, {
        name: name.trim(),
        phone: phone?.trim() || null,
        updatedAt: new Date().toISOString(),
      });

      return res.json({ ok: true, message: 'اطلاعات با موفقیت به‌روز شد.' });
    } catch (e) {
      return res.status(500).json({ ok: false, error: e.message });
    }
  });

  // ── PUT /api/user/settings ────────────────────────────────────────
  router.put('/user/settings', auth, async (req, res) => {
    try {
      // تنظیمات کاربر (تم، زبان و...) client-side است — فقط تأیید برمی‌گردانیم
      return res.json({ ok: true });
    } catch (e) {
      return res.status(500).json({ ok: false, error: e.message });
    }
  });

  // ── PUT /api/auth/profile — update name/phone/bio ──────────────────
  router.put('/auth/profile', auth, async (req, res) => {
    try {
      const userId = req.user?.userId || req.user?.id;
      const { name, phone, bio } = req.body;
      if (!name || name.trim().length < 2)
        return res.status(400).json({ ok: false, error: 'نام باید حداقل ۲ کاراکتر باشد' });
      await db.updateUser(userId, {
        name: name.trim(),
        phone: (phone || '').trim() || null,
        bio:   (bio   || '').trim() || null,
      });
      const user = await db.getUserById(userId);
      return res.json({ ok: true, user, message: 'پروفایل بروزرسانی شد' });
    } catch(e) { return res.status(500).json({ ok: false, error: e.message }); }
  });

  // ── DELETE /api/auth/delete-account — profile.html deleteAccount() ──
  router.delete('/auth/delete-account', auth, async (req, res) => {
    try {
      const userId = req.user?.userId || req.user?.id;
      const user = await db.getUserById(userId);
      if (!user) return res.status(404).json({ ok: false, error: 'کاربر یافت نشد' });
      if (user.isAdmin) return res.status(403).json({ ok: false, error: 'حذف حساب ادمین مجاز نیست' });
      await db.deleteUser(userId);
      return res.json({ ok: true, message: 'حساب کاربری حذف شد' });
    } catch(e) { return res.status(500).json({ ok: false, error: e.message }); }
  });

  // ── POST /api/user/avatar — profile.html uploadAvatar() ─────────────
  router.post('/user/avatar', auth, async (req, res) => {
    try {
      const userId = req.user?.userId || req.user?.id;
      const { avatar } = req.body;
      const check = validateImageDataUri(avatar);
      if (!check.ok) return res.status(400).json({ ok: false, error: check.error });
      await db.updateUser(userId, { avatar });
      return res.json({ ok: true, avatar, message: 'عکس پروفایل ذخیره شد' });
    } catch(e) { return res.status(500).json({ ok: false, error: e.message }); }
  });

  // ── DELETE /api/user/avatar ────────────────────────────────────────
  router.delete('/user/avatar', auth, async (req, res) => {
    try {
      const userId = req.user?.userId || req.user?.id;
      await db.updateUser(userId, { avatar: null });
      return res.json({ ok: true, message: 'عکس پروفایل حذف شد' });
    } catch(e) { return res.status(500).json({ ok: false, error: e.message }); }
  });

  // ════════════════════════════════════════════════════════════════
  // User-Taught Lessons — هر کاربر می‌تواند به AI ریاضی یاد بدهد
  // Mistral به‌عنوان داور خودکار صحت/کیفیت را همان لحظه بررسی می‌کند
  // ════════════════════════════════════════════════════════════════

  // ── POST /api/lessons — ثبت درس جدید + داوری فوری توسط Mistral ──────
  router.post('/lessons', auth, async (req, res) => {
    try {
      const userId = req.user?.userId || req.user?.id;
      const { title, content, latex, category, difficulty } = req.body || {};

      if (!title || title.trim().length < 5)
        return res.status(400).json({ ok: false, error: 'عنوان درس باید حداقل ۵ کاراکتر باشد' });
      if (!content || content.trim().length < 20)
        return res.status(400).json({ ok: false, error: 'متن درس باید حداقل ۲۰ کاراکتر باشد (سوال+جواب یا توضیح کامل بنویسید)' });
      if (content.length > 3000)
        return res.status(400).json({ ok: false, error: 'متن درس بیش از حد طولانی است (حداکثر ۳۰۰۰ کاراکتر)' });

      const user = await db.getUser(userId);
      const authorName = user?.name || user?.email?.split('@')[0] || 'کاربر';

      const lessonId = await db.createUserLesson({
        userId,
        authorName,
        title: title.trim().substring(0, 200),
        content: content.trim(),
        latex: latex?.trim()?.substring(0, 300) || null,
        category: category || 'general',
        difficulty: difficulty || 'intermediate',
      });

      // داوری فوری با Mistral (همان لحظه که شما خواستید)
      const reviewer = req.app.get('lessonReviewer');
      if (!reviewer) {
        return res.json({ ok: true, lessonId, status: 'pending', message: 'درس ثبت شد؛ سیستم داوری موقتاً در دسترس نیست، بعداً بررسی می‌شود.' });
      }

      const result = await reviewer.reviewLesson(lessonId);

      if (result.status === 'approved') {
        return res.json({
          ok: true, lessonId, status: 'approved',
          message: '✅ درس شما تأیید شد و به دانش مشترک اضافه شد! حالا همه کاربران از آن استفاده می‌کنند.',
          verdict: result.verdict?.reasonFa,
          score: result.verdict?.score,
        });
      }
      if (result.status === 'rejected') {
        return res.json({
          ok: true, lessonId, status: 'rejected',
          message: '❌ درس شما توسط داور رد شد.',
          verdict: result.verdict?.reasonFa || 'دلیل مشخص نشد',
          score: result.verdict?.score,
        });
      }
      return res.json({ ok: true, lessonId, status: result.status || 'pending', message: 'درس در انتظار بررسی است.' });

    } catch(e) { return res.status(500).json({ ok: false, error: e.message }); }
  });

  // ── GET /api/lessons/mine — لیست درس‌های ثبت‌شده توسط کاربر فعلی ────
  router.get('/lessons/mine', auth, async (req, res) => {
    try {
      const userId = req.user?.userId || req.user?.id;
      const page = Math.max(1, parseInt(req.query.page) || 1);
      const limit = Math.max(1, Math.min(parseInt(req.query.limit) || 10, 100));
      const { items, total } = await db.getUserLessons(userId, { page, limit });
      return res.json({ ok: true, items, total, page, limit });
    } catch(e) { return res.status(500).json({ ok: false, error: e.message }); }
  });

  // ── GET /api/lessons/shared — مرور دانش مشترک (برای نمایش عمومی) ────
  router.get('/lessons/shared', auth, async (req, res) => {
    try {
      const page = Math.max(1, parseInt(req.query.page) || 1);
      const limit = Math.max(1, Math.min(parseInt(req.query.limit) || 20, 100));
      const search = req.query.search || '';
      const { items, total } = await db.getSharedKnowledgeList({ page, limit, search });
      return res.json({ ok: true, items, total, page, limit });
    } catch(e) { return res.status(500).json({ ok: false, error: e.message }); }
  });

  // ── GET /api/lessons/contributors — جدول برترین معلم‌ها ─────────────
  router.get('/lessons/contributors', auth, async (req, res) => {
    try {
      const limit = Math.max(1, Math.min(parseInt(req.query.limit) || 10, 100));
      const contributors = await db.getTopContributors(limit);
      return res.json({ ok: true, contributors });
    } catch(e) { return res.status(500).json({ ok: false, error: e.message }); }
  });

  // ── POST /api/payment/create — payment.html buyPlan() ───────────────
  router.post('/payment/create', auth, async (req, res) => {
    try {
      const userId = req.user?.userId || req.user?.id;
      const { plan } = req.body;
      if (!['basic','pro'].includes(plan))
        return res.status(400).json({ ok: false, error: 'طرح نامعتبر است' });
      // پیدا شد ۲۰۲۶-۰۹-۰۴ — باگِ واقعی: این route قبلاً منطقِ کاملاً جدا و
      // قیمت‌هایِ هاردکدِ خودش را داشت (500000/1200000 ریال) که هیچ‌وقت با
      // PLANS (src/services/auth.js — همون منبعِ حقیقتی که ربات‌ها هم ازش
      // استفاده می‌کنن) هماهنگ نمی‌شد؛ یعنی وب‌سایت و ربات‌ها می‌تونستن برایِ
      // همون پلن مبلغِ متفاوت بگیرن. حالا همون PaymentService/PLANS ای که
      // ربات‌ها استفاده می‌کنن رو صدا می‌زنه — یک منبعِ واحد برایِ قیمت‌گذاری
      if (!paymentService) {
        return res.status(503).json({ ok: false, error: 'سرویسِ پرداخت در دسترس نیست.' });
      }
      const baseUrl = process.env.BASE_URL || 'http://localhost:3000';
      const user = await db.getUser(userId);
      try {
        const result = await paymentService.requestPayment({ userId, plan, userEmail: user?.email, userName: user?.name });
        if (result?.ok && result.redirectUrl) {
          return res.json({ ok: true, paymentUrl: result.redirectUrl });
        }
        throw new Error(result?.error || 'درگاه پرداخت درخواست را رد کرد');
      } catch (payErr) {
        // درگاه هنوز تنظیم نشده (merchant واقعی نیست) یا درخواست رد شد —
        // به‌جایِ ۵۰۲ِ خام، همون تجربه‌ی توضیحی‌ای که از قبل بود («با ادمین
        // تماس بگیر») رو نشون بده؛ payment.html این حالت رو با راهنماییِ
        // «تیکتِ پشتیبانی بزن» هم تکمیل می‌کند
        console.warn('[Payment] Zarinpal request failed, falling back to sandbox notice:', payErr.message);
        return res.json({
          ok: true,
          paymentUrl: `${baseUrl}/payment.html?status=sandbox&plan=${plan}`,
          sandbox: true,
        });
      }
    } catch(e) { return res.status(500).json({ ok: false, error: e.message }); }
  });

  // ── GET /api/ping — health check ─────────────────────────────────────
  router.get('/ping', (_req, res) => {
    const key = (process.env.MISTRAL_API_KEY || '').trim();
    const keySet = key.length >= 10 && !key.includes('your_');
    return res.json({
      ok:         true,
      server:     'ریاضی‌یار v2.0',
      time:       new Date().toISOString(),
      aiKeySet:   keySet,
      aiKeyPreview: keySet ? key.substring(0,8)+'...'+key.slice(-4) : 'NOT SET',
      model:      process.env.MISTRAL_MODEL || 'mistral-large-latest',
    });
  });

  // ── POST /api/auth/change-password ───────────────────────────────
  router.post('/auth/change-password', auth, async (req, res) => {
    try {
      const userId = req.user.userId || req.user.id;
      const { currentPassword, newPassword } = req.body;

      if (!currentPassword || !newPassword) {
        return res.status(400).json({ ok: false, error: 'رمز عبور فعلی و جدید الزامی است.' });
      }
      if (newPassword.length < 6) {
        return res.status(400).json({ ok: false, error: 'رمز عبور جدید باید حداقل ۶ کاراکتر باشد.' });
      }

      const user = await db.getUser(userId);
      if (!user) return res.status(404).json({ ok: false, error: 'کاربر یافت نشد.' });

      // Verify current password
      const { default: bcrypt } = await import('bcryptjs');
      const valid = await bcrypt.compare(currentPassword, user.passwordHash);
      if (!valid) {
        return res.status(401).json({ ok: false, error: 'رمز عبور فعلی نادرست است.' });
      }

      const newHash = await bcrypt.hash(newPassword, 10);
      await db.updateUser(userId, { passwordHash: newHash });

      return res.json({ ok: true, message: 'رمز عبور با موفقیت تغییر یافت.' });
    } catch (e) {
      return res.status(500).json({ ok: false, error: e.message });
    }
  });

  // ── POST /api/subscription/cancel ────────────────────────────────
  router.post('/subscription/cancel', auth, async (req, res) => {
    try {
      const userId = req.user.userId || req.user.id;
      const sub = await getActiveSubscription(db, userId);
      if (!sub || sub.plan === 'free') {
        return res.status(400).json({ ok: false, error: 'اشتراک فعالی برای لغو وجود ندارد.' });
      }
      // Downgrade to free (don't delete, just reset plan)
      await db.upsertSubscription({ userId, plan: 'free', expiresAt: null });
      return res.json({ ok: true, message: 'اشتراک با موفقیت لغو شد.' });
    } catch (e) {
      return res.status(500).json({ ok: false, error: e.message });
    }
  });

  // ── DELETE /api/user/delete ───────────────────────────────────────
  router.delete('/user/delete', auth, async (req, res) => {
    try {
      const userId = req.user.userId || req.user.id;
      await db.deleteUser(userId);
      return res.json({ ok: true, message: 'حساب کاربری حذف شد.' });
    } catch (e) {
      return res.status(500).json({ ok: false, error: e.message });
    }
  });


  // ── POST /api/feedback — بازخورد کاربر برای یادگیری ──────────────
  router.post('/feedback', optionalAuth, async (req, res) => {
    try {
      const { queryKey, rating } = req.body;
      if (!queryKey || !rating || rating < 1 || rating > 5) {
        return res.status(400).json({ ok: false, error: 'queryKey و rating (1-5) الزامی است.' });
      }
      const userId = req.user?.userId || req.user?.id || req.ip;
      const result = await solver.submitFeedback({ queryKey, rating: parseInt(rating), userId });
      return res.json(result);
    } catch (e) {
      return res.status(500).json({ ok: false, error: e.message });
    }
  });

  // ── بسته‌ی مطالعه (فلش‌کارت / پادکست) — با کلیدهای AI سایت ──
  const study = new StudyService(solver.ai);
  const studyHandler = (kind) => async (req, res) => {
    try {
      const topic = String(req.body?.topic || req.body?.query || '').trim().slice(0, 1500);
      let solution = String(req.body?.solution || '').trim().slice(0, 6000);
      if (!topic && !solution) return res.status(400).json({ ok: false, error: 'موضوع یا سؤال را وارد کن.' });
      if (!solution && topic) {
        try {
          const kb = await db.getKnowledgeEntry(normalizeQueryKey(topic));
          solution = String(kb?.latexSolution || '').slice(0, 6000);
        } catch { /* بدون پایگاه‌دانش هم کار می‌کند */ }
      }
      const data = kind === 'flashcards'
        ? await study.flashcards({ topic: topic || solution.slice(0, 300), solution, count: req.body?.count })
        : await study.podcast({ topic: topic || solution.slice(0, 300), solution });
      return res.json({ ok: true, usedKnowledgeBase: !!solution && !req.body?.solution, ...data });
    } catch (e) {
      return res.status(500).json({ ok: false, error: e.message });
    }
  };
  // هر تولید ۱–۲ فراخوانی AI است؛ سقفِ جدا از محدودیتِ عمومی تا هزینه‌ی کلیدها کنترل شود
  const studyLimiter = rateLimit({
    windowMs: 15 * 60 * 1000, max: 12, standardHeaders: true, legacyHeaders: false,
    keyGenerator: (req) => String(req.userId || req.ip),
    handler: (_req, res) => res.status(429).json({ ok: false, error: 'سقف تولید بسته‌ی مطالعه پر شد؛ کمی بعد دوباره امتحان کن.' }),
  });
  router.post('/study/flashcards', auth, studyLimiter, studyHandler('flashcards'));
  router.post('/study/podcast', auth, studyLimiter, studyHandler('podcast'));

  return router;
}