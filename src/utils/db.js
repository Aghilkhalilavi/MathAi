// src/utils/db.js — re-exports DatabaseManager from src/database.js
// این فایل برای سازگاری با کدهای قدیمی (routes/admin.js و routes/solve.js قدیمی)
// که از '../services/database.js' یا '../utils/db.js' import می‌کردند نگه داشته شده.
// پایگاه داده اصلی: src/database.js (SQLite با better-sqlite3)
export { DatabaseManager as Database, DatabaseManager } from '../database.js';
