// src/services/baleBot.js
// ════════════════════════════════════════════════════════════════
// رباتِ بله — دقیقاً همون الگویِ telegramBot.js (بله عمداً APIای سازگار با
// APIِ بات‌هایِ تلگرام دارد — تأیید شد: همون Telegraf با apiRoot:
// 'https://tapi.bale.ai' مستقیم روی getMe/getUpdates/sendDocument کار می‌کند،
// بدونِ نیاز به کتابخانه‌ی جدا). تفاوتِ اصلی با نسخه‌ی تلگرام: طبقِ درخواستِ
// صریحِ کاربر، پاسخ به‌صورتِ PDF واقعی ارسال می‌شود (نه عکس) — چون این همون
// pdfBuffer ایست که خودِ solve() با requestPdf:true از قبل تولید می‌کند،
// نیازی به مسیرِ جداگانه (مثلِ generateImageFromSolution برایِ تلگرام) نیست.
// بله برخلافِ تلگرام از این شبکه مستقیم در دسترس است — نیازی به پراکسی نیست.
// ════════════════════════════════════════════════════════════════
import { Telegraf } from 'telegraf';
import { validateImageDataUri } from './imageValidation.js';
import { dispatchBotCommand, handleBuyPlanAction, handleAdminCallback, handleAdminReplyText, mainMenuKeyboard, isMenuButtonLabel, consumeAwaiting, applyOnboardingGate, BOT_COMMANDS_HELP, progressStepText } from './botCommands.js';

async function getOrCreateBaleUser(db, from) {
  const linked = await db.getUserByBaleId?.(String(from.id));
  if (linked) return linked;

  const email = `bale_${from.id}@bale.local`;
  let user = await db.getUserByEmail(email);
  if (!user) {
    // botProfileComplete:false — طبقِ درخواستِ صریحِ کاربر (۲۰۲۶-۰۹-۰۷)، از این
    // پس هر کاربرِ جدیدِ ربات قبل از استفاده باید نام+ایمیلِ واقعی بدهد
    // (applyOnboardingGate در botCommands.js) — نه دیگر یک حسابِ synthetic
    // بی‌صدا و همیشه‌مجاز
    user = await db.createUser({
      email,
      passwordHash: null,
      name: from.username ? `@${from.username}` : (from.first_name || `کاربرِ بله ${from.id}`),
      phone: null,
      botProfileComplete: false,
    });
    await db.upsertSubscription({ userId: user.id, plan: 'free' }).catch(() => {});
  }
  // طبقِ درخواستِ صریحِ کاربر (۲۰۲۶-۰۹-۰۴) — شناسه‌هایِ عددیِ بله‌ای که در
  // پنلِ ادمین ثبت شدن، همیشه isAdmin می‌شن
  try {
    const settings = await db.getSettings();
    const adminIds = settings.botAdminIds?.bale || [];
    if (adminIds.includes(String(from.id)) && !user.isAdmin) {
      await db.updateUser(user.id, { isAdmin: true });
      user.isAdmin = true;
    }
  } catch {}
  return user;
}

// طبقِ درخواستِ صریحِ کاربر (۲۰۲۶-۰۹-۰۴) — خروجی فقط و همیشه PDF واقعی است،
// هیچ‌وقت متنِ راه‌حل به‌عنوانِ fallback ارسال نمی‌شود
async function replyWithSolution(ctx, solver, { userId, query, isAdmin, db }) {
  await ctx.sendChatAction('typing').catch(() => {});
  // پیدا شد ۲۰۲۶-۰۹-۰۵ (الهام از الگویِ streaming ربات‌هایِ AI دیگر) —
  // همون منطقِ telegramBot.js: پیامِ وضعیت با پیشرفتِ واقعیِ decisionTrace
  // ادیت می‌شود تا چند دقیقه‌یِ سکوت به گیرکردنِ ربات تعبیر نشود
  let progressMsg = null;
  try { progressMsg = await ctx.reply('⏳ در حالِ حلِ سوال...'); } catch {}
  let lastProgressText = null;
  const onProgress = ({ step }) => {
    if (!progressMsg) return;
    const text = progressStepText(step);
    if (!text || text === lastProgressText) return;
    lastProgressText = text;
    ctx.telegram.editMessageText(ctx.chat.id, progressMsg.message_id, undefined, text).catch(() => {});
  };
  const result = await solver.solve({ userId, query, requestPdf: true, isAdmin, onProgress });
  if (progressMsg) {
    ctx.telegram.editMessageText(ctx.chat.id, progressMsg.message_id, undefined,
      result?.ok ? '✅ حل شد — در حالِ ارسالِ PDF...' : '❌ متأسفانه حل نشد.').catch(() => {});
  }
  if (!result?.ok) {
    await ctx.reply(result?.error || 'متأسفانه نتونستم این سوال رو حل کنم.');
    return;
  }
  if (!result.pdfBuffer) {
    await ctx.reply('متأسفانه تولیدِ فایلِ PDF این‌بار ناموفق بود. دوباره امتحان کن.');
    return;
  }
  // پیدا شد ۲۰۲۶-۰۹-۰۴ در لاگِ زنده — یک بار ارسالِ PDF در بله با
  // ECONNRESET (نه خطایِ کد، یه قطعیِ گذرایِ شبکه/TLS) شکست خورد. یک تلاشِ
  // دومِ سریع قبل از تسلیم‌شدن، دقیقاً همین‌جور نوسان‌هایِ گذرا رو جذب می‌کنه
  try {
    try {
      await ctx.replyWithDocument({ source: result.pdfBuffer, filename: 'solution.pdf' });
    } catch (firstErr) {
      console.warn('[BaleBot] sendDocument failed once, retrying:', firstErr.message);
      await new Promise(r => setTimeout(r, 1000));
      await ctx.replyWithDocument({ source: result.pdfBuffer, filename: 'solution.pdf' });
    }
  } catch (pdfErr) {
    console.warn('[BaleBot] sendDocument failed twice:', pdfErr.message);
    db?.saveLog?.({ type: 'pdf_error', message: `❌ ارسالِ PDF در بله ناموفق (بعدِ ۲ تلاش): ${pdfErr.message}`, queryPreview: String(query).slice(0, 150) }).catch(() => {});
    await ctx.reply('ارسالِ فایلِ PDF ناموفق بود. دوباره امتحان کن.').catch(() => {});
  }
}

export function createBaleBot({ token, db, solver, payment = null, logger = console }) {
  // همون فیکسِ telegramBot.js (۲۰۲۶-۰۹-۰۴): بدونِ این، یک آپدیتِ کند (عکس/OCR)
  // بیش از handlerTimeout طول می‌کشد، تلگرافِ پیش‌فرض throw می‌کند و کلِ ربات
  // برایِ همیشه از پولینگ می‌افتد — هندلرِ خطایِ خودمان throw نمی‌کند
  const bot = new Telegraf(token, {
    telegram: { apiRoot: 'https://tapi.bale.ai' },
    // پیدا شد ۲۰۲۶-۰۹-۰۵: سوالاتی با وب‌سرچ+تول‌کال+چندباره تأییدِ AI تا ~۵
    // دقیقه طول می‌کشند — ۱۸۰۰۰۰ کافی نبود
    handlerTimeout: 300000,
  });
  bot.catch((err, ctx) => {
    logger.error?.('[BaleBot] unhandled error (polling kept alive):', err?.message);
    ctx?.reply?.('خطایی پیش اومد یا پردازش زیادی طول کشید. دوباره امتحان کن.').catch(() => {});
  });

  bot.start(async ctx => {
    if (!ctx.from) return;
    const user = await getOrCreateBaleUser(db, ctx.from).catch(() => null);
    if (user && !user.botProfileComplete) {
      await applyOnboardingGate(ctx, db, user, '/start', 'bale');
      return;
    }
    await ctx.reply(
      'سلام! 👋 سوالِ ریاضی‌ات رو بنویس یا عکسش رو بفرست تا به‌صورتِ PDF گام‌به‌گام حلش کنم.',
      mainMenuKeyboard(!!user?.isAdmin)
    );
  });

  bot.help(async ctx => {
    if (!ctx.from) return;
    const user = await getOrCreateBaleUser(db, ctx.from).catch(() => null);
    await ctx.reply(
      `کافیه سوالِ ریاضیِ خودت رو تایپ کنی یا عکسِ سوال رو بفرستی — یه فایلِ PDF با حلِ گام‌به‌گام برات می‌فرستم.\n\n${BOT_COMMANDS_HELP}`,
      mainMenuKeyboard(!!user?.isAdmin)
    );
  });

  bot.action(/^buyplan:(.+)$/, async (ctx) => {
    if (!ctx.from) return;
    try {
      const user = await getOrCreateBaleUser(db, ctx.from);
      await handleBuyPlanAction(ctx, db, payment, user, ctx.match[1]);
    } catch (e) {
      logger.error?.('[BaleBot] buyplan action error:', e.message);
      await ctx.reply('خطایی پیش اومد. دوباره امتحان کن.').catch(() => {});
    }
  });

  bot.action(/^admin:/, async (ctx) => {
    if (!ctx.from) return;
    try {
      const user = await getOrCreateBaleUser(db, ctx.from);
      await handleAdminCallback(ctx, db, user, ctx.callbackQuery.data);
    } catch (e) {
      logger.error?.('[BaleBot] admin action error:', e.message);
      await ctx.reply('خطایی پیش اومد. دوباره امتحان کن.').catch(() => {});
    }
  });

  // طبقِ درخواستِ صریحِ کاربر (۲۰۲۶-۰۹-۰۴) — ربات به پرسش‌وپاسخِ عمومی،
  // پشتیبانیِ ریاضی‌یار، و خریدِ اشتراک هم وصل شد، با دکمه (botCommands.js)
  bot.on('text', async (ctx) => {
    // بله برخلافِ تلگرام بعضی به‌روزرسانی‌ها را بدونِ فیلدِ from می‌فرستد
    // (مثلاً پیام‌هایِ کانال/سیستمی) — پیدا شد ۲۰۲۶-۰۹-۰۴ در تستِ زنده
    if (!ctx.from) return;
    const text = ctx.message.text;
    if (text.startsWith('/')) {
      if (/^\/(start|help)\b/i.test(text)) return;
      try {
        const user = await getOrCreateBaleUser(db, ctx.from);
        if (await applyOnboardingGate(ctx, db, user, text, 'bale')) return;
        const handled = await dispatchBotCommand(ctx, db, user, text, 'bale');
        if (!handled) await ctx.reply('دستورِ ناشناخته. برایِ دیدنِ دستورهایِ موجود: /help');
      } catch (e) {
        logger.error?.('[BaleBot] command handler error:', e.message);
        await ctx.reply('خطایی پیش اومد. دوباره امتحان کن.').catch(() => {});
      }
      return;
    }
    if (isMenuButtonLabel(text)) {
      try {
        const user = await getOrCreateBaleUser(db, ctx.from);
        if (await applyOnboardingGate(ctx, db, user, text, 'bale')) return;
        await dispatchBotCommand(ctx, db, user, text, 'bale');
      } catch (e) {
        logger.error?.('[BaleBot] menu button error:', e.message);
        await ctx.reply('خطایی پیش اومد. دوباره امتحان کن.').catch(() => {});
      }
      return;
    }
    try {
      const user = await getOrCreateBaleUser(db, ctx.from);
      if (await applyOnboardingGate(ctx, db, user, text, 'bale')) return;
      const awaiting = consumeAwaiting(user.id);
      if (awaiting?.type === 'support') { await dispatchBotCommand(ctx, db, user, '/support ' + text, 'bale'); return; }
      if (awaiting?.type === 'community') { await dispatchBotCommand(ctx, db, user, '/community ' + text, 'bale'); return; }
      if (awaiting?.type === 'admin_reply' && user.isAdmin) {
        await handleAdminReplyText(ctx, db, awaiting.payload.ticketId, text);
        return;
      }
      await replyWithSolution(ctx, solver, { userId: user.id, query: text, isAdmin: !!user.isAdmin, db });
    } catch (e) {
      logger.error?.('[BaleBot] text handler error:', e.message);
      await ctx.reply('خطایی پیش اومد. دوباره امتحان کن.').catch(() => {});
    }
  });

  bot.on('photo', async (ctx) => {
    if (!ctx.from) return;
    try {
      const user = await getOrCreateBaleUser(db, ctx.from);
      if (await applyOnboardingGate(ctx, db, user, '', 'bale')) return;
      await ctx.sendChatAction('typing').catch(() => {});

      const photos = ctx.message.photo;
      const largest = photos[photos.length - 1];
      const fileLink = await ctx.telegram.getFileLink(largest.file_id);
      const resp = await fetch(fileLink.href);
      if (!resp.ok) throw new Error(`دانلودِ عکس شکست خورد (${resp.status})`);
      const buf = Buffer.from(await resp.arrayBuffer());
      const mime = /\.png(\?|$)/i.test(fileLink.href) ? 'image/png' : 'image/jpeg';
      const dataUri = `data:${mime};base64,${buf.toString('base64')}`;

      const validation = validateImageDataUri(dataUri, { maxBytes: 6 * 1024 * 1024 });
      if (!validation.ok) {
        await ctx.reply('عکسِ نامعتبر: ' + validation.error);
        return;
      }

      if (typeof solver.ai?.ocrImage !== 'function') {
        await ctx.reply('پردازشِ عکس فعلاً در دسترس نیست.');
        return;
      }
      const ocrResult = await solver.ai.ocrImage(dataUri);
      const extractedText = (ocrResult?.text || '').trim();
      if (!extractedText) {
        await ctx.reply('متنی از عکس استخراج نشد. یه عکسِ واضح‌تر بفرست.');
        return;
      }

      await replyWithSolution(ctx, solver, { userId: user.id, query: extractedText, isAdmin: !!user.isAdmin, db });
    } catch (e) {
      logger.error?.('[BaleBot] photo handler error:', e.message);
      await ctx.reply('خطا در پردازشِ عکس: ' + e.message).catch(() => {});
    }
  });

  return bot;
}

export default { createBaleBot };
