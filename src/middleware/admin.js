// src/middleware/admin.js — Admin-only access middleware
// اجرا پس از authenticate — req.user از JWT decode شده

export const isAdmin = (req, res, next) => {
  try {
    if (!req.user) {
      return res.status(401).json({ ok: false, error: 'احراز هویت نشده.' });
    }
    // JWT payload شامل isAdmin است (در generateToken ست می‌شود)
    if (!req.user.isAdmin) {
      return res.status(403).json({ ok: false, error: 'دسترسی غیرمجاز. فقط ادمین‌ها مجاز هستند.' });
    }
    next();
  } catch (err) {
    return res.status(500).json({ ok: false, error: err.message });
  }
};
