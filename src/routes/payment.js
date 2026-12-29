// src/routes/payment.js — Zarinpal payment routes
import express from 'express';
import { authenticate } from '../middleware/auth.js';
import { PLANS, getActiveSubscription, getConfiguredPlans } from '../services/auth.js';

const router = express.Router();

export function createPaymentRouter(paymentService, authService, db) {

  // POST /api/payment/request — ایجاد درخواست پرداخت
  router.post('/request', authenticate, async (req, res) => {
    try {
      const { plan, mobile, discountCode } = req.body;

      if (!Object.hasOwn(PLANS, plan)) {
        return res.status(400).json({ ok: false, error: 'طرح اشتراک نامعتبر است.' });
      }
      if (plan === 'free') {
        return res.status(400).json({ ok: false, error: 'طرح رایگان نیاز به پرداخت ندارد.' });
      }

      const userId = req.user.userId || req.user.id;
      const user = await db.getUser(userId);

      const result = await paymentService.requestPayment({
        userId,
        plan,
        userEmail: user.email,
        userName: user.name,
        mobile: mobile || user.phone || '',
        discountCode,
      });

      if (!result.ok) {
        return res.status(400).json({ ok: false, error: result.error });
      }

      return res.json({
        ok: true,
        redirectUrl: result.redirectUrl,
        paymentId: result.paymentId,
        authority: result.authority,
        amount: result.amount,
      });
    } catch (error) {
      console.error('Payment request error:', error);
      res.status(500).json({ ok: false, error: 'خطا در ایجاد درخواست پرداخت.' });
    }
  });

  // GET /api/payment/verify — تأیید پرداخت بازگشتی از زرین‌پال
  router.get('/verify', async (req, res) => {
    try {
      const { paymentId, Authority, Status } = req.query;

      if (!paymentId || !Authority) {
        return res.status(400).send('پارامترهای پرداخت ناقص است.');
      }

      const result = await paymentService.verifyPayment({
        paymentId,
        authority: Authority,
        status: Status,
      });

      if (!result.ok) {
        if (result.cancelled) {
          return res.redirect('/payment?status=cancelled');
        }
        return res.redirect(`/payment?status=failed&error=${encodeURIComponent(result.error)}`);
      }

      return res.redirect(`/payment?status=success&refId=${result.refId}&plan=${result.plan}`);
    } catch (error) {
      console.error('Payment verify error:', error);
      res.redirect('/payment?status=error');
    }
  });

  // GET /api/payment/history — تاریخچه پرداخت‌ها
  router.get('/history', authenticate, async (req, res) => {
    try {
      const userId = req.user.userId || req.user.id;
      const payments = await paymentService.getPaymentHistory(userId);
      res.json({ ok: true, payments });
    } catch (error) {
      console.error('Get payment history error:', error);
      res.status(500).json({ ok: false, error: 'خطا در دریافت تاریخچه پرداخت.' });
    }
  });

  // GET /api/payment/subscription — وضعیت اشتراک
  router.get('/subscription', authenticate, async (req, res) => {
    try {
      const userId = req.user.userId || req.user.id;
      const sub = await getActiveSubscription(db, userId);
      const plan = (await getConfiguredPlans(db))[sub?.plan ?? 'free'];

      res.json({
        ok: true,
        subscription: sub ? {
          plan: sub.plan,
          planNameFa: plan?.nameFa || 'رایگان',
          pdfEnabled: plan?.pdfEnabled || false,
          dailyLimit: plan?.dailyLimit || 5,
          expiresAt: sub.expiresAt,
          isActive: !sub.expiresAt || new Date(sub.expiresAt) > new Date(),
        } : null,
      });
    } catch (error) {
      console.error('Get subscription error:', error);
      res.status(500).json({ ok: false, error: 'خطا در دریافت اطلاعات اشتراک.' });
    }
  });

  // GET /api/payment/plans — لیست طرح‌ها
  router.get('/plans', async (_req, res) => {
    try {
      const plans = Object.entries(await getConfiguredPlans(db)).map(([id, plan]) => ({
        id,
        nameFa: plan.nameFa,
        price: plan.price,
        dailyLimit: plan.dailyLimit,
        pdfEnabled: plan.pdfEnabled,
        durationDays: plan.durationDays,
        priority: plan.priority || 0,
      }));
      res.json({ ok: true, plans: plans.sort((a, b) => a.priority - b.priority) });
    } catch (error) {
      res.status(500).json({ ok: false, error: 'خطا در دریافت طرح‌ها.' });
    }
  });

  return router;
}
