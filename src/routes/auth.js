// src/routes/auth.js
import express from 'express';
import rateLimit from 'express-rate-limit';
import { authenticate } from '../middleware/auth.js';
import { getActiveSubscription, getConfiguredPlans } from '../services/auth.js';

const router = express.Router();

// محدودیت brute-force برای لاگین و ثبت‌نام
const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 دقیقه
  max: 10, // حداکثر 10 تلاش
  standardHeaders: true,
  legacyHeaders: false,
  message: { ok: false, error: 'تلاش‌های بیش از حد. لطفاً ۱۵ دقیقه صبر کنید.' },
  skipSuccessfulRequests: true,
});

// next باید فقط مسیر داخلی باشد، وگرنه توکنِ ورود به دامنه‌ی مهاجم redirect می‌شد؛ state خراب هم نباید callback را بترکاند
const safeNext = (n) => (typeof n === 'string' && /^\/(?![/\\])[^\r\n]*$/.test(n) ? n : '/');
function parseOAuthState(state) {
  let o = {};
  try { o = state ? JSON.parse(Buffer.from(String(state), 'base64').toString()) : {}; } catch { o = {}; }
  return { next: safeNext(o?.next), from: o?.from === 'register' ? 'register' : 'login' };
}

export function createAuthRouter(authService, db) {
  // Registration
  router.post('/register', authLimiter, async (req, res) => {
    try {
      const { email, password, name, phone } = req.body;

      if (!email || !email.includes('@')) {
        return res.status(400).json({ ok: false, error: 'ایمیل معتبر وارد کنید.' });
      }
      // ایمیل‌های synthetic رباتِ تلگرام/بله (telegram_<id>@telegram.local) نباید قابل ثبت‌نام باشند؛
      // وگرنه مهاجم قبل از قربانی آن را می‌گیرد و حسابِ رباتِ او (تاریخچه/اشتراک) به حسابِ مهاجم وصل می‌شود
      if (/@(telegram|bale)\.local$/i.test(String(email).trim())) {
        return res.status(400).json({ ok: false, error: 'ایمیل معتبر وارد کنید.' });
      }
      if (!password || password.length < 6) {
        return res.status(400).json({ ok: false, error: 'رمز عبور باید حداقل ۶ کاراکتر باشد.' });
      // Note: frontend enforces 8+ chars for better security
      }
      if (!name || name.trim().length < 2) {
        return res.status(400).json({ ok: false, error: 'نام باید حداقل ۲ کاراکتر باشد.' });
      }

      const result = await authService.register({
        email: email.trim().toLowerCase(),
        password,
        name: name.trim(),
        phone: phone?.trim() || null,
      });

      if (!result.ok) {
        return res.status(400).json({ ok: false, error: result.error });
      }

      // اگه SMTP تنظیم نشده، result.needsVerification نیست و token دارد
      // (fail-open — همون رفتارِ قبل از فیچرِ تأییدِ ایمیل)
      if (result.needsVerification) {
        return res.status(201).json({ ok: true, needsVerification: true, email: result.email });
      }
      res.status(201).json({ ok: true, token: result.token, user: result.user });
    } catch (error) {
      console.error('Registration error:', error);
      res.status(500).json({ ok: false, error: 'خطا در ثبت‌نام.' });
    }
  });

  // ── POST /api/auth/verify-email — تأییدِ کدِ ۶رقمیِ ثبت‌نام ────────
  router.post('/verify-email', authLimiter, async (req, res) => {
    try {
      const { email, code } = req.body || {};
      if (!email || !code) {
        return res.status(400).json({ ok: false, error: 'ایمیل و کد الزامی است.' });
      }
      const result = await authService.verifyEmail({ email: email.trim().toLowerCase(), code: String(code).trim() });
      if (!result.ok) {
        return res.status(400).json({ ok: false, error: result.error });
      }
      res.json({ ok: true, token: result.token, user: result.user });
    } catch (error) {
      console.error('Verify-email error:', error);
      res.status(500).json({ ok: false, error: 'خطا در تأییدِ ایمیل.' });
    }
  });

  // ── POST /api/auth/resend-verification — ارسالِ دوباره‌ی کد ────────
  router.post('/resend-verification', authLimiter, async (req, res) => {
    try {
      const { email } = req.body || {};
      if (!email) {
        return res.status(400).json({ ok: false, error: 'ایمیل الزامی است.' });
      }
      const result = await authService.resendVerification(email.trim().toLowerCase());
      if (!result.ok) {
        return res.status(400).json({ ok: false, error: result.error });
      }
      res.json({ ok: true });
    } catch (error) {
      console.error('Resend-verification error:', error);
      res.status(500).json({ ok: false, error: 'خطا در ارسالِ کد.' });
    }
  });

  // Login
  router.post('/login', authLimiter, async (req, res) => {
    try {
      const { email, password } = req.body;

      if (!email || !password) {
        return res.status(400).json({ ok: false, error: 'ایمیل و رمز عبور الزامی است.' });
      }

      const result = await authService.login({
        email: email.trim().toLowerCase(),
        password,
      });

      if (!result.ok) {
        return res.status(401).json({ ok: false, error: result.error, needsVerification: result.needsVerification, email: result.email });
      }

      res.json({ ok: true, token: result.token, user: result.user });
    } catch (error) {
      console.error('Login error:', error);
      res.status(500).json({ ok: false, error: 'خطا در ورود.' });
    }
  });

  // Logout
  router.post('/logout', async (req, res) => {
    res.json({ ok: true });
  });

  // ── GET /api/auth/me — اطلاعات کاربر جاری + اشتراک ───────────
  router.get('/me', authenticate, async (req, res) => {
    try {
      const user = await db.getUserById(req.userId);
      if (!user) {
        return res.status(401).json({ ok: false, error: 'کاربر یافت نشد.' });
      }

      const rawSubscription = await getActiveSubscription(db, req.userId);
      const plan = rawSubscription?.plan || 'free';
      const planInfo = (await getConfiguredPlans(db))[plan];
      const subscription = {
        ...rawSubscription,
        plan,
        pdfEnabled: planInfo.pdfEnabled,
      };

      const { passwordHash, ...safeUser } = user;
      res.json({ ok: true, user: safeUser, subscription });
    } catch (error) {
      console.error('Auth /me error:', error);
      res.status(500).json({ ok: false, error: 'خطا در دریافت اطلاعات کاربر.' });
    }
  });

  // ── GET /api/auth/google ── OAuth redirect ──────────────────
  router.get('/google', (req, res) => {
    const next = safeNext(req.query.next);
    const from = req.query.from === 'register' ? 'register' : 'login';
    const clientId = process.env.GOOGLE_CLIENT_ID;
    // قبلاً اینجا 503+JSON خام برمی‌گشت — کاربر روی دکمه کلیک می‌کرد و به‌جای برگشتن
    // به فرم لاگین با یک پیام خطای قابل‌فهم، یک صفحهٔ خالی با متن JSON می‌دید.
    // حالا مثل مسیر callback رفتار می‌کند: برمی‌گردد به همان صفحه‌ای که از آن آمده
    if (!clientId) return res.redirect(`/${from}.html?error=google_not_configured`);
    const params = new URLSearchParams({
      client_id: clientId,
      redirect_uri: `${process.env.BASE_URL || 'http://localhost:3000'}/api/auth/google/callback`,
      response_type: 'code',
      scope: 'openid email profile',
      state: Buffer.from(JSON.stringify({ next, from })).toString('base64'),
    });
    res.redirect(`https://accounts.google.com/o/oauth2/v2/auth?${params}`);
  });

  router.get('/google/callback', async (req, res) => {
    const { code, state } = req.query;
    const { next, from } = parseOAuthState(state);
    if (!code) return res.redirect(`/${from}.html?error=google_cancelled`);
    try {
      const clientId = process.env.GOOGLE_CLIENT_ID;
      const clientSecret = process.env.GOOGLE_CLIENT_SECRET;
      const baseUrl = process.env.BASE_URL || 'http://localhost:3000';
      // Exchange code for token
      const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ code, client_id: clientId, client_secret: clientSecret, redirect_uri: `${baseUrl}/api/auth/google/callback`, grant_type: 'authorization_code' })
      });
      const tokenData = await tokenRes.json();
      if (!tokenData.access_token) throw new Error('No access token');
      // Get user info
      const infoRes = await fetch('https://www.googleapis.com/oauth2/v2/userinfo', { headers: { Authorization: `Bearer ${tokenData.access_token}` } });
      const info = await infoRes.json();
      if (!info.email) throw new Error('No email from Google');
      // Find or create user
      let user = await db.getUserByEmail(info.email);
      if (!user) {
        const { v4: uuidv4 } = await import('uuid');
        const id = uuidv4();
        await db.createUser({ id, email: info.email, name: info.name || info.email.split('@')[0], passwordHash: '', provider: 'google', avatar: info.picture });
        user = await db.getUserByEmail(info.email);
      } else if (info.picture && !user.avatar) {
        await db.updateUser(user.id, { avatar: info.picture });
      }
      const { generateToken } = await import('../middleware/auth.js');
      const token = generateToken(user.id, user.email, '30d', { isAdmin: user.isAdmin, name: user.name });
      res.redirect(`${next}?token=${token}&provider=google`);
    } catch (e) {
      console.error('Google OAuth error:', e.message);
      res.redirect(`/${from}.html?error=google_failed`);
    }
  });

  // ── GET /api/auth/github ── OAuth redirect ──────────────────
  router.get('/github', (req, res) => {
    const next = safeNext(req.query.next);
    const from = req.query.from === 'register' ? 'register' : 'login';
    const clientId = process.env.GITHUB_CLIENT_ID;
    if (!clientId) return res.redirect(`/${from}.html?error=github_not_configured`);
    const params = new URLSearchParams({
      client_id: clientId,
      redirect_uri: `${process.env.BASE_URL || 'http://localhost:3000'}/api/auth/github/callback`,
      scope: 'user:email',
      state: Buffer.from(JSON.stringify({ next, from })).toString('base64'),
    });
    res.redirect(`https://github.com/login/oauth/authorize?${params}`);
  });

  router.get('/github/callback', async (req, res) => {
    const { code, state } = req.query;
    const { next, from } = parseOAuthState(state);
    if (!code) return res.redirect(`/${from}.html?error=github_cancelled`);
    try {
      const clientId = process.env.GITHUB_CLIENT_ID;
      const clientSecret = process.env.GITHUB_CLIENT_SECRET;
      const baseUrl = process.env.BASE_URL || 'http://localhost:3000';
      const tokenRes = await fetch('https://github.com/login/oauth/access_token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ client_id: clientId, client_secret: clientSecret, code, redirect_uri: `${baseUrl}/api/auth/github/callback` })
      });
      const tokenData = await tokenRes.json();
      if (!tokenData.access_token) throw new Error('No access token');
      const [infoRes, emailRes] = await Promise.all([
        fetch('https://api.github.com/user', { headers: { Authorization: `Bearer ${tokenData.access_token}`, 'User-Agent': 'MathSolverAI' } }),
        fetch('https://api.github.com/user/emails', { headers: { Authorization: `Bearer ${tokenData.access_token}`, 'User-Agent': 'MathSolverAI' } })
      ]);
      const info = await infoRes.json();
      const emails = await emailRes.json();
      const primaryEmail = (Array.isArray(emails) ? emails.find(e => e.primary)?.email : null) || info.email;
      if (!primaryEmail) throw new Error('No email from GitHub');
      let user = await db.getUserByEmail(primaryEmail);
      if (!user) {
        const { v4: uuidv4 } = await import('uuid');
        const id = uuidv4();
        await db.createUser({ id, email: primaryEmail, name: info.name || info.login, passwordHash: '', provider: 'github', avatar: info.avatar_url });
        user = await db.getUserByEmail(primaryEmail);
      } else if (info.avatar_url && !user.avatar) {
        await db.updateUser(user.id, { avatar: info.avatar_url });
      }
      const { generateToken } = await import('../middleware/auth.js');
      const token = generateToken(user.id, user.email, '30d', { isAdmin: user.isAdmin, name: user.name });
      res.redirect(`${next}?token=${token}&provider=github`);
    } catch (e) {
      console.error('GitHub OAuth error:', e.message);
      res.redirect(`/${from}.html?error=github_failed`);
    }
  });

  // ── POST /api/auth/link-bot — لینک‌کردنِ حسابِ تلگرام/بله به همین حسابِ
  // سایت (طبقِ درخواستِ صریحِ کاربر ۲۰۲۶-۰۹-۰۴) — کدِ ۶رقمی که ربات با
  // /login تولید کرده را می‌گیرد، اگر معتبر/منقضی‌نشده باشد telegramId/baleId
  // کاربرِ فعلیِ لاگین‌کرده را ست می‌کند. از این پس getOrCreateTelegramUser/
  // getOrCreateBaleUser همین حساب را برمی‌گردانند، نه حسابِ synthetic جدا —
  // یعنی شارژِ اشتراک از ربات یا سایت رویِ همین یک حساب اعمال می‌شود
  router.post('/link-bot', authenticate, async (req, res) => {
    try {
      const { code } = req.body || {};
      if (!code) return res.status(400).json({ ok: false, error: 'کد را وارد کنید.' });
      const claim = await db.consumeBotLoginCode(code);
      if (!claim) return res.status(400).json({ ok: false, error: 'کد نامعتبر یا منقضی‌شده است.' });
      const userId = req.user.userId || req.user.id;
      await db.linkBotAccount(userId, claim.platform, claim.platformId);
      return res.json({ ok: true, platform: claim.platform });
    } catch (e) {
      return res.status(500).json({ ok: false, error: 'خطا در اتصالِ حساب' });
    }
  });

  return router;
}
