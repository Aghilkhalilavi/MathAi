'use strict';
/**
 * hostLogin.js — ورودِ خودکارِ کنسولِ ۴۱۰۰ به SmartBot (تا مغز «همیشه لاگین» بماند)
 *
 * مشکل: توکنِ ورود فقط در حافظه است؛ با ری‌استارتِ کنسول یا انقضا (۴۰۱) مغز از کار می‌افتد تا کسی دستی وارد شود.
 * راه‌حل (هم‌الگو با accountLogins.js و قانونِ کاربر: رمز فقط روی همین PC): کاربر یک‌بار نام‌کاربری/رمزِ SmartBot را
 * خودش ثبت می‌کند (set-host-login.ps1 یا PUT /api/host-login از همین رایانه)؛ رمز با DPAPIِ ویندوز (CurrentUser) رمزنگاری
 * و در .host-login.json ذخیره می‌شود. کنسول هنگامِ شروع، هر ۴۵ ثانیه (اگر توکن نیست) و هر ۵ دقیقه (اعتبارسنجیِ توکن)
 * خودش وارد می‌شود. رمز هرگز لاگ نمی‌شود، به مرورگر برنمی‌گردد و به جایی جز خودِ سایتِ SmartBot نمی‌رود.
 * ورودِ ناموفق بیش از ۵ بار پشتِ‌سرهم ← توقف (جلوگیری از قفل‌شدنِ حساب) تا رمزِ تازه ثبت شود. خطایِ شبکه به حساب نمی‌آید.
 */
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');

const FILE = path.join(__dirname, '.host-login.json');
const MAX_BAD = 5;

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
const enc = async plain => dpapi('protect', Buffer.from(String(plain), 'utf8').toString('base64'));
const dec = async blob => Buffer.from(await dpapi('unprotect', blob), 'base64').toString('utf8');

module.exports = function createHostLogin({ callHost, getState, json, readBody, isLoopback, isLocalOrigin, log = console.log }) {
  const st = { lastOk: null, lastErr: null, attempts: 0, bad: 0, busy: false, lastCheck: 0 };
  const load = () => { try { return JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch { return null; } };
  const status = () => { const c = load(); return { configured: !!(c && c.password), user: c ? c.username : null, host: c ? c.host : null, lastOk: st.lastOk, lastErr: st.lastErr, attempts: st.attempts, paused: st.bad >= MAX_BAD }; };

  async function login(force = false) {
    const c = load(); const state = getState();
    if (!c || !c.password || st.busy) return { ok: false, message: 'ثبت نشده' };
    if (st.bad >= MAX_BAD && !force) return { ok: false, message: 'متوقف (رمز نادرست؟)' };
    st.busy = true; st.attempts++;
    try {
      const password = await dec(c.password);
      const r = await callHost('POST', '/api/auth/login', { username: c.username, password }, null, c.host || state.host);
      const token = r.data && r.data.success && r.data.data && r.data.data.token;
      if (!token) {
        const bad = r.status === 401 || r.status === 403 || (r.data && r.data.success === false);
        st.lastErr = (r.data && r.data.message) || ('HTTP ' + r.status);
        if (bad) st.bad++;
        log(`[host-login] ورود ناموفق (${st.lastErr})${st.bad >= MAX_BAD ? ' — متوقف شد؛ رمزِ تازه ثبت کنید' : ''}`);
        return { ok: false, message: st.lastErr };
      }
      state.token = token; state.user = c.username; if (c.host) state.host = c.host;
      st.bad = 0; st.lastErr = null; st.lastOk = new Date().toISOString(); st.lastCheck = Date.now();
      log('[host-login] ورودِ خودکار به SmartBot انجام شد');
      return { ok: true };
    } catch (e) { st.lastErr = String(e.message || e).slice(0, 120); return { ok: false, message: st.lastErr }; }      // خطایِ شبکه: به شمارندهٔ رمزِ نادرست اضافه نمی‌شود
    finally { st.busy = false; }
  }

  // توکن هست ولی ممکن است منقضی شده باشد؛ هر ۵ دقیقه با یک درخواستِ سبک امتحان می‌شود
  async function validate() {
    const state = getState(); if (!state.token) return;
    try {
      const r = await callHost('GET', '/api/settings/deepseek/gateway/status', null, state.token, state.host, 20000);
      if (r.status === 401) { state.token = null; state.user = null; log('[host-login] توکن منقضی شده بود'); }
    } catch { /* شبکه؛ دفعه‌یِ بعد */ }
    st.lastCheck = Date.now();
  }
  async function tick() {
    const state = getState();
    if (!state.token) await login();
    else if (Date.now() - st.lastCheck > 5 * 60000) { await validate(); if (!getState().token) await login(); }
  }
  function kick() { setTimeout(() => { login().catch(() => {}); }, 500); }      // پس از ۴۰۱: فوراً دوباره
  function start() { setTimeout(() => tick().catch(() => {}), 3000); const t = setInterval(() => tick().catch(() => {}), 45000); if (t.unref) t.unref(); }

  async function handle(req, res, url) {
    if (req.method === 'GET') return json(res, 200, { success: true, ...status() });
    if (!isLoopback(req) || !isLocalOrigin(req)) return json(res, 403, { success: false, message: 'فقط از خودِ همین رایانه' });
    if (req.method === 'DELETE') { try { fs.unlinkSync(FILE); } catch { /* نبود */ } st.bad = 0; st.lastErr = null; return json(res, 200, { success: true, ...status() }); }
    if (req.method === 'PUT' || req.method === 'POST') {
      let b = {}; try { b = JSON.parse((await readBody(req)) || '{}'); } catch { return json(res, 400, { success: false, message: 'JSON نامعتبر' }); }
      const username = String(b.username || '').trim(), password = String(b.password || '');
      if (!username || !password) return json(res, 400, { success: false, message: 'نام‌کاربری و رمز لازم است' });
      const host = b.host ? String(b.host).trim().replace(/\/+$/, '') : getState().host;
      fs.writeFileSync(FILE, JSON.stringify({ host, username, password: await enc(password), savedAt: new Date().toISOString() }), { mode: 0o600 });
      st.bad = 0; st.lastErr = null;
      const r = await login(true);
      return json(res, r.ok ? 200 : 401, { success: r.ok, message: r.ok ? 'ثبت شد و وارد شد' : 'ثبت شد ولی ورود ناموفق: ' + r.message, ...status() });
    }
    return json(res, 405, { success: false });
  }
  return { handle, start, kick, status, login };
};
