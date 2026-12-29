// src/middleware/auth.js
import jwt from 'jsonwebtoken';

// پیدا شد ۲۰۲۶-۰۹-۰۵ در بررسیِ آمادگیِ لانچ — باگِ واقعاً جدی: این فایل
// (و امضا/تأییدِ هر JWTِ صادرشده در کلِ اپ) با همین importِ اولیه ارزیابی
// می‌شد، یعنی JWT_SECRET همینجا در «زمانِ importِ ماژول» از process.env
// خونده می‌شد. ولی server.js فایلِ .env رو با یک لودرِ دستیِ خودش (نه
// dotenv) می‌خونه که در بدنه‌ی همون فایل، بعد از importهاست — و طبقِ
// معناشناسیِ ES modules، همه‌ی importهایِ یک فایل (شاملِ همین middleware/
// auth.js، چه مستقیم چه غیرمستقیم از طریقِ routes/*.js) قبل از اجرایِ
// کدِ خودِ آن فایل کامل می‌شوند — یعنی خطِ ۲۲ به‌بعدِ server.js (لودرِ .env)
// «بعدِ» ارزیابیِ این ماژول اجرا می‌شد، نه قبلش! نتیجه: JWT_SECRETِ واقعیِ
// .env هیچ‌وقت دیده نمی‌شد — همیشه fallbackِ هاردکدِ زیر استفاده می‌شد
// (که یک رشته‌ی عمومیِ داخلِ خودِ سورس‌کده، یعنی اصلاً secret نیست) و حتی
// روی production این باعثِ خروجِ همیشگیِ process.exit(1) می‌شد چون از
// دیدِ این فایل JWT_SECRET همیشه undefined بود. فیکس: محاسبه‌ی lazy —
// فقط در اولین فراخوانیِ واقعیِ authenticate/generateToken (که تضمینی
// بعد از تمام‌شدنِ بوت و لودشدنِ .env اتفاق می‌افتد، نه در importِ ماژول).
let _secret = null;
function _resolveSecret() {
  if (_secret) return _secret;
  const JWT_SECRET = process.env.JWT_SECRET;
  const isPlaceholder = !JWT_SECRET
    || JWT_SECRET.length < 32
    || /change_this|your_secret|example|placeholder/i.test(JWT_SECRET);
  if (isPlaceholder && process.env.NODE_ENV === 'production') {
    console.error('❌  JWT_SECRET MUST be set to a real random value in production!');
    console.error('   Generate one: node -e "console.log(require(\'crypto\').randomBytes(32).toString(\'hex\'))"');
    console.error('   Then set JWT_SECRET=<generated> in .env');
    process.exit(1);
  }
  if (isPlaceholder) {
    console.warn('⚠️  JWT_SECRET not set (or still a placeholder). Using insecure default for development ONLY — DO NOT deploy without setting it!');
  }
  _secret = isPlaceholder ? 'dev-only-insecure-key-must-change-in-production' : JWT_SECRET;
  return _secret;
}

async function refreshAdminRole(req) {
  const db = req.app?.get('authDatabase');
  if (!db || !req.user?.isAdmin) return;
  const user = await db.getUser(req.userId);
  req.user.isAdmin = Boolean(user?.isAdmin && (!user.status || user.status === 'active'));
}

export async function authenticate(req, res, next) {
  try {
    let token = null;

    const authHeader = req.headers.authorization;
    if (authHeader && authHeader.startsWith('Bearer ')) {
      token = authHeader.substring(7);
    }

    if (!token && req.cookies) {
      token = req.cookies.token || req.cookies.auth_token;
    }

    // query param only in local development - SECURITY: Disable in production
    if (!token && req.query.token && process.env.NODE_ENV === 'development') {
      token = req.query.token;
    }

    if (!token) {
      return res.status(401).json({
        ok: false,
        error: 'احراز هویت ناموفق. لطفاً وارد شوید.',
      });
    }

    const decoded = jwt.verify(token, _resolveSecret());
    req.userId = decoded.userId || decoded.id || decoded.sub;
    req.userEmail = decoded.email;
    req.user = decoded;
    if (decoded.isAdmin && req.app?.get('authDatabase')) await refreshAdminRole(req);

    // Security: In production, ensure token was not passed via query param
    if (process.env.NODE_ENV === 'production' && req.query.token) {
      console.warn(`Security warning: Token passed via query param in production for IP: ${req.ip}`);
    }

    next();
  } catch (error) {
    if (error.name === 'TokenExpiredError') {
      return res.status(401).json({
        ok: false,
        error: 'نشست منقضی شده است. لطفاً دوباره وارد شوید.',
        expired: true,
      });
    }
    
    // Don't expose internal error details in production
    const errorMessage = process.env.NODE_ENV === 'production'
      ? 'توکن نامعتبر است.'
      : `توکن نامعتبر است: ${error.message}`;
    
    console.warn(`Authentication failed: ${error.message}`);
    return res.status(401).json({ 
      ok: false, 
      error: errorMessage 
    });
  }
}

export async function optionalAuth(req, res, next) {
  try {
    let token = null;

    const authHeader = req.headers.authorization;
    if (authHeader && authHeader.startsWith('Bearer ')) {
      token = authHeader.substring(7);
    }

    if (!token && req.cookies) {
      token = req.cookies.token || req.cookies.auth_token;
    }

    if (token) {
      const decoded = jwt.verify(token, _resolveSecret());
      req.userId = decoded.userId || decoded.id || decoded.sub;
      req.userEmail = decoded.email;
      req.user = decoded;
      if (decoded.isAdmin && req.app?.get('authDatabase')) await refreshAdminRole(req);
      req.isAuthenticated = true;
    } else {
      req.isAuthenticated = false;
    }

    next();
  } catch {
    delete req.user;
    delete req.userId;
    delete req.userEmail;
    req.isAuthenticated = false;
    next();
  }
}

export function generateToken(userId, email, expiresIn = '7d', extra = {}) {
  return jwt.sign(
    { userId, email, sub: userId, ...extra },
    _resolveSecret(),
    { expiresIn }
  );
}

export function verifyToken(token) {
  try {
    return jwt.verify(token, _resolveSecret());
  } catch {
    return null;
  }
}

export default { authenticate, optionalAuth, generateToken, verifyToken };
