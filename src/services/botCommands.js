// src/services/botCommands.js
// ════════════════════════════════════════════════════════════════
// دستورهای مشترکِ ربات‌ها (تلگرام و بله) — طبقِ درخواستِ صریحِ کاربر
// (۲۰۲۶-۰۹-۰۴)، ربات‌ها را به پرسش‌وپاسخِ عمومی، پشتیبانیِ ریاضی‌یار، و
// خریدِ واقعیِ اشتراک (نه فقط نمایش) وصل می‌کند — با دکمه، نه فقط اسلش‌کامندِ
// تایپی. هر دو ربات دقیقاً همین منطق را دارند (فقط شیءِ user که بیرون با
// getOrCreateTelegramUser/getOrCreateBaleUser ساخته می‌شود فرق دارد)، پس
// یک‌بار اینجا نوشته شده تا در هر دو فایل تکرار نشود. همان جداول/متدهایِ
// DB/PaymentService ای که خودِ وب‌سایت استفاده می‌کند — نه یک مسیرِ جداگانه.
// ════════════════════════════════════════════════════════════════
import { Markup } from 'telegraf';
import { PLANS, getActiveSubscription, getConfiguredPlans } from './auth.js';

// پیدا شد ۲۰۲۶-۰۹-۰۵ (الهام از الگویِ streaming ربات‌هایِ AI دیگر — کاربر
// چند نمونه از گیت‌هاب معرفی کرد): چون خودِ solve() یک جریانِ خامِ توکن
// ندارد (مرحله‌به‌مرحله تأیید می‌شود، نه استریمِ زنده)، معادلِ منطقی‌اش این
// است که پیامِ «در حالِ حل...» را با پیشرفتِ واقعیِ decisionTrace ادیت کنیم —
// نه یک شبیه‌سازیِ ساختگی، دقیقاً همان مراحلِ واقعیِ solve() که در پنلِ ادمین
// هم دیده می‌شوند
export function progressStepText(step) {
  const map = {
    cache: '🔎 در حالِ بررسیِ پاسخ‌هایِ قبلی...',
    knowledge_base: '📚 در حالِ جست‌وجو در پایگاه‌دانش...',
    symbolic_early: '🧮 در حالِ تلاشِ موتورِ نمادین...',
    ai_pipeline: '🤖 سوال به هوش مصنوعی سپرده شد...',
    question_check: '🔍 در حالِ بررسیِ سازگاریِ سوال...',
    web: '🌐 در حالِ جست‌وجویِ وب...',
    symbolic_clarified: '🧮 تلاشِ دومِ موتورِ نمادین...',
    user_script: '📎 در حالِ اعمالِ اسکریپتِ تخصصی...',
    verification: '✅ در حالِ تأییدِ دقتِ پاسخ...',
  };
  return map[step] || null;
}

export const MENU_LABELS = {
  support: '🛟 پشتیبانی',
  community: '💬 پرسش‌وپاسخ',
  plan: '💳 اشتراکِ من',
  login: '🔐 اتصال به حسابِ سایت',
  admin: '👑 پنلِ ادمین',
};

// طبقِ درخواستِ صریحِ کاربر (۲۰۲۶-۰۹-۰۴) — «به‌صورتِ دکمه در ربات‌ها» — این
// کیبوردِ ثابت (reply keyboard، نه inline) بعد از /start همیشه پایینِ صفحه
// می‌مونه، کاربر مجبور نیست دستورِ اسلش رو حفظ/تایپ کنه. ردیفِ ادمین فقط
// برایِ isAdmin نشون داده می‌شه — کاربرانِ عادی اصلاً نمی‌بیننش
export function mainMenuKeyboard(isAdmin = false) {
  const rows = [
    [MENU_LABELS.support, MENU_LABELS.community],
    [MENU_LABELS.plan, MENU_LABELS.login],
  ];
  if (isAdmin) rows.push([MENU_LABELS.admin]);
  return Markup.keyboard(rows).resize();
}

export function isMenuButtonLabel(text) {
  return Object.values(MENU_LABELS).includes(String(text || '').trim());
}

export const BOT_COMMANDS_HELP = `دکمه‌های پایینِ صفحه:
${MENU_LABELS.support} — تیکتِ پشتیبانی با ادمین
${MENU_LABELS.community} — پرسش‌وپاسخِ عمومی (کاربرانِ دیگه جواب می‌دن)
${MENU_LABELS.plan} — دیدن/ارتقایِ اشتراک
${MENU_LABELS.login} — اتصالِ این حساب به حسابِ سایتت (تا شارژِ اشتراک یکی بشه)

یا با تایپِ دستور: /support <پیام>، /community <سوال>، /plan، /login، /profile (ساختنِ حسابِ سایت با اسم+ایمیلت)`;

// طبقِ درخواستِ صریحِ کاربر — یک کدِ ۶رقمیِ یک‌بارمصرف می‌سازه که کاربر توی
// پروفایلِ سایت واردش می‌کنه تا این حسابِ ربات به حسابِ واقعیِ سایت (با
// ایمیل/رمزِ عبور) لینک بشه — از اون به بعد شارژِ اشتراک از هرکدوم (ربات یا
// سایت) رویِ همین یک حساب اعمال می‌شه
async function handleLoginCommand(ctx, db, platform) {
  const platformId = String(ctx.from.id);
  const code = await db.createBotLoginCode({ platform, platformId });
  await ctx.reply(`این کد رو توی پروفایلِ سایت (بخشِ «اشتراک» → «اتصال به ربات») وارد کن — تا ۱۰ دقیقه معتبره:\n\n${code}\n\nبعد از اتصال، شارژِ اشتراک از ربات یا سایت رویِ همین یک حساب اعمال می‌شه.`);
}

const COMMUNITY_STATUS_FA = { open: '🟡 بی‌پاسخ', answered: '🟢 پاسخ داده شد' };
const SUPPORT_STATUS_FA = { open: '🟡 باز', answered: '🟢 پاسخ داده شد', closed: '⚪ بسته' };

// پیدا شد ۲۰۲۶-۰۹-۰۴ در تستِ زنده — باگِ واقعی: وقتی کاربر «🛟 پشتیبانی» رو
// می‌زد و تیکتِ بازی نداشت، پیام می‌گفت «پیامت رو همین‌جا بنویس»، ولی هیچ
// حافظه‌ای وجود نداشت که «این کاربر منتظرِ پیامِ پشتیبانیه» — پس پیامِ بعدیش
// مثلِ یه سوالِ ریاضیِ عادی به موتورِ حل می‌رفت، نه به تیکت! این یک
// state-mapِ درون‌حافظه‌ای (بدونِ نیاز به دیتابیس، فقط چند دقیقه طول
// می‌کشه) که caller (bot.on('text')) قبل از فرستادن به موتورِ حل چک می‌کنه
const _awaitingState = new Map(); // userId -> { type: 'support'|'community'|'admin_reply', payload, expiresAt }
const AWAIT_TTL_MS = 5 * 60 * 1000;

function _setAwaiting(userId, type, payload = null) {
  _awaitingState.set(userId, { type, payload, expiresAt: Date.now() + AWAIT_TTL_MS });
}

// یک‌بار مصرف: state رو می‌خونه و پاک می‌کنه — اگه منقضی شده باشه null.
// برمی‌گردونه { type, payload } یا null (نه فقط رشته، چون admin_reply به یه
// payload یعنی شناسه‌یِ تیکت هم نیاز داره)
export function consumeAwaiting(userId) {
  const state = _awaitingState.get(userId);
  if (!state) return null;
  _awaitingState.delete(userId);
  return state.expiresAt >= Date.now() ? state : null;
}

// ════════════════════════════════════════════════════════════════
// آنبوردینگِ پروفایل — طبقِ درخواستِ صریحِ کاربر (۲۰۲۶-۰۹-۰۷): «هرکس که وارد
// ربات می‌شه باید اول عضویتِ سایت داشته باشد یا در ربات اطلاعاتش وارد کند».
// از این پس، حسابِ synthetic هرکاربرِ جدیدِ ربات با botProfileComplete=0
// ساخته می‌شود (getOrCreateTelegramUser/BaleUser)؛ applyOnboardingGate قبل
// از هر استفاده‌ای (سوال، عکس، دکمه) نام+ایمیلِ واقعی را می‌گیرد — یا اگر
// کاربر از قبل حسابِ سایت دارد، با /login همون حساب لینک می‌شود (بی‌نیاز از
// این مرحله). کاربرانِ synthetic از پیش‌موجود (grandfathered،
// botProfileComplete پیش‌فرض ۱) قفل نمی‌شوند — فقط یک‌بار پیشنهادِ تکمیلِ
// پروفایل (maybeSendLegacyNudge) می‌بینند، نه یک درِ بسته.
// ════════════════════════════════════════════════════════════════
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const SYNTHETIC_EMAIL_RE = /@(telegram|bale)\.local$/i;

function onboardingWelcomeText() {
  return 'قبل از استفاده از ربات، بیا یه پروفایلِ سایت برات بسازیم (۲۰ ثانیه‌ست) 🙂\n\n' +
    'اگه از قبل حسابِ سایت داری، به‌جاش دستورِ /login رو بزن.\n\n' +
    'وگرنه، اول اسمِ کاملتُ بنویس:';
}

function startOnboarding(userId) {
  _setAwaiting(userId, 'onboard_name');
}

// پاسخِ کاربر به مرحله‌یِ جاریِ آنبوردینگ (اسم یا ایمیل) رو پردازش می‌کنه.
// طبقِ تصمیمِ صریحِ کاربر: اگه ورودی نامعتبر باشه (یا ایمیل قبلاً مالِ یه
// حسابِ دیگه باشه)، همون سوال دوباره پرسیده می‌شه — نه رد شدن/عبور
async function handleOnboardingReply(ctx, db, user, text, awaiting) {
  const trimmed = String(text || '').trim();
  if (awaiting.type === 'onboard_name') {
    if (trimmed.length < 2 || trimmed.length > 60) {
      startOnboarding(user.id);
      await ctx.reply('اسم باید بینِ ۲ تا ۶۰ حرف باشه. دوباره بنویس (یا /login اگه حسابِ سایت داری):');
      return;
    }
    _setAwaiting(user.id, 'onboard_email', { name: trimmed });
    await ctx.reply(`ممنون ${trimmed}! حالا ایمیلتُ بفرست (برایِ ساختنِ حسابِ سایتت):`);
    return;
  }
  if (awaiting.type === 'onboard_email') {
    const email = trimmed.toLowerCase();
    if (!EMAIL_RE.test(email)) {
      _setAwaiting(user.id, 'onboard_email', awaiting.payload);
      await ctx.reply('این یه ایمیلِ معتبر نیست. دوباره بفرست:');
      return;
    }
    const existing = await db.getUserByEmail(email);
    if (existing && existing.id !== user.id) {
      _setAwaiting(user.id, 'onboard_email', awaiting.payload);
      await ctx.reply('این ایمیل قبلاً برایِ یه حسابِ دیگه ثبت شده.\nاگه حسابِ خودته، به‌جاش /login رو بزن و کد رو توی پروفایلِ سایتت وارد کن.\nوگرنه یه ایمیلِ دیگه بفرست:');
      return;
    }
    await db.completeBotProfile(user.id, { name: awaiting.payload.name, email });
    await ctx.reply(`✅ پروفایلت ساخته شد، ${awaiting.payload.name}!\nبا همین ایمیل (${email}) می‌تونی وارد سایت هم بشی (رمزِ عبور رو از «فراموشیِ رمز» بساز).\n\nحالا سوالِ ریاضیتُ بفرست 👇`);
    return;
  }
}

// دروازه‌یِ آنبوردینگ — قبل از پردازشِ هر پیام (متن/عکس/دکمه) صدا زده می‌شه.
// true یعنی «همینجا مدیریت شد، caller دیگه ادامه نده»؛ false یعنی «کاربر
// پروفایلش کامله (یا این پیام /login بود)، caller مثلِ همیشه ادامه بده»
export async function applyOnboardingGate(ctx, db, user, text, platform) {
  // /profile برایِ همه کار می‌کنه (حتی کاربرانِ قدیمیِ grandfathered که
  // botProfileComplete=1 دارن) — تکمیلِ داوطلبانه، طبقِ nudgeیِ یک‌بارهُ زیر
  if (/^\/profile\b/i.test(String(text || ''))) {
    startOnboarding(user.id);
    await ctx.reply(onboardingWelcomeText());
    return true;
  }
  if (user.botProfileComplete) {
    await maybeSendLegacyNudge(ctx, db, user);
    return false;
  }
  if (/^\/login\b/i.test(String(text || ''))) return false; // اجازه بده حسابِ سایتِ موجود لینک بشه
  const awaiting = consumeAwaiting(user.id);
  if (awaiting?.type === 'onboard_name' || awaiting?.type === 'onboard_email') {
    await handleOnboardingReply(ctx, db, user, text, awaiting);
    return true;
  }
  startOnboarding(user.id);
  await ctx.reply(onboardingWelcomeText());
  return true;
}

// پیشنهادِ یک‌بارهُ تکمیلِ پروفایل برایِ کاربرِ synthetic قدیمی (نه اجباری —
// فقط یه نوتیفیکیشنِ یک‌بارمصرف، طبقِ تصمیمِ صریحِ کاربر ۲۰۲۶-۰۹-۰۷)
async function maybeSendLegacyNudge(ctx, db, user) {
  if (user.botNudgeSent) return;
  if (!SYNTHETIC_EMAIL_RE.test(user.email || '')) return;
  try { await db.markBotNudgeSent(user.id); } catch { return; }
  await ctx.reply('📌 پیشنهاد: با فرستادنِ /profile می‌تونی یه حسابِ واقعیِ سایت (با اسم+ایمیلِ خودت) برایِ همین ربات بسازی — کاملاً اختیاریه، الان هم مثلِ همیشه می‌تونی از ربات استفاده کنی.').catch(() => {});
}

// body خالی یعنی فقط وضعیت رو نشون بده (چه از دکمه بدونِ آرگومان بیاد چه از
// «/support» تنها) — پیامِ بعدیِ کاربر (متنِ عادی) به تیکتِ بازِ اخیر اضافه می‌شه
async function handleSupportCommand(ctx, db, user, body) {
  if (!body) {
    _setAwaiting(user.id, 'support');
    const { items } = await db.getSupportQuestionsByUser(user.id, { limit: 5 });
    if (!items.length) {
      await ctx.reply('هنوز تیکتِ پشتیبانی‌ای نداری. پیامت رو همین‌جا بنویس تا برایِ ادمین ثبت بشه.');
    } else {
      const list = items.map(q => `${SUPPORT_STATUS_FA[q.status] || q.status} — ${q.title}`).join('\n');
      await ctx.reply(`تیکت‌هایِ پشتیبانیِ اخیرت:\n${list}\n\nبرایِ پیامِ جدید، فقط بنویسش.`);
    }
    return;
  }
  const { items } = await db.getSupportQuestionsByUser(user.id, { limit: 5 });
  const openTicket = items.find(q => q.status !== 'closed');
  if (openTicket) {
    await db.createSupportMessage({ questionId: openTicket.id, userId: user.id, authorName: user.name, isAdmin: false, body });
    await ctx.reply('پیامت به تیکتِ بازِ قبلی اضافه شد. ادمین به‌زودی جواب می‌ده.');
  } else {
    const title = body.length > 60 ? body.slice(0, 60) + '…' : body;
    await db.createSupportQuestion({ userId: user.id, authorName: user.name, title, body });
    await ctx.reply('تیکتِ پشتیبانیِ جدید باز شد. ادمین به‌زودی جواب می‌ده.');
  }
}

async function handleCommunityCommand(ctx, db, user, body) {
  if (!body) {
    _setAwaiting(user.id, 'community');
    const { items } = await db.getCommunityQuestionsByUser(user.id, { limit: 5 });
    if (!items.length) {
      await ctx.reply('هنوز سوالی توی پرسش‌وپاسخ نپرسیدی. سوالت رو همین‌جا بنویس.');
    } else {
      const list = items.map(q => `${COMMUNITY_STATUS_FA[q.status] || q.status} (${q.answerCount || 0} پاسخ) — ${q.title}`).join('\n');
      await ctx.reply(`سوالاتِ اخیرِ تو در پرسش‌وپاسخ:\n${list}\n\nبرایِ سوالِ جدید، فقط بنویسش.`);
    }
    return;
  }
  const title = body.length > 60 ? body.slice(0, 60) + '…' : body;
  await db.createCommunityQuestion({ userId: user.id, authorName: user.name, title, body });
  await ctx.reply('سوالت توی پرسش‌وپاسخِ عمومی ثبت شد — کاربرانِ دیگه می‌تونن جوابش رو بدن.');
}

// طبقِ درخواستِ صریحِ کاربر («تا برای هر فرد اشتراک رایگان نشود») — دیگه فقط
// نمایشِ اطلاعات و لینکِ سایت نیست؛ دکمه‌ی خریدِ واقعی (Zarinpal، همون
// PaymentService ای که خودِ سایت استفاده می‌کنه) مستقیم از داخلِ ربات
async function handlePlanCommand(ctx, db, user) {
  const sub = await getActiveSubscription(db, user.id);
  const currentPlanKey = sub?.plan || 'free';
  const plans = await getConfiguredPlans(db);
  const currentPlan = plans[currentPlanKey];
  const lines = [`اشتراکِ فعلیِ تو: ${currentPlan.nameFa} (${currentPlan.dailyLimit} سوال در روز${currentPlan.pdfEnabled ? '، PDF' : ''})`];

  const buttons = [];
  for (const [key, plan] of Object.entries(plans)) {
    if (plan.price === 0 || key === currentPlanKey) continue; // پلنِ رایگان/فعلی دکمه‌ی خرید لازم نداره
    buttons.push([Markup.button.callback(`${plan.nameFa} — ${plan.price.toLocaleString('fa-IR')} تومان/ماه`, `buyplan:${key}`)]);
  }

  if (!buttons.length) {
    await ctx.reply(lines.join('\n'));
    return;
  }
  lines.push('', 'برایِ ارتقا، یکی از پلن‌ها رو انتخاب کن:');
  await ctx.reply(lines.join('\n'), Markup.inlineKeyboard(buttons));
}

// هندلرِ فشردنِ دکمه‌ی «خرید» — یک لینکِ واقعیِ پرداختِ زرین‌پال می‌سازه
// (دقیقاً همون مسیری که /api/payment/request روی وب استفاده می‌کنه)، نه
// فقط پیامِ راهنما. اگه merchant تنظیم نشده باشه (مثلِ محیطِ توسعه)،
// درخواست از سمتِ زرین‌پال رد می‌شه و خطایِ روشن نشون داده می‌شه
export async function handleBuyPlanAction(ctx, db, payment, user, planKey) {
  const plan = Object.hasOwn(PLANS, planKey) ? (await getConfiguredPlans(db))[planKey] : null;
  if (!plan || plan.price === 0) { await ctx.answerCbQuery('پلنِ نامعتبر').catch(() => {}); return; }
  await ctx.answerCbQuery().catch(() => {});
  if (!payment) {
    await ctx.reply('درگاهِ پرداخت روی این سرور فعال نیست.');
    return;
  }
  try {
    const result = await payment.requestPayment({ userId: user.id, plan: planKey, userEmail: user.email, userName: user.name });
    if (result?.ok && result.redirectUrl) {
      await ctx.reply(`برایِ تکمیلِ خریدِ «${plan.nameFa}»، این لینک رو باز کن:\n${result.redirectUrl}`);
      return;
    }
    throw new Error(result?.error || 'درگاه پرداخت درخواست را رد کرد');
  } catch (e) {
    // طبقِ درخواستِ صریحِ کاربر — تا زرین‌پال تنظیم بشه، مسیرِ واقعیِ شارژ یک
    // تیکتِ پشتیبانیِ خودکارِ به ادمینه، نه فقط یه پیامِ خطایِ بن‌بست
    console.warn('[BuyPlan] payment request failed, opening a manual-charge ticket instead:', e.message);
    try {
      await db.createSupportQuestion({
        userId: user.id, authorName: user.name,
        title: `درخواستِ شارژِ اشتراکِ ${plan.nameFa}`,
        body: `کاربر از طریقِ ربات درخواستِ خریدِ پلنِ «${plan.nameFa}» رو داد، ولی درگاهِ پرداختِ آنلاین فعلاً در دسترس نیست. لطفاً به‌صورتِ دستی فعالش کنید.`,
      });
      await ctx.reply(`درگاهِ پرداختِ آنلاین فعلاً در دسترس نیست — یک تیکتِ درخواستِ شارژِ «${plan.nameFa}» برایِ ادمین ثبت شد. به‌زودی بررسی می‌شه.`);
    } catch {
      await ctx.reply('متأسفانه شروعِ پرداخت ناموفق بود. کمی بعد دوباره امتحان کن یا از /support برایِ تماس با ادمین استفاده کن.');
    }
  }
}

// ── ابزارهایِ ادمین — طبقِ درخواستِ صریحِ کاربر (۲۰۲۶-۰۹-۰۴): «برای ادمین در
// ربات‌ها قسمتِ شارژِ حساب‌ها، لاگ‌ها، تیکت‌ها، پرسش‌پاسخ‌ها و تمامِ فعالیت‌ها
// قابلِ مشاهده باشد» — فقط برایِ user.isAdmin (که با ادمین‌هایِ ثبت‌شده در
// پنلِ ادمین یا حسابِ لینک‌شده تعیین می‌شه) فعال می‌شن
// طبقِ درخواستِ صریحِ کاربر (۲۰۲۶-۰۹-۰۴) — «پنلِ ادمین داخلِ ربات‌ها به‌صورتِ
// دکمه باشد»: داشبورد دیگه فقط متن نیست، دکمه‌هایِ inline داره؛ هر تیکت هم
// دکمه‌یِ «پاسخ»/«شارژ» جدایِ خودش رو داره — فقط متنِ خودِ پاسخ اجباراً تایپی
// می‌مونه (نمی‌شه یه پیامِ آزاد رو با دکمه فرستاد)
async function handleAdminDashboard(ctx, db) {
  const [{ total: openTickets }, { total: unansweredQna }] = await Promise.all([
    db.getAllSupportQuestions({ status: 'open', limit: 1 }),
    db.getCommunityQuestions({ status: 'open', limit: 1 }),
  ]);
  const kb = Markup.inlineKeyboard([
    [Markup.button.callback(`🎫 تیکت‌هایِ باز (${openTickets})`, 'admin:tickets')],
    [Markup.button.callback(`💬 پرسش‌وپاسخِ بی‌پاسخ (${unansweredQna})`, 'admin:qna')],
    [Markup.button.callback('📋 لاگ‌هایِ اخیر', 'admin:logs')],
  ]);
  await ctx.reply('👑 پنلِ ادمین:', kb);
}

async function handleAdminTicketsInline(ctx, db) {
  const { items } = await db.getAllSupportQuestions({ status: 'open', limit: 8 });
  if (!items.length) { await ctx.reply('تیکتِ بازی نیست. 🎉'); return; }
  for (const q of items) {
    const kb = Markup.inlineKeyboard([[
      Markup.button.callback('✉️ پاسخ', `admin:reply:${q.id}`),
      Markup.button.callback('💳 شارژ', `admin:charge:${q.id}`),
    ]]);
    await ctx.reply(`🎫 ${q.authorName}\n«${q.title}»\n${q.body.slice(0, 200)}`, kb);
  }
}

async function handleAdminReplyPrompt(ctx, db, userId, ticketId) {
  _setAwaiting(userId, 'admin_reply', { ticketId });
  await ctx.reply('✉️ پیامِ پاسخ رو بنویس (همین‌جا تایپ کن):');
}

export async function handleAdminReplyText(ctx, db, ticketId, message) {
  const ticket = await db.getSupportQuestion(ticketId);
  if (!ticket) { await ctx.reply('تیکت پیدا نشد (شاید حذف شده).'); return; }
  await db.createSupportMessage({ questionId: ticket.id, userId: ticket.userId, authorName: 'ادمین', isAdmin: true, body: message });
  await ctx.reply(`✅ پاسخ به تیکتِ «${ticket.title}» ثبت شد.`);
}

async function handleAdminChargeOptions(ctx, db, ticketId) {
  const kb = Markup.inlineKeyboard([
    [Markup.button.callback(`رایگان`, `admin:setplan:${ticketId}:free`)],
    [Markup.button.callback(`${PLANS.basic.nameFa} (${PLANS.basic.price.toLocaleString('fa-IR')}ت)`, `admin:setplan:${ticketId}:basic`)],
    [Markup.button.callback(`${PLANS.pro.nameFa} (${PLANS.pro.price.toLocaleString('fa-IR')}ت)`, `admin:setplan:${ticketId}:pro`)],
  ]);
  await ctx.reply('💳 کدوم پلن رو فعال کنم؟', kb);
}

async function handleAdminSetPlan(ctx, db, ticketId, plan) {
  const ticket = await db.getSupportQuestion(ticketId);
  if (!ticket) { await ctx.reply('تیکت پیدا نشد (شاید حذف شده).'); return; }
  await db.upsertSubscription({ userId: ticket.userId, plan });
  await db.createSupportMessage({ questionId: ticket.id, userId: ticket.userId, authorName: 'ادمین', isAdmin: true, body: `اشتراکِ شما به‌صورتِ دستی به پلنِ «${(PLANS[plan] || PLANS.free).nameFa}» فعال شد.` });
  await db.setSupportQuestionStatus(ticket.id, 'closed');
  await ctx.reply(`✅ اشتراکِ کاربرِ «${ticket.authorName}» به «${(PLANS[plan] || PLANS.free).nameFa}» تغییر کرد و تیکت بسته شد.`);
}

async function handleAdminQna(ctx, db) {
  const { items } = await db.getCommunityQuestions({ status: 'open', limit: 10 });
  if (!items.length) { await ctx.reply('پرسش‌وپاسخِ بی‌پاسخی نیست.'); return; }
  const list = items.map(q => `${q.authorName}: ${q.title}`).join('\n');
  await ctx.reply(`💬 پرسش‌وپاسخِ بی‌پاسخ:\n${list}`);
}

// هندلرِ مرکزیِ فشردنِ دکمه‌هایِ داخلِ پنلِ ادمین — bot.action(/^admin:/) این
// رو صدا می‌زنه؛ callback_data به‌صورتِ admin:action[:arg1[:arg2]]ه
export async function handleAdminCallback(ctx, db, user, data) {
  if (!user?.isAdmin) { await ctx.answerCbQuery('دسترسی نداری').catch(() => {}); return; }
  await ctx.answerCbQuery().catch(() => {});
  const [, action, arg1, arg2] = data.split(':');
  if (action === 'tickets') return handleAdminTicketsInline(ctx, db);
  if (action === 'qna') return handleAdminQna(ctx, db);
  if (action === 'logs') return handleAdminLogs(ctx, db);
  if (action === 'reply') return handleAdminReplyPrompt(ctx, db, user.id, arg1);
  if (action === 'charge') return handleAdminChargeOptions(ctx, db, arg1);
  if (action === 'setplan') return handleAdminSetPlan(ctx, db, arg1, arg2);
}

async function handleAdminLogs(ctx, db) {
  const logs = await db.getLogs(0, 10);
  if (!logs.length) { await ctx.reply('لاگی ثبت نشده.'); return; }
  const list = logs.map(l => `[${l.type}] ${l.message}`).join('\n');
  await ctx.reply(`📋 آخرین رویدادها:\n${list.slice(0, 3500)}`);
}

// دستورِ شناخته‌شده (چه اسلش‌کامند چه فشردنِ دکمه‌ی منو) رو اجرا می‌کنه،
// true برمی‌گردونه — ورودیِ ناشناخته رو دست‌نخورده می‌ذاره، false برمی‌گردونه.
// platform ('telegram'|'bale') فقط برایِ /login لازمه (شناسه‌ی عددی از
// ctx.from.id گرفته می‌شه، نه از user.id که یک UUIDِ داخلیِ دیتابیسه)
export async function dispatchBotCommand(ctx, db, user, text, platform) {
  const t = text.trim();
  if (user.isAdmin) {
    if (t === MENU_LABELS.admin || /^\/admin\b/i.test(t)) { await handleAdminDashboard(ctx, db); return true; }
    if (/^\/tickets\b/i.test(t)) { await handleAdminTicketsInline(ctx, db); return true; }
    if (/^\/qna\b/i.test(t)) { await handleAdminQna(ctx, db); return true; }
    if (/^\/logs\b/i.test(t)) { await handleAdminLogs(ctx, db); return true; }
  }
  if (t === MENU_LABELS.support || /^\/support\b/i.test(t)) {
    const body = t === MENU_LABELS.support ? '' : t.replace(/^\/support\s*/i, '').trim();
    await handleSupportCommand(ctx, db, user, body);
    return true;
  }
  if (t === MENU_LABELS.community || /^\/community\b/i.test(t)) {
    const body = t === MENU_LABELS.community ? '' : t.replace(/^\/community\s*/i, '').trim();
    await handleCommunityCommand(ctx, db, user, body);
    return true;
  }
  if (t === MENU_LABELS.plan || /^\/plan\b/i.test(t)) {
    await handlePlanCommand(ctx, db, user);
    return true;
  }
  if (t === MENU_LABELS.login || /^\/login\b/i.test(t)) {
    await handleLoginCommand(ctx, db, platform);
    return true;
  }
  return false;
}

export default { dispatchBotCommand, handleBuyPlanAction, handleAdminCallback, handleAdminReplyText, mainMenuKeyboard, isMenuButtonLabel, consumeAwaiting, applyOnboardingGate, BOT_COMMANDS_HELP, MENU_LABELS, progressStepText };
