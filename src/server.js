// src/server.js
import { readFileSync, existsSync, mkdirSync, copyFileSync } from 'fs';
import { resolve } from 'path';

// Force-load .env file — OVERRIDES system environment variables
// This prevents Windows system env vars from interfering
const _scriptDir = (() => {
  try {
    // Try to get the directory path, handling Windows paths properly
    const urlPath = new URL('.', import.meta.url).pathname;
    // Handle both Windows (e.g., /D:/path) and Unix paths
    if (urlPath.match(/^\/[A-Za-z]:/)) {
      // Windows: /D:/path/to/file -> D:/path/to/file
      return urlPath.substring(1);
    }
    return urlPath;
  } catch {
    return process.cwd();
  }
})();

const envPaths = [
  resolve(process.cwd(), '.env'),
  resolve(_scriptDir, '../.env'),
  resolve(process.cwd(), '..', '.env'), // Fallback for nested structures
];
for (const envPath of envPaths) {
  if (existsSync(envPath)) {
    const lines = readFileSync(envPath, 'utf-8').split('\n');
    for (const line of lines) {
      const trimmed = line.trim();
      if (trimmed.startsWith('#') || !trimmed.includes('=')) continue;
      const eqIdx = trimmed.indexOf('=');
      const key = trimmed.substring(0, eqIdx).trim();
      const val = trimmed.substring(eqIdx + 1).trim().replace(/\r/g, '').replace(/\uFEFF/g, '');
      if (key && val) {
        process.env[key] = val; // Force override — .env wins over system env
      }
    }
    console.log(`📄 Loaded .env from: ${envPath}`);
    break;
  }
}
import express from 'express';
import cookieParser from 'cookie-parser';
import path from 'path';
import { fileURLToPath } from 'url';
import rateLimit from 'express-rate-limit';
import cors from 'cors';
import helmet from 'helmet';
import compression from 'compression';
import morgan from 'morgan';

import { DatabaseManager } from './database.js';
import { seedAdmin } from '../scripts/seed-admin.js';
import { AIRequestQueue, TokenBudget } from './services/requestQueue.js';
import logger from './logger.js';
import { ResponseCache, RateLimiter } from './services/cache.js';
import { AIProcessor } from './aiProcessor.js'; // Fix: aiProcessor is in src/
import { PDFGenerator } from './latexService.js'; // Fix: latexService is in src/
import { PDFKitGenerator } from './pdfService.js'; // Pure Node.js PDF generator (fallback)
import { PuppeteerPDFGenerator } from './pdfServicePuppeteer.js'; // Chromium-rendered PDF generator (correct RTL)
import { EnhancedPDFGenerator } from './services/enhancedPdfService.js'; // Enhanced PDF with Plotly graphs
import { createGraphData, createComparisonGraph, createSurfaceData, createContourData } from './services/plotlyService.js'; // Plotly graph generation (2D + 3D)
import * as mathCompute from './services/mathCompute.js'; // Math.js computation
import { MathSolverService } from './services/mathSolver.js';
import { checkSymbolicPythonSupport } from './services/pythonExec.js';
import { attachSymbolicGapsMethods } from './services/symbolicGapsDb.js';
import { createTelegramBot } from './services/telegramBot.js';
import { createBaleBot } from './services/baleBot.js';
import { AuthService } from './services/auth.js'; // Fix: AuthService is in services/
import { PaymentService } from './services/payment.js';
import { PythonAIBridge } from './services/pythonBridge.js';
import { NodeAIBridge, isNodeBridgeAvailable } from './services/nodeBridge.js';
import { DualAIEngine, recognizeImage } from './services/dualAI.js';
import { SymbolicEngine } from './services/symbolicEngine.js';
import { attachTeachingMethods } from './teaching/teachingDb.js';
import { TeacherService } from './teaching/teacherService.js';
import { ClaudeClient } from './services/claudeClient.js';
import { attachLessonsMethods } from './teaching/lessonsDb.js';
import { LessonReviewer } from './teaching/lessonReviewer.js';
import { attachCommunityMethods } from './community/communityDb.js';
import { attachSeImportMethods } from './community/seImportDb.js';
import { attachSupportMethods } from './support/supportDb.js';
import { attachScriptsMethods } from './scripts/scriptsDb.js';

import { createApiRouter } from './routes/api.js';
import { createAuthRouter } from './routes/auth.js';
import { createPaymentRouter } from './routes/payment.js';
import { createAdminRouter } from './routes/admin.js';
import { createCommunityRouter } from './routes/community.js';
import { createSupportRouter } from './routes/support.js';
import { createScriptsRouter } from './routes/scripts.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const gatewayBaseUrl = process.env.AI_GATEWAY_BASE_URL?.trim();
const gatewayModel = process.env.AI_GATEWAY_MODEL?.trim() || 'auto';

// ── Environment validation ──────────────────────────────────────────
// Sanitize: remove Windows \r, BOM, and leading/trailing spaces
const _apiKey = (process.env.MISTRAL_API_KEY || '').replace(/\r/g, '').replace(/\uFEFF/g, '').trim();
if (_apiKey) process.env.MISTRAL_API_KEY = _apiKey; // write back sanitized

// Show key preview for debugging
const _keyPreview = _apiKey
  ? `${_apiKey.substring(0, 8)}...${_apiKey.slice(-4)} (len:${_apiKey.length})`
  : 'NOT SET';
// Show where key came from
const _envFileKey = (() => {
  for (const ep of envPaths.slice(0,1)) {
    try {
      const lines = readFileSync(ep, 'utf-8').split('\n');
      for (const l of lines) {
        if (l.startsWith('MISTRAL_API_KEY=')) {
          const v = l.split('=')[1]?.trim().replace(/\r/g,'');
          return v ? v.substring(0,8)+'...'+v.slice(-4) : null;
        }
      }
    } catch {}
  }
  return null;
})();
console.log(`🔑 API Key: ${_keyPreview}`);
if (_envFileKey && _envFileKey !== _keyPreview) {
  console.warn(`⚠️  کلید در .env: ${_envFileKey}  ←  با کلید فعلی فرق دارد!`);
  console.warn(`   احتمالاً یک MISTRAL_API_KEY در محیط سیستم تنظیم شده.`);
  console.warn(`   در PowerShell: $env:MISTRAL_API_KEY = ""  را اجرا کنید.`);
}

if (!gatewayBaseUrl && (!_apiKey || _apiKey === 'your_mistral_api_key_here' || _apiKey.length < 10)) {
  console.error('\n' + '═'.repeat(60));
  console.error('❌  MISTRAL_API_KEY تنظیم نشده یا نامعتبر است!');
  console.error('');
  console.error('   ۱. به https://console.mistral.ai بروید');
  console.error('   ۲. یک API key بسازید (La Plateforme)');
  console.error('   ۳. در فایل .env بگذارید:');
  console.error('      MISTRAL_API_KEY=your_actual_key_here');
  console.error('');
  console.error('   ⚠  فایل .env باید در همین پوشه باشد: ' + process.cwd());
  console.error('   سپس دوباره npm start بزنید.');
  console.error('═'.repeat(60) + '\n');
  process.exit(1);
}

// Live test of API key at startup
async function _testApiKey(key) {
  try {
    const ctrl = new AbortController();
    const tid = setTimeout(() => ctrl.abort(), 8000);
    const res = await fetch('https://api.mistral.ai/v1/models', {
      headers: { 'Authorization': `Bearer ${key}` },
      signal: ctrl.signal,
    });
    clearTimeout(tid);
    if (res.status === 401) return { ok: false, reason: '401_invalid' };
    if (res.status === 403) return { ok: false, reason: '403_forbidden' };
    if (!res.ok)            return { ok: false, reason: `http_${res.status}` };
    return { ok: true };
  } catch (e) {
    if (e.name === 'AbortError') return { ok: false, reason: 'timeout' };
    return { ok: false, reason: e.message };
  }
}

const _keyTest = gatewayBaseUrl ? { ok: true } : await _testApiKey(_apiKey);
if (!_keyTest.ok) {
  console.error('\n' + '═'.repeat(60));
  if (_keyTest.reason === '401_invalid') {
    console.error('❌  کلید API نامعتبر یا منقضی شده است!');
    console.error('');
    console.error(`   کلید فعلی: ${_keyPreview}`);
    console.error('');
    console.error('   برای دریافت کلید جدید:');
    console.error('   ۱. به https://console.mistral.ai بروید');
    console.error('   ۲. وارد حساب کاربری شوید');
    console.error('   ۳. API Keys → Create new key');
    console.error('   ۴. کلید جدید را در .env جایگزین کنید:');
    console.error('      MISTRAL_API_KEY=new_key_here');
  } else if (_keyTest.reason === 'timeout') {
    console.warn('⚠️  تست API timeout شد — ادامه می‌دهیم');
  } else {
    console.warn(`⚠️  تست API: ${_keyTest.reason} — ادامه می‌دهیم`);
  }
  if (_keyTest.reason === '401_invalid') {
    console.error('═'.repeat(60) + '\n');
    process.exit(1);
  }
  console.error('═'.repeat(60) + '\n');
}
if (_keyTest.ok) console.log('✅ API Key valid — Mistral connected');

// Optional second provider (MiMo) — non-fatal if missing/invalid
// ۲۰۲۶-۱۰-۱۵ (به‌درخواستِ کاربر): اسلاتِ دومِ OpenAI-سازگار (قبلاً فقط MiMo،
// که کلیدش ۴۰۳ بود و عملاً بلااستفاده) حالا اگر MIMO_API_KEY تنظیم نشده باشد
// و DEEPSEEK_GATEWAY_* (سرویسِ web2api محلی، مثلاً http://127.0.0.1:8000/v1)
// موجود باشد، به آن gateway وصل می‌شود. ۴۴ ارجاعِ ثابتِ به شش اسلات در
// dualAI.js هست، پس اسلاتِ هفتم یک بازنویسیِ بزرگ می‌شد؛ این مسیر بدونِ
// تغییرِ dualAI.js کار می‌کند. نامِ نمایشی در لاگ درست («DeepSeek-Gateway») است.
const _mimoOwnKey = (process.env.MIMO_API_KEY || '').replace(/\r/g, '').trim();
const _gwKey  = (process.env.DEEPSEEK_GATEWAY_API_KEY || '').replace(/\r/g, '').trim();
const _gwBase = (process.env.DEEPSEEK_GATEWAY_BASE_URL || '').replace(/\r/g, '').trim().replace(/\/$/, '');
async function _probeSlot2(label, key, base) {
  try {
    const ctrl = new AbortController();
    const tid = setTimeout(() => ctrl.abort(), 8000);
    const res = await fetch(`${base}/models`, { headers: { 'Authorization': `Bearer ${key}` }, signal: ctrl.signal });
    clearTimeout(tid);
    console.log(res.ok ? `✅ API Key valid — ${label} connected` : `⚠️  کلید ${label} نامعتبر است (http_${res.status})`);
    return res.ok;
  } catch (e) {
    console.warn(`⚠️  تست کلید ${label}: ${e.name === 'AbortError' ? 'timeout' : e.message}`);
    return false;
  }
}
let _mimoKey = _mimoOwnKey;
let _mimoBase = (process.env.MIMO_BASE_URL || 'https://api.mimo.ai/v1').replace(/\/$/, '');
let _mimoModel = process.env.MIMO_MODEL || 'mimo-7b';
let _mimoLabel = 'MiMo';
let _mimoKeyValid = false;
if (_mimoOwnKey.length >= 10) _mimoKeyValid = await _probeSlot2('MiMo', _mimoOwnKey, _mimoBase);
if (!_mimoKeyValid && _gwKey.length >= 10 && _gwBase) {
  _mimoKey = _gwKey; _mimoBase = _gwBase; _mimoLabel = 'DeepSeek-Gateway';
  _mimoModel = process.env.DEEPSEEK_GATEWAY_MODEL || 'deepseek-chat';
  _mimoKeyValid = await _probeSlot2(_mimoLabel, _mimoKey, _mimoBase);
}

// Optional fourth provider (Cohere) — کلیددار مثلِ MiMo، از endpointِ سازگار
// با OpenAI استفاده می‌کند (COHERE_BASE_URL باید .../compatibility/v1 باشد)
const _cohereKey = (process.env.COHERE_API_KEY || '').replace(/\r/g, '').trim();
let _cohereKeyValid = false;
if (_cohereKey.length >= 10) {
  try {
    const ctrl = new AbortController();
    const tid = setTimeout(() => ctrl.abort(), 8000);
    const res = await fetch(`${(process.env.COHERE_BASE_URL || 'https://api.cohere.com/compatibility/v1').replace(/\/$/, '')}/models`, {
      headers: { 'Authorization': `Bearer ${_cohereKey}` },
      signal: ctrl.signal,
    });
    clearTimeout(tid);
    _cohereKeyValid = res.ok;
    console.log(_cohereKeyValid ? '✅ API Key valid — Cohere connected' : `⚠️  کلید Cohere نامعتبر است (http_${res.status}) — نادیده گرفته می‌شود`);
  } catch (e) {
    console.warn(`⚠️  تست کلید Cohere: ${e.name === 'AbortError' ? 'timeout' : e.message} — نادیده گرفته می‌شود`);
  }
}

// Optional fifth provider (Kimi/Moonshot) — کلیددار مثلِ Cohere/MiMo، از
// endpointِ سازگار با OpenAI استفاده می‌کند
const _kimiKey = (process.env.KIMI_API_KEY || '').replace(/\r/g, '').trim();
let _kimiKeyValid = false;
if (_kimiKey.length >= 10) {
  try {
    const ctrl = new AbortController();
    const tid = setTimeout(() => ctrl.abort(), 8000);
    const res = await fetch(`${(process.env.KIMI_BASE_URL || 'https://api.moonshot.ai/v1').replace(/\/$/, '')}/models`, {
      headers: { 'Authorization': `Bearer ${_kimiKey}` },
      signal: ctrl.signal,
    });
    clearTimeout(tid);
    _kimiKeyValid = res.ok;
    console.log(_kimiKeyValid ? '✅ API Key valid — Kimi connected' : `⚠️  کلید Kimi نامعتبر است (http_${res.status}) — نادیده گرفته می‌شود`);
  } catch (e) {
    console.warn(`⚠️  تست کلید Kimi: ${e.name === 'AbortError' ? 'timeout' : e.message} — نادیده گرفته می‌شود`);
  }
}

// Optional sixth provider (Google Gemini) — کلیددار، از endpointِ سازگار با
// OpenAIِ خودِ Gemini استفاده می‌کند (generativelanguage.googleapis.com/v1beta/openai)
const _geminiKey = (process.env.GEMINI_API_KEY || '').replace(/\r/g, '').trim();
let _geminiKeyValid = false;
if (_geminiKey.length >= 10) {
  try {
    const ctrl = new AbortController();
    const tid = setTimeout(() => ctrl.abort(), 8000);
    const res = await fetch(`${(process.env.GEMINI_BASE_URL || 'https://generativelanguage.googleapis.com/v1beta/openai').replace(/\/$/, '')}/models`, {
      headers: { 'Authorization': `Bearer ${_geminiKey}` },
      signal: ctrl.signal,
    });
    clearTimeout(tid);
    _geminiKeyValid = res.ok;
    console.log(_geminiKeyValid ? '✅ API Key valid — Gemini connected' : `⚠️  کلید Gemini نامعتبر است (http_${res.status}) — نادیده گرفته می‌شود`);
  } catch (e) {
    console.warn(`⚠️  تست کلید Gemini: ${e.name === 'AbortError' ? 'timeout' : e.message} — نادیده گرفته می‌شود`);
  }
}

// وضعیتِ پشتیبانیِ sympy برایِ موتورِ نمادین — symbolicEngine.js حالا برایِ حلِ
// دقیق/نامعین/نامعادله/بردارِ ویژه به آن وابسته است و بدونِ آن بی‌صدا (fail-open،
// در خودِ هر تابع) به روشِ عددیِ ضعیف‌ترِ قبلی برمی‌گردد — این وضعیت رو یک‌بار
// صریح لاگ می‌کنیم تا دیپلویمنت‌هایِ بدونِ Python نامرئی نمانند
const _symbolicPySupport = await checkSymbolicPythonSupport();

// Optional third provider (Qwen) — یا self-hosted (Ollama و مانند آن، بدون کلید)
// یا یک سرویسِ کلیددار مثلِ DashScope (QWEN_API_KEY ست شود). اگر سرویس بالا
// نباشد، بی‌صدا نادیده گرفته می‌شود — نه هر درخواست کاربر را با تلاش‌های
// ناموفق و retry به یک سرویس مرده کند کند.
let _qwenBaseValid = false;
if (process.env.QWEN_ENABLED !== 'false') {
  const _qwenBaseUrl = (process.env.QWEN_BASE_URL || 'http://localhost:11434/v1').replace(/\/$/, '');
  const _qwenApiKey = (process.env.QWEN_API_KEY || '').trim();
  try {
    const ctrl = new AbortController();
    // پیدا شد ۲۰۲۶-۰۹-۱۰: سقفِ قبلیِ ۳ ثانیه برایِ endpointِ بین‌المللیِ
    // DashScope (که از ایران گاهی ۱-۷ ثانیه طول می‌کشه) بیش‌ازحد سخت‌گیرانه
    // بود — یه تایم‌اوتِ گذرا در بوت یعنی Qwen کلِ اون اجرا نادیده گرفته
    // می‌شد، با اینکه واقعاً در دسترس بود
    const tid = setTimeout(() => ctrl.abort(), 8000);
    const res = await fetch(`${_qwenBaseUrl}/models`, {
      signal: ctrl.signal,
      headers: _qwenApiKey ? { Authorization: `Bearer ${_qwenApiKey}` } : {},
    });
    clearTimeout(tid);
    _qwenBaseValid = res.ok;
    console.log(_qwenBaseValid ? '✅ Qwen (self-hosted) در دسترس است' : `⚠️  سرویس Qwen در ${_qwenBaseUrl} پاسخ نداد (http_${res.status}) — نادیده گرفته می‌شود`);
  } catch (e) {
    console.warn(`⚠️  Qwen (${_qwenBaseUrl}) در دسترس نیست — نادیده گرفته می‌شود. برای فعال‌سازی: Ollama را نصب و 'ollama pull qwen2.5' را اجرا کنید.`);
  }
}

// ── Services ──────────────────────────────────────────────────────────
try {
  // ── Database ──────────────────────────────────────────────────────
  const db = new DatabaseManager();
  await db.connect();
  attachTeachingMethods(db); // متدهای curriculum/teacher_sessions/learned_facts
  attachLessonsMethods(db);  // متدهای user_lessons/shared_knowledge (کاربران به AI درس می‌دهند)
  attachCommunityMethods(db); // متدهای community_questions/community_answers (پرسش و پاسخ کاربران)
  attachSeImportMethods(db); // متدهای دانلودِ موضوعی/تدریجیِ Math StackExchange
  attachSymbolicGapsMethods(db); // متدهای symbolic_gaps (گزارشِ سوالاتی که موتورِ نمادین مطمئن نبود)
  attachSupportMethods(db);   // متدهای admin_questions/admin_messages (پرسش و پاسخ خصوصی با ادمین)
  attachScriptsMethods(db);   // متدهای scripts/script_stages (اسکریپت‌ساز حل مسئله)
  await seedAdmin(db); // ادمین اولیه را در اولین اجرا می‌سازد

  // ── Cache & Rate Limiter ─────────────────────────────────────────
  const cache = new ResponseCache(
    Number(process.env.MAX_CACHE_SIZE) || 500,
    Number(process.env.CACHE_TTL_DAYS) || 30
  );
  const limiter = new RateLimiter(
    Number(process.env.RATE_LIMIT_PER_USER) || 20,
    Number(process.env.RATE_LIMIT_WINDOW_SECONDS) || 60
  );

  // ── AI Processor ──────────────────────────────────────────────────
  const jsAI = new AIProcessor({
    mistralApiKey: (process.env.MISTRAL_API_KEY || '').replace(/\r/g, '').trim(),
    gatewayBaseUrl,
    gatewayApiKey: process.env.AI_GATEWAY_API_KEY,
    model: gatewayBaseUrl ? gatewayModel : (process.env.MISTRAL_MODEL || 'mistral-large-latest'),
    temperature: Number(process.env.AI_TEMPERATURE) || 0.2,
    maxTokens: Number(process.env.AI_MAX_TOKENS) || 3000,
    timeout: Number(process.env.AI_TIMEOUT) || 45000,
    maxRetries: Number(process.env.AI_MAX_RETRIES) || 3,
    enableVerification: process.env.ENABLE_VERIFICATION !== 'false',
    enableSelfCorrection: process.env.ENABLE_SELF_CORRECTION !== 'false',
    verificationThreshold: Number(process.env.VERIFICATION_THRESHOLD) || 0.75,
  });

  // ── AI Request Queue (concurrency control for 5000 concurrent users) ──
  const aiQueue = new AIRequestQueue({
    maxConcurrent: Number(process.env.AI_MAX_CONCURRENT) || 8,
    maxQueue:      Number(process.env.AI_MAX_QUEUE)      || 500,
    timeoutMs:     Number(process.env.AI_QUEUE_TIMEOUT)  || 120000,
  });

  // ── Token Budget Tracker ─────────────────────────────────────────
  const tokenBudget = new TokenBudget({
    dailyTokenLimit:  Number(process.env.DAILY_TOKEN_LIMIT)   || 5_000_000,
    monthlyTokenLimit: Number(process.env.MONTHLY_TOKEN_LIMIT) || 100_000_000,
    costPerMInput:    Number(process.env.COST_PER_M_INPUT)    || 0.003,
    costPerMOutput:   Number(process.env.COST_PER_M_OUTPUT)   || 0.009,
  });

  // ── Attach queue + budget to solver ───────────────────────────────
  jsAI._queue = aiQueue;
  jsAI._budget = tokenBudget;

  // ── AI Bridge Selection ────────────────────────────────────────────
  // Priority: Dual AI (Mistral + MiMo) > Node.js Native Bridge > Python Bridge (disabled) > JS fallback
  let ai = jsAI;
  const apiKey = (process.env.MISTRAL_API_KEY || '').trim();
  let dualAiEnabled = false;

  // Qwen اختیاری است — پیش‌فرض یک سرویس self-hosted (مثلاً Ollama روی همین سیستم) که کلید
  // نمی‌خواهد؛ با QWEN_ENABLED=false می‌توان کامل خاموشش کرد.
  const qwenConfig = _qwenBaseValid ? {
    apiKey:  (process.env.QWEN_API_KEY || 'ollama').trim(),
    baseUrl: process.env.QWEN_BASE_URL || 'http://localhost:11434/v1',
    model:   process.env.QWEN_MODEL    || 'qwen2.5',
  } : null;

  const cohereConfig = _cohereKey.length >= 10 ? {
    apiKey:  _cohereKey,
    baseUrl: process.env.COHERE_BASE_URL || 'https://api.cohere.com/compatibility/v1',
    model:   process.env.COHERE_MODEL    || 'command-a-03-2025',
  } : null;

  const kimiConfig = _kimiKey.length >= 10 ? {
    apiKey:  _kimiKey,
    baseUrl: process.env.KIMI_BASE_URL || 'https://api.moonshot.ai/v1',
    model:   process.env.KIMI_MODEL    || 'moonshot-v1-8k',
  } : null;

  const geminiConfig = _geminiKey.length >= 10 ? {
    apiKey:  _geminiKey,
    baseUrl: process.env.GEMINI_BASE_URL || 'https://generativelanguage.googleapis.com/v1beta/openai',
    model:   process.env.GEMINI_MODEL    || 'gemini-flash-latest',
  } : null;

  if (!gatewayBaseUrl && process.env.DUAL_AI_ENABLED !== 'false' && apiKey.length >= 10 && (_mimoKey.length >= 10 || qwenConfig || cohereConfig || kimiConfig || geminiConfig)) {
    try {
      ai = new DualAIEngine({
        mistral: { apiKey, model: process.env.MISTRAL_MODEL || 'mistral-large-latest' },
        mimo: {
          apiKey: _mimoKey,
          baseUrl: _mimoBase,
          model: _mimoModel,
          name: _mimoLabel,
        },
        qwen: qwenConfig,
        cohere: cohereConfig,
        kimi: kimiConfig,
        gemini: geminiConfig,
        // ابزارِ محاسبه‌ی دقیقِ وسطِ حل (symbolicToolCall.js) — نمونه‌ی جدا از
        // this.symbolic در MathSolverService (که بعداً ساخته می‌شود)، چون
        // SymbolicEngine بدونِ وابستگیِ خارجی‌ست (فقط sympy/pythonExec) و
        // هزینه‌ی یک نمونه‌ی اضافه ناچیز است — راه‌حلِ ساده‌تر از پاس‌دادنِ
        // یک نمونه‌ی مشترک بینِ دو سرویسی که در این ترتیب ساخته می‌شوند
        symbolic: new SymbolicEngine(),
        config: {
          maxConcurrent: Number(process.env.NODE_BRIDGE_CONCURRENT) || 8,
          timeoutMs:     Number(process.env.NODE_BRIDGE_TIMEOUT_MS) || 120000,
          maxRetries:    Number(process.env.NODE_BRIDGE_RETRIES)    || 3,
        },
        fallback: jsAI,
        mimoValid: _mimoKeyValid,
        cohereValid: _cohereKeyValid,
        kimiValid: _kimiKeyValid,
        geminiValid: _geminiKeyValid,
      });
      dualAiEnabled = true;
      const parts = ['Mistral', _mimoKeyValid ? _mimoLabel : null, qwenConfig ? 'Qwen' : null, _cohereKeyValid ? 'Cohere' : null, _kimiKeyValid ? 'Kimi' : null, _geminiKeyValid ? 'Gemini' : null].filter(Boolean);
      logger.info(`🔗 Dual AI Bridge: ✅ فعال (${parts.join(' + ')} موازی)${_mimoKeyValid ? '' : ` — ⚠️ کلید ${_mimoLabel} هنگام تست نامعتبر بود`}${qwenConfig ? ' — Qwen بدون تست اولیه (self-hosted)، در صورت در دسترس نبودن به‌صورت خاموش نادیده گرفته می‌شود' : ''}${cohereConfig && !_cohereKeyValid ? ' — ⚠️ کلید Cohere هنگام تست نامعتبر بود' : ''}${kimiConfig && !_kimiKeyValid ? ' — ⚠️ کلید Kimi هنگام تست نامعتبر بود' : ''}${geminiConfig && !_geminiKeyValid ? ' — ⚠️ کلید Gemini هنگام تست نامعتبر بود' : ''}`);
    } catch (error) {
      logger.warn('Dual AI init failed, falling back to Mistral-only bridge:', error.message);
      ai = jsAI;
    }
  }

  if (gatewayBaseUrl) {
    logger.info(`AI gateway enabled (model: ${gatewayModel})`);
  } else if (!dualAiEnabled) {
    if (process.env.NODE_BRIDGE_ENABLED !== 'false' && apiKey.length >= 10) {
      try {
        const nodeBridge = new NodeAIBridge(jsAI, {
          apiKey,
          model:          process.env.MISTRAL_MODEL       || 'mistral-large-latest',
          maxConcurrent:  Number(process.env.NODE_BRIDGE_CONCURRENT) || 8,
          timeoutMs:      Number(process.env.NODE_BRIDGE_TIMEOUT_MS) || 120000,
          maxRetries:     Number(process.env.NODE_BRIDGE_RETRIES)    || 3,
          retryDelay:     Number(process.env.NODE_BRIDGE_RETRY_DELAY)|| 800,
          cacheAnalysis:  process.env.NODE_BRIDGE_CACHE !== 'false',
        });
        ai = nodeBridge;
        logger.info('🔗 Node.js AI Bridge: ✅ فعال (Mistral مستقیم، بدون Python)');
      } catch (error) {
        logger.warn('Node bridge init failed, using JS processor:', error.message);
        ai = jsAI;
        logger.info('🤖 Using JS AI processor (Mistral) — fallback');
      }
    } else if (process.env.PYTHON_BRIDGE_ENABLED === 'true') {
      try {
        ai = new PythonAIBridge(jsAI, {
          timeoutMs:      Number(process.env.PYTHON_TIMEOUT)     || 120000,
          maxRetries:     Number(process.env.PYTHON_RETRIES)     || 2,
          maxConcurrent:  Number(process.env.PYTHON_CONCURRENT)  || 3,
        });
        logger.info('🐍 Python bridge: فعال (legacy)');
      } catch (error) {
        ai = jsAI;
        logger.warn('Python bridge failed, using JS fallback:', error.message);
      }
    } else {
      logger.info('🤖 Using JS AI processor (Mistral)');
    }
  }

  // Image OCR uses its own provider fallback regardless of the text bridge.
  if (!dualAiEnabled && qwenConfig) {
    const primaryOcr = ai.ocrImage?.bind(ai);
    ai.ocrImage = dataUri => recognizeImage(dataUri, primaryOcr, qwenConfig);
  }

  // ── PDF Generator ─────────────────────────────────────────────────
  // Priority: Enhanced (Plotly graphs) > Puppeteer > PDFKit > PDFGenerator
  let pdf, pdfAvailable = true;
  try {
    pdf = new EnhancedPDFGenerator({
      maxConcurrent: Number(process.env.PDF_CONCURRENT) || 3,
      maxFileSizeMB: Number(process.env.PDF_MAX_SIZE_MB) || 15,
    });
    const pdfStatus = await pdf.isAvailable();
    pdfAvailable = pdfStatus.available;
    if (!pdfAvailable) throw new Error(pdfStatus.reason || 'Chrome/Edge not found');
    logger.info(`📄 PDF generator: ${pdfStatus.version || 'available'} (Enhanced + Plotly graphs)`);
  } catch (error) {
    logger.warn('Enhanced PDF generator failed, falling back to Puppeteer:', error.message);
    try {
      pdf = new PuppeteerPDFGenerator({
        maxConcurrent: Number(process.env.PDF_CONCURRENT) || 3,
        maxFileSizeMB: Number(process.env.PDF_MAX_SIZE_MB) || 15,
      });
      const pdfStatus = await pdf.isAvailable();
      pdfAvailable = pdfStatus.available;
      if (!pdfAvailable) throw new Error(pdfStatus.reason || 'Chrome/Edge not found');
      logger.info(`📄 PDF generator: ${pdfStatus.version || 'available'} (Puppeteer)`);
    } catch (error2) {
      logger.warn('Puppeteer PDF generator failed, falling back to PDFKit:', error2.message);
      try {
        pdf = new PDFKitGenerator({
          maxConcurrent: Number(process.env.PDF_CONCURRENT) || 3,
          maxFileSizeMB: Number(process.env.PDF_MAX_SIZE_MB) || 15,
        });
        const pdfStatus = await pdf.isAvailable();
        pdfAvailable = true;
        logger.info(`📄 PDF generator: ${pdfStatus.version || 'available'} (PDFKit - pure Node.js)`);
      } catch (error3) {
        logger.warn('PDFKit failed, falling back to original generator:', error3.message);
        pdf = new PDFGenerator({
          compiler: process.env.LATEX_COMPILER || 'pdflatex',
          timeoutSeconds: Number(process.env.LATEX_TIMEOUT) || 30,
          maxConcurrent: Number(process.env.PDF_CONCURRENT) || 3,
          maxFileSizeMB: Number(process.env.PDF_MAX_SIZE_MB) || 10,
          keepTempFiles: process.env.PDF_KEEP_TEMP === 'true',
        });
        const pdfStatus = await pdf.isAvailable();
        pdfAvailable = pdfStatus.available || pdfStatus === true;
        if (!pdfAvailable) {
          logger.warn(`⚠️  pdflatex/wkhtmltopdf not found — PDF generation disabled.`);
        } else {
          logger.info(`📄 PDF generator: ${pdfStatus.version || 'available'} (${pdfStatus.compiler})`);
        }
      }
    }
  }

  // ── Services ──────────────────────────────────────────────────────
  const solver = new MathSolverService({ 
    ai, 
    db, 
    pdf: pdfAvailable ? pdf : null, 
    cache, 
    limiter 
  });
  
  const auth = new AuthService(db);
  const payment = new PaymentService(db);

  // ── ربات تلگرام — اختیاری، فقط اگر TELEGRAM_BOT_TOKEN تنظیم شده باشد.
  // مثلِ Qwen/MiMo، شکستِ راه‌اندازی نباید کلِ سرور را متوقف کند — فقط لاگ
  // می‌کند و بی‌صدا نادیده گرفته می‌شود (مثلاً وقتی تلگرام از این شبکه در
  // دسترس نیست — دیده‌شده در تستِ همین جلسه)
  let telegramBot = null;
  const telegramToken = (process.env.TELEGRAM_BOT_TOKEN || '').trim();
  if (process.env.TELEGRAM_BOT_ENABLED !== 'false' && telegramToken.length >= 20) {
    try {
      telegramBot = createTelegramBot({
        token: telegramToken,
        db, solver, payment,
        proxyUrl: (process.env.TELEGRAM_PROXY_URL || '').trim() || null,
        logger,
      });
      // پیدا شد ۲۰۲۶-۰۹-۰۴: Promise ای که Telegraf.launch() برمی‌گرداند تا
      // وقتی polling فعالانه در حال اجراست resolve نمی‌شود (این رفتارِ خودِ
      // کتابخانه‌ست، نه خطا) — یعنی .then() زیر عملاً هیچ‌وقت در حالتِ موفقِ
      // معمولی صدا زده نمی‌شود. تستِ مستقیم (bot.telegram.getMe() جدا از
      // launch()) با همین پراکسی موفق بود (۵۱۹ms)، پس همینجا صریح لاگ می‌کنیم
      // که تلاش برایِ راه‌اندازی شروع شد — نه منتظرِ resolve شدنِ launch() برایِ لاگِ موفقیت
      logger.info(`🤖 ربات تلگرام: در حالِ تلاش برایِ راه‌اندازی${(process.env.TELEGRAM_PROXY_URL || '').trim() ? ' (با پراکسی)' : ''}...`);
      telegramBot.launch().then(() => {
        logger.info('🤖 ربات تلگرام: ✅ حلقه‌ی polling متوقف شد (launch() resolve شد)');
      }).catch(err => {
        logger.warn(`🤖 ربات تلگرام: ⚠️ راه‌اندازی شکست خورد (${err.message}) — احتمالاً تلگرام از این شبکه در دسترس نیست`);
        telegramBot = null;
      });
    } catch (err) {
      logger.warn(`🤖 ربات تلگرام: ⚠️ خطا در ساخت — ${err.message}`);
      telegramBot = null;
    }
  } else {
    logger.info('🤖 ربات تلگرام: غیرفعال (TELEGRAM_BOT_TOKEN تنظیم نشده)');
  }

  // ── ربات بله — دقیقاً همون الگویِ ربات تلگرام، ولی چون بله برخلافِ تلگرام
  // مستقیم از این شبکه در دسترس است، نیازی به پراکسی نیست. جوابش هم طبقِ
  // درخواستِ کاربر PDF است، نه عکس (baleBot.js را ببینید)
  let baleBot = null;
  const baleToken = (process.env.BALE_BOT_TOKEN || '').trim();
  if (process.env.BALE_BOT_ENABLED !== 'false' && baleToken.length >= 20) {
    try {
      baleBot = createBaleBot({ token: baleToken, db, solver, payment, logger });
      logger.info('🤖 ربات بله: در حالِ تلاش برایِ راه‌اندازی...');
      baleBot.launch().then(() => {
        logger.info('🤖 ربات بله: ✅ حلقه‌ی polling متوقف شد (launch() resolve شد)');
      }).catch(err => {
        logger.warn(`🤖 ربات بله: ⚠️ راه‌اندازی شکست خورد (${err.message})`);
        baleBot = null;
      });
    } catch (err) {
      logger.warn(`🤖 ربات بله: ⚠️ خطا در ساخت — ${err.message}`);
      baleBot = null;
    }
  } else {
    logger.info('🤖 ربات بله: غیرفعال (BALE_BOT_TOKEN تنظیم نشده)');
  }

  // ── User-Taught Knowledge — هر کاربر می‌تواند به AI درس بدهد ───────
  // Mistral (یا Mistral+MiMo اگر Dual AI فعال باشد) داور خودکار صحت/کیفیت درس است
  const lessonReviewer = new LessonReviewer({ ai, db, logger });

  // ── Self-Teaching System — Mistral (و در صورت فعال بودن Dual AI، MiMo هم) ──
  // به‌عنوان دانش‌آموز روزانه. اگر ANTHROPIC_API_KEY تنظیم شده باشد، Claude
  // به‌عنوان منبع سوم/تأییدکننده مستقل اضافه می‌شود — همهٔ مدل‌ها روی هر
  // موضوع سوال می‌شوند و دانش ترکیبی در learned_facts ذخیره می‌گردد.
  const claudeClient = new ClaudeClient();
  const teacher = new TeacherService({ ai, db, logger, claude: claudeClient.isAvailable() ? claudeClient : null });
  logger.info(`🎓 منبع دوم آموزشی (Claude): ${claudeClient.isAvailable() ? '✅ فعال' : '❌ غیرفعال (ANTHROPIC_API_KEY تنظیم نشده)'}`);
  const TEACHING_ENABLED = process.env.TEACHING_ENABLED !== 'false';
  if (TEACHING_ENABLED) {
    // اجرای فوری در استارت (اگر امروز هنوز اجرا نشده) + هر ۶ ساعت چک می‌کند
    // تا اگر سرور در طول روز ری‌استارت شد، جلسه از دست نرود
    const TEACHING_CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000; // هر ۶ ساعت
    const runTeachingCheck = async () => {
      try {
        const result = await teacher.runDailySession();
        if (!result.skipped) {
          logger.info(`🎓 [Teacher] جلسه روزانه: ${result.lessonsCount} مبحث، ${result.tokensUsed} توکن، ${result.cachedHits} از کش`);
        }
      } catch (err) {
        logger.error('🎓 [Teacher] خطا در جلسه خودکار:', err.message);
      }
    };
    // ۳۰ ثانیه بعد از استارت سرور اجرا کن (نه بلافاصله، تا بقیه سرویس‌ها آماده شوند)
    setTimeout(runTeachingCheck, 30000);
    setInterval(runTeachingCheck, TEACHING_CHECK_INTERVAL_MS);
    const teachingMaxHours = Number(process.env.TEACHING_MAX_DAILY_HOURS) || 2;
    logger.info(`🎓 سیستم خودآموزی روزانه: ✅ فعال (حداکثر ${teachingMaxHours} ساعت/روز)`);
  } else {
    logger.info('🎓 سیستم خودآموزی روزانه: ❌ غیرفعال (TEACHING_ENABLED=false)');
  }

  // ── Express ────────────────────────────────────────────────────────────
  const app = express();

  // ── Security Middleware ──────────────────────────────────────────────
  app.use(helmet({
    contentSecurityPolicy: {
      directives: {
        defaultSrc:     ["'self'"],
        scriptSrc:      ["'self'", "'unsafe-inline'", "cdn.jsdelivr.net", "cdnjs.cloudflare.com", "fonts.googleapis.com"],
        scriptSrcAttr:  ["'unsafe-inline'"],
        styleSrc:       ["'self'", "'unsafe-inline'", "cdn.jsdelivr.net", "fonts.googleapis.com"],
        fontSrc:        ["'self'", "fonts.googleapis.com", "fonts.gstatic.com", "cdn.jsdelivr.net", "data:"],
        imgSrc:         ["'self'", "data:", "https:", "blob:"],
        connectSrc:     ["'self'", "cdn.jsdelivr.net", "api.mistral.ai"],
        workerSrc:      ["'self'", "blob:"],
        frameSrc:       ["'none'"],
        objectSrc:      ["'none'"],
        mediaSrc:       ["'self'"],
        manifestSrc:    ["'self'"],
        // CSP's frame-ancestors governs iframe embedding (X-Frame-Options is legacy/overridden
        // by it); without it the browser falls back to default-src 'self' and blocks embedding
        // from another local port (e.g. the web2api agent's live-preview iframe on :8000).
        frameAncestors: process.env.NODE_ENV === 'production' ? ["'self'"] : ["'self'", "http://127.0.0.1:*", "http://localhost:*"],
      },
    },
    crossOriginEmbedderPolicy: false,
    // Allow embedding in dev (iframe previews)
    frameguard: process.env.NODE_ENV === 'production' ? { action: 'deny' } : false,
  }));

  // NOTE: '*' is not a valid `origin` when `credentials: true` is also set (the
  // CORS spec forbids the wildcard from being paired with credentialed requests,
  // and browsers reject it) — so the old dev fallback silently did nothing useful.
  // Reflect any localhost/127.0.0.1 origin instead: this is the standard safe
  // pattern for local dev (covers same-origin, a separate frontend dev server on
  // another port, etc.) while still being a concrete, credential-compatible origin.
  const corsOrigins = process.env.CORS_ORIGINS
    ? process.env.CORS_ORIGINS.split(',').map(o => o.trim())
    // Render sets RENDER_EXTERNAL_URL (https://<service>.onrender.com) automatically.
    : process.env.RENDER_EXTERNAL_URL
      ? [process.env.RENDER_EXTERNAL_URL, /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/]
      : (process.env.NODE_ENV === 'production'
          ? (() => { console.error('❌  CORS_ORIGINS MUST be set in production!'); console.error('   Set CORS_ORIGINS=https://yourdomain.com in .env'); process.exit(1); })()
          : /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/);

  app.use(cors({
    origin: corsOrigins,
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization', 'Cookie'],
  }));

  // ── Logging ──────────────────────────────────────────────────────────
  app.use(morgan('combined', {
    stream: { write: message => logger.info(message.trim()) },
    skip: (req) => req.url === '/api/health' || req.url.startsWith('/.well-known'),
  }));

  // ── Body Parsers ─────────────────────────────────────────────────────
  // عکسِ OCR تا ۶MB مجاز است و base64 حدود ۳۳٪ بزرگ‌تر می‌شود؛ با سقفِ عمومیِ ۲MB عکس‌های بالای ~۱.۵MB قبل از رسیدن به route رد می‌شدند
  app.use('/api/ocr', express.json({ limit: '9mb' }));
  app.use(express.json({ limit: '2mb' }));
  app.use(express.urlencoded({ extended: true, limit: '2mb' }));
  app.use(cookieParser());
  app.set('trust proxy', 1);

  // ── Compression ──────────────────────────────────────────────────────
  app.use(compression({
    level: 6,
    threshold: 1024,
  }));

  // ── Global Rate Limit ──────────────────────────────────────────────
  app.use('/api', rateLimit({
    windowMs: 15 * 60 * 1000,
    max: Number(process.env.GLOBAL_RATE_LIMIT) || 200,
    standardHeaders: true,
    legacyHeaders: false,
    skip: (req) => req.url === '/api/health' || req.url.startsWith('/.well-known'),
    handler: (req, res) => {
      logger.warn(`Rate limit exceeded for ${req.ip}`);
      res.status(429).json({
        ok: false,
        error: 'درخواست‌های بیش از حد. لطفاً کمی صبر کنید.'
      });
    },
  }));

  // ── Suppress browser noise ───────────────────────────────────────────
  app.get('/.well-known/*', (_req, res) => res.status(204).end());

  // ── Routes ──────────────────────────────────────────────────────────
  app.use('/api/auth', createAuthRouter(auth, db));
  app.use('/api/payment', createPaymentRouter(payment, auth, db));
  app.set('authDatabase', db);
  app.set('teacher', teacher); // برای دسترسی routes/admin.js
  app.set('lessonReviewer', lessonReviewer); // برای دسترسی routes/api.js و routes/admin.js
  app.set('solver', solver); // برای دسترسی routes/admin.js (آمار AI، خروجی PDF سطوح یادگیری)
  app.set('pdf', pdfAvailable ? pdf : null); // برای خروجی PDF سطوح یادگیری در routes/admin.js
  app.use('/api/admin', createAdminRouter(db, cache));
  app.use('/api/community', createCommunityRouter(db));
  app.use('/api/support', createSupportRouter(db));
  app.use('/api/scripts', createScriptsRouter(db, ai));
  app.use('/api', createApiRouter(solver, auth, db, payment));

  // ── Health Check Endpoint ──────────────────────────────────────────
  app.get('/api/health', (req, res) => {
    res.json({
      ok: true,
      status: 'healthy',
      timestamp: new Date().toISOString(),
      services: {
        database: db.connected ? 'connected' : 'disconnected',
        pdf: pdfAvailable ? 'available' : 'unavailable',
        ai: 'ready',
        plotly: true,
        mathjs: true,
      },
      uptime: process.uptime(),
      memory: process.memoryUsage(),
    });
  });

  // ════════════════════════════════════════════════════════════════
  // Plotly Graph API — نمودار توابع ریاضی
  // ════════════════════════════════════════════════════════════════
  app.post('/api/graph', async (req, res) => {
    try {
      const {
        expression, expressions, xMin = -10, xMax = 10, title = '', type = 'line',
        // پیدا شد ۲۰۲۶-۰۹-۰۵ (به‌درخواستِ کاربر) — پارامترهایِ اضافیِ نمودارِ
        // سه‌بعدی/کانتور برایِ انتگرالِ چندگانه: تابعِ دومتغیره z=f(x,y)
        yMin = -5, yMax = 5,
      } = req.body;

      if (!expression && !expressions) {
        return res.status(400).json({ ok: false, error: 'expression یا expressions لازم است.' });
      }

      let traces = [];

      if (type === 'surface' || type === 'contour') {
        // انتگرالِ دوگانه/سه‌گانه — سطحِ خودِ تابعِ زیرِ انتگرال، نه فقط عددِ
        // نهاییِ انتگرال (که یک عدد است و نموداری ندارد)
        const builder = type === 'surface' ? createSurfaceData : createContourData;
        const trace = builder(expression, { xMin, xMax, yMin, yMax, title });
        if (trace) traces = [trace];
      } else if (expressions && Array.isArray(expressions)) {
        // Multiple expressions comparison
        traces = createComparisonGraph(expressions, { xMin, xMax });
      } else {
        // Single expression
        const trace = createGraphData(expression, { xMin, xMax, title, type });
        if (trace) traces = [trace];
      }

      if (traces.length === 0) {
        return res.status(400).json({ ok: false, error: 'خطا در پردازش عبارت ریاضی.' });
      }

      return res.json({ ok: true, traces, xMin, xMax, yMin, yMax, title, is3D: type === 'surface' });
    } catch (e) {
      return res.status(500).json({ ok: false, error: e.message });
    }
  });

  // ════════════════════════════════════════════════════════════════
  // Math Compute API — محاسبات ریاضی با mathjs
  // ════════════════════════════════════════════════════════════════
  app.post('/api/compute', async (req, res) => {
    try {
      const { operation, expression, variable = 'x', a, b } = req.body;
      
      if (!operation || !expression) {
        return res.status(400).json({ ok: false, error: 'operation و expression لازم است.' });
      }

      let result;
      switch (operation) {
        case 'evaluate':
          result = mathCompute.evaluate(expression, { x: a || 0 });
          break;
        case 'simplify':
          result = mathCompute.simplify(expression);
          break;
        case 'derivative':
          result = mathCompute.derivative(expression, variable);
          break;
        case 'integrate':
          result = mathCompute.integrate(expression, variable, a || 0, b || 1);
          break;
        case 'latex':
          result = mathCompute.toLatex(expression);
          break;
        case 'solve':
          result = mathCompute.solveEquation(expression, variable);
          break;
        case 'compute':
          result = mathCompute.computeProblem(expression);
          break;
        default:
          return res.status(400).json({ ok: false, error: `عملیات نامعتبر: ${operation}` });
      }

      return res.json({ ok: true, result, operation, expression });
    } catch (e) {
      return res.status(500).json({ ok: false, error: e.message });
    }
  });

  // ── Static Files ────────────────────────────────────────────────────
  const publicDir = path.join(__dirname, '../public');

  // پیدا شد ۲۰۲۶-۰۹-۰۶ (گزارشِ کاربر: «⚠️ نمودار در دسترس نیست») — صفحه‌ی
  // زنده (public/solve.html) قبلاً Plotly را از cdn.plot.ly لود می‌کرد؛
  // دقیقاً همون نوع محدودیتِ شبکه‌ای که برایِ تلگرام/دانلودِ Lean4 دیدیم اینجا
  // هم افتاد (curl از همین ماشین هم آن دامنه را خیلی کند/غیرقابل‌اطمینان
  // می‌دید). راه‌حل: همون الگویِ قبلاً استفاده‌شده برایِ KaTeX در enhancedPdfService —
  // یک نسخه‌ی محلی از پکیجِ npm ای که از قبل نصب است (plotly.js-dist-min) را
  // در public/vendor کپی کن تا صفحه از سرورِ خودمان لودش کند، نه یک CDNِ خارجی
  try {
    const plotlySrc = path.join(__dirname, '../node_modules/plotly.js-dist-min/plotly.min.js');
    const vendorDir = path.join(publicDir, 'vendor');
    const plotlyDest = path.join(vendorDir, 'plotly.min.js');
    if (existsSync(plotlySrc) && !existsSync(plotlyDest)) {
      mkdirSync(vendorDir, { recursive: true });
      copyFileSync(plotlySrc, plotlyDest);
      logger.info('📊 Plotly محلی در public/vendor/plotly.min.js آماده شد (به‌جایِ CDN خارجی)');
    }
  } catch (e) {
    logger.warn?.('⚠️ کپیِ محلیِ Plotly ناموفق بود — صفحه به CDN خارجی fallback می‌کند:', e.message);
  }
  // HTML files: no cache (always fresh)
  app.use(express.static(publicDir, {
    maxAge: 0,
    etag: true,
    lastModified: true,
    setHeaders: (res, filePath) => {
      if (filePath.endsWith('.html')) {
        res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
      } else if (filePath.match(/\.(woff2?)$/)) {
        // فونت‌ها هیچ‌وقت محتوایشان بدون تغییر نام فایل عوض نمی‌شود — کش طولانی امن است
        res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
      } else if (filePath.match(/\.(js|css|svg|png|ico)$/)) {
        // navbar.js/shared.css و مشابه‌ها زیر همین URL ثابت به‌مرور ویرایش می‌شوند
        // (بدون fingerprint در نام فایل) — کش «immutable» یک‌ساله باعث می‌شد مرورگر
        // برای همیشه نسخهٔ قدیمی را نشان دهد حتی بعد از تغییر واقعی محتوا؛ no-cache
        // یعنی مرورگر همچنان کش می‌کند ولی همیشه با ETag از سرور اعتبارسنجی می‌کند
        // (۳۰۴ سریع اگر تغییری نکرده، محتوای تازه اگر تغییر کرده)
        res.setHeader('Cache-Control', 'no-cache');
      }
    },
  }));

  const htmlPages = ['admin', 'analytics', 'community', 'dashboard', 'help', 'login',
    'payment', 'profile', 'register', 'scripts', 'solve', 'study', 'support', 'tools'];
  htmlPages.forEach(page => {
    app.get(`/${page}`, (req, res) => {
      const queryIndex = req.originalUrl.indexOf('?');
      const query = queryIndex === -1 ? '' : req.originalUrl.slice(queryIndex);
      res.redirect(301, `/${page}.html${query}`);
    });
  });

  app.get('*', (req, res) => {
    if (req.path === '/api' || req.path.startsWith('/api/')) {
      return res.status(404).json({ ok: false, error: 'مسیر API یافت نشد.' });
    }
    res.status(404).sendFile(path.join(publicDir, '404.html'));
  });

  // ── Error Handler ──────────────────────────────────────────────────
  app.use((err, _req, res, _next) => {
    logger.error('[Server Error]', err);
    const message = process.env.NODE_ENV === 'production'
      ? 'خطای داخلی سرور.'
      : err.message || 'خطای داخلی سرور.';
    res.status(500).json({ ok: false, error: message });
  });

  // ── Start Server ──────────────────────────────────────────────────
  const PORT = Number(process.env.MATH_SOLVER_PORT ?? process.env.PORT) || 3000;
  const HOST = process.env.MATH_SOLVER_HOST || process.env.HOST || '0.0.0.0';

  const server = app.listen(PORT, HOST, () => {
    logger.info(`\n${'═'.repeat(50)}`);
    logger.info(`🚀 Math Solver Web  →  http://localhost:${PORT}`);
    logger.info(`   🌐 Environment    : ${process.env.NODE_ENV || 'development'}`);
    logger.info(`   📄 PDF generation : ${pdfAvailable ? '✅' : '❌ (install pdflatex)'}`);
    logger.info(`   🤖 AI model       : ${gatewayBaseUrl ? gatewayModel : dualAiEnabled ? `${process.env.MISTRAL_MODEL || 'mistral-large-latest'} + ${_mimoModel} (dual)` : (process.env.MISTRAL_MODEL || 'mistral-large-latest')}`);
    logger.info(`   💾 Cache size     : ${Number(process.env.MAX_CACHE_SIZE) || 500} entries`);
    logger.info(`   ⏱️  Rate limit     : ${Number(process.env.RATE_LIMIT_PER_USER) || 20} queries/min`);
    logger.info(`   📊 Database       : ${db.connected ? '✅ connected' : '❌ disconnected'}`);
    logger.info(`   🐍 Python bridge  : ${process.env.PYTHON_BRIDGE_ENABLED === 'true' ? 'enabled' : 'disabled'}`);
    logger.info(`   🧮 Symbolic sympy : ${_symbolicPySupport.sympy ? `✅ فعال (v${_symbolicPySupport.version})` : `⚠️ غیرفعال (${_symbolicPySupport.reason}) — حل نمادین به روش عددیِ ضعیف‌تر برمی‌گردد`}`);
    logger.info(`${'═'.repeat(50)}\n`);
  });

  // ── Graceful Shutdown ──────────────────────────────────────────────
  const shutdown = async (signal) => {
    logger.info(`\nReceived ${signal}, shutting down gracefully...`);
    
    server.close(async () => {
      try {
        if (telegramBot) telegramBot.stop(signal);
        if (baleBot) baleBot.stop(signal);
        await db.close();
        if (pdfAvailable && pdf && typeof pdf.cleanup === 'function') {
          await pdf.cleanup();
        }
        if (ai && typeof ai.cleanup === 'function') {
          await ai.cleanup();
        }
        logger.info('✅ Server shutdown complete');
        process.exit(0);
      } catch (error) {
        logger.error('Error during shutdown:', error);
        process.exit(1);
      }
    });

    setTimeout(() => {
      logger.error('Forced shutdown due to timeout');
      process.exit(1);
    }, 10000);
  };

  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));

  process.on('uncaughtException', (error) => {
    logger.error('Uncaught exception:', error);
    shutdown('uncaughtException');
  });

  process.on('unhandledRejection', (reason, promise) => {
    logger.error('Unhandled rejection:', { reason, promise });
  });

} catch (error) {
  console.error('❌ Fatal error during initialization:', error);
  process.exit(1);
}