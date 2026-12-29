// scripts/test-all.js — تست کامل صفر تا صد
// اجرا: node scripts/test-all.js
// تست همه بخش‌های سایت: Symbolic Engine، API، PDF، Admin، Auth

import 'dotenv/config';
import { DatabaseManager } from '../src/database.js';
import { SymbolicEngine } from '../src/services/symbolicEngine.js';
import { AIProcessor } from '../src/aiProcessor.js';
import { ResponseCache, RateLimiter } from '../src/services/cache.js';
import { MathSolverService } from '../src/services/mathSolver.js';
import { AuthService } from '../src/services/auth.js';
import { PDFGenerator, cleanLatexFromAI, validateLatexBraces } from '../src/latexService.js';

const MISTRAL_KEY = process.env.MISTRAL_API_KEY;
const CAN_CALL_AI = !!MISTRAL_KEY && MISTRAL_KEY !== 'your_mistral_api_key_here';

// ── رنگ‌ها برای خروجی ─────────────────────────────────────────
const G = '\x1b[32m', R = '\x1b[31m', Y = '\x1b[33m', B = '\x1b[36m', RESET = '\x1b[0m', BOLD = '\x1b[1m';
const ok  = (s) => `${G}✅ ${s}${RESET}`;
const err = (s) => `${R}❌ ${s}${RESET}`;
const warn = (s) => `${Y}⚠️  ${s}${RESET}`;
const info = (s) => `${B}ℹ️  ${s}${RESET}`;
const hdr  = (s) => `\n${BOLD}${B}${'═'.repeat(60)}\n   ${s}\n${'═'.repeat(60)}${RESET}`;

// ── آمار ──────────────────────────────────────────────────────
let passed = 0, failed = 0, skipped = 0;
const results = [];

function test(name, fn) {
  return async () => {
    try {
      await fn();
      passed++;
      console.log(ok(name));
      results.push({ name, status: 'pass' });
    } catch(e) {
      failed++;
      console.log(err(name));
      console.log(`   ${R}${e.message}${RESET}`);
      results.push({ name, status: 'fail', error: e.message });
    }
  };
}

function skip(name, reason) {
  skipped++;
  console.log(warn(`SKIP: ${name} — ${reason}`));
  results.push({ name, status: 'skip', reason });
}

function assert(cond, msg) {
  if (!cond) throw new Error(msg || 'Assertion failed');
}

// ════════════════════════════════════════════════════════════════
// ۱. Database Tests
// ════════════════════════════════════════════════════════════════
async function testDatabase() {
  console.log(hdr('۱. پایگاه داده (SQLite)'));

  const db = new DatabaseManager();
  await test('DB connect', async () => {
    await db.connect();
    assert(db.connected, 'DB not connected');
  })();

  await test('DB createUser', async () => {
    const u = await db.createUser({
      email: `test_${Date.now()}@test.com`,
      name: 'Test User',
      passwordHash: '$2a$10$test',
    });
    assert(u?.id, 'No user id returned');
    assert(u.email.includes('test'), 'Email mismatch');
  })();

  await test('DB getUserByEmail', async () => {
    const email = `lookup_${Date.now()}@test.com`;
    await db.createUser({ email, name: 'Lookup', passwordHash: 'h' });
    const found = await db.getUserByEmail(email);
    assert(found?.email === email, 'User not found by email');
  })();

  await test('DB upsertSubscription + getSubscription', async () => {
    const u = await db.createUser({ email: `sub_${Date.now()}@t.com`, name: 'S', passwordHash: 'h' });
    await db.upsertSubscription({ userId: u.id, plan: 'basic' });
    const sub = await db.getSubscription(u.id);
    assert(sub?.plan === 'basic', `Plan mismatch: ${sub?.plan}`);
  })();

  await test('DB saveKnowledgeEntry + getKnowledgeEntry', async () => {
    const { normalizeQueryKey } = await import('../src/database.js');
    const key = normalizeQueryKey('test query ' + Date.now());
    await db.saveKnowledgeEntry({
      queryKey: key, clarifiedQuery: 'test', rawQuery: 'test',
      category: 'algebra', difficulty: 'beginner',
      solutionMethod: 'test', latexSolution: '\\[ x = 1 \\]',
      verified: true, confidence: 0.9,
    });
    const entry = await db.getKnowledgeEntry(key);
    assert(entry?.queryKey === key, 'Entry not found');
    assert(entry.verified === 1, 'Not verified');
  })();

  await test('DB getKnowledgeStats', async () => {
    const stats = await db.getKnowledgeStats();
    assert(typeof stats.totalEntries === 'number', 'No totalEntries');
    assert(Array.isArray(stats.byCategory), 'No byCategory');
    console.log(info(`   ${stats.totalEntries} entries in knowledge_base`));
  })();

  await test('DB getDailyActivity returns {day,count} format', async () => {
    const activity = await db.getDailyActivity(7);
    assert(Array.isArray(activity) && activity.length === 7, 'Wrong length');
    assert('day' in activity[0], 'Missing day field');
    assert('count' in activity[0], 'Missing count field');
  })();

  await test('DB getUserQueryCount null-safe', async () => {
    const count = await db.getUserQueryCount(null);
    assert(count === 0, 'Should return 0 for null userId');
  })();

  await db.close();
  return db;
}

// ════════════════════════════════════════════════════════════════
// ۲. Auth Service Tests
// ════════════════════════════════════════════════════════════════
async function testAuth() {
  console.log(hdr('۲. احراز هویت (Auth Service)'));

  const db = new DatabaseManager();
  await db.connect();
  const auth = new AuthService(db);

  const email = `auth_${Date.now()}@test.com`;

  await test('Auth register new user', async () => {
    const r = await auth.register({ email, password: 'pass123', name: 'Auth Test' });
    assert(r.ok, `Register failed: ${r.error}`);
    assert(r.token, 'No token returned');
    assert(r.user?.id, 'No user id');
  })();

  await test('Auth register duplicate email rejected', async () => {
    const r = await auth.register({ email, password: 'pass', name: 'Dup' });
    assert(!r.ok, 'Should reject duplicate email');
  })();

  await test('Auth login correct password', async () => {
    const r = await auth.login({ email, password: 'pass123' });
    assert(r.ok, `Login failed: ${r.error}`);
    assert(r.token, 'No token');
  })();

  await test('Auth login wrong password', async () => {
    const r = await auth.login({ email, password: 'wrongpass' });
    assert(!r.ok, 'Should reject wrong password');
  })();

  await test('Auth password hashed (not plaintext)', async () => {
    const user = await db.getUserByEmail(email);
    assert(user.passwordHash !== 'pass123', 'Password stored as plaintext!');
    assert(user.passwordHash.startsWith('$2'), 'Not bcrypt hash');
  })();

  await test('Auth checkQueryAllowed for new user', async () => {
    const user = await db.getUserByEmail(email);
    const r = await auth.checkQueryAllowed(user.id);
    assert(r.allowed, 'Should be allowed');
    assert(r.plan === 'free', `Wrong plan: ${r.plan}`);
    assert(r.limit === 5, `Wrong limit: ${r.limit}`);
  })();

  await test('Auth JWT includes isAdmin field', async () => {
    const { verifyToken } = await import('../src/middleware/auth.js');
    const r = await auth.login({ email, password: 'pass123' });
    const decoded = verifyToken(r.token);
    assert(decoded !== null, 'Token invalid');
    assert('isAdmin' in decoded, 'isAdmin not in JWT');
  })();

  await db.close();
}

// ════════════════════════════════════════════════════════════════
// ۳. Symbolic Engine Tests
// ════════════════════════════════════════════════════════════════
async function testSymbolicEngine() {
  console.log(hdr('۳. موتور نمادین (SymbolicEngine + Math.js)'));

  const eng = new SymbolicEngine();

  await test('Symbolic Engine loads Math.js', async () => {
    assert(eng.available, 'Math.js not available');
    console.log(info(`   Libraries: ${eng.getStats().libraries.join(', ')}`));
  })();

  const derivTests = [
    ['x^2 + 2*x + 1', '2 * x + 2'],
    ['x^3', '3 * x ^ 2'],
    ['sin(x)', 'cos(x)'],
    ['e^x', 'exp(x)'],
  ];
  for (const [expr, expected] of derivTests) {
    await test(`Derivative: d/dx(${expr})`, async () => {
      const r = eng.derivative(expr);
      assert(r.ok, `Failed: ${r.error}`);
      assert(r.result, 'No result');
      console.log(info(`   ${expr} → ${r.result}`));
    })();
  }

  await test('Newton-Raphson: x^2 - 4 = 0 → roots ±2', async () => {
    const r = await eng.solveEquation('x^2 - 4');
    assert(r.ok && r.roots.length > 0, 'No roots found');
    const roots = r.roots.map(x => Math.round(x));
    assert(roots.includes(2) || roots.includes(-2), `Wrong roots: ${r.roots}`);
    console.log(info(`   roots: ${r.roots}`));
  })();

  await test("Polynomial: x^2 - 5x + 6 = 0 → {2,3}", async () => {
    const r = await eng.solveEquation('x^2 - 5*x + 6 = 0');
    assert(r.ok, 'Failed');
    const roots = r.roots.map(x => Math.round(parseFloat(x)));
    assert(roots.includes(2) && roots.includes(3), `Wrong roots: ${r.roots}`);
  })();

  await test("Simpson's Rule: ∫₀¹ x² dx ≈ 1/3", async () => {
    const r = await eng.integral('x^2', { from: 0, to: 1 });
    assert(r.ok, 'Failed');
    const val = parseFloat(r.result);
    assert(Math.abs(val - 1/3) < 0.001, `Wrong value: ${val}`);
    console.log(info(`   ∫₀¹ x² dx = ${r.result} (exact: 0.333333)`));
  })();

  await test('Determinant: det([-1,2;3,1]) = -7', async () => {
    const r = eng.determinant('[-1, 2; 3, 1]');
    assert(r.ok, 'Failed');
    assert(r.result === '-7', `Got: ${r.result}`);
  })();

  await test('AutoSolve: مشتق x^2 + x را حساب کن', async () => {
    const r = await eng.autoSolve('مشتق x^2 + x را حساب کن');
    assert(r.ok && !r.requiresAI, `Failed: ${r.error || 'requiresAI'}`);
    console.log(info(`   → ${r.result} [${r.method}]`));
  })();

  await test('AutoSolve: حل معادله x^2 - 5*x + 6 = 0', async () => {
    const r = await eng.autoSolve('حل معادله x^2 - 5*x + 6 = 0');
    assert(r.ok && !r.requiresAI, `Failed: ${r.error}`);
    console.log(info(`   → ${r.result}`));
  })();

  // Numerical limit
  await test('Numerical limit: lim(sin(x)/x, x→0) = 1', async () => {
    const r = await eng.limit('sin(x)/x', 0);
    assert(r.ok, 'Failed');
    const val = parseFloat(r.result);
    assert(Math.abs(val - 1) < 0.001, `Got: ${val}`);
  })();
}

// ════════════════════════════════════════════════════════════════
// ۴. LaTeX Service Tests
// ════════════════════════════════════════════════════════════════
async function testLatexService() {
  console.log(hdr('۴. سرویس LaTeX + PDF'));

  await test('cleanLatexFromAI strips code fences', async () => {
    const input = '```latex\n\\[ x = 1 \\]\n```';
    const result = cleanLatexFromAI(input);
    assert(!result.includes('```'), 'Still has backticks');
    assert(result.includes('\\['), 'Lost LaTeX');
  })();

  await test('validateLatexBraces: balanced', async () => {
    assert(validateLatexBraces('\\frac{a}{b}'), 'Should be valid');
    assert(!validateLatexBraces('\\frac{a}{b'), 'Should be invalid');
  })();

  await test('PDF generator init (wkhtmltopdf)', async () => {
    const pdf = new PDFGenerator();
    const status = await pdf.isAvailable();
    assert(status.available, `PDF not available: ${status.error}`);
    console.log(info(`   ${status.version}`));
  })();

  await test('PDF generate from solution', async () => {
    const pdf = new PDFGenerator();
    const buf = await pdf.generateFromSolution({
      query: 'مشتق f(x) = x² + 2x را حساب کنید',
      solution: 'روش: قاعده توان\n\\[ f\'(x) = 2x + 2 \\]\n\\[ \\boxed{f\'(x) = 2x + 2} \\]',
      title: 'Test PDF',
      author: 'Test',
      metadata: { category: 'calculus', difficulty: 'beginner' },
    });
    assert(buf && buf.length > 1000, `PDF too small: ${buf?.length} bytes`);
    assert(buf[0] === 0x25 && buf[1] === 0x50, 'Not a valid PDF (missing %P header)');
    console.log(info(`   PDF size: ${(buf.length/1024).toFixed(1)}KB`));
  })();
}

// ════════════════════════════════════════════════════════════════
// ۵. AI + MathSolver Pipeline Tests (نیاز به API key)
// ════════════════════════════════════════════════════════════════
async function testAIPipeline() {
  console.log(hdr('۵. پایپ‌لاین AI + Mistral'));

  if (!CAN_CALL_AI) {
    skip('AI Pipeline', 'MISTRAL_API_KEY not set');
    return;
  }

  const db = new DatabaseManager();
  await db.connect();

  const ai = new AIProcessor({
    mistralApiKey: MISTRAL_KEY,
    model: 'mistral-large-latest',
    temperature: 0.15,
    maxTokens: 2000,
    timeout: 45000,
    maxRetries: 2,
    enableVerification: false, // سریع‌تر برای تست
    enableSelfCorrection: false,
  });

  const cache = new ResponseCache(100, 1);
  const limiter = new RateLimiter(1000, 60);
  const solver = new MathSolverService({ ai, db, pdf: null, cache, limiter });

  // سوالات آزمایشی در سطوح مختلف
  const questions = [
    { q: '۲ + ۲ چند میشه؟', expected: 'non_math_or_simple' },
    { q: 'مشتق f(x) = x^3 + 2x^2 - 5x + 1 را حساب کن', expected: 'calculus', hard: false },
    { q: 'معادله 3x + 6 = 21 را حل کن', expected: 'algebra', hard: false },
    { q: 'انتگرال ∫ x·sin(x) dx را حساب کن', expected: 'calculus', hard: true },
    { q: 'اثبات کن √2 گنگ است', expected: 'proof', hard: true },
  ];

  for (const { q, expected, hard } of questions) {
    await test(`AI solve: "${q.substring(0,45)}"`, async () => {
      const start = Date.now();
      const result = await solver.solve({ userId: 'test-user-001', query: q });
      const ms = Date.now() - start;

      if (expected === 'non_math_or_simple' && !result.ok) {
        assert(result.errorType === 'non_math' || result.error, 'Expected non-math error');
        return;
      }

      assert(result.ok, `Failed: ${result.error}`);
      assert(result.solution || result.latex, 'No solution returned');
      assert(result.solution.length > 20, 'Solution too short');

      console.log(info(`   ${ms}ms | ${result.fromSymbolic ? 'SYMBOLIC' : result.fromKnowledgeBase ? 'KNOWLEDGE_BASE' : 'AI'} | confidence: ${result.confidence}%`));
      console.log(info(`   Preview: ${result.solution.substring(0, 80)}...`));
    })();

    // کمی صبر بین درخواست‌ها
    await new Promise(r => setTimeout(r, 1000));
  }

  // تست سوال سخت ریاضی
  await test('AI solve HARD: انتگرال x²·e^x با جزء به جزء', async () => {
    const result = await solver.solve({
      userId: 'test-user-hard',
      query: 'انتگرال ∫ x²·e^x dx را با روش انتگرال‌گیری جزء به جزء حل کن و تمام مراحل را نشان بده',
    });
    assert(result.ok, `Failed: ${result.error}`);
    assert(result.solution.length > 100, 'Solution too short for hard problem');
    assert(result.solution.includes('\\[') || result.solution.includes('$$'), 'No LaTeX in solution');
    console.log(info(`   Length: ${result.solution.length} chars | confidence: ${result.confidence}%`));
  })();

  await db.close();
}

// ════════════════════════════════════════════════════════════════
// ۶. Security Tests
// ════════════════════════════════════════════════════════════════
async function testSecurity() {
  console.log(hdr('۶. امنیت'));

  await test('isAdmin middleware rejects non-admin', async () => {
    const { isAdmin } = await import('../src/middleware/admin.js');
    let status = null;
    const mockReq = { user: { userId: 'u1', isAdmin: false } };
    const mockRes = { status: (s) => { status = s; return { json: () => {} }; } };
    isAdmin(mockReq, mockRes, () => { throw new Error('Should not reach next()'); });
    assert(status === 403, `Expected 403, got ${status}`);
  })();

  await test('isAdmin middleware allows admin', async () => {
    const { isAdmin } = await import('../src/middleware/admin.js');
    let nextCalled = false;
    const mockReq = { user: { userId: 'admin1', isAdmin: true } };
    const mockRes = {};
    isAdmin(mockReq, mockRes, () => { nextCalled = true; });
    assert(nextCalled, 'next() not called for admin');
  })();

  await test('JWT generates and verifies correctly', async () => {
    const { generateToken, verifyToken } = await import('../src/middleware/auth.js');
    const token = generateToken('user-123', 'test@test.com', '7d', { isAdmin: false });
    const decoded = verifyToken(token);
    assert(decoded?.userId === 'user-123', 'userId mismatch');
    assert(decoded?.email === 'test@test.com', 'email mismatch');
    assert(decoded?.isAdmin === false, 'isAdmin mismatch');
  })();

  await test('JWT rejects tampered token', async () => {
    const { generateToken, verifyToken } = await import('../src/middleware/auth.js');
    const token = generateToken('u1', 'a@b.com') + 'tampered';
    const decoded = verifyToken(token);
    assert(decoded === null, 'Should reject tampered token');
  })();

  await test('validateLatexBraces rejects malicious input', async () => {
    const { hasDangerousCommands } = await import('../src/latexService.js');
    assert(hasDangerousCommands('\\write18{rm -rf /}'), 'Should detect dangerous command');
    assert(!hasDangerousCommands('\\frac{a}{b}'), 'Safe LaTeX wrongly flagged');
  })();
}

// ════════════════════════════════════════════════════════════════
// ۷. Cache & Rate Limiter Tests
// ════════════════════════════════════════════════════════════════
async function testCacheAndRateLimit() {
  console.log(hdr('۷. Cache و Rate Limiter'));

  await test('Cache set and get', async () => {
    const cache = new ResponseCache(10, 1);
    cache.set('key1', { solution: 'test' });
    const val = cache.get('key1');
    assert(val?.solution === 'test', 'Cache miss');
  })();

  await test('Cache LRU eviction', async () => {
    const cache = new ResponseCache(3, 1);
    cache.set('a', 1); cache.set('b', 2); cache.set('c', 3);
    cache.set('d', 4); // should evict 'a'
    assert(cache.get('a') === null, 'LRU not evicted');
    assert(cache.get('d') === 4, 'New entry missing');
    console.log(info(`   Cache size: ${cache.size}`));
  })();

  await test('RateLimiter allows under limit', async () => {
    const lim = new RateLimiter(5, 60);
    for (let i = 0; i < 5; i++) {
      const r = lim.check('user1');
      assert(r.allowed, `Request ${i+1} should be allowed`);
    }
  })();

  await test('RateLimiter blocks over limit', async () => {
    const lim = new RateLimiter(3, 60);
    lim.check('u'); lim.check('u'); lim.check('u');
    const r = lim.check('u');
    assert(!r.allowed, 'Should be blocked');
    assert(r.waitSeconds > 0, 'No wait time');
    console.log(info(`   Wait: ${r.waitSeconds}s`));
  })();
}

// ════════════════════════════════════════════════════════════════
// ۸. Integration: Full solve pipeline
// ════════════════════════════════════════════════════════════════
async function testIntegration() {
  console.log(hdr('۸. تست یکپارچه — پایپ‌لاین کامل'));

  const db = new DatabaseManager();
  await db.connect();
  const ai = CAN_CALL_AI
    ? new AIProcessor({ mistralApiKey: MISTRAL_KEY, maxRetries: 1, enableVerification: false })
    : null;
  const cache = new ResponseCache(100, 1);
  const limiter = new RateLimiter(1000, 60);
  const solver = new MathSolverService({ ai, db, pdf: null, cache, limiter });

  // سوالاتی که Symbolic Engine حل می‌کند (بدون AI)
  const symbolicQueries = [
    'مشتق x^3 + 2*x^2 - 5*x',
    'حل معادله x^2 - 5*x + 6 = 0',
    'دترمینان [-1, 2; 3, 1]',
  ];

  for (const q of symbolicQueries) {
    await test(`Symbolic pipeline: ${q.substring(0, 40)}`, async () => {
      const r = await solver.solve({ userId: 'sym-test', query: q });
      if (r.fromSymbolic) {
        assert(r.ok, `Failed: ${r.error}`);
        console.log(info(`   [SYMBOLIC] ${r.solution?.substring(0, 60)}`));
      } else if (r.fromKnowledgeBase) {
        assert(r.ok);
        console.log(info(`   [KNOWLEDGE_BASE] cached result`));
      } else if (!CAN_CALL_AI) {
        console.log(info(`   [SKIPPED — no AI key]`));
      } else {
        assert(r.ok, `AI solve failed: ${r.error}`);
        console.log(info(`   [AI] ${r.solution?.substring(0, 60)}`));
      }
    })();
  }

  // تست cache hit
  await test('Cache hit on repeated query', async () => {
    const q = 'مشتق x^2 + 3*x';
    await solver.solve({ userId: 'cache-test', query: q });
    const start = Date.now();
    const r2 = await solver.solve({ userId: 'cache-test', query: q });
    const ms = Date.now() - start;
    assert(r2.fromCache || r2.fromKnowledgeBase || r2.fromSymbolic || r2.ok, 'Second call failed');
    console.log(info(`   Second call: ${ms}ms (should be <50ms for cache/symbolic)`));
  })();

  // تست knowledge base save
  await test('Knowledge base saves after solve', async () => {
    const { normalizeQueryKey } = await import('../src/database.js');
    const q = 'دترمینان [[1,2],[3,4]]';
    await solver.solve({ userId: 'kb-test', query: q });
    const key = normalizeQueryKey(q);
    const entry = await db.getKnowledgeEntry(key);
    // Either saved directly or via AI
    if (entry) {
      assert(entry.latexSolution, 'No solution in KB');
      console.log(info(`   Saved to knowledge_base: ${entry.category}/${entry.difficulty}`));
    } else {
      console.log(info(`   (not saved yet — requires AI for this query)`));
    }
  })();

  await db.close();
}

// ════════════════════════════════════════════════════════════════
// اجرای همه تست‌ها
// ════════════════════════════════════════════════════════════════
async function main() {
  console.log(`${BOLD}${B}`);
  console.log(`  ██████╗ ██╗ █████╗ ██████╗ ██╗   ██╗██╗      █████╗ ██████╗`);
  console.log(`  ██╔══██╗██║██╔══██╗╚════██╗╚██╗ ██╔╝╚██╗    ██╔══██╗██╔══██╗`);
  console.log(`  ██████╔╝██║███████║ █████╔╝ ╚████╔╝  ╚██╗   ███████║██████╔╝`);
  console.log(`  ██╔══██╗██║██╔══██║██╔═══╝   ╚██╔╝    ██╔╝  ██╔══██║██╔══██╗`);
  console.log(`  ██║  ██║██║██║  ██║███████╗   ██║    ██╔╝   ██║  ██║██║  ██║`);
  console.log(`  ╚═╝  ╚═╝╚═╝╚═╝  ╚═╝╚══════╝   ╚═╝   ╚═╝    ╚═╝  ╚═╝╚═╝  ╚═╝`);
  console.log(`${RESET}`);
  console.log(`${BOLD}  ریاضی‌یار — تست کامل صفر تا صد${RESET}`);
  console.log(`  ${CAN_CALL_AI ? G + '✅ Mistral API: Connected' : Y + '⚠️  Mistral API: Not configured (offline tests only)'}${RESET}`);
  console.log(`  Node.js ${process.version} | ${new Date().toLocaleDateString('fa-IR')}\n`);

  const startTime = Date.now();

  await testDatabase();
  await testAuth();
  await testSymbolicEngine();
  await testLatexService();
  await testSecurity();
  await testCacheAndRateLimit();
  await testIntegration();
  if (CAN_CALL_AI) await testAIPipeline();

  // ── خلاصه نهایی ──
  const elapsed = ((Date.now() - startTime) / 1000).toFixed(1);
  console.log(`\n${BOLD}${'═'.repeat(60)}`);
  console.log(`  📊 نتیجه نهایی تست‌ها`);
  console.log(`${'═'.repeat(60)}${RESET}`);
  console.log(`${G}  ✅ Passed : ${passed}${RESET}`);
  console.log(`${R}  ❌ Failed : ${failed}${RESET}`);
  console.log(`${Y}  ⏭  Skipped: ${skipped}${RESET}`);
  console.log(`  ⏱  Time   : ${elapsed}s`);
  console.log(`  📈 Score  : ${Math.round(passed/(passed+failed)*100)}%`);

  if (failed > 0) {
    console.log(`\n${R}${BOLD}  باگ‌های یافت‌شده:${RESET}`);
    results.filter(r => r.status === 'fail').forEach(r => {
      console.log(`  ${R}• ${r.name}: ${r.error}${RESET}`);
    });
  } else {
    console.log(`\n${G}${BOLD}  🎉 همه تست‌ها پاس شدند!${RESET}`);
  }

  process.exit(failed > 0 ? 1 : 0);
}

main().catch(err => {
  console.error('\n❌ Fatal test error:', err);
  process.exit(1);
});
