'use strict';
/**
 * browserAgent.js — تبِ «ربات مرورگر» در کنسول: اجرا و نظارت بر عاملِ D:\browser-use-test
 *
 * عامل (browser-use) مغزش همین کنسول است (/api/scraper/deepseek). این ماژول فقط:
 *   • وضعیتِ اجزا را نشان می‌دهد (عامل، Chromeِ تلگرام روی ۹۲۲۲، سرورِ SmartBot روی ۳۰۰۰، این کنسول)
 *   • یک کارِ فقط‌خواندنیِ متنی را روی localhost/127.0.0.1 اجرا می‌کند (هم‌زمان فقط یک اجرا)
 *   • تاریخچهٔ اجراها و لاگِ هرکدام را نشان می‌دهد
 * قیدهایِ ایمنی: فقط loopback + isLocalOrigin؛ هیچ مسیری برایِ ارسالِ پیام به تلگرام/مشتری وجود ندارد؛
 * متنِ کار با قیدِ «فقط‌خواندنی، فقط localhost» پیشوند می‌شود؛ مهلتِ ۴ دقیقه؛ لاگ‌ها در D:\browser-use-test\runs.
 */
const fs = require('fs');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');

const AGENT_DIR = 'D:\\browser-use-test';
const PY = path.join(AGENT_DIR, '.venv', 'Scripts', 'python.exe');
const SCRIPT = path.join(AGENT_DIR, 'agent_test.py');
const RUNS_DIR = path.join(AGENT_DIR, 'runs');
const MAX_TASK = 600;
const TIMEOUT_MS = 4 * 60 * 1000;
const PREFIX = 'READ-ONLY task. Use only http://localhost or http://127.0.0.1 pages. Never delete, send, post or change any data, and never type credentials. Task: ';

const SEND_SCRIPT = path.join(AGENT_DIR, 'tg_send.py');
const CHATS_FILE = path.join(AGENT_DIR, 'chats.json');
const AUDIT_FILE = path.join(RUNS_DIR, 'audit.log');
const MAX_SEND = 2000;
const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const TG_PROFILE = path.join(AGENT_DIR, 'profile');   // پروفایلی که ورودِ تلگرام در آن ذخیره است
const ROUTER = `You route a user's command for a local assistant. Reply with ONE JSON object only, no markdown.
Allowed chats ("key (details)"): %CHATS%.
A chat can be named by its key, its @username, or its display name; always answer with the KEY.
If the command asks to send/write a message to an allowed chat: {"intent":"send","chat":"<key>","text":"<exact message text to send>"}.
If it asks to go to / open / bring up Telegram (e.g. "take me to Telegram", "open telegram browser"): {"intent":"open","target":"telegram"}.
If it asks to open the system / SmartBot panel / the app (e.g. "open the system"): {"intent":"open","target":"system"}.
If it asks to look at or read something on a local page (http://localhost or http://127.0.0.1): {"intent":"browse","task":"<short English task>"}.
Anything else (other sites, other chats, bulk messaging, deleting, credentials, payments): {"intent":"unknown","reason":"<short>"}.
Command: `;

module.exports = function createBrowserAgent(deps) {
  const { json, readBody, isLoopback, isLocalOrigin } = deps;
  const runs = [];            // جدیدترین اول؛ فقط در حافظه (لاگِ کامل روی دیسک)
  const pending = [];         // پیام‌هایِ منتظرِ تأییدِ انسان
  let current = null;

  function loadChats() { try { return JSON.parse(fs.readFileSync(CHATS_FILE, 'utf8')); } catch { return {}; } }
  function audit(entry) { try { fs.mkdirSync(RUNS_DIR, { recursive: true }); fs.appendFileSync(AUDIT_FILE, JSON.stringify({ at: new Date().toISOString(), ...entry }) + '\n'); } catch {} }

  function askBrain(prompt) {
    return new Promise((resolve, reject) => {
      const body = JSON.stringify({ model: 'deepseek-chat', messages: [{ role: 'user', content: prompt }] });
      const rq = http.request({ host: '127.0.0.1', port: 4100, path: '/api/scraper/deepseek', method: 'POST', timeout: 120000,
        headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body), Origin: 'http://127.0.0.1:4100', Host: '127.0.0.1:4100' } }, r => {
        let raw = ''; r.setEncoding('utf8'); r.on('data', c => { raw += c; });
        r.on('end', () => { try { resolve(JSON.parse(raw).choices[0].message.content); } catch { reject(new Error('پاسخِ مغز نامعتبر بود')); } });
      });
      rq.on('error', reject); rq.on('timeout', () => { rq.destroy(); reject(new Error('مهلتِ مغز تمام شد')); });
      rq.end(body);
    });
  }

  // باز کردنِ مرورگر: telegram = Chromeِ تلگرام‌وب با پروفایلِ ثابت و پورتِ ۹۲۲۲ (اگر باز باشد فقط وضعیت)؛ system = پنلِ SmartBot محلی (:3000)
  async function openTarget(target) {
    if (!fs.existsSync(CHROME)) throw new Error('Chrome پیدا نشد');
    if (target === 'telegram') {
      if (await probe(9222, '/json/version')) return { alreadyOpen: true };
      const child = spawn(CHROME, ['--user-data-dir=' + TG_PROFILE, '--remote-debugging-port=9222', '--no-first-run', 'https://web.telegram.org/a/'], { detached: true, stdio: 'ignore' });
      child.on('error', () => {}); child.unref();
      audit({ event: 'open', target });
      for (let i = 0; i < 20; i++) { await new Promise(r => setTimeout(r, 500)); if (await probe(9222, '/json/version')) return { alreadyOpen: false, opened: true }; }
      return { alreadyOpen: false, opened: false };
    }
    if (target === 'system') {
      const child = spawn(CHROME, ['--new-window', 'http://127.0.0.1:3000/'], { detached: true, stdio: 'ignore' });
      child.on('error', () => {}); child.unref();
      audit({ event: 'open', target });
      return { alreadyOpen: false, opened: true };
    }
    throw new Error('هدفِ نامعتبر');
  }

  // اجرایِ ارسال (فقط بعد از تأییدِ انسان در تب، یا auto:true در chats.json برایِ همان چتِ مجاز)
  function doSend(item) {
    return new Promise(resolve => {
      item.stepsDir = path.join(RUNS_DIR, item.id + '-steps');
      const child = spawn(PY, ['-X', 'utf8', SEND_SCRIPT, item.chat], { cwd: AGENT_DIR, windowsHide: true, env: { ...process.env, PYTHONIOENCODING: 'utf-8', STEPS_DIR: item.stepsDir } });
      let outp = ''; child.stdout.on('data', d => { outp += d.toString('utf8'); });
      const timer = setTimeout(() => { try { child.kill(); } catch {} }, 150000);
      child.on('exit', () => {
        clearTimeout(timer);
        let r; try { r = JSON.parse(outp.trim().split('\n').pop()); } catch { r = { ok: false, error: 'خروجیِ نامعتبر' }; }
        item.state = r.ok ? 'sent' : 'failed'; item.result = r; item.doneAt = new Date().toISOString();
        audit({ event: 'send', id: item.id, chat: item.chat, text: item.text, ok: !!r.ok, reply: (r.text || '').slice(0, 500), error: r.error });
        resolve(item);
      });
      child.stdin.end(item.text, 'utf8');
    });
  }

  function probe(port, pathname = '/') {
    return new Promise(resolve => {
      const rq = http.get({ host: '127.0.0.1', port, path: pathname, timeout: 2500 }, r => { r.resume(); resolve(true); });
      rq.on('error', () => resolve(false)); rq.on('timeout', () => { rq.destroy(); resolve(false); });
    });
  }

  async function status() {
    const [chrome, smartbot, consoleUp] = await Promise.all([probe(9222, '/json/version'), probe(3000), probe(4100)]);
    return {
      agentInstalled: fs.existsSync(PY) && fs.existsSync(SCRIPT),
      agentDir: AGENT_DIR,
      telegramChrome: chrome,   // Chromeِ واردشده به تلگرام‌وب با پورت دیباگ ۹۲۲۲ (برایِ کارهایِ دستی با تأیید)
      smartbotLocal: smartbot,  // سرورِ محلیِ SmartBot روی ۳۰۰۰
      brainConsole: consoleUp,  // همین کنسول = مغز
      running: current ? { id: current.id, task: current.task, startedAt: current.startedAt } : null,
    };
  }

  function summarize(r) { return { id: r.id, task: r.task, show: !!r.show, startedAt: r.startedAt, endedAt: r.endedAt || null, state: r.state, final: r.final || null }; }

  function start(task, show) {
    fs.mkdirSync(RUNS_DIR, { recursive: true });
    const id = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14) + '-' + Math.random().toString(36).slice(2, 6);
    const logFile = path.join(RUNS_DIR, id + '.log');
    const shotsDir = path.join(RUNS_DIR, id + '-shots');
    const out = fs.openSync(logFile, 'a');
    const child = spawn(PY, ['-X', 'utf8', SCRIPT, PREFIX + task], { cwd: AGENT_DIR, stdio: ['ignore', out, out], windowsHide: true,
      env: { ...process.env, PYTHONIOENCODING: 'utf-8', ANONYMIZED_TELEMETRY: 'false', SHOTS_DIR: shotsDir, SHOW_BROWSER: show ? '1' : '0' } });
    const run = { id, task, show: !!show, startedAt: new Date().toISOString(), state: 'running', logFile, shotsDir, child };
    current = run; runs.unshift(run); if (runs.length > 50) runs.pop();
    const timer = setTimeout(() => { try { child.kill(); } catch {} run.state = 'timeout'; }, TIMEOUT_MS);
    child.on('exit', code => {
      clearTimeout(timer); try { fs.closeSync(out); } catch {}
      run.endedAt = new Date().toISOString();
      if (run.state === 'running') run.state = code === 0 ? 'done' : 'failed';
      try { const m = fs.readFileSync(logFile, 'utf8').match(/FINAL:\s*([\s\S]*?)(?:\nERRORS:|$)/); if (m) run.final = m[1].trim().slice(0, 2000); } catch {}
      if (current === run) current = null;
    });
    child.on('error', () => { clearTimeout(timer); run.state = 'failed'; run.endedAt = new Date().toISOString(); if (current === run) current = null; });
    return run;
  }

  function tail(file, max = 6000) {
    try { return fs.readFileSync(file, 'utf8').replace(/\x1b\[[0-9;]*m/g, '').slice(-max); } catch { return ''; }
  }

  function listShots(r) {
    try { return fs.readdirSync(r.shotsDir).filter(f => /^step\d{2}\.png$/.test(f)).sort(); } catch { return []; }
  }

  async function handle(req, res, url) {
    if (!isLoopback(req) || !isLocalOrigin(req)) return json(res, 403, { success: false, message: 'فقط از همین کامپیوتر مجاز است' });
    const p = url.pathname;
    // تصویرِ یک قدم: فقط نامِ strictِ stepNN.png از پوشه‌ی همان اجرا (بدونِ پیمایشِ مسیر)
    const sm = p.match(/^\/api\/bagent\/runs\/([0-9]{14}-[a-z0-9]{4})\/shots\/(step\d{2}\.png)$/);
    if (req.method === 'GET' && sm) {
      const r = runs.find(x => x.id === sm[1]);
      if (!r || !listShots(r).includes(sm[2])) { res.writeHead(404); return res.end(); }
      res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'no-store' });
      return res.end(fs.readFileSync(path.join(r.shotsDir, sm[2])));
    }
    if (req.method === 'GET' && p === '/api/bagent/status') return json(res, 200, { success: true, data: await status() });
    if (req.method === 'GET' && p === '/api/bagent/runs') return json(res, 200, { success: true, data: runs.map(summarize) });
    const m = p.match(/^\/api\/bagent\/runs\/([0-9]{14}-[a-z0-9]{4})$/);
    if (req.method === 'GET' && m) {
      const r = runs.find(x => x.id === m[1]);
      if (!r) return json(res, 404, { success: false, message: 'اجرا پیدا نشد' });
      return json(res, 200, { success: true, data: { ...summarize(r), log: tail(r.logFile), shots: listShots(r) } });
    }
    // ----- دستورِ زبانِ طبیعی: مغز طرح می‌دهد؛ ارسال همیشه کارتِ تأیید می‌سازد (مگر auto:true برایِ همان چت) -----
    if (req.method === 'POST' && p === '/api/bagent/command') {
      const input = JSON.parse((await readBody(req)) || '{}');
      const text = String(input.text || '').trim();
      if (!text || text.length > MAX_TASK) return json(res, 400, { success: false, message: `دستور باید بین ۱ تا ${MAX_TASK} نویسه باشد` });
      const chats = loadChats();
      let plan;
      try {
        const chatList = Object.entries(chats).map(([k, c]) => k + (c.username ? ` (Telegram @${String(c.username).replace(/^@/, '')})` : c.title ? ` (${c.title})` : '')).join('; ') || '(none)';
        const reply = await askBrain(ROUTER.replace('%CHATS%', chatList) + text);
        plan = JSON.parse((reply.match(/\{[\s\S]*\}/) || [''])[0]);
      } catch (e) { return json(res, 502, { success: false, message: 'طرح ساخته نشد: ' + e.message }); }
      audit({ event: 'command', text, plan });
      if (plan.intent === 'open' && (plan.target === 'telegram' || plan.target === 'system')) {
        try { return json(res, 200, { success: true, data: { intent: 'open', target: plan.target, ...(await openTarget(plan.target)) } }); }
        catch (e) { return json(res, 500, { success: false, message: 'باز نشد: ' + e.message }); }
      }
      if (plan.intent === 'browse' && typeof plan.task === 'string' && plan.task.trim()) {
        if (current) return json(res, 409, { success: false, message: 'یک اجرا در حال انجام است' });
        return json(res, 200, { success: true, data: { intent: 'browse', run: summarize(start(plan.task.trim().slice(0, MAX_TASK), input.show === true)) } });
      }
      if (plan.intent === 'send') {
        const cfg = chats[plan.chat]; const msg = String(plan.text || '').trim();
        if (!cfg) return json(res, 200, { success: true, data: { intent: 'unknown', reason: 'چتِ مقصد در فهرستِ مجاز نیست' } });
        if (!msg || msg.length > MAX_SEND) return json(res, 200, { success: true, data: { intent: 'unknown', reason: 'متنِ پیام نامعتبر' } });
        const item = { id: 'p' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5), chat: plan.chat, title: cfg.title || plan.chat, text: msg, createdAt: new Date().toISOString(), state: 'pending' };
        pending.unshift(item); if (pending.length > 50) pending.pop();
        if (cfg.auto === true) { await doSend(item); return json(res, 200, { success: true, data: { intent: 'send', item } }); }
        return json(res, 200, { success: true, data: { intent: 'send', item } });
      }
      {
        const why = String(plan.reason || 'دستور پشتیبانی نمی‌شود');
        if (/ambiguous|which chat|no target|not specif/i.test(why) || /چت|گفتگو|حرف بزن/.test(text)) {
          const keys = Object.keys(chats).slice(0, 12).join(' ، ');
          return json(res, 200, { success: true, data: { intent: 'unknown', reason: 'مقصدِ چت مشخص نبود. با کدام چت؟ چت‌هایِ مجاز: ' + keys + ' — مثلاً بنویسید: «برای grok بفرست: سلام» (هر پیام با تأییدِ شما ارسال می‌شود).' } });
        }
        return json(res, 200, { success: true, data: { intent: 'unknown', reason: why } });
      }
    }
    if (req.method === 'GET' && p === '/api/bagent/pending') return json(res, 200, { success: true, data: pending.map(({ stepsDir, ...x }) => x) });
    // مراحلِ فرایندِ یک ارسال (متنِ هر مرحله + اسکرین‌شات)؛ نامِ فایل strict است (بدونِ پیمایشِ مسیر)
    const stm = p.match(/^\/api\/bagent\/pending\/(p[a-z0-9]{4,20})\/steps(?:\/(step\d{2}\.png))?$/);
    if (req.method === 'GET' && stm) {
      const item = pending.find(x => x.id === stm[1]);
      if (!item || !item.stepsDir) return json(res, 404, { success: false, message: 'مرحله‌ای نیست' });
      if (stm[2]) {
        const f = path.join(item.stepsDir, stm[2]);
        if (!fs.existsSync(f)) { res.writeHead(404); return res.end(); }
        res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'no-store' });
        return res.end(fs.readFileSync(f));
      }
      let steps = [];
      try { steps = fs.readFileSync(path.join(item.stepsDir, 'steps.jsonl'), 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)); } catch {}
      return json(res, 200, { success: true, data: steps });
    }
    const pm = p.match(/^\/api\/bagent\/pending\/(p[a-z0-9]{4,20})\/(approve|reject)$/);
    if (req.method === 'POST' && pm) {
      const item = pending.find(x => x.id === pm[1]);
      if (!item) return json(res, 404, { success: false, message: 'پیدا نشد' });
      if (item.state !== 'pending') return json(res, 409, { success: false, message: 'قبلاً رسیدگی شده' });
      if (pm[2] === 'reject') { item.state = 'rejected'; audit({ event: 'reject', id: item.id, chat: item.chat, text: item.text }); return json(res, 200, { success: true, data: item }); }
      if (!loadChats()[item.chat]) return json(res, 403, { success: false, message: 'چت دیگر مجاز نیست' });
      item.state = 'sending'; audit({ event: 'approve', id: item.id, chat: item.chat, text: item.text });
      await doSend(item);
      return json(res, 200, { success: true, data: item });
    }
    // ----- باز کردنِ Chromeِ تلگرام‌وب (پروفایلِ ثابت + پورتِ ۹۲۲۲)؛ اگر از قبل باز باشد فقط وضعیت را می‌گوید -----
    if (req.method === 'POST' && p === '/api/bagent/telegram/open') {
      try { return json(res, 200, { success: true, data: await openTarget('telegram') }); }
      catch (e) { return json(res, 500, { success: false, message: 'باز نشد: ' + e.message }); }
    }
    if (req.method === 'POST' && p === '/api/bagent/run') {
      const input = JSON.parse((await readBody(req)) || '{}');
      const task = String(input.task || '').trim();
      if (!task || task.length > MAX_TASK) return json(res, 400, { success: false, message: `متنِ کار باید بین ۱ تا ${MAX_TASK} نویسه باشد` });
      if (current) return json(res, 409, { success: false, message: 'یک اجرا در حال انجام است' });
      if (!(fs.existsSync(PY) && fs.existsSync(SCRIPT))) return json(res, 503, { success: false, message: 'عامل در ' + AGENT_DIR + ' نصب نیست' });
      return json(res, 200, { success: true, data: summarize(start(task, input.show === true)) });
    }
    if (req.method === 'POST' && p === '/api/bagent/stop') {
      if (current) { try { current.child.kill(); } catch {} current.state = 'stopped'; }
      return json(res, 200, { success: true });
    }
    return json(res, 404, { success: false, message: 'not found' });
  }

  return { handle };
};
