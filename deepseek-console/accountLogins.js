'use strict';
/**
 * accountLogins.js — ورودِ خودکارِ حساب‌هایِ DeepSeek و تازه‌کردنِ توکنِ gateway (قانونِ کاربر ۲۰۲۶-۱۰-۰۷)
 *
 * جریان: کاربر ایمیل/رمزِ هر حساب را فقط در همین کنسول (روی همین PC) وارد می‌کند. وقتی gateway می‌گوید توکنِ حساب
 * نامعتبر است (یا کاربر دکمهٔ «تازه‌سازی» را بزند)، کنسول از همین PC به DeepSeek وارد می‌شود، توکنِ تازه می‌گیرد و فقط
 * «توکن» را با PUT به SmartBot/gateway می‌فرستد. رمز هرگز به هاست نمی‌رود و هرگز به مرورگر برنمی‌گردد.
 *
 * ذخیره‌سازی: .account-logins.json — رمز با DPAPIِ ویندوز (CurrentUser) رمزنگاری می‌شود؛ فقط همین کاربرِ ویندوز می‌تواند
 * بازش کند (کپیِ فایل روی کامپیوترِ دیگر بی‌فایده است). ایمیل/موبایل متن‌ساده است.
 */
const fs = require('fs');
const path = require('path');
const https = require('https');
const crypto = require('crypto');
const { execFile } = require('child_process');

const LOGIN_HOST = 'chat.deepseek.com';
const LOGIN_PATH = '/api/v0/users/login';
// همان هدرهایی که gateway هاست (deepseek_client.py) با آن‌ها کار می‌کند
const BASE_HEADERS = {
  Accept: '*/*', Referer: 'https://chat.deepseek.com/', Origin: 'https://chat.deepseek.com',
  'x-client-platform': 'web', 'x-client-version': '2.0.2', 'x-app-version': '2.0.2',
  'x-client-locale': 'zh_CN', 'x-client-timezone-offset': '28800', 'Content-Type': 'application/json',
};
const DEFAULT_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';
const INVALID_RE = /invalid token|authorization failed|40003|forbidden|401|توکن.*نامعتبر|نامعتبر/i;

// ── رمزنگاری با DPAPI (از طریق PowerShell؛ داده از stdin می‌آید، نه از آرگومانِ خط فرمان) ──
function dpapi(mode, b64) {
  const script = "$ErrorActionPreference='Stop';Add-Type -AssemblyName System.Security;" +
    "$in=[Console]::In.ReadToEnd().Trim();$b=[Convert]::FromBase64String($in);" +
    (mode === 'protect'
      ? "$o=[Security.Cryptography.ProtectedData]::Protect($b,$null,'CurrentUser')"
      : "$o=[Security.Cryptography.ProtectedData]::Unprotect($b,$null,'CurrentUser')") +
    ";[Console]::Out.Write([Convert]::ToBase64String($o))";
  return new Promise((resolve, reject) => {
    const child = execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script],
      { windowsHide: true, timeout: 20000, maxBuffer: 1 << 20 }, (err, stdout) => err ? reject(new Error('رمزنگاریِ DPAPI ناموفق بود')) : resolve(String(stdout).trim()));
    child.stdin.end(b64);
  });
}
const dpapiEncrypt = async plain => dpapi('protect', Buffer.from(String(plain), 'utf8').toString('base64'));
const dpapiDecrypt = async blob => Buffer.from(await dpapi('unprotect', blob), 'base64').toString('utf8');

function maskIdentifier(id) {
  const s = String(id || '');
  const at = s.indexOf('@');
  if (at >= 1) return s[0] + '***' + s.slice(at);
  return s.length > 4 ? s.slice(0, 2) + '***' + s.slice(-2) : '***';
}

// ── ورود به DeepSeek؛ هرگز رمز یا توکن را لاگ نمی‌کند ──
function loginDeepSeek({ identifier, password, areaCode }, opts = {}) {
  const isEmail = String(identifier).includes('@');
  const body = JSON.stringify({
    email: isEmail ? identifier : '', mobile: isEmail ? '' : String(identifier).replace(/\D/g, ''),
    password, area_code: isEmail ? '' : String(areaCode || ''),
    device_id: crypto.randomBytes(32).toString('base64'), os: 'web',
  });
  const request = opts.request || ((options, cb) => https.request(options, cb));
  return new Promise(resolve => {
    const req = request({
      hostname: LOGIN_HOST, path: LOGIN_PATH, method: 'POST', timeout: 30000,
      headers: { ...BASE_HEADERS, 'User-Agent': opts.userAgent || DEFAULT_UA, 'Content-Length': Buffer.byteLength(body) },
    }, res => {
      let raw = ''; res.setEncoding('utf8'); res.on('data', c => { if (raw.length < 1e6) raw += c; });
      res.on('end', () => {
        let d = null; try { d = JSON.parse(raw); } catch {}
        if (!d) return resolve({ ok: false, message: `پاسخِ ورود قابل‌خواندن نبود (HTTP ${res.statusCode})` + (/captcha|verify|challenge|cloudflare/i.test(raw) ? ' — احتمالاً captcha/تأییدِ انسان لازم است' : '') });
        const bizCode = d.data && d.data.biz_code;
        if (res.statusCode !== 200 || d.code !== 0 || (bizCode !== undefined && bizCode !== 0)) {
          const msg = d.msg || (d.data && d.data.biz_msg) || `HTTP ${res.statusCode}`;
          const susp = String(msg).match(/suspend(?:ed)?[^.]*?until\s+([A-Za-z]+ \d{1,2}, \d{4}[^.]*?\d{1,2}:\d{2})/i);
          if (/suspend|violation of user polic/i.test(String(msg))) return resolve({ ok: false, suspended: true, suspendedUntil: susp ? Date.parse(susp[1]) : NaN, message: 'حسابِ DeepSeek معلق شده است: ' + String(msg).slice(0, 220) });
          return resolve({ ok: false, message: 'ورود رد شد: ' + String(msg).slice(0, 200) + (/captcha|verif|human/i.test(JSON.stringify(d)) ? ' — captcha/تأییدِ انسان' : '') });
        }
        const token = (d.data && d.data.biz_data && d.data.biz_data.user && d.data.biz_data.user.token) || (d.data && d.data.user && d.data.user.token);
        if (!token || String(token).length < 10) return resolve({ ok: false, message: 'ورود موفق بود ولی توکن در پاسخ پیدا نشد (ساختارِ پاسخِ DeepSeek عوض شده؟)' });
        resolve({ ok: true, token: String(token) });
      });
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', e => resolve({ ok: false, message: 'اتصال به DeepSeek برقرار نشد: ' + e.message }));
    req.end(body);
  });
}

module.exports = function createAccountLogins(deps) {
  const { baseDir, callHost, getState, json, readBody, isLoopback, isLocalOrigin } = deps;
  const log = deps.log || (() => {});
  const encrypt = deps.encrypt || dpapiEncrypt, decrypt = deps.decrypt || dpapiDecrypt;
  const login = deps.login || loginDeepSeek;
  const now = deps.now || (() => Date.now());
  const FILE = deps.file || path.join(baseDir, '.account-logins.json');
  const CHECK_EVERY_MS = deps.checkEveryMs || 10 * 60 * 1000;
  const BACKOFF_MS = 30 * 60 * 1000, PAUSE_AFTER = 3, PAUSE_MS = 12 * 3600 * 1000;
  let busy = false, timer = null;

  function load() { try { const s = JSON.parse(fs.readFileSync(FILE, 'utf8')); return s && s.accounts ? s : { accounts: {} }; } catch { return { accounts: {} }; } }
  function save(store) {
    fs.writeFileSync(FILE, JSON.stringify(store, null, 2), { mode: 0o600 });
    if (process.platform === 'win32' && !deps.file) {   // دسترسیِ فایل فقط برایِ کاربرِ فعلی (best-effort)
      try { execFile('icacls', [FILE, '/inheritance:r', '/grant:r', (process.env.USERNAME || 'Users') + ':(F)'], { windowsHide: true }, () => {}); } catch {}
    }
  }
  const publicView = (id, a) => ({
    id, name: a.name || '', identifierMasked: maskIdentifier(a.identifier), kind: String(a.identifier).includes('@') ? 'email' : 'mobile',
    hasPassword: !!a.passwordEnc, lastRefreshAt: a.lastRefreshAt || null, lastOkAt: a.lastOkAt || null,
    lastError: a.lastError || '', failures: a.failures || 0, suspended: !!a.suspended && !!(a.pausedUntil && a.pausedUntil > now()), pausedUntil: a.pausedUntil && a.pausedUntil > now() ? a.pausedUntil : null,
  });

  async function pushToken(accountId, token) {
    const st = getState();
    if (!st.token) return { ok: false, message: 'ابتدا در کنسول با ادمینِ SmartBot وارد شو (نشستِ ادمین لازم است)' };
    const r = await callHost('PUT', '/api/settings/deepseek/gateway/accounts/' + encodeURIComponent(accountId) + '/secret', { secret: token }, st.token);
    if (r.status === 401) return { ok: false, message: 'نشستِ ادمینِ SmartBot منقضی شده؛ دوباره وارد کنسول شو' };
    if (!r.data || r.data.success === false || r.status >= 400) return { ok: false, message: (r.data && r.data.message) ? String(r.data.message).slice(0, 200) : 'gateway توکن را نپذیرفت (HTTP ' + r.status + ')' };
    return { ok: true, status: r.data.data && r.data.data.status, lastError: r.data.data && r.data.data.last_error };
  }

  // ورود + (اختیاری) فرستادنِ توکن؛ در شکست، توکنِ قبلیِ gateway دست‌نخورده می‌ماند
  async function attempt(accountId, { push }) {
    const store = load(); const a = store.accounts[accountId];
    if (!a || !a.passwordEnc) return { ok: false, message: 'برایِ این حساب رمزی ذخیره نشده' };
    let password;
    try { password = await decrypt(a.passwordEnc); } catch { return { ok: false, message: 'رمزِ ذخیره‌شده با این کاربرِ ویندوز باز نشد؛ دوباره وارد کن' }; }
    const r = await login({ identifier: a.identifier, password, areaCode: a.areaCode });
    password = null;
    const t = now();
    if (!r.ok) {
      a.lastError = r.message; a.failures = (a.failures || 0) + 1; a.lastRefreshAt = t;
      a.nextAttemptAfter = t + BACKOFF_MS; if (a.failures >= PAUSE_AFTER) a.pausedUntil = t + PAUSE_MS;
      if (r.suspended) {   // حسابِ معلق: تا پایانِ تعلیق (+۱ ساعت) هیچ ورودِ خودکاری نزن؛ تکرارِ ورود فقط وضع را بدتر می‌کند
        const until = Number.isFinite(r.suspendedUntil) && r.suspendedUntil > t ? r.suspendedUntil + 3600 * 1000 : t + 24 * 3600 * 1000;
        a.pausedUntil = Math.max(a.pausedUntil || 0, until); a.suspended = true;
      }
      save(store); log('[account-logins] ورود ناموفق برایِ ' + accountId + ': ' + r.message);
      return { ok: false, message: r.message };
    }
    if (!push) { a.lastError = ''; save(store); return { ok: true, message: 'ورود موفق بود (توکن فرستاده نشد؛ فقط آزمایش)' }; }
    const p = await pushToken(accountId, r.token);
    if (!p.ok) { a.lastError = p.message; save(store); return { ok: false, message: p.message }; }
    a.lastError = ''; a.failures = 0; a.pausedUntil = 0; a.nextAttemptAfter = 0; a.suspended = false; a.lastRefreshAt = t; a.lastOkAt = t; save(store);
    log('[account-logins] توکنِ ' + accountId + ' تازه شد؛ وضعیتِ gateway: ' + p.status);
    return { ok: true, message: 'توکن تازه شد و به gateway فرستاده شد', status: p.status, lastError: p.lastError || '' };
  }

  // بررسیِ دوره‌ای: فقط وقتی gateway «توکن نامعتبر» نشان می‌دهد و رمز ذخیره شده است
  async function checkOnce() {
    if (busy) return { skipped: 'busy' };
    const st = getState(); if (!st.token) return { skipped: 'no-admin-session' };
    busy = true;
    try {
      const r = await callHost('GET', '/api/settings/deepseek/gateway/status', null, st.token);
      const accounts = (r.data && r.data.data && r.data.data.accounts) || [];
      const store = load(); const done = [];
      for (const acc of accounts) {
        const cred = store.accounts[acc.id]; if (!cred || !cred.passwordEnc) continue;
        if (acc.status === 'ok' || !INVALID_RE.test(String(acc.last_error || ''))) continue;
        if ((cred.nextAttemptAfter || 0) > now() || (cred.pausedUntil || 0) > now()) continue;
        const res = await attempt(acc.id, { push: true }); done.push({ id: acc.id, ok: res.ok });
        await new Promise(x => setTimeout(x, 3000));   // فاصله بینِ ورودها (ضدِ فعال‌شدنِ ضدربات)
      }
      return { checked: accounts.length, refreshed: done };
    } catch (e) { return { error: e.message }; } finally { busy = false; }
  }

  const b_force = url => url.searchParams.get('force') === '1';
  async function handle(req, res, url) {
    const m = url.pathname.match(/^\/api\/logins(?:\/([^/]+)(?:\/(test|refresh))?)?$/);
    if (!m) return json(res, 404, { success: false, message: 'مسیر ناشناخته' });
    const id = m[1] ? decodeURIComponent(m[1]) : null, action = m[2] || null;
    if (req.method === 'GET' && !id) { const s = load(); return json(res, 200, { success: true, data: Object.entries(s.accounts).map(([k, v]) => publicView(k, v)) }); }
    // هر چیزی که با رمز کار دارد فقط از خودِ همین PC و همین صفحه
    if (!isLoopback(req) || !isLocalOrigin(req)) return json(res, 403, { success: false, message: 'این عملیات فقط از خودِ کامپیوترِ کنسول مجاز است' });
    if (!id) return json(res, 405, { success: false, message: 'روش نامعتبر' });
    if (req.method === 'PUT' && !action) {
      let b; try { b = JSON.parse((await readBody(req)) || '{}'); } catch { return json(res, 400, { success: false, message: 'بدنهٔ درخواست نامعتبر است' }); }
      const store = load(); const a = store.accounts[id] || {};
      const identifier = String(b.identifier || '').trim() || a.identifier || '';   // برایِ عوضِ فقط رمز، ایمیلِ ذخیره‌شده حفظ می‌شود
      if (!identifier || identifier.length > 120) return json(res, 400, { success: false, message: 'ایمیل یا شمارهٔ موبایل لازم است' });
      const password = typeof b.password === 'string' ? b.password : '';
      if (!password && !a.passwordEnc) return json(res, 400, { success: false, message: 'رمز لازم است' });
      if (password.length > 200) return json(res, 400, { success: false, message: 'رمز بیش از حد طولانی است' });
      const next = { ...a, name: String(b.name || a.name || '').slice(0, 60), identifier, areaCode: String(b.areaCode || a.areaCode || '').slice(0, 8) };
      if (password) { try { next.passwordEnc = await encrypt(password); } catch (e) { return json(res, 500, { success: false, message: e.message }); } }
      if (password || a.identifier !== identifier) { next.failures = 0; next.pausedUntil = 0; next.nextAttemptAfter = 0; next.lastError = ''; }
      store.accounts[id] = next; save(store);
      return json(res, 200, { success: true, data: publicView(id, next) });
    }
    if (req.method === 'DELETE' && !action) { const store = load(); delete store.accounts[id]; save(store); return json(res, 200, { success: true }); }
    if (req.method === 'POST' && (action === 'test' || action === 'refresh')) {
      const cur = load().accounts[id];
      if (cur && cur.suspended && cur.pausedUntil > now() && b_force(url) !== true) return json(res, 423, { success: false, message: 'این حساب در DeepSeek معلق شده است؛ تا ' + new Date(cur.pausedUntil).toLocaleString('fa-IR') + ' ورود زدن فایده‌ای ندارد و ممکن است وضع را بدتر کند. اگر مطمئنی، با ?force=1 دوباره بزن.' });
      if (busy) return json(res, 409, { success: false, message: 'یک ورودِ دیگر در جریان است؛ چند ثانیه بعد دوباره امتحان کن' });
      busy = true;
      try { const r = await attempt(id, { push: action === 'refresh' }); return json(res, r.ok ? 200 : 502, { success: r.ok, message: r.message, data: r.ok ? { status: r.status || null, lastError: r.lastError || '' } : undefined }); }
      finally { busy = false; }
    }
    return json(res, 405, { success: false, message: 'روش نامعتبر' });
  }

  function start() { if (timer) return; timer = setInterval(() => { checkOnce().then(r => { if (r.refreshed && r.refreshed.length) log('[account-logins] بررسیِ دوره‌ای: ' + JSON.stringify(r.refreshed)); }); }, CHECK_EVERY_MS); timer.unref && timer.unref(); }
  return { handle, start, checkOnce, attempt, _load: load };
};
module.exports.loginDeepSeek = loginDeepSeek;
module.exports.dpapiEncrypt = dpapiEncrypt;
module.exports.dpapiDecrypt = dpapiDecrypt;
module.exports.maskIdentifier = maskIdentifier;
