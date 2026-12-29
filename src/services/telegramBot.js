// src/services/telegramBot.js
// ════════════════════════════════════════════════════════════════
// رباتِ تلگرام — دسترسیِ مستقیم به همون موتورِ حلِ فعلی از طریقِ تلگرام،
// بدونِ نیاز به وب‌اپ. متن یا عکسِ سوال می‌گیرد، به solver.solve() /
// solver.ai.ocrImage() (دقیقاً همون پایپ‌لاینِ /api/solve و /api/ocr) می‌سپارد،
// و جوابِ نهایی را به‌صورتِ فایلِ PDF واقعی (همون pdfBuffer ای که solve() با
// requestPdf:true تولید می‌کند — طبقِ درخواستِ صریحِ کاربر، نه دیگر عکس) برمی‌گرداند.
//
// هر کاربرِ تلگرام یک اکانتِ سبکِ خودکارساخته در جدولِ users دارد (چون
// queries.userId کلیدِ خارجیِ واقعی به users(id) است — نمی‌شود شناسه‌ی
// تلگرام را مستقیم به‌عنوانِ userId پاس داد) تا هم ریت‌لیمیتِ جداگانه داشته
// باشد هم در پنلِ ادمین قابل‌مشاهده بماند.
// ════════════════════════════════════════════════════════════════
import { Telegraf } from 'telegraf';
import { HttpsProxyAgent } from 'https-proxy-agent';
import https from 'https';
import { validateImageDataUri } from './imageValidation.js';
import { dispatchBotCommand, handleBuyPlanAction, handleAdminCallback, handleAdminReplyText, mainMenuKeyboard, isMenuButtonLabel, consumeAwaiting, applyOnboardingGate, BOT_COMMANDS_HELP, progressStepText } from './botCommands.js';

// دانلودِ فایلِ عکس از api.telegram.org — پیدا شد ۲۰۲۶-۰۹-۰۴ در تستِ زنده: این
// دانلود مستقیم fetch() ساده بود، بدونِ پراکسی، پس رویِ همون شبکه‌ی مسدودی که
// خودِ Telegraf (با agent پراکسی) دورش می‌زند دوباره گیر می‌کرد («fetch failed»)
// — fetch بومی از http.Agent پشتیبانی نمی‌کند، پس با پراکسی از https.request
// کلاسیک استفاده می‌کنیم (همون الگویِ admin.js/test-telegram-bot)
function downloadFile(url, agent) {
  if (!agent) {
    return fetch(url).then(async (resp) => {
      if (!resp.ok) throw new Error(`دانلود شکست خورد (${resp.status})`);
      return Buffer.from(await resp.arrayBuffer());
    });
  }
  return new Promise((resolve, reject) => {
    https.get(url, { agent }, (res) => {
      if (res.statusCode < 200 || res.statusCode >= 300) {
        reject(new Error(`دانلود شکست خورد (${res.statusCode})`));
        res.resume();
        return;
      }
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve(Buffer.concat(chunks)));
      res.on('error', reject);
    }).on('error', reject);
  });
}

// آپلودِ دستیِ multipart برایِ sendDocument — پیدا شد ۲۰۲۶-۰۹-۰۴ در تستِ زنده:
// ctx.replyWithDocument (که تلگرافِ خودش داخلی با node-fetch صدا می‌زند)
// بدنه‌ی درخواست را به‌صورتِ استریم/بدونِ Content-Length ثابت می‌فرستد — این
// از پشتِ همین پراکسیِ خاص با «socket hang up» شکست می‌خورد (خطایِ واقعیِ
// دیده‌شده: request to .../sendDocument failed, reason: socket hang up) —
// همون کلاسِ مشکلی که قبلاً برایِ دانلودِ عکس هم دیدیم. راه‌حل: دقیقاً همون
// الگویِ downloadFile — بدنه‌ی multipart را خودمان با Content-Length ثابت
// (نه استریم) می‌سازیم و با https.request خام از همون HttpsProxyAgent رد
// می‌کنیم — این الگو قبلاً برایِ دانلود از پشتِ همین پراکسی ثابت شد قابل‌اعتماده
function buildMultipartBody(fields, boundary) {
  const parts = [];
  for (const [name, value] of Object.entries(fields)) {
    if (value && typeof value === 'object' && Buffer.isBuffer(value.buffer)) {
      parts.push(Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="${name}"; filename="${value.filename}"\r\nContent-Type: application/octet-stream\r\n\r\n`
      ));
      parts.push(value.buffer);
      parts.push(Buffer.from('\r\n'));
    } else {
      parts.push(Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`
      ));
    }
  }
  parts.push(Buffer.from(`--${boundary}--\r\n`));
  return Buffer.concat(parts);
}

function sendDocumentViaProxy({ token, chatId, buffer, filename, agent }) {
  const boundary = '----MathSolverBoundary' + Math.random().toString(16).slice(2);
  const body = buildMultipartBody({ chat_id: String(chatId), document: { buffer, filename } }, boundary);
  return new Promise((resolve, reject) => {
    const req = https.request({
      hostname: 'api.telegram.org',
      path: `/bot${token}/sendDocument`,
      method: 'POST',
      agent,
      headers: {
        'Content-Type': `multipart/form-data; boundary=${boundary}`,
        'Content-Length': body.length,
      },
    }, (res) => {
      let data = '';
      res.on('data', (c) => { data += c; });
      res.on('end', () => {
        if (res.statusCode >= 200 && res.statusCode < 300) resolve(JSON.parse(data));
        else reject(new Error(`sendDocument ${res.statusCode}: ${data.slice(0, 200)}`));
      });
    });
    req.on('error', reject);
    req.write(body);
    req.end();
  });
}

async function getOrCreateTelegramUser(db, from) {
  // اگر این شناسه‌ی تلگرام قبلاً با /login به یک حسابِ واقعیِ سایت لینک شده،
  // همون حساب برگردونده می‌شه (نه حسابِ synthetic زیر) — این دقیقاً همون
  // چیزیه که شارژِ اشتراک از ربات/سایت رو یکی می‌کنه
  const linked = await db.getUserByTelegramId?.(String(from.id));
  if (linked) return linked;

  const email = `telegram_${from.id}@telegram.local`;
  let user = await db.getUserByEmail(email);
  if (!user) {
    // botProfileComplete:false — طبقِ درخواستِ صریحِ کاربر (۲۰۲۶-۰۹-۰۷)، از این
    // پس هر کاربرِ جدیدِ ربات قبل از استفاده باید نام+ایمیلِ واقعی بدهد
    // (applyOnboardingGate در botCommands.js) — نه دیگر یک حسابِ synthetic
    // بی‌صدا و همیشه‌مجاز
    user = await db.createUser({
      email,
      passwordHash: null,
      name: from.username ? `@${from.username}` : (from.first_name || `کاربرِ تلگرام ${from.id}`),
      phone: null,
      botProfileComplete: false,
    });
    await db.upsertSubscription({ userId: user.id, plan: 'free' }).catch(() => {});
  }
  // طبقِ درخواستِ صریحِ کاربر (۲۰۲۶-۰۹-۰۴: «فعلاً از طریقِ ایدی‌م») — شناسه‌هایِ
  // عددیِ تلگرامی که در پنلِ ادمین («ادمین‌هایِ ربات») ثبت شدن، همیشه isAdmin
  // می‌شن — حتی اگه قبل از ثبت‌شدن در اون لیست پیام داده باشن
  try {
    const settings = await db.getSettings();
    const adminIds = settings.botAdminIds?.telegram || [];
    if (adminIds.includes(String(from.id)) && !user.isAdmin) {
      await db.updateUser(user.id, { isAdmin: true });
      user.isAdmin = true;
    }
  } catch {}
  return user;
}

// طبقِ درخواستِ صریحِ کاربر (۲۰۲۶-۰۹-۰۴) — خروجی فقط و همیشه PDF واقعی است
// (همون pdfBuffer ای که خودِ solve() با requestPdf:true تولید می‌کند)، هیچ‌وقت
// متنِ راه‌حل به‌عنوانِ fallback ارسال نمی‌شود — اگر PDF تولید/ارسال نشد، فقط
// پیامِ خطا می‌رود، نه خودِ حل به‌صورتِ متن
async function replyWithSolution(ctx, solver, { userId, query, isAdmin, proxyAgent, db }) {
  await ctx.sendChatAction('typing').catch(() => {});
  // پیدا شد ۲۰۲۶-۰۹-۰۵ (الهام از الگویِ streaming ربات‌هایِ AI دیگر — کاربر
  // چند نمونه از گیت‌هاب معرفی کرد): پایپ‌لاینِ ما می‌تواند چند دقیقه طول
  // بکشد (وب‌سرچ+تول‌کال+چندباره تأییدِ AI)؛ قبلاً کاربر در این مدت فقط
  // «در حال تایپ...» می‌دید و حسِ گیرکردن/خرابیِ ربات می‌گرفت. حالا یک پیامِ
  // وضعیت می‌فرستیم و با پیشرفتِ واقعیِ decisionTrace ادیتش می‌کنیم — نه یک
  // انیمیشنِ ساختگی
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
  try {
    if (proxyAgent) {
      await sendDocumentViaProxy({ token: ctx.telegram.token, chatId: ctx.chat.id, buffer: result.pdfBuffer, filename: 'solution.pdf', agent: proxyAgent });
    } else {
      await ctx.replyWithDocument({ source: result.pdfBuffer, filename: 'solution.pdf' });
    }
  } catch (pdfErr) {
    console.warn('[TelegramBot] sendDocument failed:', pdfErr.message);
    db?.saveLog?.({ type: 'pdf_error', message: `❌ ارسالِ PDF در تلگرام ناموفق: ${pdfErr.message}`, queryPreview: String(query).slice(0, 150) }).catch(() => {});
    await ctx.reply('ارسالِ فایلِ PDF ناموفق بود. دوباره امتحان کن.').catch(() => {});
  }
}

export function createTelegramBot({ token, db, solver, payment = null, proxyUrl, logger = console }) {
  // پیدا شد ۲۰۲۶-۰۹-۰۴ در تستِ زنده: تلگرافِ پیش‌فرض روی هر آپدیتی که بیش از
  // handlerTimeout طول بکشد خطا را دوباره throw می‌کند (bot.handleError پیش‌فرض)
  // و این throw از میانِ Promise.all(...) داخلِ حلقه‌ی polling عبور می‌کند و کلِ
  // ربات را برایِ همیشه متوقف می‌کند — یک آپدیتِ کندِ عکس (OCR + AI + پراکسی +
  // PDF) دقیقاً همین بلا را سرِ ربات آورد. راه‌حل: هندلرِ خطایِ خودمان که throw
  // نمی‌کند (فقط لاگ می‌کند)، به‌علاوه‌یِ سقفِ زمانیِ بالاتر برایِ پایپ‌لاینِ سنگین
  // پیدا شد ۲۰۲۶-۰۹-۰۵ در تستِ زنده: سوالاتی که وب‌سرچ+تول‌کال+چندباره تأییدِ
  // AI را با هم لازم دارند تا ~۵ دقیقه طول می‌کشند — ۱۸۰۰۰۰ کافی نبود
  const options = { handlerTimeout: 300000 };
  let proxyAgent = null;
  if (proxyUrl) {
    proxyAgent = new HttpsProxyAgent(proxyUrl);
    options.telegram = { agent: proxyAgent };
  }
  const bot = new Telegraf(token, options);
  bot.catch((err, ctx) => {
    logger.error?.('[TelegramBot] unhandled error (polling kept alive):', err?.message);
    ctx?.reply?.('خطایی پیش اومد یا پردازش زیادی طول کشید. دوباره امتحان کن.').catch(() => {});
  });

  bot.start(async ctx => {
    if (!ctx.from) return;
    const user = await getOrCreateTelegramUser(db, ctx.from).catch(() => null);
    if (user && !user.botProfileComplete) {
      await applyOnboardingGate(ctx, db, user, '/start', 'telegram');
      return;
    }
    await ctx.reply(
      'سلام! 👋 سوالِ ریاضی‌ات رو بنویس یا عکسش رو بفرست تا به‌صورتِ PDF گام‌به‌گام حلش کنم.',
      mainMenuKeyboard(!!user?.isAdmin)
    );
  });

  bot.help(async ctx => {
    if (!ctx.from) return;
    const user = await getOrCreateTelegramUser(db, ctx.from).catch(() => null);
    await ctx.reply(
      `کافیه سوالِ ریاضیِ خودت رو تایپ کنی یا عکسِ سوال رو بفرستی — یه فایلِ PDF با حلِ گام‌به‌گام برات می‌فرستم.\n\n${BOT_COMMANDS_HELP}`,
      mainMenuKeyboard(!!user?.isAdmin)
    );
  });

  // دکمه‌ی خریدِ پلن (اشتراکِ من → یکی از پلن‌ها) — درخواستِ واقعیِ پرداختِ
  // زرین‌پال را می‌سازد، دقیقاً همون PaymentService ای که وب‌سایت استفاده می‌کند
  bot.action(/^buyplan:(.+)$/, async (ctx) => {
    if (!ctx.from) return;
    try {
      const user = await getOrCreateTelegramUser(db, ctx.from);
      await handleBuyPlanAction(ctx, db, payment, user, ctx.match[1]);
    } catch (e) {
      logger.error?.('[TelegramBot] buyplan action error:', e.message);
      await ctx.reply('خطایی پیش اومد. دوباره امتحان کن.').catch(() => {});
    }
  });

  // طبقِ درخواستِ صریحِ کاربر (۲۰۲۶-۰۹-۰۴) — «پنلِ ادمین داخلِ ربات‌ها به‌صورتِ
  // دکمه» — همه‌یِ دکمه‌هایِ داخلِ پنلِ ادمین با پیشوندِ admin: میان
  bot.action(/^admin:/, async (ctx) => {
    if (!ctx.from) return;
    try {
      const user = await getOrCreateTelegramUser(db, ctx.from);
      await handleAdminCallback(ctx, db, user, ctx.callbackQuery.data);
    } catch (e) {
      logger.error?.('[TelegramBot] admin action error:', e.message);
      await ctx.reply('خطایی پیش اومد. دوباره امتحان کن.').catch(() => {});
    }
  });

  // طبقِ درخواستِ صریحِ کاربر (۲۰۲۶-۰۹-۰۴) — ربات به پرسش‌وپاسخِ عمومی،
  // پشتیبانیِ ریاضی‌یار، و خریدِ اشتراک هم وصل شد، با دکمه (نه فقط اسلش‌کامندِ
  // تایپی) — botCommands.js، دقیقاً همون جداول/متدهایی که خودِ وب‌سایت دارد
  bot.on('text', async (ctx) => {
    if (!ctx.from) return;
    const text = ctx.message.text;
    if (text.startsWith('/')) {
      if (/^\/(start|help)\b/i.test(text)) return; // این دو را خودِ Telegraf قبل از این هندلر گرفته
      try {
        const user = await getOrCreateTelegramUser(db, ctx.from);
        if (await applyOnboardingGate(ctx, db, user, text, 'telegram')) return;
        const handled = await dispatchBotCommand(ctx, db, user, text, 'telegram');
        if (!handled) await ctx.reply('دستورِ ناشناخته. برایِ دیدنِ دستورهایِ موجود: /help');
      } catch (e) {
        logger.error?.('[TelegramBot] command handler error:', e.message);
        await ctx.reply('خطایی پیش اومد. دوباره امتحان کن.').catch(() => {});
      }
      return;
    }
    if (isMenuButtonLabel(text)) {
      try {
        const user = await getOrCreateTelegramUser(db, ctx.from);
        if (await applyOnboardingGate(ctx, db, user, text, 'telegram')) return;
        await dispatchBotCommand(ctx, db, user, text, 'telegram');
      } catch (e) {
        logger.error?.('[TelegramBot] menu button error:', e.message);
        await ctx.reply('خطایی پیش اومد. دوباره امتحان کن.').catch(() => {});
      }
      return;
    }
    try {
      const user = await getOrCreateTelegramUser(db, ctx.from);
      if (await applyOnboardingGate(ctx, db, user, text, 'telegram')) return;
      // پیدا شد ۲۰۲۶-۰۹-۰۴ در تستِ زنده — باگِ واقعی: بعدِ زدنِ دکمه‌ی
      // پشتیبانی/پرسش‌وپاسخِ بدونِ پیام، پیامِ بعدی باید همون‌جا ثبت بشه، نه
      // اینکه مثلِ یه سوالِ ریاضیِ عادی حل بشه
      const awaiting = consumeAwaiting(user.id);
      if (awaiting?.type === 'support') { await dispatchBotCommand(ctx, db, user, '/support ' + text, 'telegram'); return; }
      if (awaiting?.type === 'community') { await dispatchBotCommand(ctx, db, user, '/community ' + text, 'telegram'); return; }
      if (awaiting?.type === 'admin_reply' && user.isAdmin) {
        await handleAdminReplyText(ctx, db, awaiting.payload.ticketId, text);
        return;
      }
      await replyWithSolution(ctx, solver, { userId: user.id, query: text, isAdmin: !!user.isAdmin, proxyAgent, db });
    } catch (e) {
      logger.error?.('[TelegramBot] text handler error:', e.message);
      await ctx.reply('خطایی پیش اومد. دوباره امتحان کن.').catch(() => {});
    }
  });

  bot.on('photo', async (ctx) => {
    if (!ctx.from) return;
    try {
      const user = await getOrCreateTelegramUser(db, ctx.from);
      if (await applyOnboardingGate(ctx, db, user, '', 'telegram')) return;
      await ctx.sendChatAction('typing').catch(() => {});

      const photos = ctx.message.photo;
      const largest = photos[photos.length - 1];
      const fileLink = await ctx.telegram.getFileLink(largest.file_id);
      const buf = await downloadFile(fileLink.href, proxyAgent);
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

      await replyWithSolution(ctx, solver, { userId: user.id, query: extractedText, isAdmin: !!user.isAdmin, proxyAgent, db });
    } catch (e) {
      logger.error?.('[TelegramBot] photo handler error:', e.message);
      await ctx.reply('خطا در پردازشِ عکس: ' + e.message).catch(() => {});
    }
  });

  return bot;
}

export default { createTelegramBot };
