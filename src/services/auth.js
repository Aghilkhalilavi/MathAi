// src/services/auth.js
import bcrypt from 'bcryptjs';
import { generateToken } from '../middleware/auth.js';
import * as emailService from './emailService.js';

export const PLANS = {
  free: {
    name: 'رایگان',
    nameFa: 'رایگان',
    price: 0,
    queriesPerDay: 5,
    dailyLimit: 5,
    pdfEnabled: false,
    durationDays: null,
    priority: 0,
    description: 'برای آشنایی با ریاضی‌یار — حل رایگانِ سوالات ساده، بدون خروجیِ PDF.',
    features: ['۵ سوال در روز', 'حلِ گام‌به‌گام روی سایت', 'بدون خروجیِ PDF', 'بدون اولویتِ صف'],
  },
  basic: {
    name: 'Basic',
    nameFa: 'پایه',
    price: 250000,
    queriesPerDay: 50,
    dailyLimit: 50,
    pdfEnabled: true,
    durationDays: 30,
    priority: 1,
    description: 'برای دانش‌آموز/دانشجویی که هر روز چند سوال دارد — با خروجیِ PDF برای هر پاسخ.',
    features: ['۵۰ سوال در روز', 'خروجیِ PDF برای هر پاسخ', 'اولویتِ بالاتر در صف', 'پشتیبانی از طریق تیکت'],
  },
  pro: {
    name: 'Pro',
    nameFa: 'حرفه‌ای',
    price: 700000,
    queriesPerDay: 200,
    dailyLimit: 200,
    pdfEnabled: true,
    durationDays: 30,
    priority: 2,
    description: 'برای معلم/مربی یا کاربرِ حرفه‌ای با حجمِ بالایِ سوال — بیشترین سهمیه و اولویت.',
    features: ['۲۰۰ سوال در روز', 'خروجیِ PDF برای هر پاسخ', 'بالاترین اولویتِ صف', 'پشتیبانیِ اولویت‌دار'],
  },
};

export async function getConfiguredPlans(db) {
  const settings = await db.getSettings?.() ?? {};
  const value = (key, fallback, min) =>
    Number.isSafeInteger(settings[key]) && settings[key] >= min ? settings[key] : fallback;
  const freeLimit = value('freeLimit', PLANS.free.dailyLimit, 1);
  const basicLimit = value('basicLimit', PLANS.basic.dailyLimit, 1);
  const proLimit = value('proLimit', PLANS.pro.dailyLimit, 1);
  return {
    free: { ...PLANS.free, dailyLimit: freeLimit, queriesPerDay: freeLimit, pdfEnabled: settings.pdfEnabled === true },
    basic: { ...PLANS.basic, dailyLimit: basicLimit, queriesPerDay: basicLimit, price: value('basicPrice', PLANS.basic.price, 0) },
    pro: { ...PLANS.pro, dailyLimit: proLimit, queriesPerDay: proLimit, price: value('proPrice', PLANS.pro.price, 0) },
  };
}

export async function getActiveSubscription(db, userId) {
  const subscription = await db.getSubscription(userId);
  if (!subscription || !Object.hasOwn(PLANS, subscription.plan)) return null;
  if (subscription.isActive != null && Number(subscription.isActive) !== 1) return null;
  if (subscription.expiresAt && !(Date.parse(subscription.expiresAt) > Date.now())) return null;
  return subscription;
}

export class AuthService {
  constructor(db) {
    this.db = db;
  }

  async register({ email, password, name, phone }) {
    // Check if user exists
    const existing = await this.db.getUserByEmail(email);
    if (existing) {
      return { ok: false, error: 'این ایمیل قبلاً ثبت شده است.' };
    }

    // Hash password
    const passwordHash = await bcrypt.hash(password, 10);

    // تأییدِ ایمیل (۲۰۲۶-۰۹-۰۵) — fail-open: اگه SMTP تنظیم نشده، کاربر
    // بدونِ تأخیر verified ساخته می‌شه (رفتارِ قبل از این فیچر)، تا نبودِ
    // یک سرویسِ اختیاری کلِ ثبت‌نام رو نبنده
    const emailConfigured = emailService.isConfigured();

    // Create user
    const user = await this.db.createUser({
      email,
      passwordHash,
      name,
      phone,
      emailVerified: !emailConfigured,
    });

    // Create free subscription
    await this.db.upsertSubscription({
      userId: user.id,
      plan: 'free',
    });

    if (emailConfigured) {
      const code = await this.db.createEmailVerificationCode(user.email);
      await emailService.sendVerificationCode(user.email, code);
      return { ok: true, needsVerification: true, email: user.email };
    }

    // Generate token
    const token = generateToken(user.id, user.email, '7d', { isAdmin: !!user.isAdmin });

    return {
      ok: true,
      user: {
        id: user.id,
        email: user.email,
        name: user.name,
        isAdmin: !!user.isAdmin,
      },
      token,
    };
  }

  // کدِ تأیید رو مصرف می‌کند، حساب رو verified می‌کند و توکنِ ورود صادر می‌کند
  async verifyEmail({ email, code }) {
    const emailNorm = String(email || '').trim().toLowerCase();
    const valid = await this.db.consumeEmailVerificationCode(emailNorm, code);
    if (!valid) {
      return { ok: false, error: 'کد نامعتبر یا منقضی‌شده است.' };
    }
    const user = await this.db.getUserByEmail(emailNorm);
    if (!user) {
      return { ok: false, error: 'کاربر یافت نشد.' };
    }
    await this.db.setEmailVerified(user.id);
    const token = generateToken(user.id, user.email, '7d', { isAdmin: !!user.isAdmin });
    return {
      ok: true,
      user: { id: user.id, email: user.email, name: user.name, isAdmin: !!user.isAdmin },
      token,
    };
  }

  // کدِ تأیید رو دوباره می‌سازد و می‌فرستد — برایِ وقتی کاربر کدِ اول رو
  // گم/فراموش کرده یا منقضی شده
  async resendVerification(email) {
    const emailNorm = String(email || '').trim().toLowerCase();
    const user = await this.db.getUserByEmail(emailNorm);
    if (!user) {
      return { ok: false, error: 'کاربر یافت نشد.' };
    }
    if (user.emailVerified) {
      return { ok: false, error: 'این حساب قبلاً تأیید شده — می‌توانید وارد شوید.' };
    }
    if (!emailService.isConfigured()) {
      return { ok: false, error: 'سرویسِ ایمیل در دسترس نیست.' };
    }
    const code = await this.db.createEmailVerificationCode(emailNorm);
    const sent = await emailService.sendVerificationCode(emailNorm, code);
    if (!sent.ok) {
      return { ok: false, error: 'ارسالِ ایمیل ناموفق بود، دوباره تلاش کنید.' };
    }
    return { ok: true };
  }

  async login({ email, password }) {
    const user = await this.db.getUserByEmail(email);
    if (!user) {
      return { ok: false, error: 'ایمیل یا رمز عبور نادرست است.' };
    }

    // Compare hashed password
    const valid = await bcrypt.compare(password, user.passwordHash);
    if (!valid) {
      return { ok: false, error: 'ایمیل یا رمز عبور نادرست است.' };
    }

    if (!user.emailVerified) {
      return {
        ok: false,
        needsVerification: true,
        email: user.email,
        error: 'ایمیلِ شما هنوز تأیید نشده. کدِ ارسال‌شده به ایمیلتان را وارد کنید.',
      };
    }

    // Update last login
    await this.db.updateUser(user.id, {
      lastLoginAt: new Date().toISOString(),
    });

    const token = generateToken(user.id, user.email, '7d', { isAdmin: !!user.isAdmin });

    return {
      ok: true,
      user: {
        id: user.id,
        email: user.email,
        name: user.name,
        isAdmin: !!user.isAdmin,
      },
      token,
    };
  }

  async logout(userId) {
    // JWT is stateless; nothing to invalidate server-side by default.
    // If a token blacklist is needed, add it to the DB here.
    return { ok: true };
  }

  async getCurrentUser(userId) {
    const user = await this.db.getUser(userId);
    if (!user) return null;

    const subscription = await getActiveSubscription(this.db, userId);

    return {
      id: user.id,
      email: user.email,
      name: user.name,
      phone: user.phone,
      isAdmin: user.isAdmin,
      subscription,
      totalQueries: user.totalQueries || 0,
    };
  }

  async checkQueryAllowed(userId) {
    const user = await this.db.getUser(userId);
    if (!user) return { allowed: false, error: 'User not found' };

    const subscription = await getActiveSubscription(this.db, userId);
    const plan = subscription?.plan || 'free';
    const planInfo = (await getConfiguredPlans(this.db))[plan];

    if (!planInfo) {
      return { allowed: false, error: 'Invalid plan' };
    }

    const queriesToday = await this.db.getUserQueryCount(userId);
    const limit = planInfo.dailyLimit ?? planInfo.queriesPerDay ?? 5;
    const remaining = Math.max(0, limit - queriesToday);

    return {
      allowed: remaining > 0,
      plan,
      planInfo,
      queriesToday,
      limit,
      remaining,
    };
  }

  async checkDailyLimit(userId) {
    return this.checkQueryAllowed(userId);
  }

  async createPayment(userId, plan, userEmail, userName) {
    if (!PLANS[plan]) {
      return { ok: false, error: 'طرح اشتراک نامعتبر است.' };
    }
    if (plan === 'free') {
      return { ok: false, error: 'طرح رایگان نیاز به پرداخت ندارد.' };
    }
    // This delegates to PaymentService via the route; here we return a stub
    // so the api.js route that calls authService.createPayment still works.
    return { ok: false, error: 'از PaymentService مستقیم استفاده کنید.' };
  }

  async upgradePlan(userId, plan) {
    if (!PLANS[plan]) {
      return { ok: false, error: 'Invalid plan' };
    }

    const expiresAt = PLANS[plan].durationDays
      ? new Date(Date.now() + PLANS[plan].durationDays * 86400000).toISOString()
      : null;

    await this.db.upsertSubscription({
      userId,
      plan,
      expiresAt,
    });

    return {
      ok: true,
      plan,
      expiresAt,
    };
  }

  async cancelPlan(userId) {
    await this.db.cancelSubscription(userId);
    return { ok: true };
  }
}

export default AuthService;
