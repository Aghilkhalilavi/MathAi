// test/unit.test.js — Unit tests for Math Solver Web
// Run with: node test/unit.test.js

import assert from 'assert';
import { PLANS } from '../src/services/auth.js';
import { normalizeQueryKey } from '../src/database.js';
import { generateToken, verifyToken, optionalAuth } from '../src/middleware/auth.js';

let passed = 0;
let failed = 0;

function test(name, fn) {
  try {
    fn();
    console.log(`  ✅ ${name}`);
    passed++;
  } catch (e) {
    console.log(`  ❌ ${name}: ${e.message}`);
    failed++;
  }
}

// ── PLANS ────────────────────────────────────────────────────────────
console.log('\n📋 PLANS config');

test('free plan has dailyLimit field', () => {
  assert.ok(PLANS.free.dailyLimit !== undefined, 'dailyLimit missing on free');
});
test('basic plan has dailyLimit field', () => {
  assert.ok(PLANS.basic.dailyLimit !== undefined, 'dailyLimit missing on basic');
});
test('pro plan has dailyLimit field', () => {
  assert.ok(PLANS.pro.dailyLimit !== undefined, 'dailyLimit missing on pro');
});
test('dailyLimit equals queriesPerDay', () => {
  for (const [id, plan] of Object.entries(PLANS)) {
    assert.strictEqual(plan.dailyLimit, plan.queriesPerDay,
      `${id}: dailyLimit (${plan.dailyLimit}) != queriesPerDay (${plan.queriesPerDay})`);
  }
});
test('free plan pdfEnabled is false', () => {
  assert.strictEqual(PLANS.free.pdfEnabled, false);
});
test('basic and pro plans have pdfEnabled true', () => {
  assert.strictEqual(PLANS.basic.pdfEnabled, true);
  assert.strictEqual(PLANS.pro.pdfEnabled, true);
});
test('free plan price is 0', () => {
  assert.strictEqual(PLANS.free.price, 0);
});
test('paid plans have positive price', () => {
  assert.ok(PLANS.basic.price > 0);
  assert.ok(PLANS.pro.price > 0);
});

// ── normalizeQueryKey ─────────────────────────────────────────────────
console.log('\n🔑 normalizeQueryKey');

test('trims whitespace', () => {
  assert.strictEqual(normalizeQueryKey('  hello  '), 'hello');
});
test('converts to lowercase', () => {
  assert.strictEqual(normalizeQueryKey('Hello World'), 'hello world');
});
test('collapses multiple spaces', () => {
  assert.strictEqual(normalizeQueryKey('a  b   c'), 'a b c');
});
test('removes Persian punctuation', () => {
  const result = normalizeQueryKey('مشتق x² چیست؟');
  assert.ok(!result.includes('؟'), 'should remove ؟');
});
test('handles null/undefined gracefully', () => {
  assert.strictEqual(normalizeQueryKey(null), '');
  assert.strictEqual(normalizeQueryKey(undefined), '');
});
test('caps at 500 chars', () => {
  const long = 'a'.repeat(600);
  assert.strictEqual(normalizeQueryKey(long).length, 500);
});

// ── JWT auth ──────────────────────────────────────────────────────────
console.log('\n🔐 JWT auth');

process.env.JWT_SECRET = 'test-secret-for-unit-tests';
const { generateToken: gt, verifyToken: vt } = await import('../src/middleware/auth.js');

test('generateToken returns a string', () => {
  const token = gt('user-1', 'test@example.com');
  assert.strictEqual(typeof token, 'string');
  assert.ok(token.length > 10);
});
test('verifyToken decodes userId correctly', () => {
  const token = gt('user-42', 'x@x.com');
  const decoded = vt(token);
  assert.strictEqual(decoded.userId, 'user-42');
});
test('verifyToken includes email', () => {
  const token = gt('u1', 'foo@bar.com');
  const decoded = vt(token);
  assert.strictEqual(decoded.email, 'foo@bar.com');
});
test('verifyToken includes extra fields (isAdmin)', () => {
  const token = gt('admin-1', 'admin@x.com', '7d', { isAdmin: true });
  const decoded = vt(token);
  assert.strictEqual(decoded.isAdmin, true);
});
test('verifyToken returns null for invalid token', () => {
  const result = vt('this.is.invalid');
  assert.strictEqual(result, null);
});
test('verifyToken returns null for tampered token', () => {
  const token = gt('u1', 'x@x.com') + 'tampered';
  assert.strictEqual(vt(token), null);
});

// ── AuthService (unit, no DB) ─────────────────────────────────────────
console.log('\n🛡️  AuthService');

import { AuthService } from '../src/services/auth.js';

// Minimal mock DB
const mockDb = {
  users: new Map(),
  subs: new Map(),
  async getUserByEmail(email) { return [...this.users.values()].find(u => u.email === email) || null; },
  async createUser(data) {
    const user = { id: `u-${Date.now()}`, ...data, isAdmin: false, totalQueries: 0 };
    this.users.set(user.id, user);
    return user;
  },
  async getUser(id) { return this.users.get(id) || null; },
  async updateUser(id, data) {
    const u = this.users.get(id);
    if (u) this.users.set(id, { ...u, ...data });
  },
  async upsertSubscription({ userId, plan, expiresAt = null }) {
    this.subs.set(userId, { userId, plan, expiresAt, isActive: 1 });
  },
  async getSubscription(userId) { return this.subs.get(userId) || null; },
  async getUserQueryCount(userId) { return 0; },
  async cancelSubscription(userId) { this.subs.delete(userId); },
};

const auth = new AuthService(mockDb);

test('register creates user and returns token', async () => {
  const result = await auth.register({ email: 'new@test.com', password: 'pass123', name: 'Test User' });
  assert.strictEqual(result.ok, true);
  assert.ok(result.token);
  assert.ok(result.user.id);
});

test('register rejects duplicate email', async () => {
  await auth.register({ email: 'dup@test.com', password: 'pass', name: 'A' });
  const result = await auth.register({ email: 'dup@test.com', password: 'pass', name: 'B' });
  assert.strictEqual(result.ok, false);
  assert.ok(result.error.includes('قبلاً'));
});

test('login works with correct password', async () => {
  await auth.register({ email: 'login@test.com', password: 'mypassword', name: 'Login User' });
  const result = await auth.login({ email: 'login@test.com', password: 'mypassword' });
  assert.strictEqual(result.ok, true);
  assert.ok(result.token);
});

test('login fails with wrong password', async () => {
  await auth.register({ email: 'wrong@test.com', password: 'correct', name: 'W' });
  const result = await auth.login({ email: 'wrong@test.com', password: 'incorrect' });
  assert.strictEqual(result.ok, false);
});

test('login fails for nonexistent user', async () => {
  const result = await auth.login({ email: 'ghost@test.com', password: 'any' });
  assert.strictEqual(result.ok, false);
});

test('checkQueryAllowed returns allowed for new user', async () => {
  const reg = await auth.register({ email: 'check@test.com', password: 'p', name: 'C' });
  const result = await auth.checkQueryAllowed(reg.user.id);
  assert.strictEqual(result.allowed, true);
  assert.strictEqual(result.plan, 'free');
  assert.strictEqual(result.limit, 5);
});

test('logout returns ok', async () => {
  const result = await auth.logout('any-user-id');
  assert.strictEqual(result.ok, true);
});

test('passwords are hashed (not stored plaintext)', async () => {
  await auth.register({ email: 'hash@test.com', password: 'myplaintext', name: 'H' });
  const user = await mockDb.getUserByEmail('hash@test.com');
  assert.notStrictEqual(user.passwordHash, 'myplaintext', 'Password must not be stored as plaintext!');
  assert.ok(user.passwordHash.startsWith('$2'), 'Password must be bcrypt hash');
});

// ── Summary ──────────────────────────────────────────────────────────
console.log(`\n${'─'.repeat(50)}`);
console.log(`Results: ${passed} passed, ${failed} failed out of ${passed + failed} tests`);
if (failed > 0) process.exit(1);
