// src/services/liveTraffic.js
// ════════════════════════════════════════════════════════════════
// سیگنال درون‌پردازه‌ای ساده: تعداد درخواست‌های واقعیِ کاربر که همین الان
// در حال استفاده از AI هستند. جاب‌های پس‌زمینه (مثلاً سشن خودآموزی روزانه
// در teacherService.js) که از همان کلید/ریت‌لیمیت Mistral استفاده می‌کنند،
// این را چک می‌کنند تا بین موضوعات مکث کنند و جلوی رقابت با کاربر واقعی
// را بگیرند — کشف‌شده در تست زنده: یک سوال ساده وقتی هم‌زمان با سشن
// خودآموزی فرستاده شد، به‌خاطر «Rate limit exceeded» مکرر بیش از ۱۰ دقیقه
// طول کشید و در فرانت timeout خورد.
let active = 0;

export function markSolveStart() { active++; }
export function markSolveEnd() { active = Math.max(0, active - 1); }
export function hasLiveTraffic() { return active > 0; }
