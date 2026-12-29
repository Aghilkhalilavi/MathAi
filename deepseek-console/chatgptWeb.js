'use strict';
// چت‌های وب از راهِ Chrome واقعی (CDP) — الگوبرداری از روشِ Octo-Lex/ChatGPT-Web2API (MIT).
// کاربر خودش در پنجرهٔ Chrome وارد سرویس می‌شود؛ هیچ توکن/کوکی‌ای خوانده یا ذخیره نمی‌شود
// و چالش‌هایِ ضدِّ ربات را همان مرورگرِ واقعی مدیریت می‌کند.
const fs = require('fs');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');

const PORT = Number(process.env.CHATGPT_CDP_PORT || 9333);
const PROFILE = path.join(__dirname, '.chatgpt-chrome');
const CHROME_CANDIDATES = [
  process.env.CHATGPT_CHROME_PATH,
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
].filter(Boolean);

const SITES = {
  chatgpt: {
    label: 'ChatGPT', url: 'https://chatgpt.com/', host: /chatgpt\.com/, ttsUrl: /backend-api\/synthesize/, ttsMenu: false,
    composer: 'div[role="textbox"]#prompt-textarea, div[role="textbox"].ProseMirror, textarea#prompt-textarea',
    send: 'button[data-testid="send-button"], button[aria-label*="Send" i]:not([data-testid="stop-button"])',
    stop: '[data-testid="stop-button"], button[aria-label*="Stop" i]',
    assistant: '[data-markdown-text-style="assistant-message"], [data-message-author-role="assistant"]',
    loggedOut: `/auth|login/.test(location.pathname) || !!document.querySelector('[data-testid="login-button"]')`,
  },
  qwen: {
    // assistant از صفحهٔ واقعی خوانده شده؛ phase-answer بخشِ «Thinking» را کنار می‌گذارد.
    label: 'Qwen', url: 'https://chat.qwen.ai/', host: /chat\.qwen\.ai/, ttsUrl: /api\/v2\/tts\/completions/, ttsMenu: true, ttsRate: 24000,
    composer: 'textarea.message-input-textarea',
    send: 'button.send-button',
    stop: 'button[aria-label*="Stop" i], [class*="stop-button"]',
    assistant: '.response-message-content.phase-answer',
    loggedOut: `[...document.querySelectorAll('button')].some(b => b.innerText.trim() === 'Log in')`,
  },
};

const sleep = ms => new Promise(r => setTimeout(r, ms));
let queue = Promise.resolve();

function httpJson(p, method = 'GET', timeout = 10000) {
  return new Promise((resolve, reject) => {
    const rq = http.request({ host: '127.0.0.1', port: PORT, path: p, method, timeout }, res => {
      let b = ''; res.on('data', c => b += c); res.on('end', () => { try { resolve(JSON.parse(b)); } catch { resolve(b); } });
    });
    rq.on('error', reject); rq.on('timeout', () => rq.destroy(new Error('CDP timeout'))); rq.end();
  });
}
async function alive() { try { await httpJson('/json/version'); return true; } catch { return false; } }

function launch(site) {
  const exe = CHROME_CANDIDATES.find(p => fs.existsSync(p));
  if (!exe) throw new Error('Chrome یا Edge پیدا نشد');
  fs.mkdirSync(PROFILE, { recursive: true });
  const child = spawn(exe, [
    `--remote-debugging-port=${PORT}`, `--user-data-dir=${PROFILE}`, '--remote-allow-origins=*',
    '--no-first-run', '--no-default-browser-check', '--disable-sync', '--disable-popup-blocking', site.url,
  ], { detached: true, stdio: 'ignore' });
  child.unref();
}

async function ensureBrowser(site, timeoutMs = 30000) {
  if (await alive()) return;
  launch(site);
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) { if (await alive()) return; await sleep(500); }
  throw new Error('Chrome با پورت CDP بالا نیامد');
}

async function pageTarget(site) {
  const list = await httpJson('/json/list');
  const pages = Array.isArray(list) ? list.filter(t => t.type === 'page') : [];
  return pages.find(t => site.host.test(t.url)) || null;
}

class Cdp {
  constructor(url) { this.url = url; this.id = 0; this.pending = new Map(); }
  open() {
    return new Promise((resolve, reject) => {
      this.ws = new WebSocket(this.url);
      this.ws.onopen = () => resolve(this);
      this.ws.onerror = () => reject(new Error('اتصال CDP برقرار نشد'));
      this.ws.onmessage = ev => {
        const m = JSON.parse(ev.data);
        const p = m.id && this.pending.get(m.id);
        if (p) { this.pending.delete(m.id); m.error ? p.reject(new Error(m.error.message)) : p.resolve(m.result); }
      };
    });
  }
  send(method, params = {}) {
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      // بدون مهلت، یک فرمانِ گیرکرده کلِ صف را قفل می‌کند.
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error('Chrome پاسخ نداد (CDP ' + method + ')')); }, 30000);
      this.pending.set(id, { resolve: v => { clearTimeout(timer); resolve(v); }, reject: e => { clearTimeout(timer); reject(e); } });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  async eval(expr) {
    const r = await this.send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.text || 'خطای اسکریپت صفحه');
    return r.result.value;
  }
  close() { try { this.ws.close(); } catch {} }
}

async function connect(site) {
  let t = await pageTarget(site);
  if (!t) { await httpJson('/json/new?' + site.url, 'PUT'); await sleep(2500); t = await pageTarget(site); }
  if (!t) throw new Error('تب Chrome پیدا نشد');
  return new Cdp(t.webSocketDebuggerUrl).open();
}

async function status(site = SITES.chatgpt) {
  if (!(await alive())) return { online: false, loggedIn: false, message: `Chrome برای ${site.label} اجرا نیست` };
  const target = await pageTarget(site).catch(() => null);
  if (!target) return { online: true, loggedIn: false, message: `تب ${site.label} باز نیست` };
  let c;
  try {
    c = await new Cdp(target.webSocketDebuggerUrl).open();
    const info = await c.eval(`(() => ({ composer: !!document.querySelector(${JSON.stringify(site.composer)}), login: ${site.loggedOut} }))()`);
    const ready = info.composer && !info.login;
    return { online: true, loggedIn: ready, message: ready ? 'آماده' : `در پنجرهٔ Chrome وارد ${site.label} شوید` };
  } catch (e) { return { online: true, loggedIn: false, message: e.message }; } finally { c?.close(); }
}

async function waitFor(c, expr, timeoutMs, stepMs = 400) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) { if (await c.eval(expr)) return true; await sleep(stepMs); }
  return false;
}

async function runChat(site, message, timeoutMs = 180000, state = {}) {
  await ensureBrowser(site);
  const c = await connect(site);
  const COMPOSER = JSON.stringify(site.composer), SEND = JSON.stringify(site.send), STOP = JSON.stringify(site.stop), ASSISTANT = JSON.stringify(site.assistant);
  try {
    await c.send('Page.enable');
    // تبِ پنهان رندرِ پاسخ را کند می‌کند و متن ناقص خوانده می‌شود.
    await c.send('Page.bringToFront');
    await c.send('Emulation.setFocusEmulationEnabled', { enabled: true });
    await c.send('Page.navigate', { url: site.url });
    await sleep(1500);
    if (!(await waitFor(c, `!!document.querySelector(${COMPOSER})`, 45000))) throw new Error(`جعبهٔ پیام ${site.label} پیدا نشد؛ در پنجرهٔ Chrome وارد شوید`);
    // صفحه هنگام بارگذاری چند لحظه حالتِ مهمان را نشان می‌دهد؛ پس یک‌باره نتیجه نمی‌گیریم.
    if (!(await waitFor(c, `!(${site.loggedOut})`, 10000))) throw new Error(`در پنجرهٔ Chrome وارد ${site.label} شوید`);
    await sleep(1000);
    const before = await c.eval(`document.querySelectorAll(${ASSISTANT}).length`);
    await c.eval(`(() => { const e = document.querySelector(${COMPOSER}); e.focus(); return true; })()`);
    await c.send('Input.insertText', { text: message });
    if (!(await waitFor(c, `(() => { const b = document.querySelector(${SEND}); return !!b && !b.disabled; })()`, 10000, 300))) throw new Error('دکمهٔ ارسال فعال نشد');
    state.sent = true;
    await c.eval(`(() => { const b = document.querySelector(${SEND}); b.click(); return true; })()`);
    // انتظار برای شروعِ پاسخ، سپس ثابت‌شدنِ متن و ناپدیدشدنِ دکمهٔ توقف
    if (!(await waitFor(c, `document.querySelectorAll(${ASSISTANT}).length > ${before}`, 30000))) throw new Error(`${site.label} پاسخی شروع نکرد`);
    const readText = `(() => { const n = document.querySelectorAll(${ASSISTANT}); return n.length ? n[n.length - 1].innerText : ''; })()`;
    const stopped = `!document.querySelector(${STOP})`;
    const end = Date.now() + timeoutMs; let last = '', stableSince = Date.now();
    while (Date.now() < end) {
      const text = await c.eval(readText);
      if (text !== last) { last = text; stableSince = Date.now(); }
      else if (text && Date.now() - stableSince > 2000 && await c.eval(stopped)) return text.trim();
      await sleep(500);
    }
    throw new Error(`مهلت پاسخ ${site.label} تمام شد`);
  } finally { c.close(); }
}

// صدای خودِ سایت: مدل جمله را تکرار می‌کند، «Read aloud» زده می‌شود و پاسخ صوتیِ همان درخواست خوانده می‌شود.
const CLICK = sel => `(() => { const a = [...document.querySelectorAll('button,[role="button"],[role="menuitem"],[class*="dropdown-menu-item"]')].filter(${sel}); const b = a[a.length - 1]; if (!b) return false; b.scrollIntoView(); for (const t of ['pointerdown','mousedown','pointerup','mouseup','click']) b.dispatchEvent(new MouseEvent(t, { bubbles: true })); return true; })()`;
const LABEL = re => `b => ${re}.test(b.getAttribute('aria-label') || '')`;
function decodeSse(text) {
  const parts = [];
  const walk = v => { if (typeof v === 'string') { if (v.length > 64 && /^[A-Za-z0-9+/=\s]+$/.test(v)) parts.push(Buffer.from(v, 'base64')); } else if (Array.isArray(v)) v.forEach(walk); else if (v && typeof v === 'object') Object.values(v).forEach(walk); };
  for (const line of text.split('\n')) {
    if (!line.startsWith('data:')) continue;
    try { walk(JSON.parse(line.slice(5).trim())); } catch {}
  }
  return Buffer.concat(parts);
}
function pcmToWav(pcm, rate) {
  const h = Buffer.alloc(44);
  h.write('RIFF', 0); h.writeUInt32LE(36 + pcm.length, 4); h.write('WAVEfmt ', 8); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22);
  h.writeUInt32LE(rate, 24); h.writeUInt32LE(rate * 2, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34); h.write('data', 36); h.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([h, pcm]);
}
async function captureSpeech(site) {
  const target = await pageTarget(site);
  if (!target) throw new Error(`تب ${site.label} پیدا نشد`);
  const c = await new Cdp(target.webSocketDebuggerUrl).open();
  const inner = c.ws.onmessage; let found = null, finished = false;
  c.ws.onmessage = ev => {
    const m = JSON.parse(ev.data);
    if (m.method === 'Network.responseReceived' && site.ttsUrl.test(m.params.response.url) && m.params.response.status === 200) found = { id: m.params.requestId, mime: m.params.response.mimeType };
    if (m.method === 'Network.loadingFinished' && found && m.params.requestId === found.id) finished = true;
    inner(ev);
  };
  try {
    await c.send('Network.enable', { maxTotalBufferSize: 50000000, maxResourceBufferSize: 30000000 });
    await c.send('Page.bringToFront');
    if (site.ttsMenu) {
      // دکمه‌های زیر پاسخ کمی بعد از پایان متن ظاهر می‌شوند.
      if (!(await waitFor(c, CLICK(LABEL('/more actions/i')), 15000, 700))) throw new Error('منوی پاسخ پیدا نشد');
      await sleep(900);
      if (!(await c.eval(CLICK(`b => /read aloud/i.test(b.innerText || '')`)))) throw new Error('گزینهٔ Read aloud پیدا نشد');
    } else if (!(await c.eval(CLICK(LABEL('/read aloud/i'))))) throw new Error('دکمهٔ Read aloud پیدا نشد');
    const end = Date.now() + 60000;
    while (Date.now() < end && !finished) await sleep(300);
    if (!finished) throw new Error(`صدای ${site.label} در مهلت نرسید`);
    const body = await c.send('Network.getResponseBody', { requestId: found.id });
    const isStream = /event-stream/i.test(found.mime);
    // Qwen صدا را PCM خام ۲۴ کیلوهرتز، ۱۶بیتی و مونو می‌فرستد (همان هدری که خود صفحه می‌سازد).
    const audio = isStream ? pcmToWav(decodeSse(body.body), site.ttsRate) : Buffer.from(body.body, body.base64Encoded ? 'base64' : 'utf8');
    if (!audio.length) throw new Error(`صدای ${site.label} خالی بود`);
    // تا پخش در تب منشی روی صدای کامپیوتر نماند.
    await c.eval(`document.querySelectorAll('audio').forEach(a => a.pause()); true`).catch(() => {});
    return { audio, mime: isStream ? 'audio/wav' : found.mime };
  } finally { c.close(); }
}
const clean = s => String(s).replace(/[^\p{L}\p{N}]+/gu, '');
async function runSpeak(site, text) {
  const reply = await runChat(site, 'فقط همین متن را کلمه‌به‌کلمه تکرار کن و هیچ چیز دیگری ننویس:\n' + text);
  // اگر مدل متن را عوض کرد، صدا مطابق درخواست نیست و نباید برگردد.
  if (clean(reply) !== clean(text)) throw new Error(`${site.label} متن را عوض کرد و صدا ساخته نشد`);
  return captureSpeech(site);
}

function client(site) {
  return {
    // وضعیتِ کندِ Chrome نباید داشبورد را نگه دارد.
    status: () => Promise.race([status(site), sleep(5000).then(() => ({ online: true, loggedIn: false, message: `Chrome برای ${site.label} مشغول است` }))]),
    chat(message, timeoutMs) {
      // فقط وقتی پیام هنوز فرستاده نشده دوباره تلاش می‌شود تا پیام تکراری نرود.
      const attempt = async () => {
        const state = {};
        try { return await runChat(site, message, timeoutMs, state); }
        catch (error) { if (state.sent) throw error; await sleep(2000); return runChat(site, message, timeoutMs); }
      };
      const run = queue.then(attempt);
      queue = run.catch(() => {});
      return run;
    },
    speak(text) {
      const run = queue.then(() => runSpeak(site, text));
      queue = run.catch(() => {});
      return run;
    },
    async open() { await ensureBrowser(site); (await connect(site)).close(); return status(site); },
  };
}

module.exports = { ...client(SITES.chatgpt), qwen: client(SITES.qwen) };
