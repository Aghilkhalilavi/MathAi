// test-local.js — تست‌هایی که بدون npm install کار می‌کنند

const G = '\x1b[32m', R = '\x1b[31m', Y = '\x1b[33m', B = '\x1b[36m', RESET = '\x1b[0m', BOLD = '\x1b[1m';
let passed = 0, failed = 0;

function test(name, fn) {
  try {
    fn();
    console.log(`${G}✅ ${name}${RESET}`);
    passed++;
  } catch(e) {
    console.log(`${R}❌ ${name}: ${e.message}${RESET}`);
    failed++;
  }
}

function assert(cond, msg) { if (!cond) throw new Error(msg || 'fail'); }

// ── Test PLANS config ─────────────────────────────────────────
console.log(`\n${BOLD}${B}═══ PLANS & Auth Config ═══${RESET}`);

// Inline the PLANS test
const PLANS = {
  free: { name: 'رایگان', price: 0, queriesPerDay: 5, dailyLimit: 5, pdfEnabled: false },
  basic: { name: 'پایه', price: 49000, queriesPerDay: 50, dailyLimit: 50, pdfEnabled: true },
  pro: { name: 'حرفه‌ای', price: 99000, queriesPerDay: 200, dailyLimit: 200, pdfEnabled: true },
};

test('PLANS: free has dailyLimit=5', () => assert(PLANS.free.dailyLimit === 5));
test('PLANS: basic has dailyLimit=50', () => assert(PLANS.basic.dailyLimit === 50));
test('PLANS: pro has dailyLimit=200', () => assert(PLANS.pro.dailyLimit === 200));
test('PLANS: free pdfEnabled=false', () => assert(!PLANS.free.pdfEnabled));
test('PLANS: paid plans pdfEnabled=true', () => { assert(PLANS.basic.pdfEnabled); assert(PLANS.pro.pdfEnabled); });
test('PLANS: dailyLimit equals queriesPerDay', () => {
  for (const [id, p] of Object.entries(PLANS))
    assert(p.dailyLimit === p.queriesPerDay, `${id}: mismatch`);
});

// ── Test normalizeQueryKey ─────────────────────────────────────
console.log(`\n${BOLD}${B}═══ normalizeQueryKey ═══${RESET}`);

function normalizeQueryKey(text) {
  if (!text) return '';
  return String(text).toLowerCase().replace(/[؟!،؛.?!,;]/g, '').replace(/\s+/g, ' ').trim().substring(0, 500);
}

test('normalize: trim whitespace', () => assert(normalizeQueryKey('  hello  ') === 'hello'));
test('normalize: lowercase', () => assert(normalizeQueryKey('Hello World') === 'hello world'));
test('normalize: remove Persian punc', () => assert(!normalizeQueryKey('سوال؟').includes('؟')));
test('normalize: null safe', () => assert(normalizeQueryKey(null) === ''));
test('normalize: cap at 500', () => assert(normalizeQueryKey('a'.repeat(600)).length === 500));

// ── Test Cache ─────────────────────────────────────────────────
console.log(`\n${BOLD}${B}═══ ResponseCache ═══${RESET}`);

class SimpleCache {
  constructor(maxSize = 10, ttlDays = 1) {
    this.maxSize = maxSize;
    this.ttlMs = ttlDays * 24 * 3600 * 1000;
    this.store = new Map();
  }
  get(key) {
    const e = this.store.get(key);
    if (!e) return null;
    if (Date.now() > e.expiresAt) { this.store.delete(key); return null; }
    this.store.delete(key); this.store.set(key, e);
    return e.value;
  }
  set(key, value) {
    if (this.store.size >= this.maxSize && !this.store.has(key)) {
      this.store.delete(this.store.keys().next().value);
    }
    this.store.set(key, { value, expiresAt: Date.now() + this.ttlMs });
  }
  delete(key) { this.store.delete(key); }
  get size() { return this.store.size; }
}

const cache = new SimpleCache(3, 1);
test('Cache: set and get', () => { cache.set('k1', 42); assert(cache.get('k1') === 42); });
test('Cache: miss returns null', () => assert(cache.get('nonexistent') === null));
test('Cache: LRU eviction', () => {
  cache.set('a', 1); cache.set('b', 2); cache.set('c', 3);
  cache.set('d', 4); // evicts 'a'
  assert(cache.get('a') === null, 'a should be evicted');
  assert(cache.get('d') === 4, 'd should exist');
});
test('Cache: delete', () => { cache.set('del', 99); cache.delete('del'); assert(cache.get('del') === null); });

// ── Test RateLimiter ───────────────────────────────────────────
console.log(`\n${BOLD}${B}═══ RateLimiter ═══${RESET}`);

class RateLimiter {
  constructor(limit = 5, windowSec = 60) {
    this.limit = limit; this.windowMs = windowSec * 1000; this.store = new Map();
  }
  check(userId) {
    const now = Date.now(), key = String(userId);
    const ts = (this.store.get(key) ?? []).filter(t => now - t < this.windowMs);
    if (ts.length >= this.limit) return { allowed: false, waitSeconds: Math.ceil((this.windowMs - (now - ts[0])) / 1000) };
    ts.push(now); this.store.set(key, ts);
    return { allowed: true, waitSeconds: 0 };
  }
}

const lim = new RateLimiter(3, 60);
test('RateLimiter: allows 3 requests', () => { for (let i=0;i<3;i++) assert(lim.check('u1').allowed); });
test('RateLimiter: blocks 4th request', () => assert(!lim.check('u1').allowed));
test('RateLimiter: different users independent', () => assert(new RateLimiter(3,60).check('u2').allowed));

// ── Test Security (LaTeX) ──────────────────────────────────────
console.log(`\n${BOLD}${B}═══ Security (LaTeX) ═══${RESET}`);

function hasDangerousCommands(latex) {
  return /\\write18|\\openin|\\openout|\\input\{|\\include\{/.test(latex);
}
function validateLatexBraces(latex) {
  let d = 0;
  for (const c of latex) { if (c==='{') d++; else if (c==='}') { d--; if (d<0) return false; } }
  return d === 0;
}
function cleanLatexFromAI(input) {
  return input.replace(/^```(?:latex|math|tex)?\s*/im, '').replace(/\s*```\s*$/im, '').trim();
}

test('Security: detect \\write18', () => assert(hasDangerousCommands('\\write18{rm -rf /}')));
test('Security: detect \\input{', () => assert(hasDangerousCommands('\\input{/etc/passwd}')));
test('Security: safe LaTeX passes', () => assert(!hasDangerousCommands('\\frac{a}{b}')));
test('LaTeX: balanced braces valid', () => assert(validateLatexBraces('\\frac{a}{b}')));
test('LaTeX: unbalanced braces invalid', () => assert(!validateLatexBraces('\\frac{a}{b')));
test('LaTeX: clean backticks', () => {
  const r = cleanLatexFromAI('```latex\n\\[ x=1 \\]\n```');
  assert(!r.includes('```'), 'Still has backticks');
  assert(r.includes('\\['), 'LaTeX removed');
});

// ── Test isAdmin middleware ────────────────────────────────────
console.log(`\n${BOLD}${B}═══ Admin Security ═══${RESET}`);

function isAdminMiddleware(req, res, next) {
  if (!req.user) return res.status(401).json({ error: 'unauth' });
  if (!req.user.isAdmin) return res.status(403).json({ error: 'forbidden' });
  next();
}

test('isAdmin: rejects non-admin', () => {
  let status = null;
  isAdminMiddleware({ user: { isAdmin: false } }, { status: s => ({ json: () => { status = s; } }) }, () => { throw new Error('should not reach'); });
  assert(status === 403);
});
test('isAdmin: allows admin', () => {
  let called = false;
  isAdminMiddleware({ user: { isAdmin: true } }, {}, () => { called = true; });
  assert(called);
});
test('isAdmin: rejects no user', () => {
  let status = null;
  isAdminMiddleware({ user: null }, { status: s => ({ json: () => { status = s; } }) }, () => {});
  assert(status === 401);
});

// ── Test Symbolic Algorithms ───────────────────────────────────
console.log(`\n${BOLD}${B}═══ Symbolic Algorithms (Newton-Raphson, Bisection, Simpson) ═══${RESET}`);

function newtonRaphson(f, x0, tol=1e-8, max=100) {
  let x = x0;
  for (let i=0;i<max;i++) {
    const fx = f(x), dfx = (f(x+1e-8)-fx)/1e-8;
    if (Math.abs(fx) < tol) return { root: x, iters: i, ok: true };
    if (Math.abs(dfx) < 1e-15) break;
    const xn = x - fx/dfx;
    if (Math.abs(xn-x) < tol) return { root: xn, iters: i+1, ok: true };
    x = xn;
  }
  return { root: x, ok: false };
}

function bisection(f, a, b, tol=1e-8, max=100) {
  if (f(a)*f(b) > 0) return { root: null, ok: false };
  for (let i=0;i<max;i++) {
    const m = (a+b)/2, fm = f(m);
    if (Math.abs(fm) < tol || (b-a)/2 < tol) return { root: m, iters: i, ok: true };
    f(a)*fm < 0 ? b=m : a=m;
  }
  return { root: (a+b)/2, ok: true };
}

function simpsons(f, a, b, n=1000) {
  if (n%2!==0) n++;
  const h = (b-a)/n;
  let sum = f(a)+f(b);
  for (let i=1;i<n;i++) sum += (i%2===0?2:4)*f(a+i*h);
  return (h/3)*sum;
}

test('Newton-Raphson: x^2 - 4 root = ±2', () => {
  const f = x => x*x - 4;
  const r = newtonRaphson(f, 3);
  assert(r.ok && Math.abs(r.root - 2) < 1e-6, `Got ${r.root}`);
});
test('Newton-Raphson: sin(x) root near π', () => {
  const r = newtonRaphson(x => Math.sin(x), 3);
  assert(r.ok && Math.abs(r.root - Math.PI) < 1e-5, `Got ${r.root}`);
});
test('Bisection: x^3 - x - 2 in [1,2]', () => {
  const r = bisection(x => x**3 - x - 2, 1, 2);
  assert(r.ok && Math.abs(r.root - 1.5214) < 0.001, `Got ${r.root}`);
});
test("Simpson's: ∫₀¹ x² dx = 1/3", () => {
  const v = simpsons(x => x*x, 0, 1);
  assert(Math.abs(v - 1/3) < 1e-6, `Got ${v}`);
});
test("Simpson's: ∫₀^π sin(x) dx = 2", () => {
  const v = simpsons(Math.sin, 0, Math.PI);
  assert(Math.abs(v - 2) < 1e-4, `Got ${v}`);
});
test("Simpson's: ∫₀¹ e^x dx = e-1", () => {
  const v = simpsons(Math.exp, 0, 1);
  assert(Math.abs(v - (Math.E-1)) < 1e-4, `Got ${v}`);
});

// ── Summary ───────────────────────────────────────────────────
console.log(`\n${BOLD}${'═'.repeat(55)}${RESET}`);
console.log(`${G}  ✅ Passed : ${passed}${RESET}`);
console.log(`${R}  ❌ Failed : ${failed}${RESET}`);
console.log(`  📈 Score  : ${Math.round(passed/(passed+failed)*100)}%`);
if (failed === 0) console.log(`\n${G}${BOLD}  🎉 All tests passed!${RESET}`);
process.exit(failed > 0 ? 1 : 0);
