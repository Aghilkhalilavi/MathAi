// src/routes/admin.js
import express from 'express';
import multer from 'multer';
import { createRequire } from 'module';
import { authenticate } from '../middleware/auth.js';
import { isAdmin } from '../middleware/admin.js';
import { rateLimit } from 'express-rate-limit';
import bcrypt from 'bcryptjs';
import { LEVELS } from '../teaching/curriculum.js';
import { escapeLatex } from '../latexService.js';
import { PLANS } from '../services/auth.js';
import { SeImporter } from '../services/seImporter.js';

// pdf-parse نسخهٔ ۲ کلاس‌محور CommonJS است — createRequire همان راه‌حل
// استانداردی است که در scripts.js هم برای همین مشکل استفاده شد
const require = createRequire(import.meta.url);
const { PDFParse } = require('pdf-parse');

// آپلود کتاب/LaTeX برای خودآموزی — عمداً multipart/form-data (نه base64 در JSON)
// چون سقف بدنهٔ JSON کل اپ ۲ مگابایته (server.js) و یک کتاب واقعی (۴۰+ مگابایت)
// از آن رد نمی‌شد؛ multer کاملاً جدا از آن پارسر عمل می‌کند و سقف مستقل خودش را دارد
const bookUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 30 * 1024 * 1024 }, // ۳۰ مگابایت
  fileFilter: (req, file, cb) => {
    const ok = file.mimetype === 'application/pdf' || /\.(tex)$/i.test(file.originalname);
    cb(ok ? null : new Error('فقط فایل PDF یا LaTeX (.tex) مجاز است'), ok);
  },
});

// ── Admin rate limiting ──────────────────────────────────────────────
const adminRateLimit = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 100, // 100 requests per window
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    ok: false,
    error: 'درخواست‌های بیش از حد. لطفاً کمی صبر کنید.'
  }
});

export function createAdminRouter(db, cache = null) {
  const router = express.Router();
  const seImporter = new SeImporter({ db });

  // ── All admin routes require authentication + admin role ──
  router.use(authenticate);
  router.use(isAdmin);
  router.use(adminRateLimit);

  // ── GET /api/admin/stats ──────────────────────────────
  router.get('/stats', async (req, res) => {
    try {
      const stats = await db.getAdminStats();
      
      // Get daily activity (last 30 days)
      const dailyActivity = await db.getDailyActivity(30);
      
      // Get recent activity
      const recentActivity = await db.getRecentActivity(20);
      
      // Get knowledge base stats
      const knowledgeStats = await db.getKnowledgeStats();

      return res.json({
        ok: true,
        stats: {
          ...stats,
          // Normalize field names that admin.html expects
          knowledgeBase:       (knowledgeStats?.totalEntries ?? 0),
          dailyActivity:       dailyActivity || stats.dailyActivity || [],
          recentActivity:      recentActivity || [],
          knowledgeStats,
          // Extra convenience fields
          totalUsers:          stats.totalUsers          ?? 0,
          todayQueries:        stats.todayQueries        ?? 0,
          activeSubscriptions: stats.activeSubscriptions ?? 0,
        }
      });
    } catch (error) {
      console.error('Stats error:', error);
      return res.status(500).json({
        ok: false,
        error: 'خطا در دریافت آمار'
      });
    }
  });

  // ── GET /api/admin/users ───────────────────────────────
  router.get('/users', async (req, res) => {
    try {
      const page = Math.max(1, parseInt(req.query.page) || 1);
      const limit = Math.max(1, Math.min(parseInt(req.query.limit) || 20, 100));
      const skip = (page - 1) * limit;
      
      // Build filter (in-memory filtering for SQLite)
      const search = req.query.search?.toLowerCase();
      const statusFilter = req.query.status;
      const isAdminFilter = req.query.isAdmin !== undefined ? req.query.isAdmin === 'true' : undefined;
      const unusedFilter = {};
      if (false) {
        const filter = {};
        filter.$or = [];
        filter.status = '';
        filter.isAdmin = true;
      }
      
      let users = await db.getAllUsers();

      // Apply in-memory filters (SQLite DB returns all)
      if (search) {
        users = users.filter(u =>
          u.name?.toLowerCase().includes(search) ||
          u.email?.toLowerCase().includes(search) ||
          u.phone?.toLowerCase().includes(search)
        );
      }
      if (statusFilter) {
        users = users.filter(u => u.status === statusFilter);
      }
      if (isAdminFilter !== undefined) {
        users = users.filter(u => !!u.isAdmin === isAdminFilter);
      }

      const total = users.length;

      // Paginate
      users = users.slice(skip, skip + limit);

      // Get subscription info for each user
      const enriched = await Promise.all(users.map(async (user) => {
        const subscription = await db.getSubscription(user.id);
        return {
          ...user,
          subscription: subscription || null,
          hasActiveSubscription: subscription?.isActive === 1
        };
      }));

      return res.json({
        ok: true,
        users: enriched,
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit)
      });
    } catch (error) {
      console.error('Get users error:', error);
      return res.status(500).json({
        ok: false,
        error: 'خطا در دریافت کاربران'
      });
    }
  });

  // ── GET /api/admin/users/:id ───────────────────────────
  router.get('/users/:id', async (req, res) => {
    try {
      const { id } = req.params;
      const user = await db.getUser(id);
      
      if (!user) {
        return res.status(404).json({
          ok: false,
          error: 'کاربر یافت نشد'
        });
      }
      
      // Get additional user data
      const subscription = await db.getSubscription(id);
      const queries = await db.getUserQueries(id, 10);
      const payments = await db.getUserPayments(id);
      
      return res.json({
        ok: true,
        user: {
          ...user,
          subscription,
          recentQueries: queries,
          payments: payments.slice(0, 5)
        }
      });
    } catch (error) {
      console.error('Get user error:', error);
      return res.status(500).json({
        ok: false,
        error: 'خطا در دریافت کاربر'
      });
    }
  });

  // ── POST /api/admin/users ──────────────────────────────
  router.post('/users', async (req, res) => {
    try {
      const { name, email, phone, password, isAdmin = false } = req.body;
      
      // Validate
      if (!name || !email || !password) {
        return res.status(400).json({
          ok: false,
          error: 'نام، ایمیل و رمز عبور الزامی هستند.'
        });
      }
      
      // Check existing
      const existing = await db.getUserByEmail(email);
      if (existing) {
        return res.status(400).json({
          ok: false,
          error: 'این ایمیل قبلاً ثبت شده است.'
        });
      }
      
      // Hash password before storing
      const passwordHash = await bcrypt.hash(password, 10);
      const user = await db.createUser({
        name,
        email,
        phone: phone || null,
        passwordHash: passwordHash,
        isAdmin: !!isAdmin
      });
      
      return res.status(201).json({
        ok: true,
        user,
        message: 'کاربر با موفقیت ایجاد شد.'
      });
    } catch (error) {
      console.error('Create user error:', error);
      return res.status(500).json({
        ok: false,
        error: 'خطا در ایجاد کاربر'
      });
    }
  });

  // ── PUT /api/admin/users/:id ───────────────────────────
  router.put('/users/:id', async (req, res) => {
    try {
      const { id } = req.params;
      const { name, email, phone, status, isAdmin, password } = req.body;
      
      // Check if user exists
      const existing = await db.getUser(id);
      if (!existing) {
        return res.status(404).json({
          ok: false,
          error: 'کاربر یافت نشد'
        });
      }
      
      const updates = {};
      if (name) updates.name = name;
      if (email) updates.email = email;
      if (phone !== undefined) updates.phone = phone;
      if (status) updates.status = status;
      if (isAdmin !== undefined) updates.isAdmin = isAdmin;
      if (password) updates.passwordHash = await bcrypt.hash(password, 10);
      
      const user = await db.updateUser(id, updates);
      
      return res.json({
        ok: true,
        user,
        message: 'کاربر با موفقیت بروزرسانی شد.'
      });
    } catch (error) {
      console.error('Update user error:', error);
      return res.status(500).json({
        ok: false,
        error: 'خطا در بروزرسانی کاربر'
      });
    }
  });

  // ── DELETE /api/admin/users/:id ────────────────────────
  router.delete('/users/:id', async (req, res) => {
    try {
      const { id } = req.params;
      
      // Prevent deleting self
      if (id === req.userId) {
        return res.status(400).json({
          ok: false,
          error: 'نمی‌توانید خودتان را حذف کنید.'
        });
      }
      
      // Check if user exists
      const user = await db.getUser(id);
      if (!user) {
        return res.status(404).json({
          ok: false,
          error: 'کاربر یافت نشد'
        });
      }
      
      await db.deleteUser(id);
      
      return res.json({
        ok: true,
        message: 'کاربر با موفقیت حذف شد.'
      });
    } catch (error) {
      console.error('Delete user error:', error);
      return res.status(500).json({
        ok: false,
        error: 'خطا در حذف کاربر'
      });
    }
  });

  // ── GET /api/admin/subscriptions ──────────────────────
  router.get('/subscriptions', async (req, res) => {
    try {
      const page = Math.max(1, parseInt(req.query.page) || 1);
      const limit = Math.max(1, Math.min(parseInt(req.query.limit) || 20, 100));
      const skip = (page - 1) * limit;
      
      const filter = {};
      if (req.query.plan) filter.plan = req.query.plan;
      if (req.query.active !== undefined) {
        filter.isActive = req.query.active === 'true' ? 1 : 0;
      }
      if (req.query.search) {
        // This would need to be handled differently with SQLite
        // For now, we'll filter after fetching
      }
      
      const subscriptions = await db.getAllSubscriptions();
      
      // Apply filters
      let filtered = subscriptions;
      if (filter.plan) {
        filtered = filtered.filter(s => s.plan === filter.plan);
      }
      if (filter.isActive !== undefined) {
        filtered = filtered.filter(s => s.isActive === filter.isActive);
      }
      
      // Paginate
      const paginated = filtered.slice(skip, skip + limit);
      
      // Get user names
      const enriched = await Promise.all(paginated.map(async (sub) => {
        const user = await db.getUser(sub.userId);
        return {
          ...sub,
          userName: user?.name || 'نامشخص',
          userEmail: user?.email || 'نامشخص',
          // sub.pdfEnabled (the raw DB column) is never actually written by any
          // code path and stays 0 forever — the real answer lives in PLANS,
          // keyed by the subscription's plan, same as everywhere else in the app.
          pdfEnabled: !!PLANS[sub.plan]?.pdfEnabled,
        };
      }));

      return res.json({
        ok: true,
        subscriptions: enriched,
        total: filtered.length,
        page,
        limit,
        totalPages: Math.ceil(filtered.length / limit)
      });
    } catch (error) {
      console.error('Get subscriptions error:', error);
      return res.status(500).json({
        ok: false,
        error: 'خطا در دریافت اشتراک‌ها'
      });
    }
  });

  // ── POST /api/admin/subscriptions — فعال‌سازی دستی اشتراک توسط ادمین ──
  router.post('/subscriptions', async (req, res) => {
    try {
      const { userId, plan, duration = 30 } = req.body;

      if (!userId || !plan) {
        return res.status(400).json({
          ok: false,
          error: 'آیدی کاربر و طرح الزامی است.'
        });
      }
      if (!PLANS[plan]) {
        return res.status(400).json({
          ok: false,
          error: `طرح نامعتبر است. طرح‌های مجاز: ${Object.keys(PLANS).join('، ')}`
        });
      }

      // Check if user exists
      const user = await db.getUser(userId);
      if (!user) {
        return res.status(404).json({
          ok: false,
          error: 'کاربر یافت نشد'
        });
      }

      // duration<=0 یعنی نامحدود (بدون تاریخ انقضا) — قبلاً این حالت به‌جای
      // «نامحدود»، تاریخ انقضا را همین الان می‌گذاشت یعنی اشتراک از لحظهٔ
      // فعال‌سازی منقضی بود، دقیقاً برعکس چیزی که لیبل فرم ادعا می‌کرد.
      const days = parseInt(duration, 10);
      const expiresAt = Number.isFinite(days) && days > 0
        ? new Date(Date.now() + days * 86400000).toISOString()
        : null;

      const subscription = await db.upsertSubscription({
        userId,
        plan,
        expiresAt,
      });

      // برخلاف پرداخت واقعی (که در verifyPayment یک ردیف transactions ثبت
      // می‌کند)، این مسیر قبلاً هیچ ردیفی ثبت نمی‌کرد — یعنی در تاریخچهٔ
      // تراکنش‌های کاربر هیچ اثری از اعطای دستی ادمین نبود.
      await db.saveTransaction({
        userId,
        plan,
        amount: 0,
        authority: null,
        status: 'admin_grant',
      }).catch(() => {}); // ثبت آمار کمکی است؛ اگر شکست خورد نباید کل عملیات را متوقف کند

      return res.status(201).json({
        ok: true,
        subscription,
        message: expiresAt
          ? `اشتراک ${PLANS[plan].nameFa} تا ${new Date(expiresAt).toLocaleDateString('fa-IR')} فعال شد.`
          : `اشتراک ${PLANS[plan].nameFa} بدون تاریخ انقضا (نامحدود) فعال شد.`
      });
    } catch (error) {
      console.error('Create subscription error:', error);
      return res.status(500).json({
        ok: false,
        error: 'خطا در ایجاد اشتراک'
      });
    }
  });

  // ── DELETE /api/admin/subscriptions/:id ────────────────
  router.delete('/subscriptions/:id', async (req, res) => {
    try {
      const { id } = req.params;
      
      const result = await db.cancelSubscription(id);
      
      if (!result) {
        return res.status(404).json({
          ok: false,
          error: 'اشتراک یافت نشد'
        });
      }
      
      return res.json({
        ok: true,
        message: 'اشتراک با موفقیت لغو شد.'
      });
    } catch (error) {
      console.error('Cancel subscription error:', error);
      return res.status(500).json({
        ok: false,
        error: 'خطا در لغو اشتراک'
      });
    }
  });

  // ── GET /api/admin/queries ─────────────────────────────
  router.get('/queries', async (req, res) => {
    try {
      const page = Math.max(1, parseInt(req.query.page) || 1);
      const limit = Math.max(1, Math.min(parseInt(req.query.limit) || 20, 100));
      const skip = (page - 1) * limit;
      
      let filter = req.query.filter || 'all';
      let userId = req.query.userId || null;
      
      // Validate filter
      if (filter === 'today') {
        const today = new Date().toISOString().split('T')[0];
        // SQLite LIKE for date filtering
        const queries = await db.getQueries(filter, userId, limit, skip);
        // Additional date filtering would be needed
      } else if (filter === 'week') {
        const weekAgo = new Date();
        weekAgo.setDate(weekAgo.getDate() - 7);
        // Similar filtering
      }
      
      const queries = await db.getQueries(filter, userId, limit, skip);
      const total = await db.countQueries({});

      // Get user names
      const enriched = await Promise.all(queries.map(async (q) => {
        const user = await db.getUser(q.userId);
        let decisionTrace = null;
        try { decisionTrace = q.decisionTrace ? JSON.parse(q.decisionTrace) : null; } catch {}
        return {
          ...q,
          decisionTrace,
          userName: user?.name || 'نامشخص',
          userEmail: user?.email || 'نامشخص'
        };
      }));

      return res.json({
        ok: true,
        queries: enriched,
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit)
      });
    } catch (error) {
      console.error('Get queries error:', error);
      return res.status(500).json({
        ok: false,
        error: 'خطا در دریافت سوالات'
      });
    }
  });

  // ── GET /api/admin/queries/:id/pdf — دانلودِ PDFِ یک سوال از پنلِ ادمین ──
  // خودِ PDF جایی ذخیره نمی‌شود (فقط لحظه‌یِ solve به کاربر تحویل داده می‌شد) —
  // حالا که answer در queries ذخیره می‌شود، همون متن رو دوباره از رویِ همون
  // PDFGenerator ای که خودِ solve() استفاده می‌کند می‌سازیم، نه یک مسیرِ جدا
  router.get('/queries/:id/pdf', async (req, res) => {
    try {
      const pdf = req.app.get('pdf');
      if (!pdf) return res.status(503).json({ ok: false, error: 'تولیدِ PDF در این سرور فعال نیست' });
      const q = await db.getQueryById(req.params.id);
      if (!q) return res.status(404).json({ ok: false, error: 'سوال پیدا نشد' });
      if (!q.answer) return res.status(404).json({ ok: false, error: 'پاسخی برایِ این سوال ذخیره نشده (سوالِ قدیمی یا ناموفق)' });

      const buffer = await pdf.generateFromSolution({
        query: q.clarifiedQuery || q.rawQuery,
        solution: q.answer,
        title: 'راه‌حل ریاضی',
        author: 'ریاضی‌یار AI',
        metadata: { category: q.mathType, difficulty: q.difficulty, verified: !!q.verified },
      });
      if (!buffer) return res.status(500).json({ ok: false, error: 'تولیدِ PDF ناموفق بود' });

      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `attachment; filename="solution-${q.id}.pdf"`);
      return res.send(buffer);
    } catch (error) {
      console.error('Query PDF export error:', error);
      return res.status(500).json({ ok: false, error: 'خطا در تولیدِ PDF' });
    }
  });

  // ── GET /api/admin/community — دیدِ ادمین رویِ پرسش‌وپاسخِ عمومی ─────
  // (پیش‌تر communityDb.js متدهایش را داشت ولی هیچ route ادمینی نبود —
  // ادمین فقط با کوئری مستقیمِ DB می‌تونست ببینه چه کسی چه سوالی پرسیده)
  router.get('/community', async (req, res) => {
    try {
      const page = Math.max(1, parseInt(req.query.page) || 1);
      const limit = Math.max(1, Math.min(parseInt(req.query.limit) || 20, 100));
      const status = req.query.status || null;
      const { items, total } = await db.getCommunityQuestions({ page, limit, status });
      const enriched = await Promise.all(items.map(async (q) => {
        const user = await db.getUser(q.userId);
        return { ...q, userName: user?.name || 'نامشخص', userEmail: user?.email || 'نامشخص' };
      }));
      return res.json({ ok: true, items: enriched, total, page, limit, totalPages: Math.ceil(total / limit) });
    } catch (error) {
      console.error('Get community questions error:', error);
      return res.status(500).json({ ok: false, error: 'خطا در دریافتِ پرسش‌وپاسخ' });
    }
  });

  // ── دانلودِ موضوعی/تدریجیِ Math StackExchange (۲۰۲۶-۰۹-۰۹) ──────────
  // POST /api/admin/se-import  {tag, max?, minScore?} — دانلودِ اولیه (بر اساسِ بیشترین امتیاز)
  // POST /api/admin/se-update  {tag, max?, minScore?} — فقط جدیدتر از آخرین sync
  // GET  /api/admin/se-import-status — لیستِ تگ‌هایِ دانلودشده + وضعیت
  router.post('/se-import', async (req, res) => {
    try {
      const { tag, max, minScore } = req.body || {};
      if (!tag) return res.status(400).json({ ok: false, error: 'تگ الزامی است' });
      const result = await seImporter.importTag({ tag: String(tag).trim(), max, minScore, incremental: false });
      return res.json({ ok: true, ...result });
    } catch (error) {
      console.error('SE import error:', error);
      return res.status(500).json({ ok: false, error: error.message || 'خطا در دانلودِ موضوعی' });
    }
  });

  router.post('/se-update', async (req, res) => {
    try {
      const { tag, max, minScore } = req.body || {};
      if (!tag) return res.status(400).json({ ok: false, error: 'تگ الزامی است' });
      const result = await seImporter.importTag({ tag: String(tag).trim(), max, minScore, incremental: true });
      return res.json({ ok: true, ...result });
    } catch (error) {
      console.error('SE update error:', error);
      return res.status(500).json({ ok: false, error: error.message || 'خطا در به‌روزرسانیِ موضوع' });
    }
  });

  router.get('/se-import-status', async (req, res) => {
    try {
      const states = await db.listSeImportStates();
      return res.json({ ok: true, tags: states });
    } catch (error) {
      console.error('SE import status error:', error);
      return res.status(500).json({ ok: false, error: 'خطا در دریافتِ وضعیتِ دانلود' });
    }
  });

  // ── GET /api/admin/support — دیدِ ادمین رویِ تیکت‌هایِ پشتیبانی ──────
  // (خودِ src/routes/support.js یک مسیرِ admin دارد با ?all=true، ولی اونجا
  // نه پنلِ ادمین است نه sourceBadge/enrichment — این یکی مخصوصِ پنلِ ادمینه)
  router.get('/support', async (req, res) => {
    try {
      const page = Math.max(1, parseInt(req.query.page) || 1);
      const limit = Math.max(1, Math.min(parseInt(req.query.limit) || 20, 100));
      const status = req.query.status || null;
      const { items, total } = await db.getAllSupportQuestions({ page, limit, status });
      const enriched = await Promise.all(items.map(async (q) => {
        const user = await db.getUser(q.userId);
        return { ...q, userName: user?.name || 'نامشخص', userEmail: user?.email || 'نامشخص' };
      }));
      return res.json({ ok: true, items: enriched, total, page, limit, totalPages: Math.ceil(total / limit) });
    } catch (error) {
      console.error('Get support tickets error:', error);
      return res.status(500).json({ ok: false, error: 'خطا در دریافتِ تیکت‌هایِ پشتیبانی' });
    }
  });

  // ── GET /api/admin/settings ────────────────────────────
  router.get('/settings', async (req, res) => {
    try {
      const settings = await db.getSettings();
      return res.json({
        ok: true,
        settings
      });
    } catch (error) {
      console.error('Get settings error:', error);
      return res.status(500).json({
        ok: false,
        error: 'خطا در دریافت تنظیمات'
      });
    }
  });

  // ── PUT /api/admin/settings ────────────────────────────
  router.put('/settings', async (req, res) => {
    try {
      const settings = req.body;
      if (!settings || typeof settings !== 'object' || Array.isArray(settings)) {
        return res.status(400).json({ ok: false, error: 'فرمت تنظیمات نامعتبر است.' });
      }
      
      // Validate settings
      const validKeys = ['freeLimit', 'basicLimit', 'proLimit', 'pdfEnabled', 'basicPrice', 'proPrice'];
      const invalidKeys = Object.keys(settings).filter(key => !validKeys.includes(key));
      if (invalidKeys.length > 0) {
        return res.status(400).json({
          ok: false,
          error: `تنظیمات نامعتبر: ${invalidKeys.join(', ')}`
        });
      }
      
      const invalidValues = Object.entries(settings).some(([key, value]) =>
        key === 'pdfEnabled' ? typeof value !== 'boolean'
          : !Number.isSafeInteger(value) || value < (key.endsWith('Limit') ? 1 : 0));
      if (invalidValues) return res.status(400).json({ ok: false, error: 'مقدار تنظیمات نامعتبر است.' });
      await db.updateSettings(settings);
      
      return res.json({
        ok: true,
        message: 'تنظیمات با موفقیت ذخیره شد.'
      });
    } catch (error) {
      console.error('Update settings error:', error);
      return res.status(500).json({
        ok: false,
        error: 'خطا در ذخیره تنظیمات'
      });
    }
  });

  // ── GET/PUT /api/admin/bot-admins — شناسه‌هایِ عددیِ تلگرام/بله که باید در
  // ربات‌ها ادمین شناخته بشن (طبقِ درخواستِ صریحِ کاربر ۲۰۲۶-۰۹-۰۴: «فعلاً از
  // طریقِ ایدی‌م در بله و تلگرام») — جدا از رویِ /settings عمومی چون اونجا یک
  // whitelistِ کلیدهایِ ثابت داره که این فیلد توش نیست
  router.get('/bot-admins', async (req, res) => {
    try {
      const settings = await db.getSettings();
      return res.json({ ok: true, botAdminIds: settings.botAdminIds || { telegram: [], bale: [] } });
    } catch (error) {
      return res.status(500).json({ ok: false, error: 'خطا در دریافتِ لیستِ ادمین‌هایِ ربات' });
    }
  });

  router.put('/bot-admins', async (req, res) => {
    try {
      const toIdArray = (v) => String(v || '')
        .split(/[,\s]+/).map(s => s.trim()).filter(Boolean);
      const telegram = Array.isArray(req.body?.telegram) ? req.body.telegram.map(String) : toIdArray(req.body?.telegram);
      const bale = Array.isArray(req.body?.bale) ? req.body.bale.map(String) : toIdArray(req.body?.bale);
      await db.updateSettings({ botAdminIds: { telegram, bale } });
      return res.json({ ok: true, botAdminIds: { telegram, bale } });
    } catch (error) {
      return res.status(500).json({ ok: false, error: 'خطا در ذخیره‌یِ لیستِ ادمین‌هایِ ربات' });
    }
  });

  // ── GET /api/admin/logs ────────────────────────────────
  router.get('/logs', async (req, res) => {
    try {
      const limit = Math.max(1, Math.min(parseInt(req.query.limit) || 100, 500));
      const type = req.query.type || null;
      
      const logs = await db.getLogs(0, limit);
      
      // Filter by type if specified
      let filtered = logs;
      if (type) {
        filtered = logs.filter(log => log.type === type);
      }
      
      return res.json({
        ok: true,
        logs: filtered,
        total: filtered.length
      });
    } catch (error) {
      console.error('Get logs error:', error);
      return res.status(500).json({
        ok: false,
        error: 'خطا در دریافت گزارش‌ها'
      });
    }
  });

  // ── DELETE /api/admin/logs ─────────────────────────────
  router.delete('/logs', async (req, res) => {
    try {
      await db.clearLogs();
      return res.json({
        ok: true,
        message: 'گزارش‌ها با موفقیت پاک شدند.'
      });
    } catch (error) {
      console.error('Clear logs error:', error);
      return res.status(500).json({
        ok: false,
        error: 'خطا در پاک کردن گزارش‌ها'
      });
    }
  });

  // ── GET /api/admin/knowledge ───────────────────────────
  router.get('/knowledge', async (req, res) => {
    try {
      const search = req.query.search || null;
      const page = Math.max(parseInt(req.query.page) || 1, 1);
      const limit = Math.max(1, Math.min(parseInt(req.query.limit) || 20, 200));

      const [{ items, total }, stats] = await Promise.all([
        db.getKnowledgeEntriesPage({ search, page, limit }),
        db.getKnowledgeStats(),
      ]);

      return res.json({
        ok: true,
        data: items.map(e => ({
          id: e.queryKey,
          question: e.clarifiedQuery || e.rawQuery,
          category: e.category,
          difficulty: e.difficulty,
          confidence: e.confidence,
          uses: e.hitCount,
        })),
        total,
        hits: stats.totalHits,
        rate: stats.totalEntries ? Math.round((stats.verifiedCount / stats.totalEntries) * 100) : 0,
        categoryCount: stats.byCategory?.length || 0,
      });
    } catch (error) {
      console.error('Get knowledge error:', error);
      return res.status(500).json({
        ok: false,
        error: 'خطا در دریافت پایگاه دانش'
      });
    }
  });

  // «گزارشِ گپ‌هایِ موتورِ نمادین» — کدوم نوعِ سوال بیشترین حجمِ اسکالیت‌شده به AI
  // رو داره (یعنی موتورِ نمادین روش مطمئن نبود). یک لیستِ اولویت‌بندی‌شده برایِ
  // اینکه توسعه‌دهنده بعداً symbolicEngine.js رو با چه قابلیتی دستی گسترش بده —
  // نه اجرایِ خودکارِ کد (نسخه‌ی کم‌ریسکِ «AI به موتورِ نمادین درس می‌دهد»)
  router.get('/symbolic-gaps', async (req, res) => {
    try {
      const sinceDays = Math.min(parseInt(req.query.sinceDays) || 30, 365);
      const summary = await db.getSymbolicGapsSummary({ sinceDays });
      return res.json({ ok: true, sinceDays, gaps: summary });
    } catch (error) {
      console.error('Get symbolic gaps error:', error);
      return res.status(500).json({ ok: false, error: 'خطا در دریافتِ گزارشِ گپ‌ها' });
    }
  });

  router.get('/symbolic-gaps/:op', async (req, res) => {
    try {
      const examples = await db.getSymbolicGapExamples(req.params.op, 15);
      return res.json({ ok: true, op: req.params.op, examples });
    } catch (error) {
      console.error('Get symbolic gap examples error:', error);
      return res.status(500).json({ ok: false, error: 'خطا در دریافتِ نمونه‌ها' });
    }
  });

  // ── DELETE /api/admin/knowledge (bulk clear) ───────────
  router.delete('/knowledge', async (req, res) => {
    try {
      const deleted = await db.clearAllKnowledge();
      return res.json({ ok: true, message: `${deleted} ورودی حذف شد.`, deleted });
    } catch (error) {
      console.error('Clear knowledge error:', error);
      return res.status(500).json({
        ok: false,
        error: 'خطا در پاک کردن پایگاه دانش'
      });
    }
  });

  // ── DELETE /api/admin/knowledge/:key ───────────────────
  router.delete('/knowledge/:key', async (req, res) => {
    try {
      const { key } = req.params;

      const deleted = await db.deleteKnowledgeEntry(key);
      if (!deleted) {
        return res.status(404).json({ ok: false, error: 'ورودی یافت نشد.' });
      }
      return res.json({ ok: true, message: 'ورودی با موفقیت حذف شد.' });
    } catch (error) {
      console.error('Delete knowledge error:', error);
      return res.status(500).json({
        ok: false,
        error: 'خطا در حذف ورودی'
      });
    }
  });

  // ── GET /api/admin/export/:type ────────────────────────
  router.get('/export/:type', async (req, res) => {
    try {
      const { type } = req.params;
      const format = req.query.format || 'json';
      let data = [];
      let filename = '';
      
      switch (type) {
        case 'users':
          data = await db.getAllUsers();
          filename = 'users';
          break;
        case 'subscriptions':
          data = await db.getAllSubscriptions();
          filename = 'subscriptions';
          break;
        case 'queries':
          data = await db.getQueries('all', null, 10000);
          filename = 'queries';
          break;
        case 'knowledge':
          data = await db.getAllKnowledgeForExport();
          filename = 'knowledge_base';
          break;
        default:
          return res.status(400).json({
            ok: false,
            error: 'نوع نامعتبر'
          });
      }
      
      // Convert to requested format
      if (format === 'csv') {
        // Simple CSV conversion
        if (data.length === 0) {
          return res.status(404).json({
            ok: false,
            error: 'داده‌ای برای خروجی وجود ندارد'
          });
        }
        
        const headers = Object.keys(data[0]);
        const csvRows = [
          headers.join(','),
          ...data.map(row => headers.map(h => JSON.stringify(row[h] || '')).join(','))
        ];
        const csvData = csvRows.join('\n');
        
        res.setHeader('Content-Type', 'text/csv');
        res.setHeader('Content-Disposition', `attachment; filename=${filename}_${Date.now()}.csv`);
        return res.send(csvData);
      }
      
      // Default: JSON
      res.setHeader('Content-Type', 'application/json');
      res.setHeader('Content-Disposition', `attachment; filename=${filename}_${Date.now()}.json`);
      return res.json({
        ok: true,
        data,
        count: data.length,
        exportedAt: new Date().toISOString()
      });
    } catch (error) {
      console.error('Export error:', error);
      return res.status(500).json({
        ok: false,
        error: 'خطا در خروجی گرفتن'
      });
    }
  });

  // ── POST /api/admin/maintenance ────────────────────────
  router.post('/maintenance', async (req, res) => {
    try {
      const { action } = req.body;
      
      switch (action) {
        case 'clear_cache':
          if (!cache?.clear) {
            return res.status(503).json({ ok: false, error: 'کش در دسترس نیست.' });
          }
          const clearedCount = cache.size;
          cache.clear();
          return res.json({
            ok: true,
            message: `کش پاک شد (${clearedCount} ورودی).`,
            cleared: clearedCount
          });
        case 'vacuum':
          await db.vacuum();
          return res.json({
            ok: true,
            message: 'پایگاه داده با موفقیت بهینه‌سازی شد.'
          });
        case 'cleanup_knowledge':
          const days = parseInt(req.body.days) || 180;
          const deleted = await db.cleanupKnowledge(days);
          return res.json({
            ok: true,
            message: `${deleted} ورودی از پایگاه دانش حذف شد.`,
            deleted
          });
        case 'cleanup_logs':
          // Implement log cleanup
          return res.json({
            ok: true,
            message: 'گزارش‌های قدیمی پاک شدند.'
          });
        default:
          return res.status(400).json({
            ok: false,
            error: 'عملیات نامعتبر'
          });
      }
    } catch (error) {
      console.error('Maintenance error:', error);
      return res.status(500).json({
        ok: false,
        error: 'خطا در انجام عملیات'
      });
    }
  });

  // ── GET /api/admin/analytics ────────────────────────────────────
  router.get('/analytics', authenticate, isAdmin, async (req, res) => {
    try {
      const days = parseInt(req.query.days) || 30;
      const report = await db.getFullAnalyticsReport(days);
      return res.json({ ok: true, report });
    } catch(e) { return res.status(500).json({ ok: false, error: e.message }); }
  });

  router.get('/analytics/trend', authenticate, isAdmin, async (req, res) => {
    try {
      const days = parseInt(req.query.days) || 14;
      return res.json({ ok: true, data: await db.getDailyAnalytics(days) });
    } catch(e) { return res.status(500).json({ ok: false, error: e.message }); }
  });

  // Short enough to let an admin visually confirm "this is the key I configured"
  // without leaving a large contiguous chunk of the secret in an HTTP response.
  function keyPreview(key) {
    return key ? key.substring(0,4)+'…'+key.slice(-2)+` (len:${key.length})` : 'NOT SET';
  }

  // ── GET/POST /api/admin/test-key ──────────────────────────────
  router.get('/test-key', authenticate, isAdmin, async (req, res) => {
    const key = (process.env.MISTRAL_API_KEY || '').trim();
    const preview = keyPreview(key);
    if (!key) return res.json({ ok: false, error: 'کلید تنظیم نشده', key: 'NOT SET' });
    try {
      const ctrl = new AbortController();
      setTimeout(() => ctrl.abort(), 8000);
      const r = await fetch('https://api.mistral.ai/v1/models', {
        headers: { 'Authorization': `Bearer ${key}` }, signal: ctrl.signal
      });
      if (r.status === 401) return res.json({ ok: false, code: 401, error: 'کلید نامعتبر', key: preview });
      if (!r.ok) return res.json({ ok: false, code: r.status, key: preview });
      return res.json({ ok: true, key: preview, message: 'Mistral API ✅' });
    } catch(e) {
      return res.json({ ok: false, error: e.name==='AbortError'?'Timeout':e.message, key: preview });
    }
  });

  // ── GET /api/admin/test-key-mimo ────────────────────────────────
  router.get('/test-key-mimo', authenticate, isAdmin, async (req, res) => {
    const key = (process.env.MIMO_API_KEY || '').trim();
    const preview = keyPreview(key);
    if (!key) return res.json({ ok: false, error: 'کلید تنظیم نشده', key: 'NOT SET' });
    try {
      const ctrl = new AbortController();
      setTimeout(() => ctrl.abort(), 8000);
      const baseUrl = (process.env.MIMO_BASE_URL || 'https://api.mimo.ai/v1').replace(/\/$/, '');
      const r = await fetch(`${baseUrl}/models`, {
        headers: { 'Authorization': `Bearer ${key}` }, signal: ctrl.signal
      });
      if (r.status === 401) return res.json({ ok: false, code: 401, error: 'کلید نامعتبر', key: preview });
      if (!r.ok) return res.json({ ok: false, code: r.status, key: preview });
      return res.json({ ok: true, key: preview, message: 'MiMo API ✅' });
    } catch(e) {
      return res.json({ ok: false, error: e.name==='AbortError'?'Timeout':e.message, key: preview });
    }
  });

  // ── GET /api/admin/test-key-qwen ── تستِ اسلاتِ سومِ AI (فعلاً OpenRouter) ──
  router.get('/test-key-qwen', authenticate, isAdmin, async (req, res) => {
    const key = (process.env.QWEN_API_KEY || '').trim();
    const preview = keyPreview(key);
    const baseUrl = (process.env.QWEN_BASE_URL || 'http://localhost:11434/v1').replace(/\/$/, '');
    try {
      const ctrl = new AbortController();
      setTimeout(() => ctrl.abort(), 8000);
      const r = await fetch(`${baseUrl}/models`, {
        headers: key ? { 'Authorization': `Bearer ${key}` } : {}, signal: ctrl.signal
      });
      if (r.status === 401) return res.json({ ok: false, code: 401, error: 'کلید نامعتبر', key: preview });
      if (!r.ok) return res.json({ ok: false, code: r.status, key: preview });
      return res.json({ ok: true, key: preview, message: 'سومین ارائه‌دهنده ✅', baseUrl, model: process.env.QWEN_MODEL || '' });
    } catch(e) {
      return res.json({ ok: false, error: e.name==='AbortError'?'Timeout':e.message, key: preview });
    }
  });

  // ── GET /api/admin/test-key-cohere ── تستِ اسلاتِ چهارمِ AI (Cohere) ──
  router.get('/test-key-cohere', authenticate, isAdmin, async (req, res) => {
    const key = (process.env.COHERE_API_KEY || '').trim();
    const preview = keyPreview(key);
    if (!key) return res.json({ ok: false, error: 'کلید تنظیم نشده', key: 'NOT SET' });
    const baseUrl = (process.env.COHERE_BASE_URL || 'https://api.cohere.com/compatibility/v1').replace(/\/$/, '');
    try {
      const ctrl = new AbortController();
      setTimeout(() => ctrl.abort(), 8000);
      const r = await fetch(`${baseUrl}/models`, {
        headers: { 'Authorization': `Bearer ${key}` }, signal: ctrl.signal
      });
      if (r.status === 401) return res.json({ ok: false, code: 401, error: 'کلید نامعتبر', key: preview });
      if (!r.ok) return res.json({ ok: false, code: r.status, key: preview });
      return res.json({ ok: true, key: preview, message: 'چهارمین ارائه‌دهنده ✅', baseUrl, model: process.env.COHERE_MODEL || '' });
    } catch(e) {
      return res.json({ ok: false, error: e.name==='AbortError'?'Timeout':e.message, key: preview });
    }
  });

  // ── GET /api/admin/test-key-kimi ── تستِ اسلاتِ پنجمِ AI (Kimi/Moonshot) ──
  router.get('/test-key-kimi', authenticate, isAdmin, async (req, res) => {
    const key = (process.env.KIMI_API_KEY || '').trim();
    const preview = keyPreview(key);
    if (!key) return res.json({ ok: false, error: 'کلید تنظیم نشده', key: 'NOT SET' });
    const baseUrl = (process.env.KIMI_BASE_URL || 'https://api.moonshot.ai/v1').replace(/\/$/, '');
    try {
      const ctrl = new AbortController();
      setTimeout(() => ctrl.abort(), 8000);
      const r = await fetch(`${baseUrl}/models`, {
        headers: { 'Authorization': `Bearer ${key}` }, signal: ctrl.signal
      });
      if (r.status === 401) return res.json({ ok: false, code: 401, error: 'کلید نامعتبر', key: preview });
      if (!r.ok) return res.json({ ok: false, code: r.status, key: preview });
      return res.json({ ok: true, key: preview, message: 'پنجمین ارائه‌دهنده ✅', baseUrl, model: process.env.KIMI_MODEL || '' });
    } catch(e) {
      return res.json({ ok: false, error: e.name==='AbortError'?'Timeout':e.message, key: preview });
    }
  });

  // ── GET /api/admin/test-key-gemini ── تستِ اسلاتِ ششمِ AI (Google Gemini) ──
  router.get('/test-key-gemini', authenticate, isAdmin, async (req, res) => {
    const key = (process.env.GEMINI_API_KEY || '').trim();
    const preview = keyPreview(key);
    if (!key) return res.json({ ok: false, error: 'کلید تنظیم نشده', key: 'NOT SET' });
    const baseUrl = (process.env.GEMINI_BASE_URL || 'https://generativelanguage.googleapis.com/v1beta/openai').replace(/\/$/, '');
    try {
      const ctrl = new AbortController();
      setTimeout(() => ctrl.abort(), 8000);
      const r = await fetch(`${baseUrl}/models`, {
        headers: { 'Authorization': `Bearer ${key}` }, signal: ctrl.signal
      });
      if (r.status === 401) return res.json({ ok: false, code: 401, error: 'کلید نامعتبر', key: preview });
      if (!r.ok) return res.json({ ok: false, code: r.status, key: preview });
      return res.json({ ok: true, key: preview, message: 'ششمین ارائه‌دهنده ✅', baseUrl, model: process.env.GEMINI_MODEL || '' });
    } catch(e) {
      return res.json({ ok: false, error: e.name==='AbortError'?'Timeout':e.message, key: preview });
    }
  });

  // ── PUT /api/admin/ai-provider ── ذخیره/ویرایشِ کلید+آدرس+مدلِ یکی از شش
  // اسلاتِ AI (mistral/mimo/qwen/cohere/kimi/gemini) در فایلِ .env — چون این مقادیر فقط
  // هنگامِ بوتِ سرور خوانده می‌شوند (server.js)، ذخیره فوری اعمال نمی‌شود؛
  // ری‌استارتِ سرور لازم است، که در پاسخ صریحاً به ادمین گفته می‌شود ──
  const AI_SLOT_ENV_KEYS = {
    mistral: { apiKey: 'MISTRAL_API_KEY', baseUrl: null, model: 'MISTRAL_MODEL' },
    mimo:    { apiKey: 'MIMO_API_KEY', baseUrl: 'MIMO_BASE_URL', model: 'MIMO_MODEL' },
    qwen:    { apiKey: 'QWEN_API_KEY', baseUrl: 'QWEN_BASE_URL', model: 'QWEN_MODEL' },
    cohere:  { apiKey: 'COHERE_API_KEY', baseUrl: 'COHERE_BASE_URL', model: 'COHERE_MODEL' },
    kimi:    { apiKey: 'KIMI_API_KEY', baseUrl: 'KIMI_BASE_URL', model: 'KIMI_MODEL' },
    gemini:  { apiKey: 'GEMINI_API_KEY', baseUrl: 'GEMINI_BASE_URL', model: 'GEMINI_MODEL' },
  };
  router.put('/ai-provider', authenticate, isAdmin, async (req, res) => {
    try {
      const { slot, apiKey, baseUrl, model } = req.body || {};
      const envKeys = AI_SLOT_ENV_KEYS[slot];
      if (!envKeys) {
        return res.status(400).json({ ok: false, error: `اسلاتِ نامعتبر: ${slot} (باید یکی از mistral/mimo/qwen/cohere باشد)` });
      }
      const fs = require('fs');
      const path = require('path');
      const envPath = path.resolve(process.cwd(), '.env');
      let content = fs.existsSync(envPath) ? fs.readFileSync(envPath, 'utf8') : '';

      const setLine = (varName, value) => {
        if (value === undefined || value === null) return;
        const line = `${varName}=${String(value).trim()}`;
        const re = new RegExp(`^${varName}=.*$`, 'm');
        if (re.test(content)) content = content.replace(re, line);
        else content += (content.endsWith('\n') || !content ? '' : '\n') + line + '\n';
      };

      const changedFields = [];
      if (typeof apiKey === 'string') { setLine(envKeys.apiKey, apiKey); changedFields.push('apiKey'); }
      if (envKeys.baseUrl && typeof baseUrl === 'string' && baseUrl) { setLine(envKeys.baseUrl, baseUrl); changedFields.push('baseUrl'); }
      if (envKeys.model && typeof model === 'string' && model) { setLine(envKeys.model, model); changedFields.push('model'); }

      fs.writeFileSync(envPath, content, 'utf8');

      // ── لاگِ تأییدیه (الهام از OpenWorker) — فقط اینکه کی/کِی/کدوم فیلدها
      // عوض شد، هرگز مقدارِ خودِ کلید — تا در جدول‌مانیتورینگِ گزارش‌ها دیده شود ──
      if (changedFields.length) {
        db.saveLog({
          type: 'admin_audit',
          message: `🔑 کلیدِ ارائه‌دهنده‌ی «${slot}» توسطِ ${req.user?.email || 'نامشخص'} تغییر کرد (${changedFields.join('، ')})`,
          adminEmail: req.user?.email || null,
          target: `ai_provider:${slot}`,
          changedFields,
        }).catch(() => {});
      }

      return res.json({ ok: true, message: 'ذخیره شد — برای اعمال شدن، سرور باید ری‌استارت شود.', restartRequired: true });
    } catch (e) {
      console.error('Save AI provider error:', e);
      return res.status(500).json({ ok: false, error: e.message });
    }
  });

  // ── PUT /api/admin/telegram-bot ── ذخیره/ویرایشِ توکن+پراکسیِ رباتِ تلگرام
  // در .env — همان الگویِ setLine ای که برایِ ارائه‌دهنده‌هایِ AI استفاده شد.
  // چون فقط هنگامِ بوتِ سرور خوانده می‌شود، ری‌استارت لازم است ──
  router.put('/telegram-bot', authenticate, isAdmin, async (req, res) => {
    try {
      const { token, proxyUrl, enabled } = req.body || {};
      const fs = require('fs');
      const path = require('path');
      const envPath = path.resolve(process.cwd(), '.env');
      let content = fs.existsSync(envPath) ? fs.readFileSync(envPath, 'utf8') : '';

      const setLine = (varName, value) => {
        if (value === undefined || value === null) return;
        const line = `${varName}=${String(value).trim()}`;
        const re = new RegExp(`^${varName}=.*$`, 'm');
        if (re.test(content)) content = content.replace(re, line);
        else content += (content.endsWith('\n') || !content ? '' : '\n') + line + '\n';
      };

      const changedFields = [];
      if (typeof token === 'string' && token) { setLine('TELEGRAM_BOT_TOKEN', token); changedFields.push('token'); }
      if (typeof proxyUrl === 'string') { setLine('TELEGRAM_PROXY_URL', proxyUrl); changedFields.push('proxyUrl'); }
      if (typeof enabled === 'boolean') { setLine('TELEGRAM_BOT_ENABLED', enabled ? 'true' : 'false'); changedFields.push('enabled'); }

      fs.writeFileSync(envPath, content, 'utf8');

      if (changedFields.length) {
        db.saveLog({
          type: 'admin_audit',
          message: `🤖 تنظیماتِ رباتِ تلگرام توسطِ ${req.user?.email || 'نامشخص'} تغییر کرد (${changedFields.join('، ')})`,
          adminEmail: req.user?.email || null,
          target: 'telegram_bot',
          changedFields,
        }).catch(() => {});
      }

      return res.json({ ok: true, message: 'ذخیره شد — برای اعمال شدن، سرور باید ری‌استارت شود.', restartRequired: true });
    } catch (e) {
      console.error('Save Telegram bot config error:', e);
      return res.status(500).json({ ok: false, error: e.message });
    }
  });

  // ── GET /api/admin/test-telegram-bot ── تستِ توکنِ رباتِ تلگرام با فراخوانیِ
  // مستقیمِ getMe — چون این دقیقاً همون شبکه‌ای‌ست که خودِ ربات ازش استفاده
  // می‌کنه، اگه تلگرام از این شبکه در دسترس نباشه، همینجا هم مشخص می‌شه ──
  router.get('/test-telegram-bot', authenticate, isAdmin, async (req, res) => {
    const token = (process.env.TELEGRAM_BOT_TOKEN || '').trim();
    if (!token) return res.json({ ok: false, error: 'توکنی تنظیم نشده' });
    try {
      const proxyUrl = (process.env.TELEGRAM_PROXY_URL || '').trim();
      let data;
      if (proxyUrl) {
        // پیدا شد ۲۰۲۶-۰۹-۰۴: نسخه‌ی قبلی این خط یه HttpsProxyAgent می‌ساخت ولی
        // بلافاصله dispatcher رو undefined می‌ذاشت — یعنی هیچ‌وقت واقعاً استفاده
        // نمی‌شد (fetch بومیِ Node این پروژه از agentِ سبکِ http/https پشتیبانی
        // نمی‌کنه، و undici هم به‌عنوانِ پکیج/بیلت‌این در این محیط در دسترس
        // نبود). راه‌حل: همون الگویِ خودِ telegramBot.js — https.request با
        // HttpsProxyAgent (که از قبل نصب‌شده، الان که یه پراکسیِ واقعاً کارکن
        // داریم این باگ مهمه)
        const { HttpsProxyAgent } = require('https-proxy-agent');
        const https = require('https');
        const agent = new HttpsProxyAgent(proxyUrl);
        data = await new Promise((resolve, reject) => {
          const req = https.request(`https://api.telegram.org/bot${token}/getMe`, { agent, timeout: 10000 }, (res2) => {
            let body = '';
            res2.on('data', (chunk) => { body += chunk; });
            res2.on('end', () => {
              try { resolve(JSON.parse(body)); } catch { resolve(null); }
            });
          });
          req.on('timeout', () => req.destroy(new Error('Timeout')));
          req.on('error', reject);
          req.end();
        });
      } else {
        const ctrl = new AbortController();
        const tid = setTimeout(() => ctrl.abort(), 10000);
        const r = await fetch(`https://api.telegram.org/bot${token}/getMe`, { signal: ctrl.signal });
        clearTimeout(tid);
        data = await r.json().catch(() => null);
      }
      if (!data?.ok) {
        return res.json({ ok: false, error: data?.description || 'پاسخِ نامعتبر از تلگرام' });
      }
      return res.json({ ok: true, username: data.result.username, id: data.result.id });
    } catch (e) {
      const hint = (e.name === 'AbortError' || /timeout/i.test(e.message || ''))
        ? 'Timeout — احتمالاً تلگرام از این شبکه در دسترس نیست (اگه اینجوریه، TELEGRAM_PROXY_URL رو تنظیم کن)'
        : e.message;
      return res.json({ ok: false, error: hint });
    }
  });

  // ── PUT /api/admin/bale-bot ── ذخیره/ویرایشِ توکنِ رباتِ بله در .env —
  // همون الگویِ رباتِ تلگرام، ولی بدونِ فیلدِ پراکسی (بله مستقیم در دسترس است) ──
  router.put('/bale-bot', authenticate, isAdmin, async (req, res) => {
    try {
      const { token, enabled } = req.body || {};
      const fs = require('fs');
      const path = require('path');
      const envPath = path.resolve(process.cwd(), '.env');
      let content = fs.existsSync(envPath) ? fs.readFileSync(envPath, 'utf8') : '';

      const setLine = (varName, value) => {
        if (value === undefined || value === null) return;
        const line = `${varName}=${String(value).trim()}`;
        const re = new RegExp(`^${varName}=.*$`, 'm');
        if (re.test(content)) content = content.replace(re, line);
        else content += (content.endsWith('\n') || !content ? '' : '\n') + line + '\n';
      };

      const changedFields = [];
      if (typeof token === 'string' && token) { setLine('BALE_BOT_TOKEN', token); changedFields.push('token'); }
      if (typeof enabled === 'boolean') { setLine('BALE_BOT_ENABLED', enabled ? 'true' : 'false'); changedFields.push('enabled'); }

      fs.writeFileSync(envPath, content, 'utf8');

      if (changedFields.length) {
        db.saveLog({
          type: 'admin_audit',
          message: `🤖 تنظیماتِ رباتِ بله توسطِ ${req.user?.email || 'نامشخص'} تغییر کرد (${changedFields.join('، ')})`,
          adminEmail: req.user?.email || null,
          target: 'bale_bot',
          changedFields,
        }).catch(() => {});
      }

      return res.json({ ok: true, message: 'ذخیره شد — برای اعمال شدن، سرور باید ری‌استارت شود.', restartRequired: true });
    } catch (e) {
      console.error('Save Bale bot config error:', e);
      return res.status(500).json({ ok: false, error: e.message });
    }
  });

  // ── GET /api/admin/test-bale-bot ── تستِ توکنِ رباتِ بله با فراخوانیِ
  // مستقیمِ getMe رویِ tapi.bale.ai — بله مستقیم در دسترس است، نیازی به پراکسی نیست ──
  router.get('/test-bale-bot', authenticate, isAdmin, async (req, res) => {
    const token = (process.env.BALE_BOT_TOKEN || '').trim();
    if (!token) return res.json({ ok: false, error: 'توکنی تنظیم نشده' });
    try {
      const ctrl = new AbortController();
      const tid = setTimeout(() => ctrl.abort(), 10000);
      const r = await fetch(`https://tapi.bale.ai/bot${token}/getMe`, { signal: ctrl.signal });
      clearTimeout(tid);
      const data = await r.json().catch(() => null);
      if (!data?.ok) {
        return res.json({ ok: false, error: data?.description || `HTTP ${r.status}` });
      }
      return res.json({ ok: true, username: data.result.username, id: data.result.id });
    } catch (e) {
      const hint = e.name === 'AbortError' ? 'Timeout' : e.message;
      return res.json({ ok: false, error: hint });
    }
  });

  // ── GET /api/admin/token-usage ────────────────────────────────
  router.get('/token-usage', authenticate, isAdmin, async (req, res) => {
    try {
      const solver = req.app.get('solver');
      const stats = solver?.ai?.getStats?.() || {};
      return res.json({ ok: true, stats });
    } catch(e) { return res.status(500).json({ ok: false, error: e.message }); }
  });

  // ── POST /api/admin/teaching/upload-book — آپلود مستقیم کتاب/LaTeX برای خودآموزی ──
  // برخلاف رسانهٔ اسکریپت (که به یک اسکریپت خاص وابسته و برای «نمونه» با سقف
  // ۴ مگابایت است)، این مستقیماً برای «کتاب کامل» است — سقف بزرگ‌تر، مستقل از
  // هر اسکریپت، و نتیجه‌اش مستقیم می‌ره توی همون سطل «کتاب‌های خارجی» (from_book)
  router.post('/teaching/upload-book', authenticate, isAdmin, (req, res, next) => {
    bookUpload.single('file')(req, res, (err) => {
      if (err) return res.status(400).json({ ok: false, error: err.message || 'خطا در آپلود فایل' });
      next();
    });
  }, async (req, res) => {
    try {
      const file = req.file;
      if (!file) return res.status(400).json({ ok: false, error: 'فایلی ارسال نشده' });

      const solver = req.app.get('solver');
      if (typeof solver?.ai?.extractFactsFromText !== 'function') {
        return res.status(503).json({ ok: false, error: 'سرویس هوش مصنوعی در دسترس نیست' });
      }

      const isPdf = file.mimetype === 'application/pdf';
      let fullText;
      if (isPdf) {
        const parser = new PDFParse({ data: file.buffer });
        const parsed = await parser.getText();
        fullText = parsed.text.replace(/\s+/g, ' ').trim();
      } else {
        // فایل LaTeX — متن خام است، همان‌طور که هست (فرمول‌ها دقیق می‌مانند)
        fullText = file.buffer.toString('utf8');
      }
      if (fullText.length < 100) {
        return res.status(400).json({ ok: false, error: 'محتوای قابل‌استفاده‌ای در فایل پیدا نشد' });
      }

      const bookTitle = (req.body?.title || file.originalname || 'کتاب آپلودی').substring(0, 150);
      const CHUNK_SIZE = 5500;
      const MAX_CHUNKS = Math.min(20, Math.ceil(fullText.length / CHUNK_SIZE));
      const chunks = [];
      for (let i = 0; i < fullText.length && chunks.length < MAX_CHUNKS; i += CHUNK_SIZE) {
        chunks.push(fullText.slice(i, i + CHUNK_SIZE));
      }

      // فوراً پاسخ بده که «شروع شد» — پردازش واقعی (چند دقیقه) در پس‌زمینه
      // ادامه پیدا می‌کند، دقیقاً مثل runFullTraining برای آموزش کامل curriculum
      res.json({
        ok: true,
        message: `پردازش «${bookTitle}» در پس‌زمینه شروع شد — ${chunks.length} بخش (${Math.min(100, Math.round(chunks.length * CHUNK_SIZE / fullText.length * 100))}٪ از کل فایل). چند دقیقه دیگر توی «کتاب‌های خارجی» ظاهر می‌شن.`,
        chunks: chunks.length,
        totalChars: fullText.length,
      });

      (async () => {
        let saved = 0;
        for (const chunk of chunks) {
          try {
            const { facts } = await solver.ai.extractFactsFromText(chunk);
            for (const f of facts || []) {
              if (!f?.fact) continue;
              try {
                await db.saveLearnedFact({
                  category: 'pure',
                  topic: f.topic || bookTitle,
                  level: 'from_book',
                  fact: `[${bookTitle}] ${f.fact}`,
                  confidence: typeof f.confidence === 'number' ? f.confidence : 0.6,
                });
                saved++;
              } catch { /* تکراری یا نامعتبر — رد شو */ }
            }
          } catch (chunkErr) {
            console.warn('[UploadBook] chunk failed:', chunkErr.message?.substring(0, 100));
          }
        }
        console.log(`[UploadBook] «${bookTitle}» تمام شد — ${saved} نکته از ${chunks.length} بخش ذخیره شد`);
      })().catch(err => console.error('[UploadBook] background processing error:', err.message));
    } catch (e) { return res.status(500).json({ ok: false, error: e.message }); }
  });

  // ── GET /api/admin/teaching/facts — مرور واقعی نکات یادگرفته‌شده ──
  // قبلاً پنل خودآموزی فقط عدد آماری تجمیعی نشون می‌داد (تعداد کل، میانگین
  // اطمینان)، هیچ راهی برای دیدن خودِ متن نکات نبود — چه از curriculum
  // خودکار، چه از اسکریپت‌ها (from_web/from_pdf/from_book)
  router.get('/teaching/facts', authenticate, isAdmin, async (req, res) => {
    try {
      const search = req.query.search || null;
      const level = req.query.level || null;
      const category = req.query.category || null;
      const page = Math.max(parseInt(req.query.page) || 1, 1);
      const limit = Math.max(1, Math.min(parseInt(req.query.limit) || 20, 100));
      const result = await db.getLearnedFactsPage({ search, level, category, page, limit });
      return res.json({ ok: true, ...result, page, limit });
    } catch (e) { return res.status(500).json({ ok: false, error: e.message }); }
  });

  // ── DELETE /api/admin/teaching/facts/:id ──────────────────────────
  router.delete('/teaching/facts/:id', authenticate, isAdmin, async (req, res) => {
    try {
      const ok = await db.deleteLearnedFact(req.params.id);
      if (!ok) return res.status(404).json({ ok: false, error: 'یافت نشد' });
      return res.json({ ok: true });
    } catch (e) { return res.status(500).json({ ok: false, error: e.message }); }
  });

  // ── GET /api/admin/teaching/progress — گزارش پیشرفت یادگیری ─────
  router.get('/teaching/progress', authenticate, isAdmin, async (req, res) => {
    try {
      const teacher = req.app.get('teacher');
      if (!teacher) return res.status(503).json({ ok: false, error: 'سیستم خودآموزی فعال نیست' });
      const report = await teacher.getProgressReport();
      return res.json({ ok: true, report });
    } catch(e) { return res.status(500).json({ ok: false, error: e.message }); }
  });

  // ── POST /api/admin/teaching/run-now — اجرای دستی جلسه آموزشی ────
  router.post('/teaching/run-now', authenticate, isAdmin, async (req, res) => {
    try {
      const teacher = req.app.get('teacher');
      if (!teacher) return res.status(503).json({ ok: false, error: 'سیستم خودآموزی فعال نیست' });
      const force = req.body?.force === true;
      // اجرای async در پس‌زمینه — جلسه تا ۲ ساعت طول می‌کشد، پس فوراً پاسخ می‌دهیم
      teacher.runDailySession({ force }).catch(err => console.error('[Teacher manual run]', err.message));
      return res.json({ ok: true, message: 'جلسه آموزشی در پس‌زمینه شروع شد (تا ۲ ساعت طول می‌کشد)' });
    } catch(e) { return res.status(500).json({ ok: false, error: e.message }); }
  });

  // ── POST /api/admin/teaching/run-full — آموزش کامل همه سطوح یک‌جا ──
  router.post('/teaching/run-full', authenticate, isAdmin, async (req, res) => {
    try {
      const teacher = req.app.get('teacher');
      if (!teacher) return res.status(503).json({ ok: false, error: 'سیستم خودآموزی فعال نیست' });
      // اجرای async در پس‌زمینه — ممکن است چند دقیقه تا چند ده دقیقه طول بکشد
      teacher.runFullTraining().catch(err => console.error('[Teacher full training]', err.message));
      return res.json({ ok: true, message: 'آموزش کامل همه سطوح در پس‌زمینه شروع شد — پس از اتمام، خودآموزی روزانه به‌صورت خودکار ادامه می‌دهد.' });
    } catch(e) { return res.status(500).json({ ok: false, error: e.message }); }
  });

  // نکاتی که از اسکریپت‌های کاربر (PDF آپلودی/جستجوی وب/کتاب) یاد گرفته شده‌اند
  // سطح curriculum ندارند (level='from_pdf'/'from_web'/'from_book')، ولی همون
  // خروجی PDF/TeX منطقی‌ست که برای ۹ سطح curriculum هست — این‌ها را هم بپذیر
  const EXTRA_LEVELS = {
    from_pdf:  { key: 'from_pdf',  fa: 'رسانه‌های آپلودی (PDF)' },
    from_web:  { key: 'from_web',  fa: 'جستجوی وب' },
    from_book: { key: 'from_book', fa: 'کتاب‌های خارجی' },
  };

  // ── GET /api/admin/teaching/level/:key/export — دانلود آموزش یک سطح (PDF/TeX) ──
  router.get('/teaching/level/:key/export', authenticate, isAdmin, async (req, res) => {
    try {
      // نکته: getLevelByKey() برای کلید نامعتبر LEVELS[0] برمی‌گرداند (fallback عمدی در جای دیگر)،
      // پس اینجا مستقیماً باید در LEVELS جستجو کنیم تا کلید نامعتبر واقعاً 404 بدهد
      const level = LEVELS.find(l => l.key === req.params.key) || EXTRA_LEVELS[req.params.key];
      if (!level) return res.status(404).json({ ok: false, error: 'سطح یافت نشد' });

      const format = (req.query.format || 'pdf').toLowerCase();
      if (!['pdf', 'tex'].includes(format)) {
        return res.status(400).json({ ok: false, error: 'format باید pdf یا tex باشد' });
      }

      const facts = await db.getFactsByLevel(level.key);
      if (!facts.length) {
        return res.status(404).json({ ok: false, error: 'هنوز هیچ موضوعی از این سطح یاد گرفته نشده است' });
      }

      // گروه‌بندی بر اساس topic
      const byTopic = new Map();
      for (const f of facts) {
        if (!byTopic.has(f.topic)) byTopic.set(f.topic, []);
        byTopic.get(f.topic).push(f);
      }

      if (format === 'tex') {
        const tex = buildLevelTex(level, byTopic);
        res.setHeader('Content-Type', 'application/x-tex; charset=utf-8');
        res.setHeader('Content-Disposition', `attachment; filename="${level.key}.tex"`);
        return res.send(tex);
      }

      // format === 'pdf'
      const pdf = req.app.get('pdf');
      if (!pdf) return res.status(503).json({ ok: false, error: 'مولد PDF در دسترس نیست' });

      const solutionLatex = buildLevelSolutionLatex(byTopic);
      const buf = await pdf.generateFromSolution({
        query: `دوره آموزشی: ${level.fa}`,
        solution: solutionLatex,
        title: `آموزش کامل — ${level.fa}`,
        author: 'ریاضی‌یار AI',
        metadata: { category: level.domain, difficulty: level.difficulty },
      });
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `attachment; filename="${level.key}.pdf"`);
      return res.send(buf);
    } catch (e) {
      return res.status(500).json({ ok: false, error: e.message });
    }
  });

  // ── GET /api/admin/teaching/sessions — تاریخچه جلسات ─────────────
  router.get('/teaching/sessions', authenticate, isAdmin, async (req, res) => {
    try {
      const limit = Math.max(1, Math.min(parseInt(req.query.limit) || 30, 500));
      const sessions = await db.getRecentSessions(limit);
      return res.json({ ok: true, sessions });
    } catch(e) { return res.status(500).json({ ok: false, error: e.message }); }
  });

  // ════════════════════════════════════════════════════════════════
  // User-Taught Lessons — نظارت ادمین بر درس‌های کاربران
  // ════════════════════════════════════════════════════════════════

  // ── GET /api/admin/lessons — لیست همه درس‌ها (با فیلتر وضعیت) ───────
  router.get('/lessons', authenticate, isAdmin, async (req, res) => {
    try {
      const page = Math.max(1, parseInt(req.query.page) || 1);
      const limit = Math.max(1, Math.min(parseInt(req.query.limit) || 20, 500));
      const status = req.query.status || null; // pending|approved|rejected
      const { items, total } = await db.getAllLessons({ page, limit, status });
      return res.json({ ok: true, items, total, page, limit });
    } catch(e) { return res.status(500).json({ ok: false, error: e.message }); }
  });

  // ── GET /api/admin/lessons/stats — آمار کلی درس‌های کاربران ──────────
  router.get('/lessons/stats', authenticate, isAdmin, async (req, res) => {
    try {
      const stats = await db.getLessonsStats();
      const contributors = await db.getTopContributors(5);
      return res.json({ ok: true, stats, contributors });
    } catch(e) { return res.status(500).json({ ok: false, error: e.message }); }
  });

  // ── POST /api/admin/lessons/:id/re-review — داوری مجدد دستی ─────────
  router.post('/lessons/:id/re-review', authenticate, isAdmin, async (req, res) => {
    try {
      const reviewer = req.app.get('lessonReviewer');
      if (!reviewer) return res.status(503).json({ ok: false, error: 'سیستم داوری در دسترس نیست' });
      // برای داوری مجدد، وضعیت را موقتاً به pending برگردان
      await db.updateLessonReview(req.params.id, { status: 'pending', reviewVerdict: null, reviewScore: null });
      const result = await reviewer.reviewLesson(req.params.id);
      return res.json({ ok: true, result });
    } catch(e) { return res.status(500).json({ ok: false, error: e.message }); }
  });

  // ── DELETE /api/admin/lessons/:id — حذف دستی یک درس (و دانش مرتبط) ──
  router.delete('/lessons/:id', authenticate, isAdmin, async (req, res) => {
    try {
      const id = req.params.id;
      await db._getStatement('DELETE FROM shared_knowledge WHERE lessonId=?').run(id);
      await db._getStatement('DELETE FROM user_lessons WHERE id=?').run(id);
      return res.json({ ok: true, message: 'درس حذف شد' });
    } catch(e) { return res.status(500).json({ ok: false, error: e.message }); }
  });

  // (POST /subscriptions/grant حذف شد — نسخهٔ تکراری و بدون رابط کاربری‌ای
  // بود که همان کار POST /subscriptions را با یک باگ متفاوت (برش تاریخ به
  // فقط-روز) انجام می‌داد؛ به‌جای نگه‌داشتن دو مسیر ناسازگار، همان یکی که
  // واقعاً از admin.html صدا زده می‌شود (POST /subscriptions) اصلاح شد.)

  // ── GET /api/admin/shared-knowledge — لیست دانش مشترک منتشرشده (نظارت) ──
  router.get('/shared-knowledge', authenticate, isAdmin, async (req, res) => {
    try {
      const page = Math.max(1, parseInt(req.query.page) || 1);
      const limit = Math.max(1, Math.min(parseInt(req.query.limit) || 20, 500));
      const search = req.query.search || '';
      const { items, total } = await db.getSharedKnowledgeList({ page, limit, search });
      return res.json({ ok: true, items, total, page, limit });
    } catch(e) { return res.status(500).json({ ok: false, error: e.message }); }
  });

  // ── DELETE /api/admin/shared-knowledge/:id — حذف یک مدخل از دانش مشترک ──
  router.delete('/shared-knowledge/:id', authenticate, isAdmin, async (req, res) => {
    try {
      await db.deleteSharedKnowledge(req.params.id);
      return res.json({ ok: true, message: 'از دانش مشترک حذف شد' });
    } catch(e) { return res.status(500).json({ ok: false, error: e.message }); }
  });

  return router;
}

// ── examples ممکن است فرمت قدیمی (رشته یا {q,a}) یا فرمت کامل جدید ({q,a,solution}) باشد ──
function _parseExamples(examplesJson) {
  try {
    const ex = JSON.parse(examplesJson);
    if (!Array.isArray(ex)) return [];
    return ex.map(e => {
      if (typeof e === 'string') return { q: e, a: '', solution: '' };
      return { q: e?.q || '', a: e?.a || '', solution: e?.solution || '' };
    }).filter(e => e.q || e.a || e.solution);
  } catch {
    return [];
  }
}

// ── سند LaTeX کامل یک سطح آموزشی (برای دانلود .tex) ────────────────────
function buildLevelTex(level, byTopic) {
  const sections = [...byTopic.entries()].map(([topic, facts]) => {
    const items = facts.map(f => {
      const conf = Math.round((f.confidence || 0) * 100);
      // fact حالا یک درس چندپاراگرافی است — \n\n را به پاراگراف واقعی LaTeX تبدیل کن
      const factTex = escapeLatex(f.fact || '')
        .split(/\n\s*\n/)
        .map(p => p.trim()).filter(Boolean)
        .join('\n\n');
      let block = `\\subsection*{${escapeLatex(topic)}}\n\\textbf{اطمینان: ${conf}\\%}\n\n${factTex}\n`;
      if (f.latex) block += `\\[ ${f.latex} \\]\n`;
      const examples = _parseExamples(f.examples);
      if (examples.length) {
        block += '\\subsubsection*{مثال‌ها}\n\\begin{enumerate}\n';
        block += examples.map(e => {
          let item = `\\item \\textbf{سوال:} ${escapeLatex(e.q)}`;
          if (e.solution) item += `\\\\\\textbf{حل:} ${escapeLatex(e.solution)}`;
          if (e.a) item += `\\\\\\textbf{پاسخ:} ${escapeLatex(e.a)}`;
          return item;
        }).join('\n');
        block += '\n\\end{enumerate}\n';
      }
      return block;
    }).join('\n');
    return items;
  }).join('\n\\vspace{1em}\n');

  return `\\documentclass[12pt,a4paper]{article}
\\usepackage[utf8]{inputenc}
\\usepackage[T1]{fontenc}
\\usepackage{amsmath,amssymb,amsfonts}
\\usepackage{geometry}
\\geometry{margin=2cm}
\\begin{document}
\\title{آموزش کامل — ${escapeLatex(level.fa)}}
\\author{ریاضی‌یار AI}
\\maketitle
\\tableofcontents
\\newpage
${sections}
\\end{document}`;
}

// ── متن ترکیبی (شبه-LaTeX) یک سطح — برای رندر PDF از طریق pdf.generateFromSolution ──
function buildLevelSolutionLatex(byTopic) {
  const blocks = [];
  for (const [topic, facts] of byTopic.entries()) {
    blocks.push(`\\text{${topic}}\n`);
    for (const f of facts) {
      const conf = Math.round((f.confidence || 0) * 100);
      blocks.push(`${f.fact || ''} \\text{(اطمینان ${conf}٪)}`);
      if (f.latex) blocks.push(`\\[ ${f.latex} \\]`);
      const examples = _parseExamples(f.examples);
      for (const e of examples) {
        blocks.push(`\\text{سوال: ${e.q}}`);
        if (e.solution) blocks.push(`\\text{حل: ${e.solution}}`);
        if (e.a) blocks.push(`\\text{پاسخ: ${e.a}}`);
      }
    }
    blocks.push(''); // فاصلهٔ بین موضوعات
  }
  return blocks.join('\n');
}