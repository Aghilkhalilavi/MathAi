'use strict';
/**
 * DeepSeek Console — سایتِ محلیِ مدیریتِ DeepSeek برای SmartBot (روی سیستمِ خودتان)
 * اجرا:  node server.js      سپس باز کنید:  http://127.0.0.1:4100
 * بدونِ وابستگیِ npm. رمزِ ورود فقط در حافظه می‌ماند و روی دیسک ذخیره نمی‌شود.
 * این برنامه به API خودِ SmartBot روی هاست وصل می‌شود (نه مستقیم به gateway).
 */
const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = Number(process.env.PORT || 4100);
const BIND_HOST = process.env.CONSOLE_HOST || '0.0.0.0';
const state = { host: process.env.SMARTBOT_URL || 'https://salesmohsenmodhej.ir', token: null, user: null };
const CACHE_VERSION = 'deepseek-console-v2';
const PERSISTENT_CACHE_FILE = path.join(__dirname, '.runtime-cache.json');
const ACCESS_KEY_FILE = path.join(__dirname, '.console-access-key');
const GEMINI_API_KEY_FILE = path.join(__dirname, '.gemini-api-key');
const GROK_PROVIDER_FILE = path.join(__dirname, '.grok-provider.json');
const NOTEBOOKLM_PROVIDER_FILE = path.join(__dirname, '.notebooklm-provider.json');
const NOTEBOOKLM_EXPECTED_ACCOUNT_FILE = path.join(__dirname, '.notebooklm-expected-account');
function loadAccessKey() {
  const configured = String(process.env.CONSOLE_ACCESS_KEY || '').trim();
  if (configured) return configured;
  try {
    const saved = fs.readFileSync(ACCESS_KEY_FILE, 'utf8').trim();
    if (saved.length >= 24) return saved;
  } catch {}
  const generated = crypto.randomBytes(24).toString('base64url');
  fs.writeFileSync(ACCESS_KEY_FILE, generated + '\n', { encoding: 'utf8', mode: 0o600 });
  return generated;
}
const ACCESS_KEY = loadAccessKey();
const LOCAL_ADDRESSES = new Set(['127.0.0.1', '::1']);
if (process.env.CONSOLE_TRUST_LOCAL_ADDRESSES !== '0') {
  for (const entries of Object.values(require('os').networkInterfaces())) {
    for (const entry of entries || []) if (entry && entry.address) LOCAL_ADDRESSES.add(String(entry.address));
  }
}
const cacheStats = { hits: 0, misses: 0, staleHits: 0, writes: 0, evictions: 0, restored: 0 };
const startedAt = Date.now();
const inflightReads = new Map();
const requestStats = { total: 0, errors: 0, coalesced: 0 };
// ── Guardrails: rate limiting + input guardrails ──
const RATE_LIMIT_WINDOW_MS = 60 * 1000;
const RATE_LIMIT_MAX = Number(process.env.RATE_LIMIT_MAX || 300);
const rateLimitState = new Map();
function rateLimitCheck(req) {
  const ip = String(req.socket.remoteAddress || 'unknown').replace(/^::ffff:/, '');
  const limit = LOCAL_ADDRESSES.has(ip) ? RATE_LIMIT_MAX * 4 : RATE_LIMIT_MAX;
  const now = Date.now();
  let entry = rateLimitState.get(ip);
  if (!entry || now > entry.resetAt) { entry = { count: 0, resetAt: now + RATE_LIMIT_WINDOW_MS }; rateLimitState.set(ip, entry); }
  entry.count++;
  return entry.count <= limit;
}
const GUARDRAILS = {
  maxInputChars: 60000,
  maxAudioBytes: 100 * 1024 * 1024,
  blockedPatterns: [],
  rateLimitWindowMs: RATE_LIMIT_WINDOW_MS,
  rateLimitMax: RATE_LIMIT_MAX,
};
function guardInput(text) {
  const t = String(text || '');
  if (t.length > GUARDRAILS.maxInputChars) return { ok: false, reason: 'input_too_long' };
  for (const p of GUARDRAILS.blockedPatterns) { try { if (new RegExp(p, 'i').test(t)) return { ok: false, reason: 'blocked_pattern' }; } catch {} }
  return { ok: true };
}
const GEMINI_WEB_NODES = [
  { id: 'python', label: 'Gemini Web2API (Sophomoresty)', baseUrl: 'http://127.0.0.1:8083' },
  { id: 'go', label: 'Gemini Go', baseUrl: 'http://127.0.0.1:8082' },
];
// کلیدِ اختیاریِ گره‌های Gemini: اگر فایلِ محلی موجود باشد، به‌جای درخواستِ بی‌کلید فرستاده می‌شود.
const GEMINI_NODE_KEY_FILE = path.join(__dirname, '.gemini-node-key');
const GEMINI_NODE_KEY_FILES = { python: GEMINI_NODE_KEY_FILE, go: path.join(__dirname, '.gemini-go-key') };
function geminiNodeKey(id) {
  const file = id ? GEMINI_NODE_KEY_FILES[id] : GEMINI_NODE_KEY_FILE;
  if (!file) return '';
  try { return fs.readFileSync(file, 'utf8').trim(); } catch { return ''; }
}
const geminiNodeRuntime = new Map(GEMINI_WEB_NODES.map(node => [node.id, { failures: 0, cooldownUntil: 0, requests: 0, successes: 0 }]));
const geminiStickySessions = new Map();
function geminiNodeOrder(sessionId) {
  const now = Date.now(), pinned = sessionId && geminiStickySessions.get(sessionId);
  return [...GEMINI_WEB_NODES].sort((a, b) => {
    if (a.id === pinned) return -1; if (b.id === pinned) return 1;
    const ar = geminiNodeRuntime.get(a.id), br = geminiNodeRuntime.get(b.id);
    const aCooling = ar.cooldownUntil > now, bCooling = br.cooldownUntil > now;
    if (aCooling !== bCooling) return aCooling ? 1 : -1;
    return ar.requests - br.requests;
  });
}
function markGeminiNode(node, ok, status = 0) {
  const runtime = geminiNodeRuntime.get(node.id); runtime.requests++;
  if (ok) { runtime.successes++; runtime.failures = 0; runtime.cooldownUntil = 0; return; }
  runtime.failures++;
  const base = status === 429 ? 60000 : 30000;
  runtime.cooldownUntil = Date.now() + Math.min(10 * 60 * 1000, base * (2 ** Math.min(4, runtime.failures - 1)));
}
async function callGeminiPool(body, sessionId = '') {
  const ordered = geminiNodeOrder(sessionId), now = Date.now(); let lastResult = null, lastError = null;
  const available = ordered.filter(node => geminiNodeRuntime.get(node.id).cooldownUntil <= now);
  const candidates = (available.length ? available : ordered.slice(0, 1)).slice(0, 2);
  for (const node of candidates) {
    try {
      const result = await callHost('POST', '/v1/chat/completions', body, geminiNodeKey(node.id) || null, node.baseUrl, 190000);
      lastResult = result;
      const reply = result.data?.choices?.[0]?.message?.content;
      if (result.status === 200 && reply) {
        markGeminiNode(node, true, result.status);
        if (sessionId) { geminiStickySessions.delete(sessionId); geminiStickySessions.set(sessionId, node.id); if (geminiStickySessions.size > 500) geminiStickySessions.delete(geminiStickySessions.keys().next().value); }
        return { ...result, node };
      }
      if (result.status === 429 || result.status >= 500 || !reply) { markGeminiNode(node, false, result.status); continue; }
      return { ...result, node };
    } catch (error) { lastError = error; markGeminiNode(node, false); }
  }
  if (lastResult) return { ...lastResult, node: null };
  throw lastError || new Error('هیچ گره Gemini در دسترس نیست');
}

// ── کشِ محلی برایِ مسیرهای گرون (فعلاً فقط تحلیلِ AIِ «بینشِ مشاوره‌ها» — هر بار DeepSeek واقعی صدا می‌زند) ──
// کلید نسخه‌دار است؛ تغییر ساختار کش باعث استفاده از داده‌ی ناسازگار نمی‌شود.
const CACHE_TTL_MS = 15 * 60 * 1000;
const CACHEABLE_PATHS = new Set(['/insights/consults/analyze']);
const cacheStore = new Map(); // key → { at, status, data }
// کشِ کوتاه برای داده‌های خواندنی داشبورد. پاسخ‌های قدیمی فقط هنگام قطعی موقت fallback می‌شوند.
const READ_CACHE_TTL_MS = 12 * 1000;
const READ_CACHE_STALE_MS = 5 * 60 * 1000;
const READ_CACHEABLE_PATHS = new Set(['/', '/gateway/status', '/gateway/logs', '/events']);
const readCacheStore = new Map(); // key → { at, status, data }
function cacheKey(method, sub, body) { return CACHE_VERSION + '|' + state.host + '|' + method + ' ' + sub + ' ' + JSON.stringify(body || {}); }
function touch(store, key, value) { store.delete(key); store.set(key, value); }
function cacheGet(key) {
  const hit = cacheStore.get(key);
  if (!hit) { cacheStats.misses++; return null; }
  if (Date.now() - hit.at > CACHE_TTL_MS) { cacheStore.delete(key); cacheStats.misses++; cacheStats.evictions++; return null; }
  hit.lastAccess = Date.now(); touch(cacheStore, key, hit); cacheStats.hits++;
  return hit;
}
function cacheSet(key, status, data) {
  cacheStore.set(key, { at: Date.now(), lastAccess: Date.now(), status, data }); cacheStats.writes++;
  if (cacheStore.size > 200) { cacheStore.delete(cacheStore.keys().next().value); cacheStats.evictions++; }
}
function readCacheGet(key, allowStale = false) {
  const hit = readCacheStore.get(key);
  if (!hit) { if (!allowStale) cacheStats.misses++; return null; }
  const age = Date.now() - hit.at;
  if (age <= READ_CACHE_TTL_MS) { hit.lastAccess = Date.now(); touch(readCacheStore, key, hit); cacheStats.hits++; return { ...hit, stale: false }; }
  if (allowStale && age <= READ_CACHE_STALE_MS) { hit.lastAccess = Date.now(); touch(readCacheStore, key, hit); cacheStats.staleHits++; return { ...hit, stale: true }; }
  if (age > READ_CACHE_STALE_MS) { readCacheStore.delete(key); cacheStats.evictions++; persistSafeReadCache(); }
  if (!allowStale) cacheStats.misses++;
  return null;
}
function readCacheSet(key, status, data) {
  readCacheStore.set(key, { at: Date.now(), lastAccess: Date.now(), status, data }); cacheStats.writes++;
  if (readCacheStore.size > 100) { readCacheStore.delete(readCacheStore.keys().next().value); cacheStats.evictions++; }
  persistSafeReadCache();
}
function isSafePersistentKey(key) {
  return key.includes('|GET /api/settings/deepseek/gateway/status') || key.endsWith('|GET /api/settings/deepseek');
}
function persistSafeReadCache() {
  const entries = [...readCacheStore.entries()].filter(([key]) => isSafePersistentKey(key)).slice(-20);
  const payload = { version: CACHE_VERSION, host: state.host, savedAt: Date.now(), entries };
  const tmp = PERSISTENT_CACHE_FILE + '.tmp';
  try { fs.writeFileSync(tmp, JSON.stringify(payload), { encoding: 'utf8', mode: 0o600 }); fs.renameSync(tmp, PERSISTENT_CACHE_FILE); } catch { try { fs.unlinkSync(tmp); } catch {} }
}
function restoreSafeReadCache() {
  try {
    const saved = JSON.parse(fs.readFileSync(PERSISTENT_CACHE_FILE, 'utf8'));
    if (saved.version !== CACHE_VERSION || saved.host !== state.host || !Array.isArray(saved.entries)) return;
    for (const [key, value] of saved.entries) {
      if (isSafePersistentKey(key) && value && Date.now() - Number(value.at) <= READ_CACHE_STALE_MS) { readCacheStore.set(key, value); cacheStats.restored++; }
    }
  } catch {}
}
function clearReadCache(removePersistent = true) {
  readCacheStore.clear();
  if (removePersistent) { try { fs.unlinkSync(PERSISTENT_CACHE_FILE); } catch {} }
}
restoreSafeReadCache();
// متادیتای کش را کنارِ پاسخِ اصلی می‌گذارد؛ فیلدِ data/success/message دست‌نخورده می‌ماند (کلاینتِ فعلی همان‌ها را می‌خواند)
function withCacheMeta(payload, cacheHit, at) {
  return { ...payload, _cache: { hit: cacheHit, at: new Date(at).toISOString(), ageSec: Math.round((Date.now() - at) / 1000), ttlSec: CACHE_TTL_MS / 1000 } };
}
function withReadCacheMeta(payload, stateName, at) {
  return { ...payload, _readCache: { state: stateName, at: new Date(at).toISOString(), ageSec: Math.round((Date.now() - at) / 1000), ttlSec: READ_CACHE_TTL_MS / 1000, staleMaxSec: READ_CACHE_STALE_MS / 1000 } };
}

function json(res, code, obj) {
  const b = JSON.stringify(obj);
  res.writeHead(code, securityHeaders({ 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }));
  res.end(b);
}
function bridgeCorsOrigin(req) {
  const origin = String(req.headers.origin || '');
  if (!origin) return '';
  try {
    const source = new URL(origin), target = new URL('http://' + String(req.headers.host || ''));
    return source.protocol === 'http:' && source.hostname === target.hostname && source.port === '4100' ? origin : '';
  } catch { return ''; }
}
function bridgeJson(req, res, code, obj) {
  const origin = bridgeCorsOrigin(req), body = JSON.stringify(obj);
  const extra = origin ? { 'Access-Control-Allow-Origin': origin, Vary: 'Origin' } : {};
  res.writeHead(code, securityHeaders({ 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...extra }));
  res.end(body);
}
function securityHeaders(extra = {}) {
  return {
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
    'Cross-Origin-Resource-Policy': 'same-origin',
    ...extra,
  };
}
function coalesced(key, factory) {
  if (inflightReads.has(key)) { requestStats.coalesced++; return inflightReads.get(key); }
  const pending = Promise.resolve().then(factory).finally(() => inflightReads.delete(key));
  inflightReads.set(key, pending);
  return pending;
}
function accountScore(account) {
  const requests = Number(account.request_count || 0);
  const successes = Number(account.success_count || 0);
  const effectiveStatus = effectiveAccountStatus(account);
  const successRate = requests ? successes / requests : (['ok', 'ready'].includes(effectiveStatus) ? 1 : 0);
  const avgLatency = successes ? Number(account.total_latency_ms || 0) / successes : 0;
  let score = Math.round(successRate * 70 + (avgLatency ? Math.max(0, 20 - avgLatency / 500) : 15));
  if (account.status === 'cooldown' && Number(account.cooldown_until || 0) > Date.now() / 1000) score -= 30;
  if (account.status === 'invalid') score = 0;
  score -= Math.min(15, Number(account.failure_count || 0) * 3);
  return Math.max(0, Math.min(100, score));
}
function effectiveAccountStatus(account) {
  if (account.status === 'cooldown' && Number(account.cooldown_until || 0) <= Date.now() / 1000) return 'ready';
  return account.status;
}
function percentile(values, ratio) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return Math.round(sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * ratio) - 1)]);
}
function buildPlatformAudit(settingsData, gatewayData, eventsData) {
  const features = settingsData?.data?.features || settingsData?.features || [];
  const gateway = gatewayData?.data || gatewayData || {};
  const events = eventsData?.data?.events || eventsData?.events || [];
  const accounts = gateway.accounts || [];
  const conversations = gateway.conversations || [];
  const fixed = conversations.filter(c => String(c.id || '').startsWith('smartbot-'));
  const legacy = conversations.filter(c => !String(c.id || '').startsWith('smartbot-'));
  const attempted = events.filter(e => Number(e.attempt || 1) > 1 || e.status === 'failed_attempt');
  const latencies = events.map(e => Number(e.latency_ms || e.duration_ms || 0)).filter(n => Number.isFinite(n) && n >= 0);
  const successCount = events.filter(e => e.status === 'ok' || e.success === 1 || e.success === true).length;
  const slowCount = latencies.filter(n => n > 30000).length;
  const activeBreakers = accounts.filter(a => a.status === 'cooldown' && Number(a.cooldown_until || 0) > Date.now() / 1000);
  const reliability = {
    requests: events.length,
    success_rate: events.length ? Math.round(successCount * 1000 / events.length) / 10 : null,
    failover_count: attempted.length,
    failover_rate: events.length ? Math.round(attempted.length * 1000 / events.length) / 10 : null,
    slow_over_30s_count: slowCount,
    slow_over_30s_rate: events.length ? Math.round(slowCount * 1000 / events.length) / 10 : null,
    latency_ms: { p50: percentile(latencies, .50), p95: percentile(latencies, .95), p99: percentile(latencies, .99) },
    circuit_breakers_open: activeBreakers.map(a => ({ id: a.id, name: a.name, until: a.cooldown_until, reason: a.last_error || '' })),
  };
  const checks = [
    { key: 'network_security', label: 'دسترسی امن شبکه داخلی', ok: ACCESS_KEY.length >= 24, detail: BIND_HOST === '127.0.0.1' ? `فقط 127.0.0.1:${PORT}` : `شبکه داخلی با کلید مستقل روی پورت ${PORT}` },
    { key: 'accounts', label: 'استخر چهارحسابی', ok: accounts.length >= 4, detail: `${accounts.length} حساب ثبت‌شده` },
    { key: 'healthy', label: 'سلامت حساب‌ها', ok: accounts.length > 0 && accounts.every(a => ['ok', 'ready'].includes(effectiveAccountStatus(a))), detail: `${accounts.filter(a => ['ok', 'ready'].includes(effectiveAccountStatus(a))).length} آماده از ${accounts.length}` },
    { key: 'topic_sessions', label: 'نشست ثابت قابلیت‌ها', ok: fixed.length > 0, detail: `${fixed.length} نشست ثابت؛ ${legacy.length} نشست قدیمی` },
    { key: 'chat_isolation', label: 'جداسازی chat_reply و generic_ai', ok: fixed.some(c => c.id === 'smartbot-chat_reply') && fixed.some(c => c.id === 'smartbot-generic'), detail: 'شناسه‌های مستقل' },
    { key: 'failover', label: 'ردیابی Failover', ok: true, detail: attempted.length ? `${attempted.length} تلاش جایگزین در رویدادهای فعلی` : 'آماده؛ تلاش جایگزین اخیر دیده نشد' },
    { key: 'cache_policy', label: 'کش انتخابی امن', ok: !CACHEABLE_PATHS.has('/gateway/chat'), detail: 'chat_reply و چت زنده کش نمی‌شوند' },
    { key: 'feature_switches', label: 'کلید روشن/خاموش قابلیت‌ها', ok: features.length > 0, detail: `${features.filter(f => f.enabled).length} فعال از ${features.length}` },
  ];
  return {
    generatedAt: new Date().toISOString(),
    score: Math.round(checks.filter(c => c.ok).length * 100 / checks.length),
    checks,
    accounts: accounts.map(a => ({ id: a.id, name: a.name, status: effectiveAccountStatus(a), raw_status: a.status, score: accountScore(a), request_count: a.request_count || 0, success_count: a.success_count || 0, failure_count: a.failure_count || 0, cooldown_until: a.cooldown_until || 0, average_latency_ms: a.success_count ? Math.round(Number(a.total_latency_ms || 0) / Number(a.success_count)) : null, last_error: a.last_error || '' })),
    sessions: { total: conversations.length, fixed: fixed.length, legacy: legacy.map(c => ({ id: c.id, account_id: c.account_id })) },
    failoverEvents: attempted.slice(0, 20),
    reliability,
    cachePolicy: { exactOnly: true, analysisTtlSec: CACHE_TTL_MS / 1000, dashboardTtlSec: READ_CACHE_TTL_MS / 1000, staleFallbackSec: READ_CACHE_STALE_MS / 1000, excluded: ['chat_reply', 'gateway/chat', 'tool_calling', 'multi_turn_customer_chat', 'personal_data'] },
  };
}
function readBody(req) {
  return new Promise(r => { let b = ''; req.on('data', c => { b += c; if (b.length > 1e6) req.destroy(); }); req.on('end', () => r(b)); });
}
function readBuffer(req, maxBytes) {
  return new Promise((resolve, reject) => {
    const declared = Number(req.headers['content-length'] || 0);
    if (declared > maxBytes) { req.resume(); return reject(new Error('حجم فایل بیشتر از حد مجاز است')); }
    const chunks = []; let size = 0, failed = false;
    req.on('data', chunk => {
      if (failed) return;
      size += chunk.length;
      if (size > maxBytes) { failed = true; chunks.length = 0; reject(new Error('حجم فایل بیشتر از حد مجاز است')); return; }
      chunks.push(chunk);
    });
    req.on('end', () => { if (!failed) resolve(Buffer.concat(chunks)); });
    req.on('error', reject);
  });
}
function runLocalTranscription(buffer, extension) {
  const engineRoot = process.env.SMARTBOT_STT_ENGINE || 'D:\\call-to-text-shenava-SMARTBOT-v3.17.0\\code\\engine';
  const cli = path.join(engineRoot, 'src', 'cli.js');
  if (!fs.existsSync(cli)) return Promise.reject(new Error(`موتور مکالمه به متن در ${engineRoot} پیدا نشد`));
  const tempRoot = fs.mkdtempSync(path.join(require('os').tmpdir(), 'deepseek-console-stt-'));
  const input = path.join(tempRoot, 'conversation.' + extension), outputDir = path.join(tempRoot, 'output');
  fs.mkdirSync(outputDir, { recursive: true }); fs.writeFileSync(input, buffer, { mode: 0o600 });
  return new Promise((resolve, reject) => {
    const { spawn } = require('child_process');
    const child = spawn(process.execPath, [cli, '--input', input, '--output-dir', outputDir, '--no-learning', '--no-gemini-final'], { cwd: engineRoot, windowsHide: true, env: process.env });
    let stdout = '', stderr = '', finished = false;
    const timer = setTimeout(() => { if (!finished) child.kill(); }, 30 * 60 * 1000);
    child.stdout.on('data', d => { if (stdout.length < 2e6) stdout += d; });
    child.stderr.on('data', d => { if (stderr.length < 2e6) stderr += d; });
    child.on('error', error => { clearTimeout(timer); try { fs.rmSync(tempRoot, { recursive: true, force: true }); } catch {} reject(error); });
    child.on('close', code => {
      finished = true; clearTimeout(timer);
      try {
        const jsonFile = fs.readdirSync(outputDir).find(name => name.endsWith('.json'));
        if (!jsonFile) throw new Error((stderr || stdout || `موتور با کد ${code} متوقف شد`).trim().slice(-500));
        const payload = JSON.parse(fs.readFileSync(path.join(outputDir, jsonFile), 'utf8'));
        const textFile = fs.readdirSync(outputDir).find(name => name.endsWith('.txt'));
        const transcript = textFile ? fs.readFileSync(path.join(outputDir, textFile), 'utf8').trim() : (payload.segments || []).map(s => s.text || '').filter(Boolean).join('\n');
        resolve({ status: payload.status, transcript, media: payload.media || {}, quality: payload.quality || {}, segments: payload.segments || [], report: payload.report || {} });
      } catch (error) { reject(error); }
      finally { try { fs.rmSync(tempRoot, { recursive: true, force: true }); } catch {} }
    });
  });
}
function loadGeminiApiKey() {
  const configured = String(process.env.GEMINI_API_KEY || '').trim();
  if (configured) return configured;
  try { return fs.readFileSync(GEMINI_API_KEY_FILE, 'utf8').trim(); } catch { return ''; }
}
function loadGrokProvider() {
  const fallback = { baseUrl: 'http://127.0.0.1:4200', apiKey: '' };
  try {
    const saved = JSON.parse(fs.readFileSync(GROK_PROVIDER_FILE, 'utf8'));
    return { baseUrl: String(saved.baseUrl || fallback.baseUrl).replace(/\/+$/, ''), apiKey: String(saved.apiKey || '').trim() };
  } catch { return fallback; }
}
// Freebuff — API سازگار با OpenAI روی freebuff.com؛ کلید از .freebuff-api-key یا FREEBUFF_API_KEY
const FREEBUFF_API_KEY_FILE = path.join(__dirname, '.freebuff-api-key');
const FREEBUFF_BASE_URL = String(process.env.FREEBUFF_BASE_URL || 'https://freebuff.com/api/v1/paid').replace(/\/+$/, '');
function loadFreebuffProvider() {
  let apiKey = String(process.env.FREEBUFF_API_KEY || '').trim();
  if (!apiKey) { try { apiKey = fs.readFileSync(FREEBUFF_API_KEY_FILE, 'utf8').trim(); } catch {} }
  return { baseUrl: FREEBUFF_BASE_URL, apiKey };
}
// Providerهای سفارشی (فهرست awesome-freellm-apis): هر ارائه‌دهندهٔ سازگار با OpenAI در .providers.json
const CUSTOM_PROVIDERS_FILE = path.join(__dirname, '.providers.json');
// بک‌اند Convex که برای داده‌های پروژهٔ Math-Solver بالا آمده است
const CONVEX_URL = (process.env.CONVEX_URL || 'http://127.0.0.1:3210').replace(/\/+$/, '');
const CONVEX_DASHBOARD_URL = (process.env.CONVEX_DASHBOARD_URL || 'http://127.0.0.1:6791').replace(/\/+$/, '');
const CONVEX_DB_FILE = path.join(__dirname, 'tools', 'convex', 'convex_local_backend.sqlite3');
// پروژهٔ ابری Convex کاربر (dashboard.convex.dev) — فقط برای نمایش و لینک؛ داده‌ها روی Convex Cloud است
const CONVEX_CLOUD_FILE = path.join(__dirname, '.convex-cloud.json');
const CONVEX_CLOUD_DEFAULT = {
  team: 'aghil-khalilavi', project: 'math', deployment: 'impartial-buzzard-397',
  dashboardUrl: 'https://dashboard.convex.dev/t/aghil-khalilavi/math/impartial-buzzard-397',
};
function loadConvexCloud() {
  let saved = {};
  try { saved = JSON.parse(fs.readFileSync(CONVEX_CLOUD_FILE, 'utf8')) || {}; } catch {}
  const cloud = { ...CONVEX_CLOUD_DEFAULT, ...saved };
  cloud.deployment = String(cloud.deployment || '').trim();
  cloud.url = cloud.deployment ? `https://${cloud.deployment}.convex.cloud` : '';
  cloud.siteUrl = cloud.deployment ? `https://${cloud.deployment}.convex.site` : '';
  return cloud;
}
function loadCustomProviders() {
  try {
    const saved = JSON.parse(fs.readFileSync(CUSTOM_PROVIDERS_FILE, 'utf8')), out = {};
    for (const [id, p] of Object.entries(saved || {})) {
      if (!p || typeof p !== 'object' || !p.baseUrl || !/^[a-z0-9_-]{2,32}$/i.test(id)) continue;
      let parsed; try { parsed = new URL(String(p.baseUrl)); } catch { continue; }
      if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password) continue;
      out[id] = { id, label: String(p.label || id), baseUrl: String(p.baseUrl).replace(/\/+$/, ''), apiKey: String(p.apiKey || '').trim(), optionalKey: Boolean(p.optionalKey), models: Array.isArray(p.models) ? p.models.map(String) : [] };
    }
    return out;
  } catch { return {}; }
}
// پلِ رباتهایِ تلگرامی (D:\smartbot\tg-stt-bridge\bridge.py) — فقط وقتی فایلِ .tg-bridge.json هست فعال می‌شود
// صفحهٔ ورود/ادمین هر سرویس، همان‌جا زیر پورت ۴۱۰۰ (iframe)
const SERVICE_PANELS = {
  chatgpt: { label: 'ChatGPT Web — ورود و وضعیت', path: '/dashboard/chatgpt', url: '/dashboard/chatgpt' },
  qwen: { label: 'Qwen Web — ورود و وضعیت', path: '/dashboard/qwen', url: '/dashboard/qwen' },
  notebooklm: { label: 'NotebookLM — ورود و وضعیت', path: '/dashboard/notebooklm', url: '/dashboard/notebooklm' },
  convex: { label: 'داشبورد Convex', path: '/convex', url: '/convex' },
  'gemini-go': { label: 'Gemini Go — پنل ادمین', path: '/svc/gemini-go/admin/', url: '/svc/gemini-go/admin/' },
  gemini: { label: 'Gemini web2api — داشبورد و حساب‌ها', path: '/svc/gemini/', url: '/svc/gemini/' },
  grok: { label: 'Grok2API — پنل ورود', path: '/grok/', url: '/grok/' },
  freebucks: { label: 'Freebucks — پنل ادمین', path: '/svc/freebucks/', url: '/svc/freebucks/' },
};
function adminTokenFor(id) {
  try { return fs.readFileSync(path.join(__dirname, id === 'gemini-go' ? '.gemini-go-admin-key' : '.gemini-node-key'), 'utf8').trim(); } catch { return ''; }
}
function panelPage(panel, id) {
  const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  return `<!doctype html><html lang="fa" dir="rtl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(panel.label)} — درگاه ۴۱۰۰</title>
<style>:root{color-scheme:dark;--bg:#080f1c;--surface:#0f1a2d;--surface2:#142338;--line:#22344f;--ink:#e8eef9;--mut:#8fa3c2;--pri:#8aa4ff}*{box-sizing:border-box}html,body{margin:0;height:100%;overflow:hidden;background:radial-gradient(1100px 520px at 85% -12%,#16305a 0%,rgba(8,15,28,0) 60%),var(--bg);color:var(--ink);font-family:"Vazirmatn","Segoe UI",Tahoma,system-ui,sans-serif}.shell{height:100%;display:grid;grid-template-rows:auto 1fr}.bar{display:flex;align-items:center;gap:10px;padding:12px 20px;background:rgba(8,15,28,.86);backdrop-filter:blur(12px);border-bottom:1px solid var(--line);flex-wrap:wrap}.brand{display:flex;align-items:center;gap:9px;font-weight:800;font-size:15px}.dot{width:9px;height:9px;border-radius:50%;background:var(--pri);box-shadow:0 0 16px #8aa4ffb3}.meta{color:var(--mut);font-size:12px}.bar .sp{flex:1}.bar a{color:var(--mut);text-decoration:none;padding:7px 13px;border-radius:999px;border:1px solid var(--line);background:var(--surface2);font-size:12px;transition:.15s}.bar a:hover{color:var(--ink);background:var(--surface);border-color:var(--pri)}.frame{padding:16px;background:transparent}.frame iframe{display:block;width:100%;height:100%;border:1px solid var(--line);border-radius:16px;background:#fff;box-shadow:0 18px 48px rgba(3,8,20,.55)}@media(max-width:680px){.meta{width:100%}.bar{gap:8px;padding:10px}.frame{padding:8px}}</style></head><body><main class="shell"><header class="bar"><div class="brand"><i class="dot"></i><span>${esc(panel.label)}</span></div><span class="meta">پنل Web2API · همه‌چیز از درگاه ۴۱۰۰</span>${id === 'gemini-go' ? `<span class="meta" style="font-family:ui-monospace,monospace;background:#0f172a;border:1px solid #24365a;border-radius:8px;padding:5px 9px;direction:ltr">admin token: ${esc(adminTokenFor('gemini-go')) || '—'}</span>` : ''}<span class="sp"></span><a href="/">بازگشت به درگاه</a><a href="?" onclick="location.reload();return false">تازه‌سازی</a>${id === 'convex' && loadConvexCloud().dashboardUrl ? `<a href="${esc(loadConvexCloud().dashboardUrl)}" target="_blank">داشبورد ابری ↗</a>` : ''}</header><section class="frame"><iframe title="${esc(panel.label)}" src="${esc(panel.path)}" allow="clipboard-read; clipboard-write"></iframe></section></main></body></html>`;
}
function serviceDashboardPage(id) {
  const labels = { chatgpt: 'ChatGPT Web', qwen: 'Qwen Web', notebooklm: 'NotebookLM' };
  const label = labels[id] || id;
  const action = id === 'notebooklm' ? '' : `<button id="open">باز کردن Chrome و ورود</button>`;
  const command = id === 'notebooklm' ? `<pre>Set-Location D:\\deepseek-console
powershell -ExecutionPolicy Bypass -File .\\setup-notebooklm.ps1 -AccountEmail "YOUR_EMAIL@gmail.com"
powershell -ExecutionPolicy Bypass -File .\\start-notebooklm.ps1</pre>` : '<p>با زدن دکمه، Chrome با CDP روی همین رایانه باز می‌شود؛ سپس ورود را در همان پنجره کامل کن.</p>';
  const endpoint = id === 'chatgpt' ? '/api/chatgpt/open' : '/api/qwen/open';
  return `<!doctype html><html lang="fa" dir="rtl"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${label} — درگاه ۴۱۰۰</title><style>body{margin:0;background:#08111f;color:#e8eef9;font-family:Segoe UI,Tahoma,sans-serif;padding:28px}main{max-width:760px;margin:auto;background:#101d31;border:1px solid #263a5b;border-radius:20px;padding:24px;box-shadow:0 20px 60px #0006}h1{margin-top:0}p,.mut{color:#9db0ca;line-height:1.9}button{border:0;border-radius:12px;padding:12px 18px;background:#7692ff;color:#07101e;font-weight:700;cursor:pointer}button:hover{filter:brightness(1.1)}#status{margin-top:18px;padding:12px;border-radius:10px;background:#0b1525;white-space:pre-wrap}pre{direction:ltr;text-align:left;background:#08111f;border:1px solid #263a5b;padding:14px;border-radius:10px;overflow:auto}a{color:#9fb3ff}</style><main><h1>${label}</h1><p>داشبورد ورود و وضعیت — همه‌چیز از درگاه ۴۱۰۰</p>${action}${command}<div id="status">در حال بررسی وضعیت…</div><p><a href="/">بازگشت به درگاه اصلی</a></p></main><script>const id=${JSON.stringify(id)};async function status(){try{const r=await fetch('/api/providers/status');const j=await r.json();const s=j.data[id];document.getElementById('status').textContent=JSON.stringify(s,null,2)}catch(e){document.getElementById('status').textContent=e.message}}document.getElementById('open')?.addEventListener('click',async()=>{const b=document.getElementById('open');b.disabled=true;b.textContent='در حال باز کردن…';try{const r=await fetch('${endpoint}',{method:'POST'});const j=await r.json();document.getElementById('status').textContent=JSON.stringify(j,null,2)}catch(e){document.getElementById('status').textContent=e.message}finally{b.disabled=false;b.textContent='باز کردن Chrome و ورود';status()}});status();setInterval(status,5000)</script></html>`;
}
const TG_BRIDGE_FILE = path.join(__dirname, '.tg-bridge.json');
function loadTgBridge() {
  const fallback = { baseUrl: 'http://127.0.0.1:4120', key: '' };
  try {
    const saved = JSON.parse(fs.readFileSync(TG_BRIDGE_FILE, 'utf8'));
    return { baseUrl: String(saved.baseUrl || fallback.baseUrl).replace(/\/+$/, ''), key: String(saved.key || '').trim() };
  } catch { return fallback; }
}
function loadNotebookLmProvider() {
  const fallback = { baseUrl: 'http://127.0.0.1:4210', token: String(process.env.NOTEBOOKLM_SERVER_TOKEN || '').trim() };
  try {
    const saved = JSON.parse(fs.readFileSync(NOTEBOOKLM_PROVIDER_FILE, 'utf8'));
    const parsed = new URL(String(saved.baseUrl || fallback.baseUrl));
    if (parsed.protocol !== 'http:' || !['127.0.0.1', 'localhost', '::1'].includes(parsed.hostname)) throw new Error('NotebookLM must stay on loopback');
    return { baseUrl: parsed.origin, token: String(process.env.NOTEBOOKLM_SERVER_TOKEN || saved.token || '').trim() };
  } catch { return fallback; }
}
function expectedNotebookLmAccount() {
  try { return fs.readFileSync(NOTEBOOKLM_EXPECTED_ACCOUNT_FILE, 'utf8').trim().toLowerCase(); }
  catch { return ''; }
}
async function checkNotebookLmAccount(provider) {
  const expected = expectedNotebookLmAccount();
  if (!expected) throw new Error('ایمیل حساب مجاز NotebookLM تنظیم نشده است');
  const info = await callHost('GET', '/v1/server/info?include_account=true', null, provider.token, provider.baseUrl, 20000);
  const actual = String(info.data?.account?.email || '').trim().toLowerCase();
  if (info.status !== 200 || !info.data?.auth?.authenticated || actual !== expected) {
    throw new Error(actual ? `حساب NotebookLM اشتباه است: ${actual}؛ حساب مجاز ${expected}` : 'هویت حساب NotebookLM تأیید نشد');
  }
  return info.data;
}
const NOTEBOOKLM_MIME = {
  wav: 'audio/wav', mp3: 'audio/mpeg', m4a: 'audio/mp4', aac: 'audio/aac',
  ogg: 'audio/ogg', opus: 'audio/opus', aiff: 'audio/aiff', aif: 'audio/aiff',
  amr: 'audio/amr', '3gp': 'audio/3gpp', '3g2': 'audio/3gpp2',
  mp4: 'video/mp4', mpeg: 'video/mpeg', wma: 'audio/x-ms-wma',
};
function notebookLmError(result, fallback) {
  return result?.data?.error?.message || result?.data?.detail || result?.data?.message || fallback || `NotebookLM HTTP ${result?.status || 502}`;
}
async function runNotebookLmTranscription(buffer, extension, keepNotebook = false) {
  const provider = loadNotebookLmProvider();
  if (!provider.token) throw new Error('NotebookLM هنوز راه‌اندازی نشده؛ setup-notebooklm.ps1 را اجرا کنید');
  await checkNotebookLmAccount(provider);
  let notebookId = '', sourceId = '';
  const title = `SmartBot call ${new Date().toISOString().replace(/[:.]/g, '-')}`;
  try {
    const created = await callHost('POST', '/v1/notebooks', { title }, provider.token, provider.baseUrl, 60000);
    notebookId = String(created.data?.id || created.data?.notebook_id || '');
    if (created.status !== 201 || !notebookId) throw new Error(notebookLmError(created, 'دفترچه NotebookLM ساخته نشد'));
    const uploaded = await callMultipart(
      `/v1/notebooks/${encodeURIComponent(notebookId)}/sources/file`,
      { title: `مکالمه ${new Date().toLocaleDateString('fa-IR')}` }, buffer,
      `conversation.${extension}`, NOTEBOOKLM_MIME[extension] || 'application/octet-stream',
      provider.token, provider.baseUrl,
    );
    sourceId = String(uploaded.data?.id || uploaded.data?.source_id || '');
    if (uploaded.status !== 201 || !sourceId) throw new Error(notebookLmError(uploaded, 'فایل صوتی در NotebookLM پذیرفته نشد'));
    const waited = await callHost('POST', `/v1/notebooks/${encodeURIComponent(notebookId)}/sources/wait`, {
      source_ids: [sourceId], timeout: 900, interval: 2,
    }, provider.token, provider.baseUrl, 16 * 60 * 1000);
    if (waited.status !== 200 || waited.data?.ok !== true) {
      const reason = waited.data?.failed?.[0]?.error || waited.data?.timed_out?.[0]?.error;
      throw new Error(reason || notebookLmError(waited, 'پردازش صوت در NotebookLM کامل نشد'));
    }
    const content = await callHost('GET', `/v1/notebooks/${encodeURIComponent(notebookId)}/sources/${encodeURIComponent(sourceId)}/content?detail=full&output_format=text&max_chars=2000000`, null, provider.token, provider.baseUrl, 120000);
    const transcript = String(content.data?.content || '').trim();
    if (content.status !== 200 || !transcript) throw new Error(notebookLmError(content, 'NotebookLM متنی از این فایل استخراج نکرد'));
    return { status: 'ready', transcript, notebookId, sourceId, kept: Boolean(keepNotebook), provider: 'notebooklm-py', charCount: Number(content.data?.char_count || transcript.length), truncated: Boolean(content.data?.truncated) };
  } finally {
    if (notebookId && !keepNotebook) {
      try { await callHost('DELETE', `/v1/notebooks/${encodeURIComponent(notebookId)}`, null, provider.token, provider.baseUrl, 60000); } catch {}
    }
  }
}
function callMultipart(apiPath, fields, buffer, filename, mimeType, token, baseUrl) {
  return new Promise((resolve, reject) => {
    let u; try { u = new URL(String(baseUrl).replace(/\/+$/, '') + apiPath); } catch { return reject(new Error('آدرس Provider نامعتبر است')); }
    const boundary = '----DeepSeekConsole' + crypto.randomBytes(12).toString('hex');
    const chunks = [];
    for (const [key, value] of Object.entries(fields || {})) chunks.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${key}"\r\n\r\n${value}\r\n`));
    chunks.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\nContent-Type: ${mimeType}\r\n\r\n`), buffer, Buffer.from(`\r\n--${boundary}--\r\n`));
    const payload = Buffer.concat(chunks), lib = u.protocol === 'https:' ? https : http;
    const headers = { Accept: 'application/json', 'Content-Type': `multipart/form-data; boundary=${boundary}`, 'Content-Length': payload.length };
    if (token) headers.Authorization = 'Bearer ' + token;
    const rq = lib.request({ hostname: u.hostname, port: u.port || undefined, path: u.pathname + u.search, method: 'POST', headers }, r => {
      let raw = ''; r.setEncoding('utf8'); r.on('data', c => { if (raw.length < 8e6) raw += c; });
      r.on('end', () => { let data = null; try { data = JSON.parse(raw); } catch {} resolve({ status: r.statusCode, data, raw }); });
    });
    rq.on('error', error => reject(error)); rq.setTimeout(30 * 60 * 1000, () => rq.destroy(new Error('مهلت بارگذاری Provider تمام شد'))); rq.end(payload);
  });
}
function runGeminiTranscription(buffer, extension) {
  const apiKey = loadGeminiApiKey();
  if (!apiKey) return Promise.reject(new Error('کلید رسمی Gemini تنظیم نشده است'));
  const tempRoot = fs.mkdtempSync(path.join(require('os').tmpdir(), 'deepseek-console-gemini-'));
  const input = path.join(tempRoot, 'conversation.' + extension);
  fs.writeFileSync(input, buffer, { mode: 0o600 });
  return new Promise((resolve, reject) => {
    const { spawn } = require('child_process');
    const script = path.join(__dirname, 'gemini_transcribe.py');
    const child = spawn('py', ['-3', script, input], { cwd: __dirname, windowsHide: true, env: { ...process.env, GEMINI_API_KEY: apiKey } });
    let stdout = '', stderr = '', finished = false;
    const timer = setTimeout(() => { if (!finished) child.kill(); }, 45 * 60 * 1000);
    child.stdout.on('data', d => { if (stdout.length < 8e6) stdout += d; });
    child.stderr.on('data', d => { if (stderr.length < 1e6) stderr += d; });
    child.on('error', error => { clearTimeout(timer); try { fs.rmSync(tempRoot, { recursive: true, force: true }); } catch {} reject(error); });
    child.on('close', code => {
      finished = true; clearTimeout(timer);
      try {
        const line = stdout.trim().split(/\r?\n/).reverse().find(x => x.trim().startsWith('{'));
        const result = line ? JSON.parse(line) : null;
        if (code !== 0 || !result?.success) throw new Error(result?.message || stderr.trim().slice(-500) || 'تبدیل Gemini ناموفق بود');
        resolve(result);
      } catch (error) { reject(error); }
      finally { try { fs.rmSync(tempRoot, { recursive: true, force: true }); } catch {} }
    });
  });
}
function isLoopback(req) {
  const ip = String(req.socket.remoteAddress || '').replace(/^::ffff:/, '');
  return LOCAL_ADDRESSES.has(ip);
}
function hasConsoleAccess(req) {
  if (isLoopback(req)) return true;
  const supplied = String(req.headers['x-console-key'] || '').trim();
  if (!supplied || supplied.length !== ACCESS_KEY.length) return false;
  return crypto.timingSafeEqual(Buffer.from(supplied), Buffer.from(ACCESS_KEY));
}
function isLocalOrigin(req) {
  const o = req.headers.origin;
  const ref = req.headers.referer;
  if (!o && !ref) return true; // درخواستِ مستقیم (curl/fetch same-page بدونِ هدر) — حالتِ عادیِ همین کنسول
  const requestHost = String(req.headers.host || '').toLowerCase();
  const check = v => { try { return new URL(v).host.toLowerCase() === requestHost; } catch { return false; } };
  if (o) return check(o);
  return check(ref);
}
function callHost(method, apiPath, body, token, hostOverride, timeoutMs = 60000) {
  return new Promise((resolve, reject) => {
    let u;
    const base = hostOverride || state.host;
    try { u = new URL(base.replace(/\/+$/, '') + apiPath); } catch { return reject(new Error('آدرسِ سایت نامعتبر است')); }
    const payload = body ? JSON.stringify(body) : null;
    const headers = { 'Content-Type': 'application/json', Accept: 'application/json' };
    if (token) headers.Authorization = 'Bearer ' + token;
    if (payload) headers['Content-Length'] = Buffer.byteLength(payload);
    const lib = u.protocol === 'https:' ? https : http;
    const rq = lib.request({ hostname: u.hostname, port: u.port || undefined, path: u.pathname + u.search, method, headers }, r => {
      let raw = ''; r.setEncoding('utf8'); r.on('data', c => { raw += c; });
      r.on('end', () => { let d = null; try { d = JSON.parse(raw); } catch {} resolve({ status: r.statusCode, data: d, raw }); });
    });
    rq.on('error', e => reject(new Error('اتصال به سایت برقرار نشد: ' + e.message)));
    rq.setTimeout(timeoutMs, () => rq.destroy(new Error('مهلت تمام شد')));
    if (payload) rq.write(payload);
    rq.end();
  });
}

// ورودِ خودکارِ حساب‌هایِ DeepSeek (رمز فقط روی همین PC؛ به هاست فقط توکنِ تازه می‌رود)
const accountLogins = require('./accountLogins')({
  baseDir: __dirname, callHost, getState: () => state, json, readBody, isLoopback, isLocalOrigin, log: m => console.log(m),
});

// ورودِ خودکارِ کنسول به SmartBot (رمز فقط با DPAPI روی همین PC؛ مغز همیشه لاگین بماند)
const hostLogin = require('./hostLogin')({ callHost, getState: () => state, json, readBody, isLoopback, isLocalOrigin, log: m => console.log(m) });

// خواندنِ فقط‌خواندنیِ مکالمه‌هایِ شخصیِ تلگرام از هاست (برایِ Studio؛ فقط از همین رایانه)
const hostRead = require('./hostRead')({ callHost, getState: () => state, json, isLoopback });

// تبِ «ربات مرورگر»: اجرا/نظارت بر عاملِ D:\browser-use-test (فقط‌خواندنی، فقط localhost)
const chatgptWeb = require('./chatgptWeb');
const llmBridgeRoutes = require('./llmBridgeRoutes')({ json, readBody, securityHeaders, port: PORT, hasAccess: (req, key) => hasConsoleAccess(req) || (key.length === ACCESS_KEY.length && crypto.timingSafeEqual(Buffer.from(key), Buffer.from(ACCESS_KEY))) });
const voiceLab = require('./voiceLab');
const browserAgent = require('./browserAgent')({ json, readBody, isLoopback, isLocalOrigin });

// استودیوی NotebookLM + Gemini (ساخت دفترچه، منبعِ لینک، تولیدِ خروجی، پژوهشِ وب، مقایسه)
const notebookStudio = require('./notebookStudio')({
  loadNotebookLmProvider, checkNotebookLmAccount, callHost, bridgeJson, readBody, isLocalOrigin, callGeminiPool, notebookLmError,
});

const server = http.createServer(async (req, res) => {
  requestStats.total++;
  const url = new URL(req.url, 'http://127.0.0.1');
  if (url.pathname.startsWith('/api/') && !rateLimitCheck(req)) {
    res.writeHead(429, securityHeaders({ 'Content-Type': 'application/json; charset=utf-8', 'Retry-After': '60' }));
    return res.end(JSON.stringify({ success: false, code: 'rate_limited', message: 'تعداد درخواست‌ها بیش از حد مجاز است؛ یک دقیقه صبر کنید' }));
  }
  try {
    if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/index.html')) {
      res.writeHead(200, securityHeaders({ 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }));
      const page = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8')
        .replaceAll('\\`', '`')
        .replaceAll('\\${', '${');
      return res.end(page);
    }
    if (req.method === 'GET' && url.pathname === '/api/notebooklm/n8n-template') {
      if (!hasConsoleAccess(req)) return json(res, 401, { success: false, message: 'کلید دسترسی کنسول لازم است' });
      res.writeHead(200, securityHeaders({ 'Content-Type': 'application/json; charset=utf-8', 'Content-Disposition': 'attachment; filename="notebooklm-n8n-starter.json"', 'Cache-Control': 'no-store' }));
      return res.end(fs.readFileSync(path.join(__dirname, 'notebooklm-n8n-starter.json')));
    }
    if (req.method === 'OPTIONS' && ['/api/stt/transcribe', '/api/gemini/chat', '/api/gemini/status', '/api/gemini/key-status', '/api/gemini/key', '/api/credentials', '/api/gemini/transcribe', '/api/providers/status', '/api/providers/chat', '/api/grok/config', '/api/chatgpt/open', '/api/qwen/open', '/api/grok/transcribe', '/api/notebooklm/status', '/api/notebooklm/transcribe'].includes(url.pathname)) {
      const origin = bridgeCorsOrigin(req);
      if (!origin) return json(res, 403, { success: false, message: 'مبدأ درخواست مجاز نیست' });
      res.writeHead(204, securityHeaders({ 'Access-Control-Allow-Origin': origin, 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type, X-Audio-Ext, X-Console-Key, X-NotebookLM-Keep', 'Access-Control-Max-Age': '600', Vary: 'Origin' }));
      return res.end();
    }
    if ((url.pathname.startsWith('/api/') || url.pathname.startsWith('/proxy/')) && !hasConsoleAccess(req)) return json(res, 401, {
      success: false, code: 'console_access_required', message: 'کلید دسترسی کنسول برای شبکه داخلی لازم است',
    });
    if (req.method === 'GET' && url.pathname === '/api/guardrails') {
      if (!isLocalOrigin(req)) return json(res, 403, { success: false, message: 'درخواست از منبعِ نامعتبر رد شد' });
      const ip = String(req.socket.remoteAddress || '').replace(/^::ffff:/, '');
      const entry = rateLimitState.get(ip);
      return json(res, 200, { success: true, data: { config: GUARDRAILS, rateLimit: { ip, count: entry ? entry.count : 0, resetAt: entry ? entry.resetAt : null, remaining: entry ? Math.max(0, (LOCAL_ADDRESSES.has(ip) ? RATE_LIMIT_MAX * 4 : RATE_LIMIT_MAX) - entry.count) : RATE_LIMIT_MAX }, stats: { total: requestStats.total, errors: requestStats.errors, coalesced: requestStats.coalesced } } });
    }
    if (req.method === 'GET' && url.pathname === '/api/keys') {
      if (!hasConsoleAccess(req)) return json(res, 401, { success: false, message: 'کلید دسترسی کنسول لازم است' });
      const masked = ACCESS_KEY.length > 8 ? ACCESS_KEY.slice(0, 4) + '…' + ACCESS_KEY.slice(-4) : '****';
      return json(res, 200, { success: true, data: { keys: [{ name: 'console-access', masked, length: ACCESS_KEY.length, createdAt: null }], stats: { totalKeys: 1, activeKeys: 1 } } });
    }
    if (req.method === 'GET' && url.pathname === '/api/network') {
      const nets = require('os').networkInterfaces();
      const addresses = Object.values(nets).flat().filter(x => x && x.family === 'IPv4' && !x.internal).map(x => `http://${x.address}:${PORT}/`);
      return json(res, 200, { success: true, data: { bindHost: BIND_HOST, port: PORT, localOnly: BIND_HOST === '127.0.0.1', addresses, accessKeyRequiredForRemote: true, accessKeyFile: path.basename(ACCESS_KEY_FILE) } });
    }
    if (req.method === 'GET' && url.pathname === '/health') return json(res, 200, {
      status: 'ok', service: 'deepseek-console', localOnly: BIND_HOST === '127.0.0.1', bindHost: BIND_HOST, uptimeSec: Math.floor((Date.now() - startedAt) / 1000),
      loggedIn: !!state.token, autoLogin: hostLogin.status(), host: state.host, cacheVersion: CACHE_VERSION, inflightReads: inflightReads.size, requests: { ...requestStats },
    });
    if (url.pathname === '/api/session') return json(res, 200, { host: state.host, loggedIn: !!state.token, user: state.user });
    if (url.pathname === '/api/host-login') return hostLogin.handle(req, res, url);
    if (req.method === 'GET' && url.pathname === '/api/host-read/convs') return hostRead.handle(req, res);
    if (url.pathname === '/api/logins' || url.pathname.startsWith('/api/logins/')) return accountLogins.handle(req, res, url);
    if (req.method === 'POST' && ['/api/login', '/api/logout'].includes(url.pathname)) {
      if (!isLocalOrigin(req)) return json(res, 403, { success: false, message: 'درخواست از منبعِ نامعتبر رد شد' });
    }
    if (req.method === 'POST' && url.pathname === '/api/login') {
      const b = JSON.parse((await readBody(req)) || '{}');
      const candidateHost = b.host ? String(b.host).trim().replace(/\/+$/, '') : state.host;
      const r = await callHost('POST', '/api/auth/login', { username: b.username, password: b.password }, null, candidateHost);
      const token = r.data && r.data.success && r.data.data && r.data.data.token;
      if (!token) return json(res, 401, { success: false, message: (r.data && r.data.message) || 'ورود ناموفق' });
      const hostChanged = state.host !== candidateHost;
      state.host = candidateHost; state.token = token; state.user = b.username;
      cacheStore.clear();
      if (hostChanged) clearReadCache();
      return json(res, 200, { success: true, user: state.user });
    }
    if (req.method === 'POST' && url.pathname === '/api/logout') { state.token = null; state.user = null; cacheStore.clear(); clearReadCache(); return json(res, 200, { success: true }); }
    if (req.method === 'GET' && url.pathname === '/api/voice/status') return json(res, 200, { success: true, data: { shenava: Boolean(await voiceLab.health()) } });
    if (req.method === 'GET' && url.pathname === '/api/voice/library') return json(res, 200, { success: true, data: voiceLab.library() });
    if (req.method === 'GET' && url.pathname === '/api/voice/library/file') {
      const full = voiceLab.libraryFile(url.searchParams.get('src'), String(url.searchParams.get('file') || ''));
      if (!full) return json(res, 404, { success: false, message: 'فایل صوتی پیدا نشد' });
      res.writeHead(200, securityHeaders({ 'Content-Type': 'audio/wav', 'Cache-Control': 'no-store' }));
      return fs.createReadStream(full).pipe(res);
    }
    if (req.method === 'POST' && url.pathname === '/api/voice/shenava') {
      if (!isLocalOrigin(req)) return json(res, 403, { success: false, message: 'درخواست از منبع نامعتبر رد شد' });
      const ext = String(req.headers['x-audio-ext'] || 'wav').toLowerCase();
      if (!new Set(['wav', 'mp3', 'm4a', 'ogg', 'oga', 'opus', 'webm']).has(ext)) return json(res, 415, { success: false, message: 'فرمت فایل صوتی پشتیبانی نمی‌شود' });
      try { return json(res, 200, { success: true, data: await voiceLab.transcribe(await readBuffer(req, 50 * 1024 * 1024), ext) }); }
      catch (error) { return json(res, 502, { success: false, message: error.message }); }
    }
    if (req.method === 'POST' && url.pathname === '/api/stt/transcribe') {
      const corsOrigin = bridgeCorsOrigin(req);
      if (!isLocalOrigin(req) && !corsOrigin) return bridgeJson(req, res, 403, { success: false, message: 'درخواست از منبع نامعتبر رد شد' });
      const ext = String(req.headers['x-audio-ext'] || 'wav').toLowerCase();
      if (!new Set(['wav', 'mp3', 'm4a', 'ogg', 'oga', 'opus', 'webm']).has(ext)) return bridgeJson(req, res, 415, { success: false, message: 'فرمت فایل صوتی پشتیبانی نمی‌شود' });
      try {
        const audio = await readBuffer(req, 100 * 1024 * 1024);
        if (!audio.length) return bridgeJson(req, res, 400, { success: false, message: 'فایل صوتی خالی است' });
        const result = await runLocalTranscription(audio, ext);
        return bridgeJson(req, res, 200, { success: true, data: { status: result.status, transcript: result.transcript, duration: Number(result.media.duration || 0), elapsedSeconds: Number(result.report?.runtime?.elapsedSeconds || 0), quality: result.quality, segments: result.segments } });
      } catch (error) { return bridgeJson(req, res, 500, { success: false, message: error.message || 'خطا در تبدیل صوت' }); }
    }
    if (req.method === 'GET' && url.pathname === '/api/notebooklm/status') {
      const corsOrigin = bridgeCorsOrigin(req);
      if (!isLocalOrigin(req) && !corsOrigin) return bridgeJson(req, res, 403, { success: false, message: 'درخواست از منبع نامعتبر رد شد' });
      const provider = loadNotebookLmProvider();
      if (!provider.token) return bridgeJson(req, res, 200, { success: true, data: { configured: false, online: false, authenticated: false, baseUrl: provider.baseUrl } });
      try {
        const health = await callHost('GET', '/healthz', null, null, provider.baseUrl, 5000);
        if (health.status !== 200) return bridgeJson(req, res, 200, { success: true, data: { configured: true, online: false, authenticated: false, baseUrl: provider.baseUrl } });
        const info = await callHost('GET', '/v1/server/info?include_account=true', null, provider.token, provider.baseUrl, 20000);
        const auth = info.data?.auth || {};
        const expected = expectedNotebookLmAccount();
        const actual = String(info.data?.account?.email || '').trim().toLowerCase();
        const accountMatches = Boolean(expected && actual === expected);
        return bridgeJson(req, res, 200, { success: true, data: {
          configured: true, online: true, authenticated: info.status === 200 && Boolean(auth.authenticated) && accountMatches,
          ready: info.status === 200 && Boolean(auth.authenticated) && accountMatches, backend: info.data?.backend || 'web', baseUrl: provider.baseUrl,
          expectedAccount: expected || null, actualAccount: actual || null,
          message: info.status === 200 ? (auth.startup_error ? 'ورود Google ناقص است؛ در Firefox وارد NotebookLM شوید' : !accountMatches ? `حساب فعال اشتباه است؛ حساب مجاز ${expected || 'تنظیم نشده'} است` : '') : notebookLmError(info, 'نشست Google آماده نیست'),
        } });
      } catch (error) {
        return bridgeJson(req, res, 200, { success: true, data: { configured: true, online: false, authenticated: false, baseUrl: provider.baseUrl, message: error.message } });
      }
    }
    if (url.pathname.startsWith('/api/bagent/')) return browserAgent.handle(req, res, url);
    if (url.pathname.startsWith('/api/notebooklm/studio/')) return notebookStudio.handle(req, res, url);
    if (url.pathname === '/api/notebooklm/workspace' || url.pathname.startsWith('/api/notebooklm/workspace/')) {
      if (!isLocalOrigin(req)) return bridgeJson(req, res, 403, { success: false, message: 'مبدأ درخواست مجاز نیست' });
      const provider = loadNotebookLmProvider();
      try {
        await checkNotebookLmAccount(provider);
        const parts = url.pathname.split('/').filter(Boolean);
        const notebookId = parts[3];
        if (notebookId && !/^[a-f0-9-]{36}$/i.test(notebookId)) return bridgeJson(req, res, 400, { success: false, message: 'شناسه دفترچه نامعتبر است' });
        let route, body = null;
        if (req.method === 'GET' && parts.length === 3) route = '/v1/notebooks';
        else if (req.method === 'GET' && parts.length === 5 && parts[4] === 'sources') route = `/v1/notebooks/${notebookId}/sources`;
        else if (req.method === 'POST' && parts.length === 5 && parts[4] === 'chat') {
          body = JSON.parse((await readBody(req)) || '{}');
          if (typeof body.question !== 'string' || !body.question.trim() || body.question.length > 4000) return bridgeJson(req, res, 400, { success: false, message: 'پرسش باید بین ۱ تا ۴۰۰۰ نویسه باشد' });
          body = { question: body.question.trim(), conversation_id: typeof body.conversation_id === 'string' ? body.conversation_id.slice(0, 120) : null };
          route = `/v1/notebooks/${notebookId}/chat`;
        } else if (req.method === 'POST' && parts.length === 5 && parts[4] === 'text') {
          body = JSON.parse((await readBody(req)) || '{}');
          if (typeof body.title !== 'string' || !body.title.trim() || body.title.length > 160 || typeof body.text !== 'string' || !body.text.trim() || body.text.length > 50000) return bridgeJson(req, res, 400, { success: false, message: 'عنوان یا متن منبع نامعتبر است' });
          body = { title: body.title.trim(), text: body.text.trim() };
          route = `/v1/notebooks/${notebookId}/sources/text`;
        } else return bridgeJson(req, res, 404, { success: false, message: 'عملیات NotebookLM پیدا نشد' });
        const result = await callHost(req.method, route, body, provider.token, provider.baseUrl, 120000);
        return bridgeJson(req, res, result.status || 502, { success: result.status >= 200 && result.status < 300, data: result.data, message: result.status >= 400 ? notebookLmError(result) : undefined });
      } catch (error) { return bridgeJson(req, res, 502, { success: false, message: error.message || 'NotebookLM در دسترس نیست' }); }
    }
    if (req.method === 'POST' && url.pathname === '/api/notebooklm/transcribe') {
      const corsOrigin = bridgeCorsOrigin(req);
      if (!isLocalOrigin(req) && !corsOrigin) return bridgeJson(req, res, 403, { success: false, message: 'درخواست از منبع نامعتبر رد شد' });
      const ext = String(req.headers['x-audio-ext'] || 'wav').toLowerCase();
      if (!Object.prototype.hasOwnProperty.call(NOTEBOOKLM_MIME, ext)) return bridgeJson(req, res, 415, { success: false, message: 'فرمت صوت یا ویدیو برای NotebookLM پشتیبانی نمی‌شود' });
      try {
        const media = await readBuffer(req, 100 * 1024 * 1024);
        if (!media.length) return bridgeJson(req, res, 400, { success: false, message: 'فایل خالی است' });
        const started = Date.now();
        const result = await runNotebookLmTranscription(media, ext, String(req.headers['x-notebooklm-keep'] || '') === '1');
        return bridgeJson(req, res, 200, { success: true, data: { ...result, elapsedSeconds: (Date.now() - started) / 1000 } });
      } catch (error) {
        const message = error.message || 'تبدیل NotebookLM انجام نشد';
        const code = /راه‌اندازی نشده|نشست|auth|401|403/i.test(message) ? 428 : 502;
        return bridgeJson(req, res, code, { success: false, message });
      }
    }
    if (req.method === 'GET' && url.pathname === '/api/gemini/key-status') {
      const corsOrigin = bridgeCorsOrigin(req);
      if (!isLocalOrigin(req) && !corsOrigin) return bridgeJson(req, res, 403, { success: false, message: 'درخواست از منبع نامعتبر رد شد' });
      return bridgeJson(req, res, 200, { success: true, data: { configured: Boolean(loadGeminiApiKey()) } });
    }
    if (req.method === 'POST' && url.pathname === '/api/gemini/key') {
      if (!isLoopback(req)) return bridgeJson(req, res, 403, { success: false, message: 'ثبت کلید فقط روی کامپیوتر میزبان مجاز است' });
      const input = JSON.parse((await readBody(req)) || '{}');
      const key = String(input.key || '').trim();
      if (key.length < 20 || !/^[\x21-\x7E]+$/.test(key)) return bridgeJson(req, res, 400, { success: false, message: 'کلید Gemini معتبر نیست' });
      fs.writeFileSync(GEMINI_API_KEY_FILE, key + '\n', { encoding: 'utf8', mode: 0o600 });
      return bridgeJson(req, res, 200, { success: true, data: { configured: true } });
    }
    if (req.method === 'POST' && url.pathname === '/api/gemini/transcribe') {
      const corsOrigin = bridgeCorsOrigin(req);
      if (!isLocalOrigin(req) && !corsOrigin) return bridgeJson(req, res, 403, { success: false, message: 'درخواست از منبع نامعتبر رد شد' });
      const ext = String(req.headers['x-audio-ext'] || 'wav').toLowerCase();
      if (!new Set(['wav', 'mp3', 'm4a', 'ogg', 'oga', 'opus', 'webm', 'flac', 'aac', 'aiff']).has(ext)) return bridgeJson(req, res, 415, { success: false, message: 'فرمت فایل صوتی پشتیبانی نمی‌شود' });
      if (!loadGeminiApiKey()) return bridgeJson(req, res, 428, { success: false, code: 'gemini_key_required', message: 'ابتدا کلید رسمی Gemini را در همین تب ذخیره کنید' });
      try {
        const audio = await readBuffer(req, 100 * 1024 * 1024);
        if (!audio.length) return bridgeJson(req, res, 400, { success: false, message: 'فایل صوتی خالی است' });
        const started = Date.now(), result = await runGeminiTranscription(audio, ext);
        return bridgeJson(req, res, 200, { success: true, data: { status: 'ready', transcript: result.transcript, model: result.model, provider: 'official-gemini-api', elapsedSeconds: Math.round((Date.now() - started) / 100) / 10 } });
      } catch (error) { return bridgeJson(req, res, 502, { success: false, message: error.message || 'خطا در تبدیل مستقیم Gemini' }); }
    }
    if (req.method === 'GET' && url.pathname === '/api/convex/status') {
      const corsOrigin = bridgeCorsOrigin(req);
      if (!isLocalOrigin(req) && !corsOrigin) return bridgeJson(req, res, 403, { success: false, message: 'درخواست از منبع نامعتبر رد شد' });
      const [ver, instText, dash] = await Promise.all([
        callHost('GET', '/version', null, null, CONVEX_URL, 5000).catch(() => ({ status: 0 })),
        fetch(CONVEX_URL + '/instance_name', { signal: AbortSignal.timeout(5000) }).then(r => r.ok ? r.text() : '').catch(() => ''),
        callHost('GET', '/', null, null, CONVEX_DASHBOARD_URL, 5000).catch(() => ({ status: 0 })),
      ]);
      let dbBytes = 0; try { dbBytes = fs.statSync(CONVEX_DB_FILE).size; } catch {}
      const cloud = loadConvexCloud();
      let cloudVersion = '';
      if (cloud.url) {
        try {
          const r = await fetch(cloud.url + '/version', { signal: AbortSignal.timeout(8000) });
          if (r.ok) cloudVersion = (await r.text()).trim();
        } catch {}
      }
      return bridgeJson(req, res, 200, { success: true, data: {
        url: CONVEX_URL, instance: String(instText || '').trim().replace(/^"|"$/g, '') || null,
        online: ver.status === 200, dashboard: CONVEX_DASHBOARD_URL, dashboardOnline: dash.status === 200,
        dbFile: path.basename(CONVEX_DB_FILE), dbBytes,
        cloud: { ...cloud, version: cloudVersion || null, online: Boolean(cloudVersion) },
      } });
    }
    if (url.pathname === '/api/credentials') {
      if (!isLoopback(req)) return bridgeJson(req, res, 403, { success: false, message: 'تنظیم کلیدها فقط روی کامپیوتر میزبان مجاز است' });
      if (req.method === 'GET') {
        const grok = loadGrokProvider();
        return bridgeJson(req, res, 200, { success: true, data: {
          fixed: [
            { id: 'freebuff', label: 'Freebuff API key', where: '.freebuff-api-key', configured: Boolean(loadFreebuffProvider().apiKey) },
            { id: 'gemini-node', label: 'کلید نود Gemini (از درگاه ۴۱۰۰)', where: '.gemini-node-key', configured: Boolean(geminiNodeKey('python')) },
            { id: 'gemini-go', label: 'کلید Gemini Go (از درگاه ۴۱۰۰)', where: '.gemini-go-key', configured: Boolean(geminiNodeKey('go')) },
            { id: 'grok', label: 'Grok2API (Client Key / SSO)', where: '.grok-provider.json', configured: Boolean(grok.apiKey), baseUrl: grok.baseUrl },
          ],
          providers: Object.values(loadCustomProviders()).map(p => ({ id: p.id, label: p.label, configured: Boolean(p.apiKey), baseUrl: p.baseUrl })),
        } });
      }
      if (req.method !== 'POST') return bridgeJson(req, res, 405, { success: false, message: 'متد مجاز نیست' });
      const input = JSON.parse((await readBody(req)) || '{}');
      const target = String(input.target || ''), value = String(input.value || '').trim();
      if (!value || value.length > 400 || /[\r\n]/.test(value)) return bridgeJson(req, res, 400, { success: false, message: 'مقدار باید یک خط و حداکثر ۴۰۰ نویسه باشد' });
      if (target === 'freebuff') { fs.writeFileSync(FREEBUFF_API_KEY_FILE, value + '\n', { encoding: 'utf8', mode: 0o600 }); return bridgeJson(req, res, 200, { success: true, data: { target } }); }
      if (target === 'gemini-node') { fs.writeFileSync(GEMINI_NODE_KEY_FILE, value + '\n', { encoding: 'utf8', mode: 0o600 }); return bridgeJson(req, res, 200, { success: true, data: { target } }); }
      if (target === 'gemini-go') { fs.writeFileSync(GEMINI_NODE_KEY_FILES.go, value + '\n', { encoding: 'utf8', mode: 0o600 }); return bridgeJson(req, res, 200, { success: true, data: { target } }); }
      if (target === 'grok') {
        const current = loadGrokProvider();
        fs.writeFileSync(GROK_PROVIDER_FILE, JSON.stringify({ baseUrl: current.baseUrl, apiKey: value }, null, 2), { encoding: 'utf8', mode: 0o600 });
        return bridgeJson(req, res, 200, { success: true, data: { target } });
      }
      const saved = (() => { try { return JSON.parse(fs.readFileSync(CUSTOM_PROVIDERS_FILE, 'utf8')); } catch { return {}; } })();
      const id = String(input.id || '');
      if (!saved[id] || typeof saved[id] !== 'object') return bridgeJson(req, res, 404, { success: false, message: 'Provider ناشناخته است' });
      saved[id] = { ...saved[id], apiKey: value };
      fs.writeFileSync(CUSTOM_PROVIDERS_FILE, JSON.stringify(saved, null, 2) + '\n', 'utf8');
      return bridgeJson(req, res, 200, { success: true, data: { target: 'provider', id } });
    }
    if (req.method === 'GET' && url.pathname === '/api/providers/status') {
      const corsOrigin = bridgeCorsOrigin(req);
      if (!isLocalOrigin(req) && !corsOrigin) return bridgeJson(req, res, 403, { success: false, message: 'درخواست از منبع نامعتبر رد شد' });
      const grok = loadGrokProvider(), freebuff = loadFreebuffProvider();
      const [geminiChecks, grokHealth, grokModels, freebuffModels] = await Promise.all([
        Promise.all(GEMINI_WEB_NODES.map(node =>         callHost('GET', '/v1/models', null, geminiNodeKey(node.id) || null, node.baseUrl, 10000)
          .then(result => ({ node, result })).catch(error => ({ node, result: { status: 0, error } })))),
        callHost('GET', '/healthz', null, null, grok.baseUrl, 10000).catch(error => ({ status: 0, error })),
        grok.apiKey ? callHost('GET', '/v1/models', null, grok.apiKey, grok.baseUrl, 10000).catch(error => ({ status: 0, error })) : Promise.resolve({ status: 0 }),
        freebuff.apiKey ? callHost('GET', '/models', null, freebuff.apiKey, freebuff.baseUrl, 12000).catch(error => ({ status: 0, error })) : Promise.resolve({ status: 0 }),
      ]);
      const customProviders = loadCustomProviders();
      const customChecks = await Promise.all(Object.values(customProviders).map(p =>
        callHost('GET', '/models', null, p.apiKey || null, p.baseUrl, 8000)
          .then(r => ({ id: p.id, online: r.status === 200, models: Array.isArray(r.data?.data) ? r.data.data.map(x => x.id).filter(Boolean) : [] }))
          .catch(() => ({ id: p.id, online: false, models: [] }))));
      const chatgptState = await chatgptWeb.status().catch(error => ({ online: false, loggedIn: false, message: error.message }));
      const qwenState = await chatgptWeb.qwen.status().catch(error => ({ online: false, loggedIn: false, message: error.message }));
      const geminiModels = [...new Set(geminiChecks.flatMap(({ result }) => Array.isArray(result.data?.data) ? result.data.data.map(x => x.id).filter(Boolean) : []))];
      const geminiNodes = geminiChecks.map(({ node, result }) => {
        const runtime = geminiNodeRuntime.get(node.id);
        return { id: node.id, label: node.label, online: result.status === 200, requests: runtime.requests, successes: runtime.successes, failures: runtime.failures, cooldownUntil: runtime.cooldownUntil || null };
      });
      return bridgeJson(req, res, 200, { success: true, data: {
        deepseek: { online: Boolean(state.token), configured: true, scraperBridge: '/api/scraper/deepseek' },
        gemini: { online: geminiNodes.some(node => node.online), webModels: geminiModels, officialAudioKey: Boolean(loadGeminiApiKey()), nodes: geminiNodes },
        chatgpt: chatgptState,
        qwen: qwenState,
        grok: { online: grokHealth.status === 200, configured: Boolean(grok.apiKey), baseUrl: grok.baseUrl, models: grokModels.data?.data?.map(x => x.id) || [] },
        freebuff: { online: freebuffModels.status === 200, configured: Boolean(freebuff.apiKey), baseUrl: freebuff.baseUrl, models: freebuffModels.data?.data?.map(x => x.id) || [] },
        custom: Object.values(customProviders).map(p => { const check = customChecks.find(c => c.id === p.id) || {}; return { id: p.id, label: p.label, baseUrl: p.baseUrl, configured: Boolean(p.apiKey), online: Boolean(check.online), models: check.models?.length ? check.models : p.models }; }),
      } });
    }
    if (req.method === 'POST' && url.pathname === '/api/qwen/open') {
      if (!isLoopback(req)) return bridgeJson(req, res, 403, { success: false, message: 'باز کردن Chrome فقط روی کامپیوتر میزبان مجاز است' });
      try { return bridgeJson(req, res, 200, { success: true, data: await chatgptWeb.qwen.open() }); }
      catch (error) { return bridgeJson(req, res, 502, { success: false, message: error.message }); }
    }
    if (req.method === 'POST' && url.pathname === '/api/chatgpt/open') {
      if (!isLoopback(req)) return bridgeJson(req, res, 403, { success: false, message: 'باز کردن Chrome فقط روی کامپیوتر میزبان مجاز است' });
      try { return bridgeJson(req, res, 200, { success: true, data: await chatgptWeb.open() }); }
      catch (error) { return bridgeJson(req, res, 502, { success: false, message: error.message }); }
    }
    if (req.method === 'POST' && url.pathname === '/api/grok/config') {
      if (!isLoopback(req)) return bridgeJson(req, res, 403, { success: false, message: 'تنظیم Grok فقط روی کامپیوتر میزبان مجاز است' });
      const input = JSON.parse((await readBody(req)) || '{}'), current = loadGrokProvider();
      let parsed; try { parsed = new URL(String(input.baseUrl || current.baseUrl)); } catch { return bridgeJson(req, res, 400, { success: false, message: 'آدرس Grok نامعتبر است' }); }
      if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password) return bridgeJson(req, res, 400, { success: false, message: 'آدرس Grok باید HTTP(S) و بدون اطلاعات ورود باشد' });
      const apiKey = String(input.apiKey || current.apiKey).trim();
      fs.writeFileSync(GROK_PROVIDER_FILE, JSON.stringify({ baseUrl: parsed.origin + parsed.pathname.replace(/\/+$/, ''), apiKey }, null, 2), { encoding: 'utf8', mode: 0o600 });
      return bridgeJson(req, res, 200, { success: true, data: { configured: Boolean(apiKey), baseUrl: parsed.origin + parsed.pathname.replace(/\/+$/, '') } });
    }
    if (req.method === 'POST' && url.pathname === '/api/providers/chat') {
      const corsOrigin = bridgeCorsOrigin(req);
      if (!isLocalOrigin(req) && !corsOrigin) return bridgeJson(req, res, 403, { success: false, message: 'درخواست از منبع نامعتبر رد شد' });
      const input = JSON.parse((await readBody(req)) || '{}'), provider = String(input.provider || 'gemini'), message = String(input.message || '').trim();
      if (!message || message.length > 8000) return bridgeJson(req, res, 400, { success: false, message: 'متن باید بین ۱ تا ۸۰۰۰ نویسه باشد' });
      try {
        let result, model;
        if (provider === 'gemini') {
          model = String(input.model || 'gemini-3.6-flash');
          result = await callGeminiPool({ model, messages: [{ role: 'user', content: message }], stream: false }, String(input.sessionId || 'smartbot-console-gemini'));
        } else if (provider === 'grok') {
          const grok = loadGrokProvider(); if (!grok.apiKey) return bridgeJson(req, res, 428, { success: false, message: 'ابتدا Client Key سرویس Grok2API را تنظیم کنید' });
          model = String(input.model || 'grok-chat-fast');
          result = await callHost('POST', '/v1/chat/completions', { model, messages: [{ role: 'user', content: message }], stream: false }, grok.apiKey, grok.baseUrl, 300000);
        } else if (provider === 'freebuff') {
          const fb = loadFreebuffProvider();
          if (!fb.apiKey) return bridgeJson(req, res, 428, { success: false, message: 'ابتدا کلید Freebuff را در فایل .freebuff-api-key بگذارید (freebuff.com/account/api)' });
          model = String(input.model || 'deepseek-v4.1-flash');
          result = await callHost('POST', '/chat/completions', { model, messages: [{ role: 'user', content: message }], stream: false }, fb.apiKey, fb.baseUrl, 300000);
        } else if (provider === 'qwen') {
          const reply = await chatgptWeb.qwen.chat(message);
          return bridgeJson(req, res, 200, { success: true, data: { reply, provider: 'qwen', model: 'qwen-web', usage: null, node: 'chrome-cdp' } });
        } else if (provider === 'chatgpt') {
          const reply = await chatgptWeb.chat(message);
          return bridgeJson(req, res, 200, { success: true, data: { reply, provider: 'chatgpt', model: 'chatgpt-web', usage: null, node: 'chrome-cdp' } });
        } else if (provider === 'telegram') {
          // رباتِ تلگرامی از راهِ پلِ محلی؛ input.bot = نامِ ربات در TG_BOTS (مثلاً grok). هشدار: متن به رباتِ شخصِ ثالث می‌رود.
          const tg = loadTgBridge(); if (!tg.key) return bridgeJson(req, res, 428, { success: false, message: 'پلِ تلگرام تنظیم نشده (فایل .tg-bridge.json با key)' });
          const botName = String(input.bot || 'grok').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 40) || 'grok';
          const r = await callHost('POST', '/chat', { bot: botName, text: message }, tg.key, tg.baseUrl, 240000);
          if (r.status !== 200 || !r.data?.ok || !r.data.text) return bridgeJson(req, res, r.status || 502, { success: false, message: r.data?.error || 'ربات تلگرام پاسخی نداد' });
          return bridgeJson(req, res, 200, { success: true, data: { reply: r.data.text, provider: 'telegram', model: 'tg:' + botName, usage: null, node: null } });
        } else if (loadCustomProviders()[provider]) {
          const cp = loadCustomProviders()[provider];
          model = String(input.model || cp.models[0] || '');
          if (!model) return bridgeJson(req, res, 400, { success: false, message: 'برای این Provider مدل مشخص کنید' });
          if (!cp.apiKey && !cp.optionalKey) return bridgeJson(req, res, 428, { success: false, message: `کلید ${cp.label} در .providers.json تنظیم نشده است` });
          result = await callHost('POST', '/chat/completions', { model, messages: [{ role: 'user', content: message }], stream: false }, cp.apiKey, cp.baseUrl, 180000);
        } else return bridgeJson(req, res, 400, { success: false, message: 'Provider ناشناخته است' });
        const reply = result.data?.choices?.[0]?.message?.content;
        if (result.status !== 200 || !reply) return bridgeJson(req, res, result.status || 502, { success: false, message: result.data?.error?.message || result.data?.message || `${provider} پاسخ معتبر نداد` });
        return bridgeJson(req, res, 200, { success: true, data: { reply, provider, model: result.data.model || model, usage: result.data.usage || null, node: result.node?.id || null } });
      } catch (error) { return bridgeJson(req, res, 502, { success: false, message: error.message }); }
    }
    // API محلی افزونه VS Code؛ افزونه از همین کنسول و همان نشست ورود استفاده می‌کند.
    // هیچ توکن یا رمز عبوری به افزونه یا فایل بسته منتقل نمی‌شود.
    if (req.method === 'POST' && url.pathname === '/api/extension/chat') {
      if (!isLocalOrigin(req)) return json(res, 403, { success: false, message: 'افزونه فقط از همین دستگاه مجاز است' });
      if (!state.token) return json(res, 401, { success: false, message: 'ابتدا در کنسول 4100 وارد SmartBot شوید' });
      const input = JSON.parse((await readBody(req)) || '{}');
      const message = String(input.message || '').trim();
      const model = new Set(['deepseek-chat', 'deepseek-reasoner', 'deepseek-search']).has(input.model) ? input.model : 'deepseek-chat';
      const sessionId = String(input.sessionId || 'smartbot-vscode-extension').replace(/[^a-zA-Z0-9_.:-]/g, '').slice(0, 120) || 'smartbot-vscode-extension';
      if (!message || message.length > 60000) return json(res, 400, { success: false, message: 'پیام افزونه باید بین ۱ تا ۶۰۰۰۰ نویسه باشد' });
      const result = await callHost('POST', '/api/settings/deepseek/gateway/chat', { message, model, session_id: sessionId }, state.token, state.host, 190000);
      if (result.status === 401) { state.token = null; state.user = null; hostLogin.kick(); }
      const reply = result.data?.data?.reply || result.data?.reply;
      if (result.status !== 200 || !reply) return json(res, result.status || 502, { success: false, message: result.data?.message || result.data?.error?.message || 'DeepSeek پاسخ معتبر نداد' });
      return json(res, 200, { success: true, data: { reply, model: result.data?.data?.model || result.data?.model || model, sessionId } });
    }
    // ── پنلِ Grok2API زیرِ مسیرِ /grok روی ۴۱۰۰: فایل‌هایِ ایستا از grok-panel/ و API از ۴۲۰۰ (با حذفِ پیشوندِ /grok).
    if (url.pathname === '/grok' || url.pathname.startsWith('/grok/')) {
      if (!hasConsoleAccess(req)) return json(res, 401, { success: false, code: 'console_access_required', message: 'کلید دسترسی کنسول لازم است' });
      if (url.pathname === '/grok') { res.writeHead(302, { Location: '/grok/' }); return res.end(); }
      const sub = url.pathname.slice('/grok'.length);
      if (sub === '/runtime-config.js') {
        res.writeHead(200, securityHeaders({ 'Content-Type': 'application/javascript; charset=utf-8', 'Cache-Control': 'no-store' }));
        return res.end('window.__GROK2API_RUNTIME_CONFIG__ = { apiBaseUrl: "/grok", publicApiBaseUrl: "" };\n');
      }
      if (/^\/(api|v1)\//.test(sub) || sub === '/healthz' || sub === '/readyz') {
        const target = new URL(loadGrokProvider().baseUrl);
        const headers = { ...req.headers, host: target.host }; delete headers.origin; delete headers.referer; delete headers['x-console-key'];
        if (headers.cookie) headers.cookie = String(headers.cookie);
        return new Promise(resolve => {
          const up = http.request({ host: target.hostname, port: target.port || 80, method: req.method, path: sub + url.search, headers }, upRes => {
            const outHeaders = { ...upRes.headers };
            if (outHeaders['set-cookie']) outHeaders['set-cookie'] = [].concat(outHeaders['set-cookie']).map(c => c.replace(/(;\s*Path=)(\/[^;]*)/i, (m, a, b) => a + '/grok' + b));
            if (outHeaders.location && outHeaders.location.startsWith('/')) outHeaders.location = '/grok' + outHeaders.location;
            res.writeHead(upRes.statusCode || 502, outHeaders); upRes.pipe(res); upRes.on('end', resolve);
          });
          up.on('error', error => { if (!res.headersSent) json(res, 502, { success: false, message: 'Grok2API در دسترس نیست: ' + error.message }); else res.end(); resolve(); });
          req.pipe(up);
        });
      }
      const root = path.join(__dirname, 'grok-panel');
      let file = path.normalize(path.join(root, sub === '/' ? 'index.html' : sub));
      if (!file.startsWith(root)) return json(res, 403, { success: false, message: 'مسیر نامعتبر' });
      if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) file = path.join(root, 'index.html');
      const types = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.png': 'image/png', '.ico': 'image/x-icon', '.svg': 'image/svg+xml', '.json': 'application/json', '.woff2': 'font/woff2', '.woff': 'font/woff', '.webp': 'image/webp' };
      res.writeHead(200, securityHeaders({ 'Content-Type': types[path.extname(file).toLowerCase()] || 'application/octet-stream', 'Cache-Control': file.endsWith('index.html') ? 'no-store' : 'public, max-age=3600' }));
      return fs.createReadStream(file).pipe(res);
    }
    if (req.method === 'POST' && url.pathname === '/v1/audio/speech' && hasConsoleAccess(req)) {
      const raw = await readBody(req); let input = {}; try { input = JSON.parse(raw || '{}'); } catch {}
      const voiceClient = /^chatgpt/i.test(input.model || '') ? chatgptWeb : /^qwen/i.test(input.model || '') ? chatgptWeb.qwen : null;
      if (voiceClient) {
        const text = String(input.input || '').trim();
        if (!text || text.length > 500) return json(res, 400, { error: { message: 'متن باید بین ۱ تا ۵۰۰ نویسه باشد', type: 'invalid_request_error' } });
        try {
          const { audio, mime } = await voiceClient.speak(text);
          const wav = await voiceLab.toWav(audio, /aac/i.test(mime) ? 'aac' : /wav/i.test(mime) ? 'wav' : /ogg|opus/i.test(mime) ? 'ogg' : /webm/i.test(mime) ? 'webm' : 'mp3');
          res.writeHead(200, securityHeaders({ 'Content-Type': 'audio/wav', 'Cache-Control': 'no-store' }));
          return res.end(wav);
        } catch (error) { return json(res, 502, { error: { message: error.message, type: 'upstream_error' } }); }
      }
      const grok = loadGrokProvider();
      const r = await fetch(grok.baseUrl + '/v1/audio/speech', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + grok.apiKey }, body: raw }).catch(error => ({ ok: false, status: 502, headers: new Headers(), arrayBuffer: async () => Buffer.from(JSON.stringify({ error: { message: error.message } })) }));
      res.writeHead(r.status, securityHeaders({ 'Content-Type': r.headers.get('content-type') || 'application/json' }));
      return res.end(Buffer.from(await r.arrayBuffer()));
    }
    if (await llmBridgeRoutes(req, res, url)) return;
    // ── درگاهِ واحدِ سازگار با OpenAI روی ۴۱۰۰: DeepSeek، Grok، Gemini و ChatGPT؛ بر پایهٔ نامِ مدل مسیریابی می‌شود.
    // دسترسی: محلی بدون کلید؛ شبکه با X-Console-Key یا Authorization: Bearer <کلید کنسول>.
    if (url.pathname === '/v1/models' || url.pathname.startsWith('/v1/')) {
      const bearer = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '').trim();
      const allowed = hasConsoleAccess(req) || (bearer && bearer.length === ACCESS_KEY.length && crypto.timingSafeEqual(Buffer.from(bearer), Buffer.from(ACCESS_KEY)));
      const oaErr = (status, message) => json(res, status, { error: { message, type: 'invalid_request_error' } });
      if (!allowed) return oaErr(401, 'کلید دسترسی کنسول لازم است');
      const grok = loadGrokProvider();
      if (req.method === 'GET' && url.pathname === '/v1/models') {
        const [gk, ...gm] = await Promise.all([
          grok.apiKey ? callHost('GET', '/v1/models', null, grok.apiKey, grok.baseUrl, 10000).catch(() => ({})) : Promise.resolve({}),
          ...GEMINI_WEB_NODES.map(node =>         callHost('GET', '/v1/models', null, geminiNodeKey(node.id) || null, node.baseUrl, 10000).catch(() => ({}))),
        ]);
        const customIds = (await Promise.all(Object.values(loadCustomProviders()).map(p => {
          if (!p.apiKey && !p.optionalKey) return Promise.resolve([]);
          return callHost('GET', '/models', null, p.apiKey || null, p.baseUrl, 6000)
            .then(r => (Array.isArray(r.data?.data) ? r.data.data : []).map(m => `${p.id}/${m.id}`).filter(Boolean))
            .catch(() => []);
        }))).flat();
        const ids = [
          'deepseek-chat', 'deepseek-reasoner', 'chatgpt-web', 'qwen-web',
          ...(gk.data?.data || []).map(x => x.id).filter(id => id && !id.startsWith('grok-imagine')),
          ...new Set(gm.flatMap(r => (r.data?.data || []).map(x => x.id))),
          ...customIds,
        ];
        return json(res, 200, { object: 'list', data: [...new Set(ids.filter(Boolean))].map(id => ({ id, object: 'model', owned_by: 'console-4100' })) });
      }
      if (url.pathname !== '/v1/chat/completions') {
        // بقیهٔ مسیرهای /v1 (تصویر، ویدیو، صدا، responses، messages) فقط از Grok2API پشتیبانی می‌شوند و مستقیم عبور می‌کنند.
        if (!grok.apiKey) return oaErr(428, 'Client Key سرویس Grok2API تنظیم نشده');
        const target = new URL(grok.baseUrl);
        const headers = { ...req.headers, host: target.host, authorization: 'Bearer ' + grok.apiKey }; delete headers['x-console-key']; delete headers.origin; delete headers.referer;
        return new Promise(resolve => {
          const up = http.request({ host: target.hostname, port: target.port || 80, method: req.method, path: url.pathname + url.search, headers }, upRes => { res.writeHead(upRes.statusCode || 502, upRes.headers); upRes.pipe(res); upRes.on('end', resolve); });
          up.on('error', error => { if (!res.headersSent) oaErr(502, 'Grok2API در دسترس نیست: ' + error.message); else res.end(); resolve(); });
          req.pipe(up);
        });
      }
      if (req.method !== 'POST') return oaErr(405, 'متد مجاز نیست');
      const input = JSON.parse((await readBody(req)) || '{}');
      let messages = (Array.isArray(input.messages) ? input.messages : [])
        .filter(m => m && ['system', 'user', 'assistant'].includes(m.role) && typeof m.content === 'string' && m.content.trim())
        .map(m => ({ role: m.role, content: m.content.trim() }));
      if (!messages.length && !(/^grok/i.test(String(input.model || '')) && Array.isArray(input.messages) && input.messages.length)) return oaErr(400, 'messages معتبر لازم است');
      // درگاه ۴۱۰۰ برای پروژهٔ Math-Solver نقش «ریاضی‌یار» دارد؛ اگر مصرف‌کننده
      // پیام سیستمی خودش را نفرستاده باشد، رفتار مرحله‌به‌مرحلهٔ ریاضی را پیش‌فرض کن.
      if (!messages.some(m => m.role === 'system')) {
        messages = [{ role: 'system', content: 'تو ریاضی‌یار پروژهٔ Math-Solver هستی. مسائل ریاضی را دقیق و مرحله‌به‌مرحله حل کن، نمادگذاری را روشن نگه دار، نتیجه را با جایگذاری یا بررسی کوتاه کنترل کن و اگر صورت مسئله ناقص یا مبهم است فقط سؤال روشن‌کننده بپرس. برای محاسبات عددی از حدس‌زدن خودداری کن.' }, ...messages];
      }
      const model = String(input.model || 'deepseek-chat');
      const combined = messages.length === 1 && messages[0].role === 'user' ? messages[0].content : messages.map(m => `${m.role.toUpperCase()}:\n${m.content}`).join('\n\n');
      if (combined.length > 60000) return oaErr(413, 'متن درخواست بیشتر از ۶۰۰۰۰ نویسه است');
      let reply, usage = null;
      try {
        if (/^deepseek/i.test(model)) {
          if (!state.token) return oaErr(401, 'ابتدا در کنسول 4100 وارد SmartBot شوید');
          const sessionId = 'console-v1-' + crypto.createHash('sha256').update(combined).digest('hex').slice(0, 20);
          const r = await callHost('POST', '/api/settings/deepseek/gateway/chat', { message: combined, model: /reasoner/i.test(model) ? 'deepseek-reasoner' : 'deepseek-chat', session_id: sessionId }, state.token, state.host, 190000);
          if (r.status === 401) { state.token = null; state.user = null; hostLogin.kick(); }
          reply = r.data?.data?.reply || r.data?.reply || r.data?.choices?.[0]?.message?.content;
          if (!reply && typeof r.data?.message === 'string' && r.data.message.trim().startsWith('{')) {
            try { reply = JSON.parse(r.data.message).choices?.[0]?.message?.content; } catch {}
          }
          if (!reply) return oaErr(r.status || 502, (typeof r.data?.message === 'string' && r.data.message.slice(0, 300)) || 'DeepSeek پاسخ معتبر نداد');
        } else if (/^grok/i.test(model)) {
          if (!grok.apiKey) return oaErr(428, 'Client Key سرویس Grok2API تنظیم نشده');
          if (input.stream) {
            const target = new URL(grok.baseUrl), payload = JSON.stringify({ ...input, model });
            return new Promise(resolve => {
              const up = http.request({ host: target.hostname, port: target.port || 80, method: 'POST', path: '/v1/chat/completions', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + grok.apiKey, 'Content-Length': Buffer.byteLength(payload) } }, upRes => { res.writeHead(upRes.statusCode || 502, upRes.headers); upRes.pipe(res); upRes.on('end', resolve); });
              up.on('error', error => { if (!res.headersSent) oaErr(502, error.message); else res.end(); resolve(); });
              up.end(payload);
            });
          }
          const r = await callHost('POST', '/v1/chat/completions', { ...input, model, stream: false }, grok.apiKey, grok.baseUrl, 300000);
          if (r.status === 200 && r.data?.choices?.[0]?.message?.tool_calls?.length) return json(res, 200, r.data);
          reply = r.data?.choices?.[0]?.message?.content; usage = r.data?.usage || null;
          if (!reply) return oaErr(r.status || 502, r.data?.error?.message || 'Grok پاسخ معتبر نداد');
        } else if (/^freebuff\//i.test(model)) {
          const fb = loadFreebuffProvider();
          if (!fb.apiKey) return oaErr(428, 'کلید Freebuff تنظیم نشده است');
          const r = await callHost('POST', '/chat/completions', { model: model.replace(/^freebuff\//i, ''), messages, stream: false }, fb.apiKey, fb.baseUrl, 300000);
          reply = r.data?.choices?.[0]?.message?.content; usage = r.data?.usage || null;
          if (!reply) return oaErr(r.status || 502, r.data?.error?.message || 'Freebuff پاسخ معتبر نداد');
        } else if (loadCustomProviders()[String(model).split('/')[0]]) {
          const cp = loadCustomProviders()[String(model).split('/')[0]];
          if (!cp.apiKey && !cp.optionalKey) return oaErr(428, `کلید ${cp.label} تنظیم نشده است`);
          const r = await callHost('POST', '/chat/completions', { model: String(model).split('/').slice(1).join('/'), messages, stream: false }, cp.apiKey, cp.baseUrl, 180000);
          reply = r.data?.choices?.[0]?.message?.content; usage = r.data?.usage || null;
          if (!reply) return oaErr(r.status || 502, r.data?.error?.message || `${cp.label} پاسخ معتبر نداد`);
        } else if (/^qwen/i.test(model)) {
          reply = await chatgptWeb.qwen.chat(combined);
        } else if (/^chatgpt/i.test(model)) {
          reply = await chatgptWeb.chat(combined);
        } else {
          const r = await callGeminiPool({ model, messages, stream: false }, String(req.headers['x-session-id'] || ''));
          reply = r.data?.choices?.[0]?.message?.content; usage = r.data?.usage || null;
          if (!reply) return oaErr(r.status || 502, r.data?.error?.message || 'Gemini پاسخ معتبر نداد');
        }
      } catch (error) { return oaErr(502, error.message); }
      const id = 'chatcmpl-' + crypto.randomBytes(8).toString('hex'), created = Math.floor(Date.now() / 1000);
      if (input.stream) {
        res.writeHead(200, securityHeaders({ 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache' }));
        res.write('data: ' + JSON.stringify({ id, object: 'chat.completion.chunk', created, model, choices: [{ index: 0, delta: { role: 'assistant', content: reply }, finish_reason: null }] }) + '\n\n');
        res.write('data: ' + JSON.stringify({ id, object: 'chat.completion.chunk', created, model, choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }) + '\n\n');
        return res.end('data: [DONE]\n\n');
      }
      return json(res, 200, { id, object: 'chat.completion', created, model, choices: [{ index: 0, message: { role: 'assistant', content: reply }, finish_reason: 'stop' }], usage: usage || { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 } });
    }
    // OpenAI-compatible bridge for the local messenger scraper module. It keeps
    // DeepSeek credentials inside SmartBot/this console and never exposes them
    // to the scraper or browser. Remote callers still need X-Console-Key.
    if (req.method === 'POST' && url.pathname === '/api/scraper/deepseek') {
      if (!isLocalOrigin(req)) return json(res, 403, { error: { message: 'درخواست از منبع نامعتبر رد شد' } });
      if (!state.token) return json(res, 401, { error: { message: 'ابتدا در کنسول 4100 وارد SmartBot شوید' } });
      const input = JSON.parse((await readBody(req)) || '{}');
      const messages = Array.isArray(input.messages) ? input.messages : [];
      const cleanMessages = messages
        .filter(item => item && ['system', 'user', 'assistant'].includes(item.role) && typeof item.content === 'string')
        .map(item => ({ role: item.role, content: item.content.trim() }))
        .filter(item => item.content);
      if (!cleanMessages.length) return json(res, 400, { error: { message: 'messages معتبر لازم است' } });
      const combined = cleanMessages.map(item => `${item.role.toUpperCase()}:\n${item.content}`).join('\n\n');
      if (combined.length > 60000) return json(res, 413, { error: { message: 'متن درخواست بیشتر از ۶۰۰۰۰ نویسه است' } });
      // SmartBot gateway currently exposes these stable aliases. The scraper's
      // requested public model name is mapped to the chat alias here.
      const requestedModel = String(input.model || 'deepseek-flash');
      const gatewayModel = requestedModel.includes('reasoner') ? 'deepseek-reasoner' : 'deepseek-chat';
      const sessionId = 'smartbot-scraper-' + crypto.createHash('sha256').update(combined).digest('hex').slice(0, 20);
      const instruction = `${combined}\n\nReturn only valid JSON. Do not use markdown fences.`;
      const result = await callHost('POST', '/api/settings/deepseek/gateway/chat', {
        message: instruction,
        model: gatewayModel,
        session_id: sessionId,
      }, state.token, state.host, 190000);
      if (result.status === 401) { state.token = null; state.user = null; hostLogin.kick(); }
      const reply = result.data?.data?.reply || result.data?.reply;
      if (result.status !== 200 || !reply) {
        return json(res, result.status || 502, { error: { message: result.data?.message || result.data?.error?.message || 'DeepSeek پاسخ معتبر نداد' } });
      }
      return json(res, 200, {
        id: `scraper-${Date.now()}`,
        object: 'chat.completion',
        model: result.data?.data?.model || result.data?.model || gatewayModel,
        choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: reply } }],
        usage: result.data?.data?.usage || result.data?.usage || null,
      });
    }
    if (req.method === 'GET' && url.pathname === '/api/extension/settings') {
      if (!isLocalOrigin(req)) return json(res, 403, { success: false, message: 'افزونه فقط از همین دستگاه مجاز است' });
      return json(res, 200, { success: true, exists: false, workspace_path: '' });
    }
    if (req.method === 'POST' && url.pathname === '/api/grok/transcribe') {
      const corsOrigin = bridgeCorsOrigin(req);
      if (!isLocalOrigin(req) && !corsOrigin) return bridgeJson(req, res, 403, { success: false, message: 'درخواست از منبع نامعتبر رد شد' });
      const grok = loadGrokProvider(); if (!grok.apiKey) return bridgeJson(req, res, 428, { success: false, message: 'ابتدا Client Key سرویس Grok2API را تنظیم کنید' });
      const ext = String(req.headers['x-audio-ext'] || 'wav').toLowerCase(), mime = ({ wav: 'audio/wav', mp3: 'audio/mpeg', m4a: 'audio/m4a', ogg: 'audio/ogg', oga: 'audio/ogg', opus: 'audio/opus', webm: 'audio/webm', flac: 'audio/flac', aac: 'audio/aac', aiff: 'audio/aiff' })[ext];
      if (!mime) return bridgeJson(req, res, 415, { success: false, message: 'فرمت فایل صوتی پشتیبانی نمی‌شود' });
      try {
        const audio = await readBuffer(req, 31 * 1024 * 1024), started = Date.now();
        if (!audio.length) return bridgeJson(req, res, 400, { success: false, message: 'فایل صوتی خالی است' });
        const result = await callMultipart('/v1/audio/transcriptions', { model: 'grok-stt', response_format: 'json' }, audio, 'conversation.' + ext, mime, grok.apiKey, grok.baseUrl);
        const transcript = result.data?.text || result.data?.transcript;
        if (result.status !== 200 || !transcript) return bridgeJson(req, res, result.status || 502, { success: false, message: result.data?.error?.message || result.data?.message || 'Grok متن معتبری برنگرداند' });
        return bridgeJson(req, res, 200, { success: true, data: { status: 'ready', transcript, model: 'grok-stt', provider: 'grok2api', elapsedSeconds: Math.round((Date.now() - started) / 100) / 10 } });
      } catch (error) { return bridgeJson(req, res, 502, { success: false, message: error.message || 'خطا در تبدیل Grok' }); }
    }
    if (req.method === 'GET' && url.pathname === '/api/gemini/status') {
      const corsOrigin = bridgeCorsOrigin(req);
      if (!isLocalOrigin(req) && !corsOrigin) return bridgeJson(req, res, 403, { success: false, message: 'درخواست از منبع نامعتبر رد شد' });
      try {
        const checks = await Promise.all(GEMINI_WEB_NODES.map(node =>         callHost('GET', '/v1/models', null, geminiNodeKey(node.id) || null, node.baseUrl, 10000)
          .then(result => ({ node, result })).catch(error => ({ node, result: { status: 0, error } }))));
        const models = [...new Set(checks.flatMap(({ result }) => Array.isArray(result.data?.data) ? result.data.data.map(x => x.id).filter(Boolean) : []))];
        const nodes = checks.map(({ node, result }) => ({ id: node.id, label: node.label, online: result.status === 200 }));
        const online = nodes.some(node => node.online);
        return bridgeJson(req, res, online ? 200 : 503, { success: online, data: { online, models, nodes, anonymous: true, temporaryChats: true, loadBalancing: 'sticky-failover' }, message: online ? undefined : 'هیچ گره Gemini در دسترس نیست' });
      } catch (error) { return bridgeJson(req, res, 503, { success: false, message: 'سرویس Gemini محلی در دسترس نیست: ' + error.message }); }
    }
    if (req.method === 'POST' && url.pathname === '/api/gemini/chat') {
      const corsOrigin = bridgeCorsOrigin(req);
      if (!isLocalOrigin(req) && !corsOrigin) return bridgeJson(req, res, 403, { success: false, message: 'درخواست از منبع نامعتبر رد شد' });
      try {
        const input = JSON.parse((await readBody(req)) || '{}');
        const message = String(input.message || '').trim();
        const allowedModels = new Set(['gemini-3.7-flash', 'gemini-3.6-flash', 'gemini-3.5-flash', 'gemini-3.5-flash-thinking', 'gemini-3.5-flash-thinking-lite', 'gemini-flash-lite']);
        const model = allowedModels.has(input.model) ? input.model : 'gemini-3.6-flash';
        if (!message) return bridgeJson(req, res, 400, { success: false, message: 'متن خالی است' });
        if (message.length > 8000) return bridgeJson(req, res, 413, { success: false, message: 'متن بیشتر از ۸۰۰۰ نویسه است' });
        const result = await callGeminiPool({ model, messages: [{ role: 'user', content: message }], stream: false }, String(input.session_id || input.sessionId || 'smartbot-text-judge-gemini'));
        const reply = result.data?.choices?.[0]?.message?.content;
        if (result.status !== 200 || !reply) return bridgeJson(req, res, result.status || 502, { success: false, message: result.data?.error?.message || 'Gemini پاسخ معتبر نداد' });
        return bridgeJson(req, res, 200, { success: true, data: { reply, model: result.data.model || model, provider: 'gemini-web2api-pool', node: result.node?.id || null, usage: result.data.usage || null } });
      } catch (error) { return bridgeJson(req, res, 502, { success: false, message: error.message || 'خطا در اتصال به Gemini' }); }
    }
    if (url.pathname === '/api/cache') {
      if (!isLocalOrigin(req)) return json(res, 403, { success: false, message: 'درخواست از منبعِ نامعتبر رد شد' });
      if (req.method === 'DELETE') { cacheStore.clear(); clearReadCache(); return json(res, 200, { success: true }); }
      if (req.method === 'GET') return json(res, 200, { success: true, data: {
        version: CACHE_VERSION,
        stats: { ...cacheStats },
        persistent: { enabled: true, safeEntries: [...readCacheStore.keys()].filter(isSafePersistentKey).length, file: path.basename(PERSISTENT_CACHE_FILE) },
        analysis: { size: cacheStore.size, ttlSec: CACHE_TTL_MS / 1000 },
        reads: { size: readCacheStore.size, ttlSec: READ_CACHE_TTL_MS / 1000, staleMaxSec: READ_CACHE_STALE_MS / 1000 },
        entries: [...cacheStore.entries()].map(([k, v]) => ({ type: 'analysis', key: k.slice(0, 80), ageSec: Math.round((Date.now() - v.at) / 1000) }))
          .concat([...readCacheStore.entries()].map(([k, v]) => ({ type: 'read', key: k.slice(0, 80), ageSec: Math.round((Date.now() - v.at) / 1000) })))
      } });
    }
    if (req.method === 'GET' && url.pathname === '/api/platform-audit') {
      if (!isLocalOrigin(req)) return json(res, 403, { success: false, message: 'درخواست از منبعِ نامعتبر رد شد' });
      if (!state.token) return json(res, 401, { success: false, message: 'ابتدا وارد شوید' });
      const result = await coalesced('platform-audit|' + state.host, async () => {
        const [settingsResult, gatewayResult, eventsResult] = await Promise.all([
          callHost('GET', '/api/settings/deepseek', null, state.token),
          callHost('GET', '/api/settings/deepseek/gateway/status', null, state.token),
          callHost('GET', '/api/settings/deepseek/events', null, state.token),
        ]);
        if ([settingsResult, gatewayResult, eventsResult].some(x => x.status === 401)) { state.token = null; state.user = null; hostLogin.kick(); }
        return buildPlatformAudit(settingsResult.data, gatewayResult.data, eventsResult.data);
      });
      return json(res, 200, { success: true, data: result });
    }
    // آخرین مکالماتِ واقعیِ SmartBot (از جدولِ خودِ SmartBot، نه از gateway — gateway فقط
    // یک چتِ ثابتِ مشترک به‌ازایِ هر قابلیت دارد، نه یک مکالمه به‌ازایِ هر لید)
    if (url.pathname === '/api/recent-conversations') {
      if (!isLocalOrigin(req)) return json(res, 403, { success: false, message: 'درخواست از منبعِ نامعتبر رد شد' });
      if (!state.token) return json(res, 401, { success: false, message: 'ابتدا وارد شوید' });
      const fresh = url.searchParams.get('fresh') === '1';
      const readKey = CACHE_VERSION + '|' + state.host + '|GET /api/conversations?limit=20';
      if (!fresh) {
        const hit = readCacheGet(readKey);
        if (hit) return json(res, hit.status, withReadCacheMeta(hit.data, 'hit', hit.at));
      }
      let r;
      try {
        r = await coalesced(readKey, () => callHost('GET', '/api/conversations?limit=20', null, state.token));
      } catch (error) {
        const stale = readCacheGet(readKey, true);
        if (stale) return json(res, stale.status, withReadCacheMeta(stale.data, 'stale', stale.at));
        throw error;
      }
      if (r.status === 401) { state.token = null; state.user = null; hostLogin.kick(); }
      if (r.status >= 200 && r.status < 300 && r.data) readCacheSet(readKey, r.status, r.data);
      if (r.status >= 500) {
        const stale = readCacheGet(readKey, true);
        if (stale) return json(res, stale.status, withReadCacheMeta(stale.data, 'stale', stale.at));
      }
      const responseData = r.data ? withReadCacheMeta(r.data, 'miss', Date.now()) : { success: false, message: 'پاسخِ نامعتبر از سایت (HTTP ' + r.status + ')' };
      return json(res, r.status || 502, responseData);
    }
    // ── همهٔ سرویس‌های محلی از همین پورت ۴۱۰۰ ──
    const LOCAL_SERVICES = [
      { prefix: '/svc/convex', page: '/convex', target: 'http://127.0.0.1:6791', label: 'داشبورد Convex' },
      { prefix: '/svc/convex-api', target: 'http://127.0.0.1:3210', label: 'بک‌اند Convex' },
      { prefix: '/svc/gemini-go', target: 'http://127.0.0.1:8082', label: 'Gemini Go' },
      { prefix: '/svc/gemini', target: 'http://127.0.0.1:8083', label: 'Gemini web2api' },
      { prefix: '/svc/grok', target: 'http://127.0.0.1:4200', label: 'Grok2API', health: '/health' },
      { prefix: '/svc/freebucks', target: 'http://127.0.0.1:3457', label: 'Freebucks Proxy' },
      // AIStudio2API رسمی روی ۲۰۴۸ اجرا می‌شود؛ برای حفظ سازگاری، مقدار ۸۰۹۰
      // پیش‌فرض قبلی باقی می‌ماند و با LLMGATEWAY_TARGET قابل تغییر است.
      { prefix: '/svc/llmgateway', target: String(process.env.LLMGATEWAY_TARGET || 'http://127.0.0.1:8090').replace(/\/+$/, ''), label: 'LLM Gateway / AIStudio2API' },
    ];
    if (req.method === 'GET' && url.pathname === '/api/services') {
      if (!isLoopback(req)) return bridgeJson(req, res, 403, { success: false, message: 'وضعیت سرویس‌ها فقط روی میزبان' });
      const list = await Promise.all(LOCAL_SERVICES.map(async s => {
        try {
          const hp = s.health || '/';
          const r = await callHost('GET', hp, null, null, s.target, 2500);
          return { prefix: s.prefix, page: s.page || s.prefix, label: s.label, target: s.target, online: r.status > 0 && r.status < 500 };
        } catch { return { prefix: s.prefix, page: s.page || s.prefix, label: s.label, target: s.target, online: false }; }
      }));
      return bridgeJson(req, res, 200, { success: true, data: list });
    }
    if (url.pathname === '/convex') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      return res.end(panelPage(SERVICE_PANELS.convex, 'convex'));
    }
    const panelMatch = /^\/panel\/([a-z0-9-]+)\/?$/i.exec(url.pathname);
    const dashboardMatch = /^\/dashboard\/(chatgpt|qwen|notebooklm)\/?$/i.exec(url.pathname);
    if (dashboardMatch) {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      return res.end(serviceDashboardPage(dashboardMatch[1].toLowerCase()));
    }
    if (panelMatch) {
      const panel = SERVICE_PANELS[panelMatch[1]];
      if (!panel) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); return res.end('پنل ناشناخته'); }
      // Service panels are same-origin pages; keep every login surface under port 4100.
      if (panel.path && panel.url === panel.path && panel.path.startsWith('/')) { res.writeHead(302, { Location: panel.path }); return res.end(); }
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      return res.end(panelPage(panel, panelMatch[1]));
    }
    const svcMatch = LOCAL_SERVICES.find(s => url.pathname === s.prefix || url.pathname.startsWith(s.prefix + '/'));
    if (svcMatch) {
      const target = new URL(svcMatch.target);
      const rest = (url.pathname.slice(svcMatch.prefix.length) || '/') + (url.search || '');
      const headers = { ...req.headers };
      delete headers.host; delete headers['accept-encoding']; delete headers.connection;
      headers.host = target.host;
      const upstream = http.request({ hostname: target.hostname, port: target.port, path: rest, method: req.method, headers }, up => {
        const upHeaders = { ...up.headers };
        if (upHeaders.location && String(upHeaders.location).startsWith('/') && !String(upHeaders.location).startsWith(svcMatch.prefix + '/')) {
          upHeaders.location = svcMatch.prefix + upHeaders.location;
        }
        if (String(up.headers['content-type'] || '').includes('text/html')) {
          const chunks = [];
          up.on('data', c => chunks.push(c));
          up.on('end', () => {
            const body = Buffer.concat(chunks).toString('utf8')
              .replace(/(["'(])\/_next\//g, `$1${svcMatch.prefix}/_next/`)
              .replace(/(["'(])\/static\//g, `$1${svcMatch.prefix}/static/`);
            delete upHeaders['content-length']; delete upHeaders['content-encoding'];
            res.writeHead(up.statusCode || 502, upHeaders); res.end(body);
          });
          return;
        }
        res.writeHead(up.statusCode || 502, upHeaders); up.pipe(res);
      });
      upstream.on('error', error => {
        if (!res.headersSent) bridgeJson(req, res, 502, { success: false, message: `${svcMatch.label} در دسترس نیست (${error.code || error.message})` });
      });
      if (req.method === 'GET' || req.method === 'HEAD') upstream.end(); else req.pipe(upstream);
      return;
    }
    if (url.pathname.startsWith('/proxy/')) {
      if (!isLocalOrigin(req)) return json(res, 403, { success: false, message: 'درخواست از منبعِ نامعتبر رد شد' });
      if (!state.token) return json(res, 401, { success: false, message: 'ابتدا وارد شوید' });
      const sub = url.pathname.slice('/proxy'.length); // مثلاً /gateway/status
      const body = ['POST', 'PUT'].includes(req.method) ? JSON.parse((await readBody(req)) || '{}') : null;
      const cacheable = req.method === 'POST' && CACHEABLE_PATHS.has(sub);
      const fresh = url.searchParams.get('fresh') === '1';
      const key = cacheable ? cacheKey(req.method, sub, body) : null;
      if (key && !fresh) {
        const hit = cacheGet(key);
        if (hit) return json(res, hit.status, withCacheMeta(hit.data, true, hit.at));
      }
      const upstreamParams = new URLSearchParams(url.searchParams);
      upstreamParams.delete('fresh');
      const query = upstreamParams.toString();
      const upstreamPath = '/api/settings/deepseek' + (sub === '/' ? '' : sub) + (query ? '?' + query : '');
      const readKey = req.method === 'GET' && READ_CACHEABLE_PATHS.has(sub) ? CACHE_VERSION + '|' + state.host + '|GET ' + upstreamPath : null;
      if (readKey && !fresh) {
        const hit = readCacheGet(readKey);
        if (hit) return json(res, hit.status, withReadCacheMeta(hit.data, 'hit', hit.at));
      }
      let r;
      try {
        r = readKey
          ? await coalesced(readKey, () => callHost(req.method, upstreamPath, body, state.token))
          : await callHost(req.method, upstreamPath, body, state.token);
      } catch (error) {
        const stale = readKey ? readCacheGet(readKey, true) : null;
        if (stale) return json(res, stale.status, withReadCacheMeta(stale.data, 'stale', stale.at));
        throw error;
      }
      if (r.status === 401) { state.token = null; state.user = null; hostLogin.kick(); }
      if (key && r.status >= 200 && r.status < 300) cacheSet(key, r.status, r.data);
      if (readKey && r.status >= 200 && r.status < 300 && r.data) readCacheSet(readKey, r.status, r.data);
      if (readKey && r.status >= 500) {
        const stale = readCacheGet(readKey, true);
        if (stale) return json(res, stale.status, withReadCacheMeta(stale.data, 'stale', stale.at));
      }
      if (!['GET', 'HEAD'].includes(req.method) && r.status >= 200 && r.status < 300) clearReadCache();
      const responseData = r.data
        ? (readKey ? withReadCacheMeta(r.data, 'miss', Date.now()) : withCacheMeta(r.data, false, Date.now()))
        : { success: false, message: 'پاسخِ نامعتبر از سایت (HTTP ' + r.status + ')' };
      return json(res, r.status || 502, responseData);
    }
    json(res, 404, { success: false, message: 'not found' });
  } catch (e) {
    requestStats.errors++;
    // برخی upstreamها ممکن است بعد از ارسال پاسخ خطا بدهند؛ پاسخ دوم باعث
    // ERR_HTTP_HEADERS_SENT و توقف کل درگاه می‌شد.
    if (res.headersSent) { try { res.end(); } catch {} }
    else json(res, 500, { success: false, message: e.message });
  }
});

// فقط روی همین سیستم؛ از شبکه در دسترس نیست
server.listen(PORT, BIND_HOST, () => { console.log(`DeepSeek Console: http://127.0.0.1:${PORT}   bind=${BIND_HOST}   (سایتِ هدف: ${state.host})`); accountLogins.start(); hostLogin.start(); });
