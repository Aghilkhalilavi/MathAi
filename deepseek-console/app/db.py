"""لایه‌ی ذخیره‌سازی SQLite: حساب‌های DeepSeek، کاربران (کلید API چندکاربره) و لاگ درخواست‌ها."""

import json
import os
import sqlite3
import threading
import time
import uuid
from dataclasses import dataclass, field
from typing import List, Optional

DB_PATH = os.getenv("WEB2API_DB_PATH") or os.path.join(os.path.dirname(os.path.dirname(__file__)), "web2api.db")

_lock = threading.Lock()


def _connect() -> sqlite3.Connection:
    conn = sqlite3.connect(DB_PATH, timeout=10, check_same_thread=False)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode=WAL")
    conn.execute("PRAGMA busy_timeout=10000")
    return conn


def init_db() -> None:
    with _lock:
        conn = _connect()
        try:
            conn.execute(
                """
                CREATE TABLE IF NOT EXISTS accounts (
                    id TEXT PRIMARY KEY,
                    provider TEXT NOT NULL,
                    name TEXT NOT NULL,
                    secret TEXT NOT NULL,
                    status TEXT NOT NULL DEFAULT 'unknown',
                    last_error TEXT DEFAULT '',
                    failure_count INTEGER DEFAULT 0,
                    cooldown_until REAL DEFAULT 0,
                    last_used_at REAL DEFAULT 0,
                    created_at REAL NOT NULL
                )
                """
            )
            conn.execute(
                """
                CREATE TABLE IF NOT EXISTS logs (
                    id TEXT PRIMARY KEY,
                    ts REAL NOT NULL,
                    provider TEXT NOT NULL,
                    model TEXT NOT NULL,
                    status TEXT NOT NULL,
                    latency_ms INTEGER DEFAULT 0,
                    message TEXT DEFAULT ''
                )
                """
            )
            conn.execute(
                """
                CREATE TABLE IF NOT EXISTS conversations (
                    id TEXT PRIMARY KEY,
                    provider TEXT NOT NULL,
                    account_id TEXT,
                    upstream_session_id TEXT,
                    model TEXT NOT NULL,
                    title TEXT DEFAULT '',
                    created_at REAL NOT NULL
                )
                """
            )
            conn.execute(
                """
                CREATE TABLE IF NOT EXISTS users (
                    id TEXT PRIMARY KEY,
                    name TEXT NOT NULL,
                    api_key TEXT NOT NULL UNIQUE,
                    active INTEGER NOT NULL DEFAULT 1,
                    request_count INTEGER NOT NULL DEFAULT 0,
                    last_used_at REAL DEFAULT 0,
                    created_at REAL NOT NULL
                )
                """
            )
            try:
                conn.execute("ALTER TABLE logs ADD COLUMN user_id TEXT")
            except sqlite3.OperationalError:
                pass  # ستون از قبل وجود دارد
            try:
                conn.execute("ALTER TABLE conversations ADD COLUMN user_id TEXT")
            except sqlite3.OperationalError:
                pass  # ستون از قبل وجود دارد
            try:
                conn.execute("ALTER TABLE accounts ADD COLUMN last_used_at REAL DEFAULT 0")
            except sqlite3.OperationalError:
                pass  # ستون از قبل وجود دارد
            for ddl in (
                "ALTER TABLE users ADD COLUMN single_chat INTEGER NOT NULL DEFAULT 0",
                "ALTER TABLE conversations ADD COLUMN msg_count INTEGER NOT NULL DEFAULT 0",
                "ALTER TABLE conversations ADD COLUMN parent_message_id INTEGER",
                "ALTER TABLE conversations ADD COLUMN sent_count INTEGER NOT NULL DEFAULT 0",
                "ALTER TABLE conversations ADD COLUMN sent_hash TEXT NOT NULL DEFAULT ''",
            ):
                try:
                    conn.execute(ddl)
                except sqlite3.OperationalError:
                    pass  # ستون از قبل وجود دارد
            conn.execute(
                """
                CREATE TABLE IF NOT EXISTS crm_leads (
                    id TEXT PRIMARY KEY,
                    external_id TEXT,
                    name TEXT,
                    phone TEXT,
                    product TEXT,
                    segment TEXT,
                    source TEXT,
                    stage TEXT,
                    notes TEXT,
                    call_count INTEGER DEFAULT 0,
                    raw_json TEXT,
                    analysis TEXT,
                    score INTEGER,
                    imported_at REAL,
                    analyzed_at REAL
                )
                """
            )
            try:
                conn.execute(
                    "CREATE UNIQUE INDEX IF NOT EXISTS idx_crm_leads_external ON crm_leads(external_id) "
                    "WHERE external_id != ''"
                )
            except sqlite3.OperationalError:
                pass
            conn.execute(
                """
                CREATE TABLE IF NOT EXISTS crm_connection (
                    id INTEGER PRIMARY KEY CHECK (id = 1),
                    base_url TEXT NOT NULL,
                    username TEXT NOT NULL,
                    password TEXT NOT NULL,
                    auto_sync_minutes INTEGER DEFAULT 0,
                    last_sync_at REAL DEFAULT 0,
                    last_sync_status TEXT DEFAULT '',
                    last_sync_count INTEGER DEFAULT 0,
                    updated_at REAL
                )
                """
            )
            conn.commit()
        finally:
            conn.close()


@dataclass
class Account:
    id: str
    provider: str
    name: str
    secret: str
    status: str = "unknown"
    last_error: str = ""
    failure_count: int = 0
    cooldown_until: float = 0.0
    last_used_at: float = 0.0
    created_at: float = field(default_factory=time.time)

    @property
    def available(self) -> bool:
        return self.cooldown_until <= time.time()


def _row_to_account(row: sqlite3.Row) -> Account:
    return Account(
        id=row["id"], provider=row["provider"], name=row["name"], secret=row["secret"],
        status=row["status"], last_error=row["last_error"] or "", failure_count=row["failure_count"],
        cooldown_until=row["cooldown_until"], last_used_at=row["last_used_at"], created_at=row["created_at"],
    )


def _normalize_secret(secret: str) -> str:
    """Accept either a raw userToken or DeepSeek localStorage's JSON wrapper."""
    value = (secret or "").strip()
    try:
        decoded = json.loads(value)
        if isinstance(decoded, dict) and isinstance(decoded.get("value"), str):
            value = decoded["value"].strip()
    except (json.JSONDecodeError, TypeError):
        pass
    if not value:
        raise ValueError("توکن خالی است")
    return value


def add_account(provider: str, name: str, secret: str) -> Account:
    with _lock:
        conn = _connect()
        try:
            normalized = _normalize_secret(secret)
            existing = conn.execute(
                "SELECT * FROM accounts WHERE provider=? AND secret=? LIMIT 1", (provider, normalized)
            ).fetchone()
            if existing:
                return _row_to_account(existing)
            acc = Account(id=uuid.uuid4().hex[:12], provider=provider, name=name or provider, secret=normalized, created_at=time.time())
            conn.execute(
                "INSERT INTO accounts (id, provider, name, secret, status, last_error, failure_count, cooldown_until, last_used_at, created_at) VALUES (?,?,?,?,?,?,?,?,?,?)",
                (acc.id, acc.provider, acc.name, acc.secret, acc.status, acc.last_error, acc.failure_count, acc.cooldown_until, acc.last_used_at, acc.created_at),
            )
            conn.commit()
            return acc
        finally:
            conn.close()


def list_accounts(provider: Optional[str] = None) -> List[Account]:
    conn = _connect()
    try:
        if provider:
            rows = conn.execute("SELECT * FROM accounts WHERE provider=? ORDER BY created_at", (provider,)).fetchall()
        else:
            rows = conn.execute("SELECT * FROM accounts ORDER BY created_at").fetchall()
        return [_row_to_account(r) for r in rows]
    finally:
        conn.close()


def get_account(account_id: str) -> Optional[Account]:
    conn = _connect()
    try:
        row = conn.execute("SELECT * FROM accounts WHERE id=?", (account_id,)).fetchone()
        return _row_to_account(row) if row else None
    finally:
        conn.close()


def pick_account(provider: str, preferred_account_id: Optional[str] = None) -> Optional[Account]:
    with _lock:
        conn = _connect()
        try:
            if preferred_account_id:
                row = conn.execute(
                    "SELECT * FROM accounts WHERE id=? AND provider=? AND status!='invalid'",
                    (preferred_account_id, provider),
                ).fetchone()
                if row:
                    preferred = _row_to_account(row)
                    if preferred.available:
                        conn.execute("UPDATE accounts SET last_used_at=? WHERE id=?", (time.time(), preferred.id))
                        conn.commit()
                        return preferred
            rows = conn.execute(
                "SELECT * FROM accounts WHERE provider=? AND status!='invalid' ORDER BY failure_count, last_used_at, created_at",
                (provider,),
            ).fetchall()
            for row in rows:
                acc = _row_to_account(row)
                if acc.available:
                    conn.execute("UPDATE accounts SET last_used_at=? WHERE id=?", (time.time(), acc.id))
                    conn.commit()
                    return acc
            return None
        finally:
            conn.close()


def remove_account(account_id: str) -> bool:
    with _lock:
        conn = _connect()
        try:
            cur = conn.execute("DELETE FROM accounts WHERE id=?", (account_id,))
            conn.execute("DELETE FROM conversations WHERE account_id=?", (account_id,))
            conn.commit()
            return cur.rowcount > 0
        finally:
            conn.close()


def mark_ok(account_id: str) -> None:
    with _lock:
        conn = _connect()
        try:
            conn.execute("UPDATE accounts SET status='ok', failure_count=0, last_error='' WHERE id=?", (account_id,))
            conn.commit()
        finally:
            conn.close()


def mark_failure(account_id: str, error: str, cooldown: float = 60.0, invalid: bool = False) -> None:
    with _lock:
        conn = _connect()
        try:
            status = "invalid" if invalid else "cooldown"
            cooldown_until = 0.0 if invalid else time.time() + cooldown
            conn.execute(
                "UPDATE accounts SET status=?, last_error=?, failure_count=failure_count+1, cooldown_until=? WHERE id=?",
                (status, error[:300], cooldown_until, account_id),
            )
            conn.commit()
        finally:
            conn.close()


def add_log(provider: str, model: str, status: str, latency_ms: int = 0, message: str = "", user_id: Optional[str] = None) -> None:
    with _lock:
        conn = _connect()
        try:
            conn.execute(
                "INSERT INTO logs (id, ts, provider, model, status, latency_ms, message, user_id) VALUES (?,?,?,?,?,?,?,?)",
                (uuid.uuid4().hex[:12], time.time(), provider, model, status, latency_ms, message[:500], user_id),
            )
            if user_id:
                conn.execute(
                    "UPDATE users SET request_count = request_count + 1, last_used_at = ? WHERE id=?",
                    (time.time(), user_id),
                )
            # فقط ۵۰۰ لاگ آخر نگه داشته می‌شود
            conn.execute(
                "DELETE FROM logs WHERE id NOT IN (SELECT id FROM logs ORDER BY ts DESC LIMIT 500)"
            )
            conn.commit()
        finally:
            conn.close()


def list_logs(limit: int = 100) -> List[dict]:
    conn = _connect()
    try:
        rows = conn.execute("SELECT * FROM logs ORDER BY ts DESC LIMIT ?", (limit,)).fetchall()
        return [dict(r) for r in rows]
    finally:
        conn.close()


@dataclass
class Conversation:
    id: str
    provider: str
    model: str
    account_id: Optional[str] = None
    upstream_session_id: Optional[str] = None
    title: str = ""
    user_id: Optional[str] = None
    created_at: float = field(default_factory=time.time)
    # وضعیتِ چتِ بالادستی: آخرین پیامِ دیپ‌سیک، و این‌که چند پیامِ غیرسیستمی تا الان فرستاده شده
    parent_message_id: Optional[int] = None
    sent_count: int = 0
    sent_hash: str = ""
    msg_count: int = 0  # تعداد درخواست‌های ثبت‌شده در این چت (برای چرخشِ خودکارِ چتِ واحد)


def save_conversation(conv: Conversation) -> None:
    with _lock:
        conn = _connect()
        try:
            conn.execute(
                "INSERT OR REPLACE INTO conversations (id, provider, account_id, upstream_session_id, model, title, user_id, created_at, parent_message_id, sent_count, sent_hash, msg_count) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)",
                (
                    conv.id, conv.provider, conv.account_id, conv.upstream_session_id, conv.model, conv.title,
                    conv.user_id, conv.created_at, conv.parent_message_id, conv.sent_count, conv.sent_hash, conv.msg_count,
                ),
            )
            conn.commit()
        finally:
            conn.close()


def archive_conversation(conv_id: str) -> Optional[str]:
    """چتِ فعلی را با یک شناسه‌ی بایگانی نگه می‌دارد تا شناسه‌ی اصلی برای چتِ تازه آزاد شود."""
    new_id = f"{conv_id}-archived-{int(time.time())}"
    with _lock:
        conn = _connect()
        try:
            cur = conn.execute("UPDATE conversations SET id=? WHERE id=?", (new_id, conv_id))
            conn.commit()
            return new_id if cur.rowcount else None
        finally:
            conn.close()


def get_conversation(conv_id: str) -> Optional[Conversation]:
    conn = _connect()
    try:
        row = conn.execute("SELECT * FROM conversations WHERE id=?", (conv_id,)).fetchone()
        if not row:
            return None
        return Conversation(**{k: row[k] for k in row.keys()})
    finally:
        conn.close()


def list_conversations() -> List[Conversation]:
    conn = _connect()
    try:
        rows = conn.execute("SELECT * FROM conversations ORDER BY created_at DESC").fetchall()
        return [Conversation(**{k: row[k] for k in row.keys()}) for row in rows]
    finally:
        conn.close()


def delete_conversation(conv_id: str) -> bool:
    with _lock:
        conn = _connect()
        try:
            cur = conn.execute("DELETE FROM conversations WHERE id=?", (conv_id,))
            conn.commit()
            return cur.rowcount > 0
        finally:
            conn.close()


@dataclass
class User:
    id: str
    name: str
    api_key: str
    active: bool = True
    request_count: int = 0
    last_used_at: float = 0.0
    created_at: float = field(default_factory=time.time)
    single_chat: bool = True


def _row_to_user(row: sqlite3.Row) -> User:
    return User(
        id=row["id"], name=row["name"], api_key=row["api_key"], active=bool(row["active"]),
        request_count=row["request_count"], last_used_at=row["last_used_at"], created_at=row["created_at"],
        single_chat=bool(row["single_chat"]),
    )


def add_user(name: str, api_key: str) -> User:
    with _lock:
        conn = _connect()
        try:
            user = User(id=uuid.uuid4().hex[:12], name=name or "user", api_key=api_key, created_at=time.time())
            conn.execute(
                "INSERT INTO users (id, name, api_key, active, request_count, last_used_at, created_at, single_chat) VALUES (?,?,?,?,?,?,?,1)",
                (user.id, user.name, user.api_key, 1, 0, 0.0, user.created_at),
            )
            conn.commit()
            return user
        finally:
            conn.close()


def list_users() -> List[User]:
    conn = _connect()
    try:
        rows = conn.execute("SELECT * FROM users ORDER BY created_at").fetchall()
        return [_row_to_user(r) for r in rows]
    finally:
        conn.close()


def get_user_by_api_key(api_key: str) -> Optional[User]:
    conn = _connect()
    try:
        row = conn.execute("SELECT * FROM users WHERE api_key=? AND active=1", (api_key,)).fetchone()
        return _row_to_user(row) if row else None
    finally:
        conn.close()


def set_user_single_chat(user_id: str, value: bool) -> bool:
    with _lock:
        conn = _connect()
        try:
            cur = conn.execute("UPDATE users SET single_chat=? WHERE id=?", (1 if value else 0, user_id))
            conn.commit()
            return cur.rowcount > 0
        finally:
            conn.close()


def remove_user(user_id: str) -> bool:
    with _lock:
        conn = _connect()
        try:
            cur = conn.execute("DELETE FROM users WHERE id=?", (user_id,))
            conn.commit()
            return cur.rowcount > 0
        finally:
            conn.close()


@dataclass
class CrmLead:
    id: str
    external_id: str = ""
    name: str = ""
    phone: str = ""
    product: str = ""
    segment: str = ""
    source: str = ""
    stage: str = ""
    notes: str = ""
    call_count: int = 0
    raw_json: str = ""
    analysis: Optional[str] = None
    score: Optional[int] = None
    imported_at: float = 0.0
    analyzed_at: Optional[float] = None


def _row_to_crm_lead(row: sqlite3.Row) -> CrmLead:
    return CrmLead(**{k: row[k] for k in row.keys()})


def add_crm_lead(**kwargs) -> CrmLead:
    """درج یا به‌روزرسانیِ یک لید بر اساسِ external_id — اگر قبلاً وارد شده باشد، فقط فیلدهای خام
    به‌روز می‌شوند و تحلیل/امتیازِ قبلی (اگر گرفته شده) دست‌نخورده می‌ماند، تا sync دوباره پاکش نکند."""
    with _lock:
        conn = _connect()
        try:
            external_id = kwargs.get("external_id") or ""
            existing = None
            if external_id:
                row = conn.execute("SELECT * FROM crm_leads WHERE external_id=?", (external_id,)).fetchone()
                existing = _row_to_crm_lead(row) if row else None
            lead = CrmLead(id=existing.id if existing else uuid.uuid4().hex[:12], imported_at=time.time(), **kwargs)
            conn.execute(
                """INSERT INTO crm_leads
                   (id, external_id, name, phone, product, segment, source, stage, notes, call_count, raw_json, imported_at)
                   VALUES (?,?,?,?,?,?,?,?,?,?,?,?)
                   ON CONFLICT(external_id) DO UPDATE SET
                     name=excluded.name, phone=excluded.phone, product=excluded.product, segment=excluded.segment,
                     source=excluded.source, stage=excluded.stage, notes=excluded.notes, call_count=excluded.call_count,
                     raw_json=excluded.raw_json""",
                (lead.id, lead.external_id, lead.name, lead.phone, lead.product, lead.segment, lead.source,
                 lead.stage, lead.notes, lead.call_count, lead.raw_json, lead.imported_at),
            )
            conn.commit()
            return lead
        finally:
            conn.close()


def list_crm_leads() -> List[CrmLead]:
    conn = _connect()
    try:
        rows = conn.execute("SELECT * FROM crm_leads ORDER BY imported_at DESC").fetchall()
        return [_row_to_crm_lead(r) for r in rows]
    finally:
        conn.close()


def get_crm_lead(lead_id: str) -> Optional[CrmLead]:
    conn = _connect()
    try:
        row = conn.execute("SELECT * FROM crm_leads WHERE id=?", (lead_id,)).fetchone()
        return _row_to_crm_lead(row) if row else None
    finally:
        conn.close()


def save_crm_lead_analysis(lead_id: str, analysis: str, score: Optional[int]) -> None:
    with _lock:
        conn = _connect()
        try:
            conn.execute(
                "UPDATE crm_leads SET analysis=?, score=?, analyzed_at=? WHERE id=?",
                (analysis, score, time.time(), lead_id),
            )
            conn.commit()
        finally:
            conn.close()


def remove_crm_lead(lead_id: str) -> bool:
    with _lock:
        conn = _connect()
        try:
            cur = conn.execute("DELETE FROM crm_leads WHERE id=?", (lead_id,))
            conn.commit()
            return cur.rowcount > 0
        finally:
            conn.close()


@dataclass
class CrmConnection:
    base_url: str
    username: str
    password: str
    auto_sync_minutes: int = 0
    last_sync_at: float = 0.0
    last_sync_status: str = ""
    last_sync_count: int = 0
    updated_at: float = 0.0


def set_crm_connection(base_url: str, username: str, password: str, auto_sync_minutes: int = 0) -> None:
    with _lock:
        conn = _connect()
        try:
            conn.execute(
                """INSERT INTO crm_connection (id, base_url, username, password, auto_sync_minutes, updated_at)
                   VALUES (1,?,?,?,?,?)
                   ON CONFLICT(id) DO UPDATE SET base_url=excluded.base_url, username=excluded.username,
                     password=excluded.password, auto_sync_minutes=excluded.auto_sync_minutes, updated_at=excluded.updated_at""",
                (base_url, username, password, auto_sync_minutes, time.time()),
            )
            conn.commit()
        finally:
            conn.close()


def get_crm_connection() -> Optional[CrmConnection]:
    conn = _connect()
    try:
        row = conn.execute("SELECT * FROM crm_connection WHERE id=1").fetchone()
        if not row:
            return None
        d = {k: row[k] for k in row.keys()}
        d.pop("id", None)
        return CrmConnection(**d)
    finally:
        conn.close()


def update_crm_sync_result(status: str, count: int) -> None:
    with _lock:
        conn = _connect()
        try:
            conn.execute(
                "UPDATE crm_connection SET last_sync_at=?, last_sync_status=?, last_sync_count=? WHERE id=1",
                (time.time(), status, count),
            )
            conn.commit()
        finally:
            conn.close()


def clear_crm_connection() -> None:
    with _lock:
        conn = _connect()
        try:
            conn.execute("DELETE FROM crm_connection WHERE id=1")
            conn.commit()
        finally:
            conn.close()


init_db()
