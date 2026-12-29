// src/services/payment.js — Zarinpal درگاه پرداخت زرین‌پال

import { v4 as uuidv4 } from 'uuid';
import { getConfiguredPlans, PLANS } from './auth.js'; // Fix: import from ./auth.js, not ../routes/auth.js

const ZARINPAL_API = process.env.ZARINPAL_SANDBOX === 'true'
  ? 'https://sandbox.zarinpal.com/pg/v4/payment'
  : 'https://api.zarinpal.com/pg/v4/payment';

const ZARINPAL_GATE = process.env.ZARINPAL_SANDBOX === 'true'
  ? 'https://sandbox.zarinpal.com/pg/StartPay/'
  : 'https://www.zarinpal.com/pg/StartPay/';

// ── Payment Service ──────────────────────────────────────────────────
export class PaymentService {
  constructor(db) {
    this.db = db;
    this.merchant = process.env.ZARINPAL_MERCHANT || 'XXXXXXXX-XXXX-XXXX-XXXX-XXXXXXXXXXXX';
    this.baseUrl = process.env.BASE_URL || 'http://localhost:3000';
    this.sandbox = process.env.ZARINPAL_SANDBOX === 'true';
    this.timeout = parseInt(process.env.ZARINPAL_TIMEOUT) || 30000;
    
    // Stats
    this.stats = {
      totalRequests: 0,
      successfulPayments: 0,
      failedPayments: 0,
      totalAmount: 0,
    };
  }

  /**
   * Get plan details with validation
   */
  _getPlanDetails(plan, plans = PLANS) {
    const planInfo = Object.hasOwn(plans, plan) ? plans[plan] : null;
    if (!planInfo) {
      throw new Error(`Invalid plan: ${plan}`);
    }
    if (planInfo.price === 0) {
      throw new Error(`Plan ${plan} has zero price`);
    }
    return planInfo;
  }

  /**
   * Calculate amount with tax (if applicable)
   */
  _calculateAmount(plan, includeTax = true, plans = PLANS) {
    const planInfo = this._getPlanDetails(plan, plans);
    let amount = planInfo.price;
    
    if (includeTax && process.env.TAX_PERCENTAGE) {
      const taxRate = parseFloat(process.env.TAX_PERCENTAGE) / 100;
      amount = Math.round(amount * (1 + taxRate));
    }
    
    return amount;
  }

  // ── Step 1: Create payment request ────────────────────────────────
  async requestPayment({ userId, plan, userEmail, userName, mobile = '', discountCode = null }) {
    // بیرونِ try تعریف شده تا در catch هم در دسترس باشد — بدونِ این، اگر
    // fetchِ زرین‌پال throw کند (مثلاً شبکه در دسترس نیست)، ردیفِ 'pending'یِ
    // ثبت‌شده در zarinpal_payments برایِ همیشه بدونِ status='failed' می‌ماند
    let paymentId;
    try {
      // Validate plan
      const plans = await getConfiguredPlans(this.db);
      const planInfo = this._getPlanDetails(plan, plans);

      // Calculate amount
      let amount = this._calculateAmount(plan, true, plans);
      
      // Apply discount if provided
      if (discountCode) {
        const discount = await this._validateDiscount(discountCode);
        if (discount) {
          amount = Math.round(amount * (1 - discount.percentage / 100));
          if (discount.maxAmount && amount > discount.maxAmount) {
            amount = discount.maxAmount;
          }
        }
      }

      // Check for existing pending payment — پیدا شد ۲۰۲۶-۰۹-۰۵: db.getPayment
      // فقط یک آرگومان (paymentId) می‌گیرد، نه (userId, status) — قبلاً این
      // چک همیشه هیچی پیدا نمی‌کرد (چون userId هرگز برابرِ هیچ paymentId‌ای
      // نیست)، یعنی این dedup هیچ‌وقت واقعاً کار نمی‌کرد
      const pendingPayments = await this.db.getPaymentsByUser?.(userId) || [];
      // فقط پرداختِ pendingی که واقعاً authority گرفته (یعنی درخواست به زرین‌پال
      // موفق بوده) قابلِ استفادهٔ دوباره است — یک ردیفِ pendingِ گیرکرده با
      // authority=null (مثلاً چون فراخوانیِ زرین‌پال قبلاً throw کرده) هرگز
      // نباید یک redirectUrl خراب («StartPay/null») برگرداند
      const existing = pendingPayments.find(p => p.status === 'pending' && p.authority && p.plan === plan && p.amount === amount);
      if (existing) {
        return {
          ok: true,
          paymentId: existing.paymentId,
          redirectUrl: ZARINPAL_GATE + existing.authority,
          authority: existing.authority,
          amount: existing.amount,
          existing: true,
        };
      }

      paymentId = uuidv4();
      const callbackUrl = `${this.baseUrl}/api/payment/verify?paymentId=${paymentId}`;

      // Log pending payment
      await this.db.logPayment({
        paymentId,
        userId,
        amount,
        currency: 'IRT',
        plan,
        status: 'pending',
        gateway: 'zarinpal',
        discountCode,
        originalAmount: this._calculateAmount(plan, true, plans),
      });

      // Prepare Zarinpal request
      const body = {
        merchant_id: this.merchant,
        amount: amount,
        callback_url: callbackUrl,
        description: `اشتراک ${planInfo.nameFa} — حل‌کننده ریاضی هوش مصنوعی`,
        metadata: {
          email: userEmail || '',
          mobile: mobile || '',
          userId: userId || '',
          plan: plan,
        },
      };

      // Add mobile if provided
      if (mobile) {
        body.mobile = mobile;
      }

      const response = await fetch(`${ZARINPAL_API}/request.json`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(this.timeout),
      });

      if (!response.ok) {
        throw new Error(`HTTP ${response.status}: ${response.statusText}`);
      }

      const data = await response.json();

      // Update stats
      this.stats.totalRequests++;

      if (data.data?.code === 100 || data.data?.code === 101) {
        const authority = data.data.authority;
        await this.db.updatePayment(paymentId, { authority });
        
        return {
          ok: true,
          paymentId,
          redirectUrl: ZARINPAL_GATE + authority,
          authority,
          amount,
        };
      }

      // Handle error
      const errMsg = this._getErrorMessage(data.errors?.code) || 'خطا در اتصال به درگاه پرداخت.';
      await this.db.updatePayment(paymentId, { status: 'failed', gatewayRef: JSON.stringify(data.errors || data) });
      this.stats.failedPayments++;
      
      return {
        ok: false,
        error: errMsg,
        code: data.errors?.code,
      };

    } catch (error) {
      console.error('Payment request error:', error);
      this.stats.failedPayments++;
      // بدونِ این، ردیفِ 'pending'یِ ثبت‌شده در logPayment برایِ همیشه گیر
      // می‌کند (authority هم null می‌ماند)، و تلاشِ بعدیِ همین کاربر برایِ
      // خرید، آن ردیفِ گیرکرده را به‌جایِ درخواستِ تازه برمی‌گرداند
      if (paymentId) {
        try { await this.db.updatePayment(paymentId, { status: 'failed', gatewayRef: error.message?.substring(0, 200) }); } catch {}
      }

      return {
        ok: false,
        error: error.message || 'خطا در اتصال به درگاه پرداخت. لطفاً دوباره تلاش کنید.',
      };
    }
  }

  // ── Step 2: Verify after redirect ────────────────────────────────
  async verifyPayment({ paymentId, authority, status }) {
    try {
      const payment = await this.db.getPayment(paymentId);
      if (!payment || !payment.authority || payment.authority !== authority) {
        return { ok: false, error: 'شناسهٔ پرداخت با این تراکنش مطابقت ندارد.' };
      }

      if (payment.status === 'paid') {
        const subscription = await this.db.getSubscription(payment.userId);
        if (!subscription) return { ok: false, error: 'پرداخت ثبت شده ولی اشتراک یافت نشد. با پشتیبانی تماس بگیرید.' };
        return { ok: true, already: true, refId: payment.gatewayRef, plan: payment.plan, subscription };
      }

      if (status !== 'OK') {
        await this.db.updateUnpaidPaymentStatus(paymentId, authority, 'cancelled');
        return { ok: false, error: 'پرداخت توسط کاربر لغو شد.', cancelled: true };
      }

      // Verify with Zarinpal
      const verifyBody = {
        merchant_id: this.merchant,
        amount: payment.amount,
        authority,
      };

      const response = await fetch(`${ZARINPAL_API}/verify.json`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify(verifyBody),
        signal: AbortSignal.timeout(this.timeout),
      });

      if (!response.ok) {
        throw new Error(`HTTP ${response.status}: ${response.statusText}`);
      }

      const data = await response.json();

      if (data.data?.code === 100 || data.data?.code === 101) {
        const refId = String(data.data.ref_id);
        
        const plan = payment.plan;
        const durationDays = PLANS[plan]?.durationDays;
        const expiresAt = durationDays ? new Date(Date.now() + durationDays * 86400000).toISOString() : null;
        const finalized = await this.db.finalizePayment({ paymentId, authority, refId, expiresAt });
        if (!finalized.subscription) return { ok: false, error: 'پرداخت ثبت شده ولی اشتراک یافت نشد. با پشتیبانی تماس بگیرید.' };
        if (!finalized.already) {
          this.stats.successfulPayments++;
          this.stats.totalAmount += payment.amount;
        }
        return { ok: true, ...finalized, plan, amount: payment.amount };
      }

      // Verification failed
      const errMsg = this._getErrorMessage(data.errors?.code) || 'تأیید پرداخت ناموفق بود.';
      await this.db.updateUnpaidPaymentStatus(paymentId, authority, 'failed', JSON.stringify(data.errors || data));
      this.stats.failedPayments++;

      return {
        ok: false,
        error: errMsg,
        code: data.errors?.code,
      };

    } catch (error) {
      console.error('Payment verification error:', error);
      this.stats.failedPayments++;
      
      return {
        ok: false,
        error: error.message || 'خطا در تأیید پرداخت.',
      };
    }
  }

  // ── Discount validation ────────────────────────────────────────────
  async _validateDiscount(code) {
    // This can be extended with a discount codes table
    const discounts = {
      'WELCOME10': { percentage: 10, maxAmount: 50000 },
      'SUMMER20': { percentage: 20, maxAmount: 100000 },
    };
    
    const discount = discounts[code?.toUpperCase()];
    if (!discount) return null;
    
    // Check expiration
    if (discount.expiresAt && new Date(discount.expiresAt) < new Date()) {
      return null;
    }
    
    return discount;
  }

  // ── Error message mapping ──────────────────────────────────────────
  _getErrorMessage(code) {
    const errors = {
      '-9': 'خطای اعتبارسنجی. لطفاً اطلاعات را بررسی کنید.',
      '-10': 'آی‌پی یا مرچنت کد معتبر نیست.',
      '-11': 'مرچنت کد فعال نیست. با پشتیبانی تماس بگیرید.',
      '-12': 'تلاش بیش از حد مجاز در یک بازه زمانی کوتاه.',
      '-15': 'ترمینال شما به حالت تعلیق درآمده است.',
      '-16': 'سطح تأیید پذیرنده پایین‌تر از سطح نقره‌ای است.',
      '-30': 'اجازه دسترسی به تسویه اشتراکی ندارید.',
      '-33': 'رقم تراکنش با رقم پرداخت‌شده مطابقت ندارد.',
      '-34': 'سقف تقسیم تراکنش از لحاظ تعداد یا رقم عبور نموده است.',
      '-35': 'اطلاعات بانکی معتبر نیست.',
      '-40': 'پارامترهای اضافی نامعتبر است.',
      '-50': 'مبلغ پرداخت شده با مقدار مبلغ در وریفای متفاوت است.',
      '-51': 'پرداخت ناموفق. لطفاً با بانک خود تماس بگیرید.',
      '-52': 'خطای غیرمنتظره. با پشتیبانی تماس بگیرید.',
      '-53': 'پرداخت با این اتوریتی برای این مرچنت کد انجام نشده.',
      '-54': 'اتوریتی نامعتبر است.',
      '101': 'تراکنش قبلاً ثبت شده است.',
    };
    return errors[String(code)] || null;
  }

  // ── Get payment history ────────────────────────────────────────────
  async getPaymentHistory(userId, limit = 50) {
    const payments = await this.db.getPaymentsByUser?.(userId) || [];
    return payments.slice(0, limit);
  }

  // ── Get payment statistics ─────────────────────────────────────────
  getStats() {
    return {
      ...this.stats,
      successRate: this.stats.totalRequests > 0
        ? `${((this.stats.successfulPayments / this.stats.totalRequests) * 100).toFixed(1)}%`
        : '0%',
      merchant: this.merchant ? `${this.merchant.substring(0, 8)}...` : 'not set',
      sandbox: this.sandbox,
    };
  }

  // ── Health check ────────────────────────────────────────────────────
  async healthCheck() {
    try {
      // Test Zarinpal API connectivity
      const response = await fetch(`${ZARINPAL_API}/request.json`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          merchant_id: this.merchant,
          amount: 1000,
          callback_url: `${this.baseUrl}/api/payment/verify`,
          description: 'Health check',
        }),
        signal: AbortSignal.timeout(5000),
      });

      return {
        ok: true,
        status: 'connected',
        merchant: this.merchant ? 'valid' : 'invalid',
        sandbox: this.sandbox,
        api: response.ok ? 'reachable' : 'unreachable',
      };
    } catch (error) {
      return {
        ok: false,
        status: 'error',
        error: error.message,
        sandbox: this.sandbox,
      };
    }
  }
}

// ── Zarinpal error codes (exported for reference) ──────────────────
export const ZARINPAL_ERRORS = {
  '-9': 'خطای اعتبارسنجی.',
  '-10': 'آی‌پی یا مرچنت کد معتبر نیست.',
  '-11': 'مرچنت کد فعال نیست.',
  '-12': 'تلاش بیش از حد مجاز در یک بازه زمانی کوتاه.',
  '-15': 'ترمینال شما به حالت تعلیق درآمده.',
  '-16': 'سطح تأیید پذیرنده پایین‌تر از سطح نقره‌ای است.',
  '-30': 'اجازه دسترسی به تسویه اشتراکی ندارید.',
  '-33': 'رقم تراکنش با رقم پرداخت‌شده مطابقت ندارد.',
  '-34': 'سقف تقسیم تراکنش از لحاظ تعداد یا رقم عبور نموده است.',
  '-35': 'اطلاعات بانکی معتبر نیست.',
  '-40': 'پارامترهای اضافی نامعتبر است.',
  '-50': 'مبلغ پرداخت شده با مقدار مبلغ در وریفای متفاوت است.',
  '-51': 'پرداخت ناموفق.',
  '-52': 'خطای غیرمنتظره. با پشتیبانی تماس بگیرید.',
  '-53': 'پرداخت با این اتوریتی برای این مرچنت کد انجام نشده.',
  '-54': 'اتوریتی نامعتبر است.',
  '101': 'تراکنش قبلاً ثبت شده است.',
};

export default PaymentService;