// src/database.js
// DatabaseManager — SQLite (better-sqlite3)
// این فایل جایگزین MongoDB شده و با همه سرویس‌ها (auth, payment, mathSolver, routes/api) سازگار است.

let Database3;
try {
  const mod = await import('better-sqlite3');
  Database3 = mod.default;
} catch(e) {
  // Sandbox/CI: better-sqlite3 native build not available
  // Use a minimal in-memory mock for testing non-DB functionality
  Database3 = null;
}
import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';
import { v4 as uuidv4 } from 'uuid';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_DB_PATH = path.join(__dirname, '../data/math-solver.db');
const DB_PATH = process.env.SQLITE_DB_PATH || DEFAULT_DB_PATH;

// نرمال‌سازی متن سوال برای ساخت یک کلید یکتا
export function normalizeQueryKey(text) {
    return (text ?? '')
        .toString()
        .trim()
        .toLowerCase()
        .replace(/\s+/g, ' ')
        .replace(/[؟?!.,؛;:«»"'`]/g, '')
        .slice(0, 500);
}

export class DatabaseManager {
    constructor() {
        this.db = null;
        this.connected = false;
        this._statementCache = new Map();
    }

    /**
     * Connect to SQLite database with WAL mode for better concurrency
     */
    async connect() {
        if (this.connected) return this;

        const dir = path.dirname(DB_PATH);
        if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });

        // Open with WAL mode for better concurrent read/write performance
        if (!Database3) {
          throw new Error('better-sqlite3 native module not available. Run: npm install');
        }
        this.db = new Database3(DB_PATH);
        this.db.pragma('journal_mode = WAL');
        this.db.pragma('synchronous = NORMAL');
        this.db.pragma('cache_size = 10000');
        this.db.pragma('foreign_keys = ON');
        this.db.pragma('temp_store = MEMORY');
        
        this.createTables();
        this._runMigrations();
        this.connected = true;

        console.log(`✅ SQLite connected: ${DB_PATH}`);
        return this;
    }

    // ── Schema migrations for existing DBs ──────────────────────
    _runMigrations() {
        const migrations = [
            // ── knowledge_base ──────────────────────────────────────
            "ALTER TABLE knowledge_base ADD COLUMN domain TEXT DEFAULT 'general'",
            "ALTER TABLE knowledge_base ADD COLUMN rating REAL DEFAULT 0.0",
            "ALTER TABLE knowledge_base ADD COLUMN hitCount INTEGER DEFAULT 0",
            "ALTER TABLE knowledge_base ADD COLUMN verificationMethod TEXT",
            "ALTER TABLE knowledge_base ADD COLUMN lastUsedAt TEXT",
            // پیدا شد ۲۰۲۶-۰۹-۰۸ در حسابرسیِ زنده: verified یه‌بار true می‌شد و
            // برایِ همیشه همون‌جور می‌موند — نه بازخوردِ کاربر نه گذرِ زمان اثری
            // روش نداشت. این ستون تعدادِ رأیِ منفیِ (👎) هرentry رو می‌شمره تا
            // بعدِ ۲+ رأیِ منفی خودکار demote (verified=0) بشه
            "ALTER TABLE knowledge_base ADD COLUMN negativeFeedbackCount INTEGER DEFAULT 0",
            // ── users ───────────────────────────────────────────────
            "ALTER TABLE users ADD COLUMN queriesToday INTEGER DEFAULT 0",
            "ALTER TABLE users ADD COLUMN avatar TEXT",
            "ALTER TABLE users ADD COLUMN bio TEXT",
            "ALTER TABLE users ADD COLUMN provider TEXT DEFAULT 'email'",
            "ALTER TABLE users ADD COLUMN phone TEXT",
            "ALTER TABLE users ADD COLUMN lastQueryDate TEXT",
            // ── queries (analytics layer) ───────────────────────────
            "ALTER TABLE queries ADD COLUMN mathType TEXT",
            "ALTER TABLE queries ADD COLUMN mathSubtype TEXT",
            "ALTER TABLE queries ADD COLUMN difficulty TEXT",
            "ALTER TABLE queries ADD COLUMN mathDomain TEXT",
            "ALTER TABLE queries ADD COLUMN topicFa TEXT",
            "ALTER TABLE queries ADD COLUMN approachUsed TEXT",
            "ALTER TABLE queries ADD COLUMN solverSource TEXT",
            "ALTER TABLE queries ADD COLUMN confidence REAL",
            "ALTER TABLE queries ADD COLUMN tokensUsed INTEGER",
            "ALTER TABLE queries ADD COLUMN verified INTEGER DEFAULT 0",
            "ALTER TABLE queries ADD COLUMN pdfGenerated INTEGER DEFAULT 0",
            "ALTER TABLE queries ADD COLUMN decisionTrace TEXT",
            "ALTER TABLE queries ADD COLUMN answer TEXT",
            // ── لینک‌شدنِ حسابِ ربات به حسابِ وب‌سایت ──────────────────
            "ALTER TABLE users ADD COLUMN telegramId TEXT",
            "ALTER TABLE users ADD COLUMN baleId TEXT",
            // تأییدِ ایمیل هنگامِ ثبت‌نامِ سایت (۲۰۲۶-۰۹-۰۵، به‌درخواستِ صریحِ
            // کاربر) — DEFAULT 1 عمداً است: کاربرهایِ از قبل‌موجود (ادمین،
            // حساب‌هایِ synthetic ربات‌ها) نباید یک‌شبه قفل بشن؛ فقط ثبت‌نامِ
            // جدیدِ سایت صراحتاً 0 می‌فرستد
            "ALTER TABLE users ADD COLUMN emailVerified INTEGER DEFAULT 1",
            // آنبوردینگِ اجباریِ کاربرانِ جدیدِ ربات (۲۰۲۶-۰۹-۰۷، به‌درخواستِ
            // صریحِ کاربر) — DEFAULT 1 عمداً است: کاربرهایِ synthetic از قبل‌موجود
            // نباید یک‌شبه قفل بشن (grandfathered)؛ فقط حسابِ ربات که از این پس
            // ساخته می‌شود صراحتاً 0 می‌فرستد تا قبل از هر استفاده‌ای نام+ایمیلِ
            // واقعی بدهد. botNudgeSent یعنی «پیامِ یک‌بارهُ پیشنهادِ تکمیلِ
            // پروفایل» قبلاً برایِ این کاربرِ قدیمی فرستاده شده یا نه
            "ALTER TABLE users ADD COLUMN botProfileComplete INTEGER DEFAULT 1",
            "ALTER TABLE users ADD COLUMN botNudgeSent INTEGER DEFAULT 0",
            // ── subscriptions ────────────────────────────────────────
            "ALTER TABLE subscriptions ADD COLUMN pdfEnabled INTEGER DEFAULT 0",
            "ALTER TABLE subscriptions ADD COLUMN expiresAt TEXT",
            // ── attachments (عکس/صدا/PDF) روی Q&A — image ستون قبلی همچنان
            // برای هر نوع پیوست استفاده می‌شود، این ستون فقط نوعش را مشخص می‌کند
            "ALTER TABLE community_questions ADD COLUMN attachmentType TEXT",
            "ALTER TABLE community_answers ADD COLUMN attachmentType TEXT",
            "ALTER TABLE admin_questions ADD COLUMN attachmentType TEXT",
            "ALTER TABLE admin_messages ADD COLUMN attachmentType TEXT",
            // ── scripts — کانال‌ها (JSON آرایه) و متن پرامپت قابل‌ویرایش ──
            "ALTER TABLE scripts ADD COLUMN channels TEXT DEFAULT '[]'",
            "ALTER TABLE scripts ADD COLUMN promptText TEXT",
            // اسکریپتی که صرف‌نظر از موضوع سوال همیشه اعمال می‌شود (کنار
            // اسکریپت‌های موضوع‌محور که فقط با تطبیق نوع سوال انتخاب می‌شوند)
            "ALTER TABLE scripts ADD COLUMN alwaysApply INTEGER DEFAULT 0",
            // چند نکته از متن این رسانه (PDF) استخراج و به learned_facts اضافه شد
            "ALTER TABLE script_media ADD COLUMN learnedFactsCount INTEGER DEFAULT 0",
            // ── دانلودِ موضوعی/تدریجیِ Math StackExchange (۲۰۲۶-۰۹-۰۹، به‌درخواستِ
            // صریحِ کاربر) — ستون‌هایِ ردیابیِ منبع برایِ dedup و به‌روزرسانیِ
            // تدریجی (فقط سوالاتی که از آخرین sync جدیدتر شدن دوباره گرفته می‌شن)
            "ALTER TABLE community_questions ADD COLUMN sourceSeId TEXT",
            "ALTER TABLE community_questions ADD COLUMN sourceTag TEXT",
            "ALTER TABLE community_questions ADD COLUMN sourceScore INTEGER",
            "ALTER TABLE community_questions ADD COLUMN sourceUrl TEXT",
            "ALTER TABLE community_questions ADD COLUMN sourceUpdatedAt TEXT",
            "ALTER TABLE community_answers ADD COLUMN sourceSeId TEXT",
            "ALTER TABLE community_answers ADD COLUMN sourceScore INTEGER",
            // ایندکس بعد از ALTER (نه توی createTables) چون این ستون فقط با
            // migration اضافه می‌شود — روی دیتابیسِ از قبل‌موجود، createTables
            // زودتر از این migrationها اجرا می‌شود و ستون هنوز وجود ندارد
            "CREATE INDEX IF NOT EXISTS idx_community_questions_sourceSeId ON community_questions(sourceSeId)",
        ];
        for (const sql of migrations) {
            try { this.db.prepare(sql).run(); } catch {} // ignore if column exists
        }
    }

    /**
     * Create all necessary tables with indexes
     */
    createTables() {
        this.db.exec(`
            -- Users table
            CREATE TABLE IF NOT EXISTS users (
                id TEXT PRIMARY KEY,
                email TEXT UNIQUE,
                name TEXT,
                phone TEXT,
                passwordHash TEXT,
                status TEXT DEFAULT 'active',
                isAdmin INTEGER DEFAULT 0,
                queriesToday INTEGER DEFAULT 0,
                totalQueries INTEGER DEFAULT 0,
                lastQueryDate TEXT,
                lastLoginAt TEXT,
                telegramId TEXT,   -- شناسه‌ی عددیِ تلگرام، اگر این حساب به ربات لینک شده باشد
                baleId TEXT,       -- شناسه‌ی عددیِ بله، اگر این حساب به ربات لینک شده باشد
                emailVerified INTEGER DEFAULT 1, -- ثبت‌نامِ سایت صراحتاً 0 می‌فرستد؛ بقیه (ادمین، حساب‌هایِ ربات) پیش‌فرض تأییدشده‌اند
                botProfileComplete INTEGER DEFAULT 1, -- حسابِ ربات از این پس صراحتاً 0 می‌فرستد تا قبل از استفاده نام+ایمیلِ واقعی بدهد
                botNudgeSent INTEGER DEFAULT 0, -- پیامِ یک‌بارهُ پیشنهادِ تکمیلِ پروفایل برایِ کاربرِ synthetic قدیمی فرستاده شده؟
                createdAt TEXT,
                updatedAt TEXT
            );

            -- Subscriptions table
            CREATE TABLE IF NOT EXISTS subscriptions (
                id TEXT PRIMARY KEY,
                userId TEXT UNIQUE,
                plan TEXT DEFAULT 'free',
                expiresAt TEXT,
                paymentId TEXT,
                isActive INTEGER DEFAULT 1,
                createdAt TEXT,
                updatedAt TEXT,
                FOREIGN KEY (userId) REFERENCES users(id) ON DELETE CASCADE
            );

            -- Queries log table
            CREATE TABLE IF NOT EXISTS queries (
                id TEXT PRIMARY KEY,
                userId TEXT,
                rawQuery TEXT,
                clarifiedQuery TEXT,
                status TEXT,
                solutionMethod TEXT,
                providerUsed TEXT,
                processingTimeMs INTEGER,
                errorMessage TEXT,
                timestamp TEXT,
                createdAt TEXT,
                -- ── Analysis layer fields ──────────────────────────
                mathType TEXT,           -- algebra|calculus|geometry|...
                mathSubtype TEXT,        -- integration_by_parts|eigenvalues|...
                difficulty TEXT,         -- beginner|intermediate|advanced
                mathDomain TEXT,         -- pure|applied|general|school|olympiad|financial
                topicFa TEXT,            -- موضوع دقیق فارسی
                approachUsed TEXT,       -- روش حل استفاده شده
                solverSource TEXT,       -- symbolic|cache|knowledge_base|ai
                confidence REAL,         -- 0.0-1.0
                tokensUsed INTEGER,      -- AI tokens consumed
                verified INTEGER DEFAULT 0,
                pdfGenerated INTEGER DEFAULT 0,
                decisionTrace TEXT,      -- JSON آرایه‌ی {step,source,confidence,decision,reason,ms} — کدام لایه تصمیم گرفت
                answer TEXT,             -- متنِ خودِ پاسخ/راه‌حل (تا حدِ ۴۰۰۰ کاراکتر) — تا ادمین ببیند بات/AI چه گفته
                FOREIGN KEY (userId) REFERENCES users(id) ON DELETE CASCADE
            );

            -- کدهای موقتِ لینک‌کردنِ حسابِ ربات (تلگرام/بله) به حسابِ سایت —
            -- طبقِ درخواستِ صریحِ کاربر (۲۰۲۶-۰۹-۰۴): با /login توی ربات یک کد
            -- می‌گیرد، توی پروفایلِ سایت واردش می‌کند تا شارژِ اشتراک یکی بشود
            CREATE TABLE IF NOT EXISTS bot_login_codes (
                code TEXT PRIMARY KEY,
                platform TEXT,     -- 'telegram' | 'bale'
                platformId TEXT,   -- شناسه‌ی عددیِ کاربر در همان پلتفرم
                expiresAt TEXT,
                createdAt TEXT
            );

            -- کدهای تأییدِ ایمیل هنگامِ ثبت‌نامِ سایت (۲۰۲۶-۰۹-۰۵، به‌درخواستِ
            -- صریحِ کاربر برایِ امنیتِ بیشترِ ورود/دیتایِ کاربرها) — فقط ثبت‌نامِ
            -- مستقیمِ سایت از این استفاده می‌کند، نه گوگل/گیت‌هاب (که خودشون
            -- ایمیل رو تأیید کردن) و نه حساب‌هایِ ربات (ایمیلِ واقعی ندارن)
            CREATE TABLE IF NOT EXISTS email_verification_codes (
                email TEXT PRIMARY KEY,
                code TEXT,
                expiresAt TEXT,
                createdAt TEXT
            );

            -- Logs table
            CREATE TABLE IF NOT EXISTS logs (
                id TEXT PRIMARY KEY,
                type TEXT,
                message TEXT,
                data TEXT,
                timestamp TEXT
            );

            -- Settings table
            CREATE TABLE IF NOT EXISTS settings (
                id TEXT PRIMARY KEY,
                data TEXT,
                updatedAt TEXT
            );

            -- Zarinpal payments table
            CREATE TABLE IF NOT EXISTS zarinpal_payments (
                paymentId TEXT PRIMARY KEY,
                userId TEXT,
                amount INTEGER,
                currency TEXT,
                plan TEXT,
                status TEXT,
                gateway TEXT,
                authority TEXT,
                gatewayRef TEXT,
                createdAt TEXT,
                updatedAt TEXT,
                FOREIGN KEY (userId) REFERENCES users(id) ON DELETE CASCADE
            );

            -- Transactions table
            CREATE TABLE IF NOT EXISTS transactions (
                id TEXT PRIMARY KEY,
                userId TEXT,
                plan TEXT,
                amount INTEGER,
                authority TEXT,
                status TEXT,
                refId TEXT,
                cardNumber TEXT,
                error TEXT,
                createdAt TEXT,
                updatedAt TEXT,
                FOREIGN KEY (userId) REFERENCES users(id) ON DELETE CASCADE
            );

            -- Knowledge base table (permanent memory)
            CREATE TABLE IF NOT EXISTS knowledge_base (
                queryKey TEXT PRIMARY KEY,
                clarifiedQuery TEXT,
                rawQuery TEXT,
                category TEXT,
                difficulty TEXT,
                solutionMethod TEXT,
                latexSolution TEXT,
                domain TEXT DEFAULT 'general',
                hitCount INTEGER DEFAULT 0,
                rating REAL DEFAULT 0.0,
                verified INTEGER DEFAULT 0,
                confidence REAL DEFAULT 0.5,
                verificationMethod TEXT,
                negativeFeedbackCount INTEGER DEFAULT 0,
                createdAt TEXT,
                lastUsedAt TEXT
            );

            -- ════════════════════════════════════════════════════════
            -- User-Contributed Lessons — کاربران به AI درس می‌دهند
            -- هر کاربر می‌تواند سوال+جواب یا نکته ریاضی ثبت کند؛
            -- Mistral به‌عنوان داور خودکار صحت/کیفیت را بررسی می‌کند؛
            -- در صورت تأیید، به دانش مشترک (shared_knowledge) اضافه می‌شود
            -- و همه کاربران از طریق solve()/explain() از آن بهره می‌برند.
            -- ════════════════════════════════════════════════════════
            CREATE TABLE IF NOT EXISTS user_lessons (
                id              TEXT PRIMARY KEY,
                userId          TEXT NOT NULL,
                authorName      TEXT,
                title           TEXT NOT NULL,          -- موضوع/سوال درس
                content         TEXT NOT NULL,           -- متن کامل (سوال+پاسخ یا نکته)
                latex           TEXT,
                category        TEXT DEFAULT 'general',
                difficulty      TEXT DEFAULT 'intermediate',
                status          TEXT DEFAULT 'pending',  -- pending|approved|rejected
                reviewVerdict   TEXT,                    -- توضیح داوری Mistral
                reviewScore     REAL,                    -- ۰ تا ۱ امتیاز کیفیت/صحت
                reviewedAt      TEXT,
                useCount        INTEGER DEFAULT 0,       -- چند بار در پاسخ به کاربران استفاده شد
                createdAt       TEXT,
                FOREIGN KEY (userId) REFERENCES users(id) ON DELETE CASCADE
            );

            CREATE TABLE IF NOT EXISTS shared_knowledge (
                id              TEXT PRIMARY KEY,
                lessonId        TEXT,                    -- ارجاع به user_lessons.id (منبع)
                authorUserId    TEXT,
                authorName      TEXT,
                topic           TEXT NOT NULL,
                category        TEXT DEFAULT 'general',
                difficulty      TEXT DEFAULT 'intermediate',
                fact            TEXT NOT NULL,            -- دانش فشرده تأییدشده
                latex           TEXT,
                examples        TEXT,                     -- JSON [{q,a}]
                confidence      REAL DEFAULT 0.8,
                useCount        INTEGER DEFAULT 0,
                createdAt       TEXT,
                FOREIGN KEY (lessonId) REFERENCES user_lessons(id) ON DELETE SET NULL
            );

            -- ════════════════════════════════════════════════════════
            -- Community Q&A — کاربران مسئله می‌گذارند، کاربران دیگر
            -- (نه AI) جواب می‌دهند؛ صاحبِ سوال یکی از جواب‌ها را
            -- به‌عنوان «پذیرفته‌شده» علامت می‌زند. کاملاً جدا از
            -- مسیر حل با AI (solve.html) — شبیه math.stackexchange.
            -- ════════════════════════════════════════════════════════
            CREATE TABLE IF NOT EXISTS community_questions (
                id                TEXT PRIMARY KEY,
                userId            TEXT NOT NULL,
                authorName        TEXT,
                title             TEXT NOT NULL,
                body              TEXT NOT NULL,
                image             TEXT,                    -- data URI, اختیاری
                status            TEXT DEFAULT 'open',      -- open|answered
                acceptedAnswerId  TEXT,
                answerCount       INTEGER DEFAULT 0,
                createdAt         TEXT,
                updatedAt         TEXT,
                FOREIGN KEY (userId) REFERENCES users(id) ON DELETE CASCADE
            );

            CREATE TABLE IF NOT EXISTS community_answers (
                id           TEXT PRIMARY KEY,
                questionId   TEXT NOT NULL,
                userId       TEXT NOT NULL,
                authorName   TEXT,
                body         TEXT NOT NULL,
                image        TEXT,                          -- data URI, اختیاری
                isAccepted   INTEGER DEFAULT 0,
                createdAt    TEXT,
                FOREIGN KEY (questionId) REFERENCES community_questions(id) ON DELETE CASCADE,
                FOREIGN KEY (userId) REFERENCES users(id) ON DELETE CASCADE
            );

            -- ردیابیِ آخرین sync هر تگ/موضوع از Math StackExchange — برایِ
            -- «به‌روزرسانیِ تدریجی» (فقط سوالاتِ جدیدتر از lastSyncAt دوباره گرفته می‌شن)
            CREATE TABLE IF NOT EXISTS se_import_state (
                tag             TEXT PRIMARY KEY,
                lastSyncAt      TEXT,
                totalImported   INTEGER DEFAULT 0,
                lastRunAt       TEXT
            );

            -- ════════════════════════════════════════════════════════
            -- Support Q&A — پرسش‌وپاسخ خصوصی بین یک کاربر و ادمین.
            -- برخلاف community_questions (عمومی، هر کاربری می‌بیند و
            -- جواب می‌دهد)، اینجا فقط صاحب تیکت و ادمین می‌توانند
            -- ببینند/پاسخ دهند — دسترسی در لایهٔ route کنترل می‌شود.
            -- ════════════════════════════════════════════════════════
            CREATE TABLE IF NOT EXISTS admin_questions (
                id            TEXT PRIMARY KEY,
                userId        TEXT NOT NULL,
                authorName    TEXT,
                title         TEXT NOT NULL,
                body          TEXT NOT NULL,
                image         TEXT,                    -- data URI, اختیاری
                status        TEXT DEFAULT 'open',      -- open|answered|closed
                messageCount  INTEGER DEFAULT 0,
                createdAt     TEXT,
                updatedAt     TEXT,
                FOREIGN KEY (userId) REFERENCES users(id) ON DELETE CASCADE
            );

            CREATE TABLE IF NOT EXISTS admin_messages (
                id           TEXT PRIMARY KEY,
                questionId   TEXT NOT NULL,
                userId       TEXT NOT NULL,
                authorName   TEXT,
                isAdmin      INTEGER DEFAULT 0,        -- ۱ اگر این پیام از طرف ادمین است
                body         TEXT NOT NULL,
                image        TEXT,
                createdAt    TEXT,
                FOREIGN KEY (questionId) REFERENCES admin_questions(id) ON DELETE CASCADE,
                FOREIGN KEY (userId) REFERENCES users(id) ON DELETE CASCADE
            );

            -- ════════════════════════════════════════════════════════
            -- Scripts — اسکریپت‌ساز حل مسئله (ماژول مستقل)
            -- هر کاربر اسکریپت‌های خصوصی خودش را می‌سازد؛ هر اسکریپت از
            -- چند «مرحله» (stage) تشکیل شده که یک روش/فلوی حل گام‌به‌گام
            -- مسئله را نشان می‌دهد (مثلاً: درک مسئله ← انتخاب روش ← حل
            -- گام‌به‌گام ← تأیید). saveInstruction توضیح می‌دهد در آن مرحله
            -- چه کاری روی مسئله باید انجام/یادداشت شود.
            -- ════════════════════════════════════════════════════════
            CREATE TABLE IF NOT EXISTS scripts (
                id          TEXT PRIMARY KEY,
                userId      TEXT NOT NULL,
                title       TEXT NOT NULL,
                isActive    INTEGER DEFAULT 1,
                createdAt   TEXT,
                updatedAt   TEXT,
                FOREIGN KEY (userId) REFERENCES users(id) ON DELETE CASCADE
            );

            CREATE TABLE IF NOT EXISTS script_stages (
                id               TEXT PRIMARY KEY,
                scriptId         TEXT NOT NULL,
                orderIndex       INTEGER NOT NULL,
                title            TEXT NOT NULL,
                saveInstruction  TEXT,
                createdAt        TEXT,
                FOREIGN KEY (scriptId) REFERENCES scripts(id) ON DELETE CASCADE
            );

            -- رسانه‌های ضمیمهٔ اسکریپت (تصویر/PDF نمونه)
            CREATE TABLE IF NOT EXISTS script_media (
                id          TEXT PRIMARY KEY,
                scriptId    TEXT NOT NULL,
                dataUri     TEXT NOT NULL,
                mediaType   TEXT,
                caption     TEXT,
                createdAt   TEXT,
                FOREIGN KEY (scriptId) REFERENCES scripts(id) ON DELETE CASCADE
            );

            -- جواب‌های آماده — قطعه‌متن‌های قابل‌استفادهٔ سریع برای هر اسکریپت
            CREATE TABLE IF NOT EXISTS script_replies (
                id          TEXT PRIMARY KEY,
                scriptId    TEXT NOT NULL,
                orderIndex  INTEGER NOT NULL,
                title       TEXT NOT NULL,
                text        TEXT NOT NULL,
                createdAt   TEXT,
                FOREIGN KEY (scriptId) REFERENCES scripts(id) ON DELETE CASCADE
            );

            -- Indexes for performance
            CREATE INDEX IF NOT EXISTS idx_user_lessons_userId ON user_lessons(userId);
            CREATE INDEX IF NOT EXISTS idx_user_lessons_status ON user_lessons(status);
            CREATE INDEX IF NOT EXISTS idx_shared_knowledge_topic ON shared_knowledge(topic);
            CREATE INDEX IF NOT EXISTS idx_shared_knowledge_category ON shared_knowledge(category);
            CREATE INDEX IF NOT EXISTS idx_subscriptions_userId ON subscriptions(userId);
            CREATE INDEX IF NOT EXISTS idx_queries_userId ON queries(userId);
            CREATE INDEX IF NOT EXISTS idx_queries_timestamp ON queries(timestamp);
            CREATE INDEX IF NOT EXISTS idx_transactions_authority ON transactions(authority);
            CREATE INDEX IF NOT EXISTS idx_transactions_userId ON transactions(userId);
            CREATE INDEX IF NOT EXISTS idx_knowledge_category ON knowledge_base(category);
            CREATE INDEX IF NOT EXISTS idx_community_questions_userId ON community_questions(userId);
            CREATE INDEX IF NOT EXISTS idx_community_questions_status ON community_questions(status);
            CREATE INDEX IF NOT EXISTS idx_community_questions_createdAt ON community_questions(createdAt);
            CREATE INDEX IF NOT EXISTS idx_community_answers_questionId ON community_answers(questionId);
            CREATE INDEX IF NOT EXISTS idx_community_answers_userId ON community_answers(userId);
            CREATE INDEX IF NOT EXISTS idx_admin_questions_userId ON admin_questions(userId);
            CREATE INDEX IF NOT EXISTS idx_admin_questions_status ON admin_questions(status);
            CREATE INDEX IF NOT EXISTS idx_admin_messages_questionId ON admin_messages(questionId);
            CREATE INDEX IF NOT EXISTS idx_scripts_userId ON scripts(userId);
            CREATE INDEX IF NOT EXISTS idx_script_stages_scriptId ON script_stages(scriptId, orderIndex);
            CREATE INDEX IF NOT EXISTS idx_script_media_scriptId ON script_media(scriptId);
            CREATE INDEX IF NOT EXISTS idx_script_replies_scriptId ON script_replies(scriptId, orderIndex);
            -- ── Teacher / Curriculum tables ─────────────────────────
            CREATE TABLE IF NOT EXISTS curriculum (
                id          INTEGER PRIMARY KEY AUTOINCREMENT,
                month       INTEGER NOT NULL,         -- 1..12
                week        INTEGER NOT NULL,         -- 1..4
                day         INTEGER NOT NULL,         -- 1..7
                topic       TEXT    NOT NULL,         -- اسم مبحث
                subtopic    TEXT,
                level       TEXT    NOT NULL,         -- beginner|intermediate|advanced
                category    TEXT    NOT NULL,
                lessonText  TEXT,                     -- متن درس فشرده
                examples    TEXT,                     -- JSON: [{q,a}]
                isCompleted INTEGER DEFAULT 0,
                completedAt TEXT,
                tokensCost  INTEGER DEFAULT 0,
                createdAt   TEXT    DEFAULT (datetime('now'))
            );

            CREATE TABLE IF NOT EXISTS teacher_sessions (
                id          INTEGER PRIMARY KEY AUTOINCREMENT,
                sessionDate TEXT NOT NULL,            -- YYYY-MM-DD
                month       INTEGER NOT NULL,
                week        INTEGER NOT NULL,
                day         INTEGER NOT NULL,
                lessonsCount INTEGER DEFAULT 0,
                questionsLearned INTEGER DEFAULT 0,
                tokensUsed  INTEGER DEFAULT 0,
                durationMs  INTEGER DEFAULT 0,
                status      TEXT DEFAULT 'pending',  -- pending|running|done|error
                summary     TEXT,
                createdAt   TEXT DEFAULT (datetime('now'))
            );

            CREATE TABLE IF NOT EXISTS learned_facts (
                id          INTEGER PRIMARY KEY AUTOINCREMENT,
                category    TEXT NOT NULL,
                topic       TEXT NOT NULL,
                level       TEXT NOT NULL,
                fact        TEXT NOT NULL,            -- فشرده‌ترین بیان دانش
                latex       TEXT,
                examples    TEXT,                     -- JSON
                confidence  REAL DEFAULT 1.0,
                hitCount    INTEGER DEFAULT 0,
                month       INTEGER DEFAULT 1,
                createdAt   TEXT DEFAULT (datetime('now')),
                UNIQUE(category, topic, fact)
            );

            -- «گزارشِ گپ‌هایِ موتورِ نمادین» — هر بار که SymbolicAgent روی یک سوالِ
            -- واقعیِ کاربر مطمئن نبود (پس درخواست به AI اسکالیت شد)، یک ردیف اینجا
            -- ثبت می‌شود. هدف: دیتایِ واقعیِ کاربرد برایِ اولویت‌بندیِ اینکه بعداً
            -- symbolicEngine.js را با چه قابلیتی گسترش بدهیم — نه اجرایِ خودکارِ کد،
            -- فقط یک گزارشِ آمِاریِ کم‌ریسک برایِ توسعه‌دهنده
            CREATE TABLE IF NOT EXISTS symbolic_gaps (
                id          INTEGER PRIMARY KEY AUTOINCREMENT,
                op          TEXT NOT NULL,           -- خروجیِ detectOperation (derivative/solve/evaluate/...)
                queryPreview TEXT,                    -- خودِ سوال (کوتاه‌شده)، برایِ بازبینیِ نمونه‌ها
                reason      TEXT,                     -- reason ی که autoSolve برگردانده
                createdAt   TEXT DEFAULT (datetime('now'))
            );

            CREATE INDEX IF NOT EXISTS idx_curriculum_month ON curriculum(month,week,day);
            CREATE INDEX IF NOT EXISTS idx_sessions_date ON teacher_sessions(sessionDate);
            CREATE INDEX IF NOT EXISTS idx_facts_topic ON learned_facts(category,topic);
            CREATE INDEX IF NOT EXISTS idx_knowledge_hitCount ON knowledge_base(hitCount);
            CREATE INDEX IF NOT EXISTS idx_users_email ON users(email);
            CREATE INDEX IF NOT EXISTS idx_users_status ON users(status);
            CREATE INDEX IF NOT EXISTS idx_symbolic_gaps_op ON symbolic_gaps(op);
            CREATE INDEX IF NOT EXISTS idx_symbolic_gaps_created ON symbolic_gaps(createdAt);
        `);
    }

    /**
     * Generate unique ID
     */
    _genId() {
        return uuidv4();
    }

    /**
     * Get current timestamp in ISO format
     */
    _now() {
        return new Date().toISOString();
    }

    /**
     * Get prepared statement with caching (with max size limit)
     */
    _getStatement(sql) {
        if (!this._statementCache.has(sql)) {
            // Evict oldest entry if cache is full (max 500 statements)
            if (this._statementCache.size > 500) {
                const firstKey = this._statementCache.keys().next().value;
                this._statementCache.delete(firstKey);
            }
            this._statementCache.set(sql, this.db.prepare(sql));
        }
        return this._statementCache.get(sql);
    }

    // ════════════════════════════════════════════════════════
    // Users
    // ════════════════════════════════════════════════════════

    async getUser(userId) {
        if (!userId) return null;
        const row = this._getStatement('SELECT * FROM users WHERE id = ?').get(String(userId));
        if (!row) return null;
        return { ...row, userId: row.id, isAdmin: !!row.isAdmin, active: row.status === 'active', botProfileComplete: row.botProfileComplete !== 0, botNudgeSent: !!row.botNudgeSent };
    }

    async getUserById(userId) {
        return this.getUser(userId);
    }

    async getUserByEmail(email) {
        if (!email) return null;
        const row = this._getStatement('SELECT * FROM users WHERE email = ?').get(email.toLowerCase());
        if (!row) return null;
        return { ...row, userId: row.id, isAdmin: !!row.isAdmin, active: row.status === 'active', botProfileComplete: row.botProfileComplete !== 0, botNudgeSent: !!row.botNudgeSent };
    }

    async getUserByTelegramId(telegramId) {
        if (!telegramId) return null;
        const row = this._getStatement('SELECT * FROM users WHERE telegramId = ?').get(String(telegramId));
        if (!row) return null;
        return { ...row, userId: row.id, isAdmin: !!row.isAdmin, active: row.status === 'active', botProfileComplete: row.botProfileComplete !== 0, botNudgeSent: !!row.botNudgeSent };
    }

    async getUserByBaleId(baleId) {
        if (!baleId) return null;
        const row = this._getStatement('SELECT * FROM users WHERE baleId = ?').get(String(baleId));
        if (!row) return null;
        return { ...row, userId: row.id, isAdmin: !!row.isAdmin, active: row.status === 'active', botProfileComplete: row.botProfileComplete !== 0, botNudgeSent: !!row.botNudgeSent };
    }

    // یک کدِ ۶رقمیِ یک‌بارمصرف (۱۰ دقیقه اعتبار) برایِ لینک‌کردنِ حسابِ ربات به
    // حسابِ سایت می‌سازد — کدهایِ قبلیِ همان کاربر/پلتفرم را باطل می‌کند تا
    // چند کدِ زنده برایِ یک نفر جمع نشود
    async createBotLoginCode({ platform, platformId }) {
        let code;
        do {
            code = String(Math.floor(100000 + Math.random() * 900000));
        } while (this._getStatement('SELECT 1 FROM bot_login_codes WHERE code = ?').get(code));
        const now = this._now();
        const expiresAt = new Date(Date.now() + 10 * 60 * 1000).toISOString();
        this._getStatement('DELETE FROM bot_login_codes WHERE platform = ? AND platformId = ?').run(platform, String(platformId));
        this._getStatement('INSERT INTO bot_login_codes (code, platform, platformId, expiresAt, createdAt) VALUES (?,?,?,?,?)')
            .run(code, platform, String(platformId), expiresAt, now);
        return code;
    }

    // کد را یک‌بار مصرف می‌کند (همیشه حذف می‌شود، حتی اگر منقضی باشد) و اگر
    // هنوز معتبر بود {platform, platformId} را برمی‌گرداند، وگرنه null
    async consumeBotLoginCode(code) {
        const row = this._getStatement('SELECT * FROM bot_login_codes WHERE code = ?').get(String(code || '').trim());
        if (!row) return null;
        this._getStatement('DELETE FROM bot_login_codes WHERE code = ?').run(row.code);
        if (new Date(row.expiresAt).getTime() < Date.now()) return null;
        return row;
    }

    async linkBotAccount(userId, platform, platformId) {
        const col = platform === 'telegram' ? 'telegramId' : 'baleId';
        this._getStatement(`UPDATE users SET ${col} = ?, updatedAt = ? WHERE id = ?`).run(String(platformId), this._now(), userId);
    }

    // یک کدِ ۶رقمیِ یک‌بارمصرف (۱۰ دقیقه اعتبار) برایِ تأییدِ ایمیلِ ثبت‌نامِ
    // سایت می‌سازد — دقیقاً همون الگویِ createBotLoginCode؛ کدِ قبلیِ همون
    // ایمیل را جایگزین می‌کند تا چند کدِ زنده برایِ یک ایمیل جمع نشود
    async createEmailVerificationCode(email) {
        const emailNorm = String(email || '').trim().toLowerCase();
        let code;
        do {
            code = String(Math.floor(100000 + Math.random() * 900000));
        } while (this._getStatement('SELECT 1 FROM email_verification_codes WHERE code = ?').get(code));
        const now = this._now();
        const expiresAt = new Date(Date.now() + 10 * 60 * 1000).toISOString();
        this._getStatement('INSERT INTO email_verification_codes (email, code, expiresAt, createdAt) VALUES (?,?,?,?) ON CONFLICT(email) DO UPDATE SET code=excluded.code, expiresAt=excluded.expiresAt, createdAt=excluded.createdAt')
            .run(emailNorm, code, expiresAt, now);
        return code;
    }

    // کد را یک‌بار مصرف می‌کند (همیشه حذف می‌شود، حتی اگر اشتباه/منقضی باشد
    // — کدِ اشتباه نباید بی‌نهایت قابلِ‌حدس‌زدن بماند) و true/false برمی‌گرداند
    async consumeEmailVerificationCode(email, code) {
        const emailNorm = String(email || '').trim().toLowerCase();
        const row = this._getStatement('SELECT * FROM email_verification_codes WHERE email = ?').get(emailNorm);
        if (!row) return false;
        if (row.code !== String(code || '').trim()) return false;
        this._getStatement('DELETE FROM email_verification_codes WHERE email = ?').run(emailNorm);
        if (new Date(row.expiresAt).getTime() < Date.now()) return false;
        return true;
    }

    async setEmailVerified(userId) {
        this._getStatement('UPDATE users SET emailVerified = 1, updatedAt = ? WHERE id = ?').run(this._now(), userId);
    }

    // آنبوردینگِ ربات کامل شد — نام+ایمیلِ واقعیِ کاربر جایگزینِ اسم/ایمیلِ
    // placeholderِ synthetic می‌شود؛ emailVerified هم ۱ می‌شود (ربات‌ها مثلِ
    // قبل بدونِ کدِ OTP، طبقِ تصمیمِ صریحِ کاربر ۲۰۲۶-۰۹-۰۷)
    async completeBotProfile(userId, { name, email }) {
        this._getStatement('UPDATE users SET name = ?, email = ?, botProfileComplete = 1, emailVerified = 1, updatedAt = ? WHERE id = ?')
            .run(name, String(email).toLowerCase(), this._now(), String(userId));
        return this.getUser(userId);
    }

    // پیامِ یک‌بارهُ پیشنهادِ تکمیلِ پروفایل برایِ کاربرِ synthetic قدیمی فرستاده
    // شد — دیگر دوباره فرستاده نمی‌شود (طبقِ تصمیمِ صریحِ کاربر ۲۰۲۶-۰۹-۰۷)
    async markBotNudgeSent(userId) {
        this._getStatement('UPDATE users SET botNudgeSent = 1, updatedAt = ? WHERE id = ?').run(this._now(), String(userId));
    }

    async createUser(data) {
        const id = data.id || data.userId || this._genId();
        const now = this._now();
        
        // SECURITY: Always hash passwords - never store plain text
        const { default: bcrypt } = await import('bcryptjs');
        let passwordValue = data.passwordHash;
        if (!passwordValue && data.password) {
            passwordValue = await bcrypt.hash(data.password, 10);
        }

        // emailVerified: فقط ثبت‌نامِ مستقیمِ سایت صراحتاً false می‌فرستد (تا
        // کدِ ایمیل تأیید بشود)؛ بقیه‌ی call siteها (ربات‌ها، OAuth، seed
        // ادمین) چیزی نمی‌فرستند و پیش‌فرض ۱ (تأییدشده) می‌گیرند
        const emailVerifiedValue = data.emailVerified === false ? 0 : 1;
        // botProfileComplete: فقط getOrCreateTelegramUser/BaleUser هنگامِ ساختنِ
        // حسابِ synthetic جدید صراحتاً false می‌فرستد؛ بقیه‌ی call siteها
        // (ثبت‌نامِ سایت، OAuth، seed ادمین) چیزی نمی‌فرستند و پیش‌فرض ۱ می‌گیرند
        const botProfileCompleteValue = data.botProfileComplete === false ? 0 : 1;

        // Try full INSERT first; fallback to minimal if columns missing
        try {
            const stmt = this._getStatement(`
                INSERT INTO users (id, email, name, phone, passwordHash, status, isAdmin,
                                   queriesToday, totalQueries, lastQueryDate, emailVerified, botProfileComplete, createdAt, updatedAt)
                VALUES (?, ?, ?, ?, ?, 'active', 0, 0, 0, NULL, ?, ?, ?, ?)
            `);
            stmt.run(
                id,
                (data.email ?? '').toLowerCase() || null,
                data.name ?? null,
                data.phone ?? null,
                passwordValue || null,
                emailVerifiedValue,
                botProfileCompleteValue,
                now, now
            );
        } catch (err) {
            // Fallback: minimal INSERT without migration columns
            const stmt2 = this._getStatement(`
                INSERT OR IGNORE INTO users (id, email, name, phone, passwordHash, status, isAdmin, createdAt, updatedAt)
                VALUES (?, ?, ?, ?, ?, 'active', 0, ?, ?)
            `);
            stmt2.run(
                id,
                (data.email ?? '').toLowerCase() || null,
                data.name ?? null,
                data.phone ?? null,
                passwordValue || null,
                now, now
            );
        }

        // پیدا شد ۲۰۲۶-۰۹-۰۶ در تستِ زنده (ربات تلگرام، بعدِ اتصالِ پراکسی): وقتی
        // دو پیامِ هم‌زمان از یک کاربرِ کاملاً جدید می‌رسند (مثلاً بعدِ آنلاین‌شدنِ
        // ربات، صف‌ای از آپدیت‌هایِ معوق یک‌جا پردازش می‌شوند)، هر دو async
        // getOrCreateTelegramUser هم‌زمان !user می‌بینند و هر دو createUser صدا
        // می‌زنند — اولی موفق می‌شود، دومی به‌خاطرِ UNIQUE(email) در INSERTِ اصلی
        // throw می‌کند، به catchِ بالا می‌افتد، INSERT OR IGNORE هم به‌خاطرِ همون
        // تداخل هیچ ردیفی اضافه نمی‌کند، و this.getUser(id) با idِ خودِ همین
        // فراخوانی (که هرگز درج نشد) null برمی‌گرداند — caller با «Cannot read
        // properties of null» کرش می‌کند و هیچ‌وقت جواب/PDF نمی‌رسد. به‌جایِ
        // برگرداندنِ null، وقتی ایمیل داده شده، به‌عنوانِ آخرین راه با همون ایمیل
        // (که حالا قطعاً وجود دارد — همون ردیفی که رقیب ساخت) پیدایش کن
        const created = await this.getUser(id);
        if (created) return created;
        const emailNorm = (data.email ?? '').toLowerCase() || null;
        if (emailNorm) {
            const byEmail = this._getStatement('SELECT * FROM users WHERE email = ?').get(emailNorm);
            if (byEmail) return this.getUser(byEmail.id);
        }
        return null;
    }

    async updateUser(userId, data) {
        const current = this._getStatement('SELECT * FROM users WHERE id = ?').get(String(userId));
        if (!current) return null;

        const merged = {
            email: data.email !== undefined ? data.email : current.email,
            name: data.name !== undefined ? data.name : current.name,
            phone: data.phone !== undefined ? data.phone : current.phone,
            bio:   data.bio   !== undefined ? data.bio   : current.bio,
            avatar: data.avatar !== undefined ? data.avatar : current.avatar,
            passwordHash: data.passwordHash !== undefined ? data.passwordHash : current.passwordHash,
            status: data.status !== undefined ? data.status : current.status,
            isAdmin: data.isAdmin !== undefined ? (data.isAdmin ? 1 : 0) : current.isAdmin,
            queriesToday: data.queriesToday !== undefined ? data.queriesToday : current.queriesToday,
            totalQueries: data.totalQueries !== undefined ? data.totalQueries : current.totalQueries,
            lastQueryDate: data.lastQueryDate !== undefined ? data.lastQueryDate : current.lastQueryDate,
            lastLoginAt: data.lastLoginAt !== undefined ? data.lastLoginAt : current.lastLoginAt,
        };

        const stmt = this._getStatement(`
            UPDATE users SET email=?, name=?, phone=?, bio=?, avatar=?, passwordHash=?, status=?, isAdmin=?,
                             queriesToday=?, totalQueries=?, lastQueryDate=?, lastLoginAt=?, updatedAt=?
            WHERE id = ?
        `);

        stmt.run(
            merged.email, merged.name, merged.phone, merged.bio, merged.avatar, merged.passwordHash, merged.status,
            merged.isAdmin, merged.queriesToday, merged.totalQueries, merged.lastQueryDate,
            merged.lastLoginAt, this._now(), String(userId)
        );
        
        return this.getUser(userId);
    }

    async addOrUpdateUser(userId) {
        const existing = this._getStatement('SELECT * FROM users WHERE id = ?').get(String(userId));
        const now = this._now();
        const today = now.split('T')[0];

        if (!existing) {
            const stmt = this._getStatement(`
                INSERT INTO users (id, status, isAdmin, queriesToday, totalQueries, lastQueryDate, createdAt, updatedAt)
                VALUES (?, 'active', 0, 1, 1, ?, ?, ?)
            `);
            stmt.run(String(userId), today, now, now);
        } else {
            const isNewDay = existing.lastQueryDate !== today;
            const stmt = this._getStatement(`
                UPDATE users SET queriesToday = ?, totalQueries = totalQueries + 1, lastQueryDate = ?, updatedAt = ?
                WHERE id = ?
            `);
            stmt.run(isNewDay ? 1 : existing.queriesToday + 1, today, now, String(userId));
        }
        
        return this.getUser(userId);
    }

    async incrementUsage(userId) {
        if (!userId || String(userId) === 'anon') return true;
        const now = this._now();
        const today = now.split('T')[0];
        const user = this.getUser ? await this.getUser(userId) : null;
        const lastDate = user?.lastQueryDate;

        if (lastDate && lastDate !== today) {
            // روز جدید: reset queriesToday
            const stmt = this._getStatement(
                'UPDATE users SET totalQueries = totalQueries + 1, queriesToday = 1, lastQueryDate = ?, updatedAt = ? WHERE id = ?'
            );
            stmt.run(today, now, String(userId));
        } else {
            const stmt = this._getStatement(
                'UPDATE users SET totalQueries = totalQueries + 1, queriesToday = queriesToday + 1, lastQueryDate = ?, updatedAt = ? WHERE id = ?'
            );
            stmt.run(today, now, String(userId));
        }
        return true;
    }

    async getUserQueryCount(userId) {
        if (!userId) return 0;
        const uid = String(userId);
        const today = this._now().split('T')[0];
        // Fast path: use queriesToday column
        try {
            const userRow = this._getStatement(
                "SELECT queriesToday, lastQueryDate FROM users WHERE id = ?"
            ).get(uid);
            if (userRow && userRow.lastQueryDate === today) {
                return userRow.queriesToday || 0;
            }
            if (userRow && userRow.lastQueryDate !== today) {
                return 0; // different day → zero
            }
        } catch {}
        // Fallback: count from queries table
        const stmt = this._getStatement(
            'SELECT COUNT(*) as c FROM queries WHERE userId = ? AND timestamp LIKE ?'
        );
        const row = stmt.get(uid, `${today}%`);
        return row?.c ?? 0;
    }

    async deleteUser(userId) {
        const stmt = this._getStatement('DELETE FROM users WHERE id = ?');
        stmt.run(String(userId));
        return true;
    }

    async getUsers(skip = 0, limit = 20) {
        const stmt = this._getStatement('SELECT * FROM users ORDER BY createdAt DESC LIMIT ? OFFSET ?');
        const rows = stmt.all(limit, skip);
        return rows.map(r => ({ ...r, userId: r.id, isAdmin: !!r.isAdmin }));
    }

    async getAllUsers() {
        const stmt = this._getStatement('SELECT * FROM users ORDER BY createdAt DESC');
        const rows = stmt.all();
        return rows.map(r => ({ ...r, userId: r.id, isAdmin: !!r.isAdmin }));
    }

    async countUsers() {
        const stmt = this._getStatement('SELECT COUNT(*) as c FROM users');
        return stmt.get().c;
    }

    // ════════════════════════════════════════════════════════
    // Subscriptions
    // ════════════════════════════════════════════════════════

    async upsertSubscription(data) {
        this._writeSubscription(data);
        return this.getSubscription(data.userId);
    }

    _writeSubscription({ userId, plan, expiresAt = null, paymentId = null }) {
        const now = this._now();
        const existing = this._getStatement('SELECT * FROM subscriptions WHERE userId = ?').get(String(userId));

        if (existing) {
            const stmt = this._getStatement(`
                UPDATE subscriptions SET plan=?, expiresAt=?, paymentId=?, isActive=1, updatedAt=?
                WHERE userId = ?
            `);
            stmt.run(plan, expiresAt, paymentId, now, String(userId));
        } else {
            const stmt = this._getStatement(`
                INSERT INTO subscriptions (id, userId, plan, expiresAt, paymentId, isActive, createdAt, updatedAt)
                VALUES (?, ?, ?, ?, ?, 1, ?, ?)
            `);
            stmt.run(this._genId(), String(userId), plan, expiresAt, paymentId, now, now);
        }
        
    }

    async activateSubscription({ userId, plan, expiresAt }) {
        const expiresAtStr = expiresAt instanceof Date ? expiresAt.toISOString() : expiresAt;
        return this.upsertSubscription({ userId, plan, expiresAt: expiresAtStr });
    }

    async getSubscription(userId) {
        if (!userId) return null;
        const stmt = this._getStatement('SELECT * FROM subscriptions WHERE userId = ?');
        return stmt.get(String(userId)) ?? null;
    }

    async getAllSubscriptions() {
        const stmt = this._getStatement('SELECT * FROM subscriptions ORDER BY createdAt DESC');
        return stmt.all();
    }

    async updateSubscription(subscriptionId, data) {
        const now = this._now();
        const current = this._getStatement('SELECT * FROM subscriptions WHERE id = ?').get(subscriptionId);
        if (!current) return false;
        
        const merged = { ...current, ...data };
        const stmt = this._getStatement(`
            UPDATE subscriptions SET plan=?, expiresAt=?, paymentId=?, isActive=?, updatedAt=?
            WHERE id = ?
        `);
        stmt.run(merged.plan, merged.expiresAt, merged.paymentId, merged.isActive ? 1 : 0, now, subscriptionId);
        return true;
    }

    async cancelSubscription(idOrUserId) {
        const now = this._now();
        
        // Try by subscription ID first
        const byId = this._getStatement('SELECT * FROM subscriptions WHERE id = ?').get(idOrUserId);
        if (byId) {
            const stmt = this._getStatement('UPDATE subscriptions SET plan=\'free\', expiresAt=?, isActive=0, updatedAt=? WHERE id=?');
            stmt.run(now, now, idOrUserId);
            return true;
        }
        
        // Try by user ID
        const byUser = this._getStatement('SELECT * FROM subscriptions WHERE userId = ?').get(String(idOrUserId));
        if (byUser) {
            const stmt = this._getStatement('UPDATE subscriptions SET expiresAt=?, isActive=0, updatedAt=? WHERE userId=?');
            stmt.run(now, now, String(idOrUserId));
            return true;
        }
        
        return false;
    }

    async countSubscriptions(filter = {}) {
        if (filter.isActive !== undefined) {
            const stmt = this._getStatement('SELECT COUNT(*) as c FROM subscriptions WHERE isActive = ?');
            return stmt.get(filter.isActive ? 1 : 0).c;
        }
        const stmt = this._getStatement('SELECT COUNT(*) as c FROM subscriptions');
        return stmt.get().c;
    }

    // ════════════════════════════════════════════════════════
    // Queries
    // ════════════════════════════════════════════════════════

    async saveQuery(data) {
        const id = this._genId();
        const now = this._now();
        
        const stmt = this._getStatement(`
            INSERT INTO queries (id, userId, rawQuery, clarifiedQuery, status, solutionMethod, 
                                providerUsed, processingTimeMs, errorMessage, timestamp, createdAt)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `);
        
        // کاربر ناشناس (IP) → userId = NULL تا FK constraint نشکند
        const isAnon = !data.userId || data.userId === 'anon' ||
                       /^\d{1,3}\.\d{1,3}/.test(String(data.userId)) ||
                       data.userId.includes(':'); // IPv6
        const safeUserId = isAnon ? null : String(data.userId);
        
        stmt.run(
            id, safeUserId, data.rawQuery ?? null, data.clarifiedQuery ?? null,
            data.status ?? null, data.solutionMethod ?? null, data.providerUsed ?? null,
            data.processingTimeMs ?? null, data.errorMessage ?? null, now, now
        );

        // Save analysis fields if present — decisionTrace هم اینجا چک می‌شود چون
        // مسیرِ خطا (که mathType/difficulty/mathDomain ندارد) هنوز باید trace را ذخیره کند
        if (data.mathType || data.difficulty || data.mathDomain || data.decisionTrace || data.answer) {
            try {
                const updStmt = this._getStatement(`UPDATE queries SET
                    mathType=?, mathSubtype=?, difficulty=?, mathDomain=?, topicFa=?,
                    approachUsed=?, solverSource=?, confidence=?, tokensUsed=?,
                    verified=?, pdfGenerated=?, decisionTrace=?, answer=? WHERE id=?`);
                updStmt.run(
                    data.mathType ?? null, data.mathSubtype ?? null,
                    data.difficulty ?? null, data.mathDomain ?? null,
                    data.topicFa ?? null, data.approachUsed ?? null,
                    data.solverSource ?? null,
                    data.confidence != null ? parseFloat(data.confidence) : null,
                    data.tokensUsed ?? null,
                    data.verified ? 1 : 0, data.pdfGenerated ? 1 : 0,
                    data.decisionTrace ?? null,
                    data.answer ?? null,
                    id
                );
            } catch {}
        }

        return { ...data, id };
    }

    async logQuery(meta) {
        return this.saveQuery(meta);
    }

    async getQueries(filter = 'all', userId = null, limit = 200, skip = 0) {
        if (typeof filter === 'string') {
            if (filter === 'user' && userId) {
                const stmt = this._getStatement('SELECT * FROM queries WHERE userId = ? ORDER BY createdAt DESC LIMIT ?');
                return stmt.all(userId, limit);
            }
            if (!filter || filter === 'all') {
                const stmt = this._getStatement('SELECT * FROM queries ORDER BY timestamp DESC LIMIT ? OFFSET ?');
                return stmt.all(limit, skip);
            }
            const stmt = this._getStatement('SELECT * FROM queries WHERE UPPER(status) = UPPER(?) ORDER BY timestamp DESC LIMIT ? OFFSET ?');
            return stmt.all(filter, limit, skip);
        }
        const stmt = this._getStatement('SELECT * FROM queries ORDER BY timestamp DESC LIMIT ? OFFSET ?');
        return stmt.all(limit, skip);
    }

    async getQueryById(id) {
        const stmt = this._getStatement('SELECT * FROM queries WHERE id = ?');
        return stmt.get(id) ?? null;
    }

    async countQueries(filter = {}) {
        const stmt = this._getStatement('SELECT COUNT(*) as c FROM queries');
        return stmt.get().c;
    }

    async getUserQueries(userId, limit = 50) {
        const stmt = this._getStatement('SELECT * FROM queries WHERE userId = ? ORDER BY timestamp DESC LIMIT ?');
        return stmt.all(String(userId), limit);
    }

    // ════════════════════════════════════════════════════════
    // Logs
    // ════════════════════════════════════════════════════════

    async saveLog(data) {
        const id = this._genId();
        const now = this._now();
        const stmt = this._getStatement('INSERT INTO logs (id, type, message, data, timestamp) VALUES (?, ?, ?, ?, ?)');
        stmt.run(id, data.type ?? null, data.message ?? null, JSON.stringify(data), now);
        return { ...data, id };
    }

    async getLogs(skip = 0, limit = 100) {
        const stmt = this._getStatement('SELECT * FROM logs ORDER BY timestamp DESC LIMIT ? OFFSET ?');
        return stmt.all(limit, skip);
    }

    async clearLogs() {
        const stmt = this._getStatement('DELETE FROM logs');
        stmt.run();
        return true;
    }

    // ════════════════════════════════════════════════════════
    // Settings
    // ════════════════════════════════════════════════════════

    async getSettings() {
        const stmt = this._getStatement("SELECT * FROM settings WHERE id = 'global'");
        const row = stmt.get();
        if (row) return JSON.parse(row.data);
        return {
            freeLimit: 5,
            basicLimit: 50,
            pdfEnabled: false,
            basicPrice: 250000,
            proPrice: 700000,
        };
    }

    async updateSettings(data) {
        const current = await this.getSettings();
        const merged = { ...current, ...data };
        const now = this._now();
        
        const stmt = this._getStatement(`
            INSERT INTO settings (id, data, updatedAt) VALUES ('global', ?, ?)
            ON CONFLICT(id) DO UPDATE SET data = excluded.data, updatedAt = excluded.updatedAt
        `);
        stmt.run(JSON.stringify(merged), now);
        return true;
    }

    // ════════════════════════════════════════════════════════
    // Zarinpal Payments
    // ════════════════════════════════════════════════════════

    async logPayment(data) {
        const now = this._now();
        const stmt = this._getStatement(`
            INSERT INTO zarinpal_payments (paymentId, userId, amount, currency, plan, status, gateway, createdAt, updatedAt)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        `);
        stmt.run(
            data.paymentId, String(data.userId ?? ''), data.amount ?? null, data.currency ?? null,
            data.plan ?? null, data.status ?? null, data.gateway ?? null, now, now
        );
        return data;
    }

    async updatePayment(paymentId, data) {
        const current = this._getStatement('SELECT * FROM zarinpal_payments WHERE paymentId = ?').get(paymentId);
        if (!current) return false;
        
        const merged = { ...current, ...data };
        const stmt = this._getStatement(`
            UPDATE zarinpal_payments SET userId=?, amount=?, currency=?, plan=?, status=?, 
                                         gateway=?, authority=?, gatewayRef=?, updatedAt=?
            WHERE paymentId = ?
        `);
        stmt.run(
            merged.userId, merged.amount, merged.currency, merged.plan, merged.status,
            merged.gateway, merged.authority, merged.gatewayRef, this._now(), paymentId
        );
        return true;
    }

    async updateUnpaidPaymentStatus(paymentId, authority, status, gatewayRef = null) {
        return this._getStatement(`
            UPDATE zarinpal_payments SET status=?, gatewayRef=?, updatedAt=?
            WHERE paymentId=? AND authority=? AND status<>'paid'
        `).run(status, gatewayRef, this._now(), paymentId, authority).changes > 0;
    }

    async finalizePayment({ paymentId, authority, refId, expiresAt }) {
        return this.db.transaction(() => {
            const payment = this._getStatement('SELECT * FROM zarinpal_payments WHERE paymentId = ?').get(paymentId);
            if (!payment || payment.authority !== authority) throw new Error('Payment reference mismatch');
            const findSubscription = () => this._getStatement('SELECT * FROM subscriptions WHERE userId = ?').get(payment.userId) ?? null;
            if (payment.status === 'paid') {
                return { already: true, refId: payment.gatewayRef, subscription: findSubscription() };
            }
            this._writeSubscription({ userId: payment.userId, plan: payment.plan, expiresAt, paymentId });
            this._writeTransaction({
                userId: payment.userId, plan: payment.plan, amount: payment.amount, authority, status: 'success', refId,
            });
            this._getStatement(`
                UPDATE zarinpal_payments SET status='paid', gatewayRef=?, updatedAt=? WHERE paymentId=?
            `).run(refId, this._now(), paymentId);
            return { already: false, refId, subscription: findSubscription() };
        }).immediate();
    }

    async getPayment(paymentId) {
        const stmt = this._getStatement('SELECT * FROM zarinpal_payments WHERE paymentId = ?');
        return stmt.get(paymentId) ?? null;
    }

    async getPaymentsByUser(userId) {
        const stmt = this._getStatement('SELECT * FROM zarinpal_payments WHERE userId = ? ORDER BY createdAt DESC');
        return stmt.all(String(userId));
    }

    // ════════════════════════════════════════════════════════
    // Transactions
    // ════════════════════════════════════════════════════════

    async saveTransaction(data) {
        return this._writeTransaction(data);
    }

    _writeTransaction(data) {
        const id = this._genId();
        const now = this._now();
        const createdAt = data.createdAt instanceof Date ? data.createdAt.toISOString() : (data.createdAt ?? now);
        
        const stmt = this._getStatement(`
            INSERT INTO transactions (id, userId, plan, amount, authority, status, refId, createdAt, updatedAt)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        `);
        stmt.run(id, String(data.userId ?? ''), data.plan ?? null, data.amount ?? null, 
                 data.authority ?? null, data.status ?? 'pending', data.refId ?? null, createdAt, now);
        return { ...data, id };
    }

    async updateTransaction(data) {
        const current = this._getStatement('SELECT * FROM transactions WHERE authority = ? ORDER BY createdAt DESC LIMIT 1').get(data.authority);
        if (!current) return false;
        
        const now = this._now();
        const merged = { ...current, ...data };
        const stmt = this._getStatement(`
            UPDATE transactions SET status=?, refId=?, cardNumber=?, error=?, updatedAt=?
            WHERE id = ?
        `);
        stmt.run(merged.status ?? null, merged.refId ?? null, merged.cardNumber ?? null, 
                 merged.error ?? null, now, current.id);
        return true;
    }

    async getUserPayments(userId) {
        const stmt = this._getStatement('SELECT * FROM transactions WHERE userId = ? ORDER BY createdAt DESC');
        return stmt.all(String(userId));
    }

    async getTransactionByAuthority(authority) {
        const stmt = this._getStatement('SELECT * FROM transactions WHERE authority = ? ORDER BY createdAt DESC LIMIT 1');
        return stmt.get(authority) ?? null;
    }

    // ════════════════════════════════════════════════════════
    // Stats
    // ════════════════════════════════════════════════════════

    // ════════════════════════════════════════════════════════
    // لایه تحلیل — Analytics Layer
    // ════════════════════════════════════════════════════════

    // توزیع سوالات بر اساس دامین ریاضی
    async getAnalyticsByDomain(days = 30) {
        const since = new Date(Date.now() - days * 86400000).toISOString();
        return this._getStatement(`
            SELECT mathDomain as domain,
                   COUNT(*) as total,
                   AVG(confidence) as avgConfidence,
                   AVG(processingTimeMs) as avgMs,
                   COUNT(CASE WHEN verified=1 THEN 1 END) as verified,
                   COUNT(CASE WHEN solverSource='symbolic' THEN 1 END) as symbolic,
                   COUNT(CASE WHEN solverSource='ai' THEN 1 END) as ai,
                   COUNT(CASE WHEN solverSource='cache' THEN 1 END) as cached
            FROM queries
            WHERE createdAt >= ? AND mathDomain IS NOT NULL
            GROUP BY mathDomain
            ORDER BY total DESC`).all(since);
    }

    // توزیع سختی سوالات
    async getAnalyticsByDifficulty(days = 30) {
        const since = new Date(Date.now() - days * 86400000).toISOString();
        return this._getStatement(`
            SELECT difficulty,
                   COUNT(*) as total,
                   AVG(confidence) as avgConf,
                   AVG(processingTimeMs) as avgMs,
                   COUNT(CASE WHEN verified=1 THEN 1 END) as verified
            FROM queries
            WHERE createdAt >= ? AND difficulty IS NOT NULL
            GROUP BY difficulty
            ORDER BY CASE difficulty WHEN 'beginner' THEN 1 WHEN 'intermediate' THEN 2 ELSE 3 END`
        ).all(since);
    }

    // پرتکرارترین موضوعات
    async getTopTopics(limit = 15, days = 30) {
        const since = new Date(Date.now() - days * 86400000).toISOString();
        return this._getStatement(`
            SELECT mathType as type, mathSubtype as subtype,
                   COUNT(*) as total,
                   AVG(confidence) as avgConf,
                   COUNT(DISTINCT userId) as uniqueUsers
            FROM queries
            WHERE createdAt >= ? AND mathType IS NOT NULL
            GROUP BY mathType, mathSubtype
            ORDER BY total DESC
            LIMIT ?`).all(since, limit);
    }

    // نرخ موفقیت روش‌های مختلف
    async getSolverSourceStats(days = 30) {
        const since = new Date(Date.now() - days * 86400000).toISOString();
        return this._getStatement(`
            SELECT solverSource as source,
                   COUNT(*) as total,
                   AVG(confidence) as avgConf,
                   AVG(processingTimeMs) as avgMs,
                   SUM(tokensUsed) as totalTokens
            FROM queries
            WHERE createdAt >= ? AND solverSource IS NOT NULL
            GROUP BY solverSource
            ORDER BY total DESC`).all(since);
    }

    // روند روزانه با تفکیک دامین
    async getDailyAnalytics(days = 14) {
        const results = [];
        for (let i = days - 1; i >= 0; i--) {
            const date = new Date();
            date.setDate(date.getDate() - i);
            const dateStr = date.toISOString().split('T')[0];
            const row = this._getStatement(`
                SELECT COUNT(*) as total,
                       COUNT(CASE WHEN solverSource='ai' THEN 1 END) as ai,
                       COUNT(CASE WHEN solverSource='symbolic' THEN 1 END) as symbolic,
                       COUNT(CASE WHEN solverSource='cache' THEN 1 END) as cached,
                       AVG(confidence) as avgConf,
                       SUM(tokensUsed) as tokens
                FROM queries WHERE timestamp LIKE ?`).get(`${dateStr}%`);
            results.push({
                date: dateStr,
                day: date.toLocaleDateString('fa-IR', { weekday: 'short' }),
                label: date.toLocaleDateString('fa-IR', { month: 'short', day: 'numeric' }),
                isToday: i === 0,
                ...row,
            });
        }
        return results;
    }

    // تحلیل کاربران — هر کاربر چقدر یاد می‌گیرد
    async getUserLearningStats(userId) {
        const rows = this._getStatement(`
            SELECT mathType, difficulty, COUNT(*) as cnt,
                   AVG(confidence) as avgConf, MAX(createdAt) as lastSeen
            FROM queries
            WHERE userId = ? AND mathType IS NOT NULL
            GROUP BY mathType, difficulty
            ORDER BY cnt DESC`).all(String(userId));

        const totalTokens = this._getStatement(
            'SELECT SUM(tokensUsed) as t FROM queries WHERE userId = ?'
        ).get(String(userId))?.t || 0;

        return { topics: rows, totalTokens };
    }

    // سوالات سخت‌ترین که کاربران می‌پرسند
    async getHardestQueries(limit = 10) {
        return this._getStatement(`
            SELECT rawQuery, mathType, mathDomain, difficulty, confidence, processingTimeMs
            FROM queries
            WHERE difficulty = 'advanced' AND status IN ('solved','ai')
            ORDER BY processingTimeMs DESC
            LIMIT ?`).all(limit);
    }

    // گزارش جامع تحلیل برای admin
    async getFullAnalyticsReport(days = 30) {
        const [byDomain, byDifficulty, topTopics, solverStats, dailyTrend, hardest] = await Promise.all([
            this.getAnalyticsByDomain(days),
            this.getAnalyticsByDifficulty(days),
            this.getTopTopics(15, days),
            this.getSolverSourceStats(days),
            this.getDailyAnalytics(Math.min(days, 14)),
            this.getHardestQueries(5),
        ]);

        const totalRow = this._getStatement(`
            SELECT COUNT(*) as total,
                   COUNT(DISTINCT userId) as users,
                   AVG(confidence) as avgConf,
                   SUM(tokensUsed) as totalTokens,
                   AVG(processingTimeMs) as avgMs,
                   COUNT(CASE WHEN verified=1 THEN 1 END) as verified,
                   COUNT(CASE WHEN pdfGenerated=1 THEN 1 END) as pdfs
            FROM queries WHERE createdAt >= ?`
        ).get(new Date(Date.now() - days * 86400000).toISOString());

        return {
            period: days,
            summary: totalRow,
            byDomain,
            byDifficulty,
            topTopics,
            solverStats,
            dailyTrend,
            hardestQueries: hardest,
        };
    }

    async getStats() {
        const totalUsers = await this.countUsers();
        const activeSubscriptions = await this.countSubscriptions({ isActive: true });
        const today = this._now().split('T')[0];
        const stmt = this._getStatement('SELECT COUNT(*) as c FROM queries WHERE timestamp LIKE ?');
        const todayQueries = stmt.get(`${today}%`).c;
        return { totalUsers, activeSubscriptions, todayQueries };
    }

    async getAdminStats() {
        const base = await this.getStats();
        const totalQueries = await this.countQueries();
        const planCounts = this._getStatement(`
            SELECT plan, COUNT(*) as c FROM subscriptions WHERE isActive = 1 GROUP BY plan
        `).all();
        const dailyActivity = await this.getDailyActivity(7);
        const knowledgeStats = await this.getKnowledgeStats();
        return { ...base, totalQueries, planCounts, dailyActivity, knowledgeStats };
    }

    async getDailyActivity(days = 7, userId = null) {
        const results = [];
        for (let i = days - 1; i >= 0; i--) {
            const date = new Date();
            date.setDate(date.getDate() - i);
            const dateStr = date.toISOString().split('T')[0];
            let count;
            if (userId) {
                const stmt = this._getStatement('SELECT COUNT(*) as c FROM queries WHERE userId = ? AND timestamp LIKE ?');
                count = stmt.get(String(userId), `${dateStr}%`).c;
            } else {
                const stmt = this._getStatement('SELECT COUNT(*) as c FROM queries WHERE timestamp LIKE ?');
                count = stmt.get(`${dateStr}%`).c;
            }
            results.push({
                day: date.toLocaleDateString('fa-IR', { weekday: 'short' }),
                label: date.toLocaleDateString('fa-IR'),
                count: count,
                value: count,
                date: dateStr,
                isToday: i === 0,
            });
        }
        return results;
    }

    async getRecentActivity(limit = 10) {
        const stmt = this._getStatement('SELECT * FROM logs ORDER BY timestamp DESC LIMIT ?');
        const logs = stmt.all(limit);
        return logs.map(log => ({
            action: log.message || log.type || 'فعالیت',
            time: new Date(log.timestamp).toLocaleTimeString('fa-IR'),
            type: log.type,
        }));
    }

    // ════════════════════════════════════════════════════════
    // Knowledge Base (Permanent Memory)
    // ════════════════════════════════════════════════════════

    async getKnowledgeEntry(queryKey) {
        if (!queryKey) return null;
        const stmt = this._getStatement('SELECT * FROM knowledge_base WHERE queryKey = ?');
        return stmt.get(queryKey) ?? null;
    }

    async saveKnowledgeEntry({ queryKey, clarifiedQuery, rawQuery, category, difficulty, solutionMethod, latexSolution, domain = 'general', verified = false, confidence = 0.5, verificationMethod = null }) {
        const now = this._now();
        const existing = this._getStatement('SELECT * FROM knowledge_base WHERE queryKey = ?').get(queryKey);

        if (existing) {
            // اگر جواب جدید verified است، جایگزین کن؛ وگرنه فقط به‌روز کن
            const shouldUpdateSolution = !existing.verified || verified;
            const stmt = this._getStatement(`
                UPDATE knowledge_base 
                SET clarifiedQuery=?, rawQuery=?, category=?, difficulty=?,
                    solutionMethod=?, latexSolution=?,
                    verified=?, confidence=?, verificationMethod=?,
                    lastUsedAt=?
                WHERE queryKey = ?
            `);
            stmt.run(
                clarifiedQuery, rawQuery,
                category ?? existing.category, difficulty ?? existing.difficulty,
                solutionMethod ?? existing.solutionMethod,
                shouldUpdateSolution ? latexSolution : existing.latexSolution,
                verified ? 1 : existing.verified,
                verified ? confidence : existing.confidence,
                verificationMethod ?? existing.verificationMethod,
                now, queryKey
            );
        } else {
            const stmt = this._getStatement(`
                INSERT INTO knowledge_base 
                    (queryKey, clarifiedQuery, rawQuery, category, difficulty,
                     solutionMethod, latexSolution, domain, hitCount, rating,
                     verified, confidence, verificationMethod, createdAt, lastUsedAt)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, 0.0, ?, ?, ?, ?, ?)
            `);
            stmt.run(
                queryKey, clarifiedQuery, rawQuery,
                category ?? null, difficulty ?? null, solutionMethod ?? null,
                latexSolution, domain ?? 'general',
                verified ? 1 : 0, confidence, verificationMethod ?? null,
                now, now
            );
        }
        return true;
    }

    // بروزرسانی rating پس از بازخورد کاربر
    async rateKnowledgeEntry(queryKey, rating) {
        const entry = this._getStatement('SELECT rating, hitCount FROM knowledge_base WHERE queryKey = ?').get(queryKey);
        if (!entry) return false;
        // میانگین وزن‌دار
        const newRating = entry.hitCount > 0
            ? (entry.rating * entry.hitCount + rating) / (entry.hitCount + 1)
            : rating;
        this._getStatement('UPDATE knowledge_base SET rating = ? WHERE queryKey = ?')
            .run(newRating, queryKey);
        return true;
    }

    // پیدا شد ۲۰۲۶-۰۹-۰۸: rateKnowledgeEntry فقط میانگینِ rating رو به‌روز
    // می‌کرد — یه رأیِ منفیِ تنها وسطِ کلی رأیِ مثبت هیچ‌وقت میانگین رو زیرِ
    // آستانه نمی‌بره. این متد جدا شمارشِ رأیِ منفی رو نگه می‌داره: با
    // ۲اُمین (پیش‌فرضِ threshold) رأیِ منفی، entry رو صریحاً demote می‌کنه
    // (verified=0) تا KnowledgeBaseAgent دیگه بی‌چون‌وچرا سروش نکنه
    async recordKnowledgeNegativeFeedback(queryKey, threshold = 2) {
        const entry = this._getStatement('SELECT negativeFeedbackCount FROM knowledge_base WHERE queryKey = ?').get(queryKey);
        if (!entry) return { demoted: false, count: 0 };
        const count = (entry.negativeFeedbackCount || 0) + 1;
        if (count >= threshold) {
            this._getStatement('UPDATE knowledge_base SET negativeFeedbackCount = ?, verified = 0 WHERE queryKey = ?').run(count, queryKey);
            return { demoted: true, count };
        }
        this._getStatement('UPDATE knowledge_base SET negativeFeedbackCount = ? WHERE queryKey = ?').run(count, queryKey);
        return { demoted: false, count };
    }

    // پیدا شد ۲۰۲۶-۰۹-۰۸: برایِ بازبینیِ دوره‌ایِ خودکار (KnowledgeBaseAgent) —
    // وقتی چکِ عددیِ مستقل با ادعایِ ذخیره‌شده مغایرت پیدا کنه، بی‌سروصدا
    // demote می‌کنیم (نه حذف — تاریخچه/hitCount برایِ ادمین می‌مونه)
    async demoteKnowledgeEntry(queryKey) {
        this._getStatement('UPDATE knowledge_base SET verified = 0 WHERE queryKey = ?').run(queryKey);
        return true;
    }

    // جستجوی مشابه با Jaccard similarity (در JS)
    async getSimilarEntries(query, category = null, limit = 5) {
        let stmt;
        let rows;
        if (category) {
            // اول verified entries، سپس بر اساس hitCount و confidence
            stmt = this._getStatement(`
                SELECT * FROM knowledge_base 
                WHERE category = ?
                  AND latexSolution IS NOT NULL
                  AND length(latexSolution) > 50
                ORDER BY verified DESC, confidence DESC, hitCount DESC
                LIMIT 80
            `);
            rows = stmt.all(category);
        } else {
            stmt = this._getStatement(`
                SELECT * FROM knowledge_base
                WHERE latexSolution IS NOT NULL
                  AND length(latexSolution) > 50
                ORDER BY verified DESC, confidence DESC, hitCount DESC
                LIMIT 150
            `);
            rows = stmt.all();
        }
        
        // token similarity در JS — حذف stopword و نویز LaTeX/نگارشی + bonus بایگرام،
        // چون split ساده روی فاصله باعث می‌شد توکن‌هایی مثل «\frac{1}{2}،» یا «را» و «که»
        // شباهت واقعی را کاذب کم/زیاد کنند
        const stopWords = new Set(['را','که','در','با','از','به','این','یک','های','است','می','کن','کنید','حساب','بیاب','محاسبه']);
        const tokenize = s => new Set(
            String(s).toLowerCase()
                .split(/[\s،؟!.,:;()\[\]{}+\-=^\\_$]+/)
                .filter(t => t.length >= 1 && !stopWords.has(t))
        );
        const qTokens = tokenize(query);
        const qArr = [...qTokens];
        return rows
            .map(r => {
                const text = (r.clarifiedQuery || r.rawQuery || '').toLowerCase();
                const tTokens = tokenize(text);
                if (tTokens.size === 0) return { ...r, similarity: 0 };
                const inter = qArr.filter(t => tTokens.has(t)).length;
                const union = new Set([...qTokens, ...tTokens]).size;
                const jaccard = union > 0 ? inter / union : 0;
                let bigram = 0;
                for (let i = 0; i < qArr.length - 1; i++) {
                    if (text.includes(qArr[i]) && text.includes(qArr[i + 1])) bigram += 0.08;
                }
                return { ...r, similarity: jaccard + bigram };
            })
            .filter(r => r.similarity > 0.2)
            .sort((a, b) => b.similarity - a.similarity || b.confidence - a.confidence)
            .slice(0, limit);
    }

    async deleteKnowledgeEntry(queryKey) {
        const stmt = this._getStatement('DELETE FROM knowledge_base WHERE queryKey = ?');
        const result = stmt.run(String(queryKey));
        return result.changes > 0;
    }

    async touchKnowledgeEntry(queryKey) {
        const stmt = this._getStatement('UPDATE knowledge_base SET hitCount = hitCount + 1, lastUsedAt = ? WHERE queryKey = ?');
        stmt.run(this._now(), queryKey);
        return true;
    }

    async getKnowledgeStats() {
        const totals = this._getStatement('SELECT COUNT(*) as totalEntries, COALESCE(SUM(hitCount),0) as totalHits, COALESCE(SUM(verified),0) as verifiedCount FROM knowledge_base').get();
        const byCategory = this._getStatement(`
            SELECT COALESCE(category,'other') as category, COUNT(*) as count
            FROM knowledge_base GROUP BY category ORDER BY count DESC
        `).all();
        const topQueries = this._getStatement(`
            SELECT queryKey, hitCount, category, lastUsedAt
            FROM knowledge_base
            ORDER BY hitCount DESC
            LIMIT 10
        `).all();
        return { ...totals, byCategory, topQueries };
    }

    // صفحه‌بندی‌شده — برای جدول پایگاه دانش در پنل ادمین (بر خلاف topQueries
    // در getKnowledgeStats که همیشه به ۱۰ ردیف و چند فیلد محدود محدود است)
    async getKnowledgeEntriesPage({ search = null, page = 1, limit = 20 } = {}) {
        const offset = (Math.max(page, 1) - 1) * limit;
        let where = '';
        let params = [];
        if (search) {
            where = 'WHERE queryKey LIKE ? OR clarifiedQuery LIKE ? OR rawQuery LIKE ?';
            const pattern = `%${search}%`;
            params = [pattern, pattern, pattern];
        }
        const items = this._getStatement(`
            SELECT queryKey, clarifiedQuery, rawQuery, category, difficulty, confidence, verified, hitCount, lastUsedAt
            FROM knowledge_base
            ${where}
            ORDER BY hitCount DESC
            LIMIT ? OFFSET ?
        `).all(...params, limit, offset);
        const { total } = this._getStatement(`SELECT COUNT(*) as total FROM knowledge_base ${where}`).get(...params);
        return { items, total };
    }

    async getAllKnowledgeForExport(limit = 5000) {
        return this._getStatement(`
            SELECT queryKey, clarifiedQuery, rawQuery, category, difficulty, solutionMethod,
                   domain, verified, confidence, hitCount, rating, createdAt, lastUsedAt
            FROM knowledge_base ORDER BY hitCount DESC LIMIT ?
        `).all(limit);
    }

    async searchKnowledge(searchTerm) {
        const stmt = this._getStatement(`
            SELECT * FROM knowledge_base
            WHERE queryKey LIKE ? OR clarifiedQuery LIKE ? OR rawQuery LIKE ?
            ORDER BY hitCount DESC
            LIMIT 50
        `);
        const pattern = `%${searchTerm}%`;
        return stmt.all(pattern, pattern, pattern);
    }

    async cleanupKnowledge(olderThanDays = 365) {
        const cutoff = new Date();
        cutoff.setDate(cutoff.getDate() - olderThanDays);
        const cutoffStr = cutoff.toISOString();
        const stmt = this._getStatement('DELETE FROM knowledge_base WHERE lastUsedAt < ? AND hitCount < 5');
        const result = stmt.run(cutoffStr);
        return result.changes;
    }

    async clearAllKnowledge() {
        const result = this._getStatement('DELETE FROM knowledge_base').run();
        return result.changes;
    }

    // ════════════════════════════════════════════════════════
    // Database Maintenance
    // ════════════════════════════════════════════════════════

    /**
     * Vacuum the database to reclaim space
     */
    async vacuum() {
        this.db.exec('VACUUM');
        return true;
    }

    /**
     * Get database size in bytes
     */
    getDbSize() {
        const stats = fs.statSync(DB_PATH);
        return stats.size;
    }

    /**
     * Get database info
     */
    getDbInfo() {
        const size = this.getDbSize();
        const sizeMB = (size / (1024 * 1024)).toFixed(2);
        return {
            path: DB_PATH,
            size: `${sizeMB} MB`,
            connected: this.connected,
            statementCacheSize: this._statementCache.size,
        };
    }

    // ════════════════════════════════════════════════════════
    // Close Connection
    // ════════════════════════════════════════════════════════

    async close() {
        if (this.db) {
            this.db.close();
            this.connected = false;
            this._statementCache.clear();
            console.log('🔒 SQLite connection closed');
        }
    }

    /**
     * Transaction wrapper
     */
    transaction(callback) {
        const transaction = this.db.transaction(callback);
        return transaction;
    }
}

export default DatabaseManager;