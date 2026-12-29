// src/services/emailService.js — ارسالِ ایمیلِ کدِ تأیید (۲۰۲۶-۰۹-۰۵)
// از nodemailer + SMTPِ عمومی استفاده می‌کند (نه یک سرویسِ خاص) تا با هر
// ارائه‌دهنده‌ای کار کند — رایج‌ترینِ رایگان: Gmail + App Password
// (myaccount.google.com/apppasswords، نیازمندِ ۲FA فعال روی همون جیمیل).
//
// طبقِ الگویِ ثابتِ این پروژه برایِ سرویس‌هایِ اختیاری (Zarinpal placeholder،
// ارائه‌دهنده‌هایِ AIِ بدونِ کلید): اگر SMTP تنظیم نشده، fail-open — یعنی
// isConfigured() false برمی‌گرداند و caller (routes/auth.js) به‌جایِ گیرکردنِ
// کاربر پشتِ یک ایمیلی که هرگز نمی‌رسد، کاربر را مستقیم verified می‌سازد.
import { createRequire } from 'module';
const require = createRequire(import.meta.url);
const nodemailer = require('nodemailer');

let _transporter = null;
let _checked = false;

function isConfigured() {
  return !!(process.env.SMTP_HOST && process.env.SMTP_USER && process.env.SMTP_PASS);
}

function _getTransporter() {
  if (_transporter || _checked) return _transporter;
  _checked = true;
  if (!isConfigured()) return null;
  _transporter = nodemailer.createTransport({
    host: process.env.SMTP_HOST,
    port: Number(process.env.SMTP_PORT) || 587,
    secure: Number(process.env.SMTP_PORT) === 465,
    auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS },
  });
  return _transporter;
}

async function sendVerificationCode(toEmail, code) {
  const transporter = _getTransporter();
  if (!transporter) return { ok: false, disabled: true };
  try {
    await transporter.sendMail({
      from: process.env.SMTP_FROM || process.env.SMTP_USER,
      to: toEmail,
      subject: `کدِ تأییدِ ریاضی‌یار: ${code}`,
      text: `کدِ تأییدِ حسابِ شما در ریاضی‌یار: ${code}\n\nاین کد تا ۱۰ دقیقه معتبر است. اگر این درخواست از طرفِ شما نبوده، این پیام را نادیده بگیرید.`,
      html: `<div dir="rtl" style="font-family:Tahoma,Arial,sans-serif;font-size:15px;line-height:1.8">
        <p>کدِ تأییدِ حسابِ شما در <b>ریاضی‌یار</b>:</p>
        <p style="font-size:28px;font-weight:bold;letter-spacing:4px;color:#1a5c3a">${code}</p>
        <p style="color:#6b7280;font-size:13px">این کد تا ۱۰ دقیقه معتبر است. اگر این درخواست از طرفِ شما نبوده، این پیام را نادیده بگیرید.</p>
      </div>`,
    });
    return { ok: true };
  } catch (e) {
    console.warn('[EmailService] sendVerificationCode failed:', e.message?.substring(0, 150));
    return { ok: false, error: e.message };
  }
}

export default { isConfigured, sendVerificationCode };
export { isConfigured, sendVerificationCode };
