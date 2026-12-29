'use strict';

const assert = require('assert');
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const port = 4199;
const accessKey = 'test-console-access-key-1234567890';
const child = spawn(process.execPath, ['server.js'], {
  cwd: __dirname,
  env: { ...process.env, PORT: String(port), CONSOLE_HOST: '0.0.0.0', CONSOLE_ACCESS_KEY: accessKey, CONSOLE_TRUST_LOCAL_ADDRESSES: '0' },
  stdio: ['ignore', 'pipe', 'pipe'],
});

function request(host, route, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = http.get({ host, port, path: route, headers, timeout: 3000 }, res => {
      let raw = '';
      res.setEncoding('utf8');
      res.on('data', chunk => { raw += chunk; });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: raw }));
    });
    req.on('error', reject);
    req.on('timeout', () => req.destroy(new Error('timeout')));
  });
}

function post(host, route, body, headers = {}) {
  return new Promise((resolve, reject) => {
    const rawBody = JSON.stringify(body);
    const req = http.request({ host, port, path: route, method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(rawBody), ...headers }, timeout: 3000 }, res => {
      let raw = '';
      res.setEncoding('utf8');
      res.on('data', chunk => { raw += chunk; });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: raw }));
    });
    req.on('error', reject);
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.end(rawBody);
  });
}

function lanAddress() {
  return Object.values(os.networkInterfaces()).flat().find(x => x && x.family === 'IPv4' && !x.internal)?.address;
}

async function waitForServer() {
  for (let i = 0; i < 30; i++) {
    try { return await request('127.0.0.1', '/health'); } catch { await new Promise(r => setTimeout(r, 100)); }
  }
  throw new Error('server did not start');
}

(async () => {
  try {
    const health = await waitForServer();
    assert.equal(health.status, 200);
    assert.equal(JSON.parse(health.body).bindHost, '0.0.0.0');
    assert.equal(health.headers['x-content-type-options'], 'nosniff');

    const lan = lanAddress();
    if (lan) {
      const denied = await request(lan, '/api/network');
      assert.equal(denied.status, 401);
      assert.equal(JSON.parse(denied.body).code, 'console_access_required');
      const allowed = await request(lan, '/api/network', { 'X-Console-Key': accessKey });
      assert.equal(allowed.status, 200);
      assert.equal(JSON.parse(allowed.body).success, true);
    }

    const page = await request('127.0.0.1', '/');
    assert.equal(page.status, 200);
    assert.match(page.body, /سلامت زیرساخت DeepSeek/);
    assert.match(page.body, /صدک ۵۰ \/ ۹۵ \/ ۹۹/);
    assert.match(page.body, /Failover \/ تلاش مجدد/);
    assert.match(page.body, /کندتر از ۳۰ ثانیه/);
    assert.match(page.body, /داور متنی DeepSeek/);
    assert.match(page.body, /سرویس مکالمه به متن/);
    assert.match(page.body, /تبدیل مستقیم با Gemini/);
    assert.match(page.body, /کلید رسمی Gemini/);
    assert.match(page.body, /Provider Hub/);
    assert.match(page.body, /پل اسکرپر/);
    assert.match(page.body, /استخر Gemini Web2API/);
    assert.match(page.body, /smartbot-console-/);
    assert.match(page.body, /Grok2API/);
    assert.match(page.body, /Grok STT/);
    assert.match(page.body, /NotebookLM \(استخراج متن منبع\)/);
    assert.match(page.body, /api\/notebooklm\/transcribe/);
    assert.match(page.body, /smartbot-text-judge/);
    assert.match(page.body, /داوری دوم با Gemini/);
    assert.match(page.body, /api\/gemini\/chat/);
    assert.match(page.body, /دسترسی در شبکه داخلی شرکت/);
    const serverSource = fs.readFileSync(path.join(__dirname, 'server.js'), 'utf8');
    assert.match(serverSource, /Gemini Python/);
    assert.match(serverSource, /Gemini Go/);
    assert.match(serverSource, /callGeminiPool/);
    assert.match(serverSource, /runNotebookLmTranscription/);
    assert.match(serverSource, /127\.0\.0\.1:4210/);
    assert.match(serverSource, /cooldownUntil/);
    assert.match(serverSource, /\/api\/scraper\/deepseek/);
    const scraperWithoutLogin = await post('127.0.0.1', '/api/scraper/deepseek', { messages: [{ role: 'user', content: 'test' }] });
    assert.equal(scraperWithoutLogin.status, 401);
    assert.match(JSON.parse(scraperWithoutLogin.body).error.message, /ابتدا/);
    const notebookStatus = await request('127.0.0.1', '/api/notebooklm/status');
    assert.equal(notebookStatus.status, 200);
    assert.equal(JSON.parse(notebookStatus.body).success, true);
    console.log('deepseek-console tests: ok');
  } finally {
    child.kill();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
