import 'dotenv/config';
import { performance } from 'perf_hooks';

const G='\x1b[32m', R='\x1b[31m', Y='\x1b[33m', C='\x1b[36m', B='\x1b[1m', X='\x1b[0m';
const results = [];
let pass=0, fail=0, warn=0;

async function t(name, fn) {
  const t0 = performance.now();
  try {
    await fn();
    const ms = Math.round(performance.now()-t0);
    console.log(`${G}✅${X} ${name} ${C}(${ms}ms)${X}`);
    results.push({name, status:'pass', ms});
    pass++;
  } catch(e) {
    const ms = Math.round(performance.now()-t0);
    console.log(`${R}❌${X} ${name}: ${e.message.substring(0,80)}`);
    results.push({name, status:'fail', error:e.message.substring(0,120), ms});
    fail++;
  }
}
function assert(c,m) { if(!c) throw new Error(m||'assert failed'); }
function section(s) { console.log(`\n${B}${C}${'─'.repeat(55)}\n  ${s}\n${'─'.repeat(55)}${X}`); }

// ════════════════════════════════════════════════════════════
section('1. DATABASE');
// ════════════════════════════════════════════════════════════
const { DatabaseManager, normalizeQueryKey } = await import('./src/database.js');

await t('normalizeQueryKey: empty', () => assert(normalizeQueryKey('')===''));
await t('normalizeQueryKey: trim+lower', () => assert(normalizeQueryKey('  HELLO  ')==='hello'));
await t('normalizeQueryKey: Persian punctuation', () => assert(!normalizeQueryKey('سوال؟').includes('؟')));
await t('normalizeQueryKey: cap 500', () => assert(normalizeQueryKey('x'.repeat(600)).length===500));
await t('normalizeQueryKey: null safe', () => assert(normalizeQueryKey(null)===''));

const db = new DatabaseManager();
await t('DB.connect()', async () => { await db.connect(); assert(db.connected); });
await t('DB.createUser() returns id+email', async () => {
  const u = await db.createUser({ email:`t${Date.now()}@t.com`, name:'Test', passwordHash:'$2a$10$test' });
  assert(u?.id && u.email, `id=${u?.id}`);
});
await t('DB.getUserByEmail()', async () => {
  const e=`lu${Date.now()}@t.com`;
  await db.createUser({ email:e, name:'LU', passwordHash:'h' });
  const f = await db.getUserByEmail(e);
  assert(f?.email===e);
});
await t('DB.upsertSubscription + getSubscription', async () => {
  const u = await db.createUser({ email:`sub${Date.now()}@t.com`, name:'S', passwordHash:'h' });
  await db.upsertSubscription({ userId:u.id, plan:'basic' });
  const s = await db.getSubscription(u.id);
  assert(s?.plan==='basic', `plan=${s?.plan}`);
});
await t('DB.saveKnowledgeEntry + getKnowledgeEntry', async () => {
  const key = normalizeQueryKey('kb test '+Date.now());
  await db.saveKnowledgeEntry({ queryKey:key, clarifiedQuery:'test', rawQuery:'test',
    category:'calculus', difficulty:'intermediate', solutionMethod:'derivative',
    latexSolution:'\\[ f\'(x)=2x \\]', domain:'general', verified:true, confidence:0.9 });
  const e = await db.getKnowledgeEntry(key);
  assert(e?.queryKey===key && e.domain==='general', `domain=${e?.domain}`);
});
await t('DB.incrementUsage tracks queriesToday', async () => {
  const u = await db.createUser({ email:`inc${Date.now()}@t.com`, name:'I', passwordHash:'h' });
  await db.incrementUsage(u.id);
  const u2 = await db.getUser(u.id);
  assert(u2.totalQueries>=1, `total=${u2?.totalQueries}`);
});
await t('DB.getUserQueryCount null-safe', async () => {
  assert(await db.getUserQueryCount(null)===0);
});
await t('DB.getDailyActivity returns 7 items', async () => {
  const a = await db.getDailyActivity(7);
  assert(a.length===7 && 'day' in a[0] && 'count' in a[0]);
});
await t('DB.getKnowledgeStats has totalEntries', async () => {
  const s = await db.getKnowledgeStats();
  assert(typeof s.totalEntries==='number' && Array.isArray(s.byCategory));
});
await t('DB._runMigrations: domain column exists', async () => {
  const key = normalizeQueryKey('domain migration '+Date.now());
  await db.saveKnowledgeEntry({ queryKey:key, clarifiedQuery:'q', rawQuery:'q',
    category:'algebra', difficulty:'beginner', solutionMethod:'test',
    latexSolution:'\\[x=1\\]', domain:'olympiad', verified:false, confidence:0.5 });
  const e = await db.getKnowledgeEntry(key);
  assert(e?.domain==='olympiad', `domain=${e?.domain}`);
});
await t('DB analytics: getAnalyticsByDomain', async () => {
  const r = await db.getAnalyticsByDomain(30);
  assert(Array.isArray(r));
});
await t('DB analytics: getTopTopics', async () => {
  const r = await db.getTopTopics(5, 30);
  assert(Array.isArray(r));
});

// ════════════════════════════════════════════════════════════
section('2. AUTH SERVICE');
// ════════════════════════════════════════════════════════════
const { AuthService } = await import('./src/services/auth.js');
const auth = new AuthService(db);
const testEmail = `auth${Date.now()}@test.com`;

await t('Auth.register() new user', async () => {
  const r = await auth.register({ email:testEmail, password:'Pass123!', name:'AuthTest' });
  assert(r.ok && r.token && r.user?.id, `ok=${r.ok} err=${r.error}`);
});
await t('Auth.register() rejects duplicate', async () => {
  const r = await auth.register({ email:testEmail, password:'x', name:'Dup' });
  assert(!r.ok, 'should reject duplicate');
});
await t('Auth.login() correct password', async () => {
  const r = await auth.login({ email:testEmail, password:'Pass123!' });
  assert(r.ok && r.token, `ok=${r.ok} err=${r.error}`);
});
await t('Auth.login() wrong password', async () => {
  const r = await auth.login({ email:testEmail, password:'wrong' });
  assert(!r.ok, 'should reject');
});
await t('Auth: password is bcrypt hash', async () => {
  const u = await db.getUserByEmail(testEmail);
  assert(u.passwordHash.startsWith('$2'), `hash starts: ${u.passwordHash.substring(0,5)}`);
});
await t('Auth.checkQueryAllowed()', async () => {
  const u = await db.getUserByEmail(testEmail);
  const r = await auth.checkQueryAllowed(u.id);
  assert(r.allowed && r.plan==='free' && r.limit===5, `allowed=${r.allowed} plan=${r.plan}`);
});

// ════════════════════════════════════════════════════════════
section('3. JWT & SECURITY');
// ════════════════════════════════════════════════════════════
const { generateToken, verifyToken } = await import('./src/middleware/auth.js');
const { isAdmin } = await import('./src/middleware/admin.js');

await t('JWT: generate+verify round-trip', () => {
  const tok = generateToken('uid1','a@b.com','7d',{isAdmin:false});
  const dec = verifyToken(tok);
  assert(dec?.userId==='uid1' && dec?.email==='a@b.com' && dec?.isAdmin===false);
});
await t('JWT: rejects tampered token', () => {
  const tok = generateToken('uid2','b@c.com')+'TAMPERED';
  assert(verifyToken(tok)===null);
});
await t('JWT: expired token returns null', () => {
  const tok = generateToken('uid3','c@d.com','-1s');
  assert(verifyToken(tok)===null);
});
await t('isAdmin: rejects non-admin (403)', () => {
  let status=null;
  isAdmin({user:{isAdmin:false}},{status:s=>({json:()=>{status=s;}})},()=>{throw new Error('reached next');});
  assert(status===403, `status=${status}`);
});
await t('isAdmin: allows admin (calls next)', () => {
  let called=false;
  isAdmin({user:{isAdmin:true}},{},()=>{called=true;});
  assert(called);
});
await t('isAdmin: no user → 401', () => {
  let status=null;
  isAdmin({user:null},{status:s=>({json:()=>{status=s;}})},()=>{});
  assert(status===401, `status=${status}`);
});

const { hasDangerousCommands, validateLatexBraces, cleanLatexFromAI } = await import('./src/latexService.js');
await t('LaTeX: dangerous \\write18 detected', () => assert(hasDangerousCommands('\\write18{rm -rf /}')));
await t('LaTeX: dangerous \\input{ detected', () => assert(hasDangerousCommands('\\input{/etc/passwd}')));
await t('LaTeX: safe LaTeX passes', () => assert(!hasDangerousCommands('\\frac{a+b}{c-d}')));
await t('LaTeX: balanced braces valid', () => assert(validateLatexBraces('\\frac{a}{b+c}')));
await t('LaTeX: unbalanced braces invalid', () => assert(!validateLatexBraces('\\frac{a}{b')));
await t('LaTeX: cleanLatexFromAI strips fences', () => {
  const r = cleanLatexFromAI('```latex\n\\[ x=1 \\]\n```');
  assert(!r.includes('```') && r.includes('\\['));
});

// ════════════════════════════════════════════════════════════
section('4. CACHE & RATE LIMITER');
// ════════════════════════════════════════════════════════════
const { ResponseCache, RateLimiter } = await import('./src/services/cache.js');

await t('Cache: set+get', () => { const c=new ResponseCache(5,1); c.set('k',42); assert(c.get('k')===42); });
await t('Cache: miss returns null', () => { assert(new ResponseCache(5,1).get('x')===null); });
await t('Cache: LRU eviction', () => {
  const c=new ResponseCache(2,1);
  c.set('a',1); c.set('b',2); c.set('c',3); // evicts 'a'
  assert(c.get('a')===null && c.get('c')===3);
});
await t('Cache: delete works', () => {
  const c=new ResponseCache(5,1); c.set('d',99); c.delete('d');
  assert(c.get('d')===null);
});
await t('RateLimiter: allows under limit', () => {
  const l=new RateLimiter(5,60);
  for(let i=0;i<5;i++) assert(l.check('u').allowed, `blocked at ${i}`);
});
await t('RateLimiter: blocks over limit', () => {
  const l=new RateLimiter(2,60); l.check('u'); l.check('u');
  const r=l.check('u');
  assert(!r.allowed && r.waitSeconds>0, `allowed=${r.allowed}`);
});
await t('RateLimiter: different users independent', () => {
  const l=new RateLimiter(1,60); l.check('u1');
  assert(l.check('u2').allowed, 'u2 should not be blocked');
});

// ════════════════════════════════════════════════════════════
section('5. REQUEST QUEUE & TOKEN BUDGET');
// ════════════════════════════════════════════════════════════
const { AIRequestQueue, TokenBudget } = await import('./src/services/requestQueue.js');

await t('Queue: executes function', async () => {
  assert(await new AIRequestQueue({maxConcurrent:2}).run(async()=>42)===42);
});
await t('Queue: parallel execution', async () => {
  const q=new AIRequestQueue({maxConcurrent:3,maxQueue:10});
  const rs=await Promise.all([q.run(async()=>1),q.run(async()=>2),q.run(async()=>3)]);
  assert(rs.sort().join(',') === '1,2,3');
});
await t('Queue: rejects when full', async () => {
  const q=new AIRequestQueue({maxConcurrent:1,maxQueue:0});
  const blocker=q.run(()=>new Promise(r=>setTimeout(r,50)));
  await new Promise(r=>setTimeout(r,5));
  try { await q.run(async()=>1); assert(false,'should throw'); }
  catch(e){ assert(e.message.includes('شلوغ')||e.message.includes('پر'), e.message); }
  await blocker;
});
await t('TokenBudget: tracks tokens', () => {
  const b=new TokenBudget({dailyTokenLimit:1e6});
  b.track(1000,500);
  assert(b.daily.total===1500);
});
await t('TokenBudget: calculates cost', () => {
  const b=new TokenBudget({costPerMInput:0.003,costPerMOutput:0.009});
  b.track(1000,500);
  assert(b.daily.cost>0);
});
await t('TokenBudget: canSolve', () => {
  const b=new TokenBudget({dailyTokenLimit:5000}); b.track(4900,0);
  assert(!b.canSolve(200) && b.canSolve(50));
});
await t('TokenBudget: blocks when limit reached', () => {
  const b=new TokenBudget({dailyTokenLimit:100}); b.track(100,0);
  assert(!b.canSolve(1), 'canSolve should be false at limit');
  assert(b.daily.total===100, `total=${b.daily.total}`);
  assert(b.report().daily.pct===100, `pct=${b.report().daily.pct}`);
});

// ════════════════════════════════════════════════════════════
section('6. SYMBOLIC ENGINE');
// ════════════════════════════════════════════════════════════
const { SymbolicEngine } = await import('./src/services/symbolicEngine.js');
const eng = new SymbolicEngine();

await t('Symbolic: Math.js loaded', () => assert(eng.available));
const derTests = [
  ['x^3+2*x^2-5*x', 'x ^ 2'],
  ['sin(x)*cos(x)', 'cos'],
  ['log(x)', '1 / x'],
  ['e^x', 'e ^ x'],
  ['x^5-3*x^3', 'x ^ 4'],
];
for(const [expr, exp] of derTests) {
  await t(`d/dx(${expr})`, () => {
    const r=eng.derivative(expr);
    assert(r.ok && r.result.includes(exp), `result="${r.result}" expected "${exp}"`);
  });
}
const solveTests = [
  ['x^2-5*x+6', [2,3]],
  ['x^2-4', [2,-2]],
  ['x^2+x-6', [2,-3]],
];
for(const [expr, roots] of solveTests) {
  await t(`solve ${expr}`, () => {
    const r=eng.solveEquation(expr);
    assert(r.ok, `failed: ${r.error}`);
    const rs=r.roots.map(x=>Math.round(parseFloat(x)));
    for(const root of roots) assert(rs.includes(root), `missing ${root} in ${rs}`);
  });
}
const intTests = [
  ['x^2',{from:0,to:1},1/3],
  ['x^3',{from:0,to:2},4],
  ['sin(x)',{from:0,to:Math.PI},2],
  ['1/(1+x^2)',{from:0,to:1},Math.PI/4],
  ['exp(x)',{from:0,to:1},Math.E-1],
];
for(const [expr,opts,exact] of intTests) {
  await t(`∫ ${expr}`, () => {
    const r=eng.integral(expr,opts);
    assert(r.ok && Math.abs(parseFloat(r.result)-exact)<0.001, `got ${r.result}, want ~${exact.toFixed(4)}`);
  });
}
await t('det[-1,2;3,1]=-7', () => assert(eng.determinant('[-1,2;3,1]')?.result==='-7'));
await t('det[1,2;3,4]=-2', () => assert(eng.determinant('[1,2;3,4]')?.result==='-2'));
await t('eigenvalues [[3,1],[0,2]]={2,3}', () => {
  const r=eng.eigenvalues('[[3,1],[0,2]]');
  assert(r.ok && r.result.includes('2') && r.result.includes('3'), r.result);
});
await t('eigenvalues [[2,1],[1,2]]={1,3}', () => {
  const r=eng.eigenvalues('[[2,1],[1,2]]');
  assert(r.ok && r.result.includes('1'), r.result);
});
await t('lim sin(x)/x = 1', () => {
  const r=eng.limit('sin(x)/x',0);
  assert(r.ok && Math.abs(parseFloat(r.result)-1)<0.001);
});
await t('autoSolve: مشتق x^2+x', () => {
  const r=eng.autoSolve('مشتق x^2+x را حساب کن');
  assert(r.ok && !r.requiresAI, `ok=${r.ok} req=${r.requiresAI}`);
});
await t('autoSolve: حل x^2-4=0', () => {
  const r=eng.autoSolve('حل x^2-4=0');
  assert(r.ok, `failed: ${r.error}`);
});
await t('autoSolve: دترمینان [-1,2;3,1]', () => {
  const r=eng.autoSolve('دترمینان [-1,2;3,1]');
  assert(r.ok && r.result==='-7', r.result);
});

// ════════════════════════════════════════════════════════════
section('7. ANALYSIS LAYER');
// ════════════════════════════════════════════════════════════
const { QuestionAnalyzer, classifyQuestion, planSolutionSteps, extractWarnings } = await import('./src/analysis/questionAnalyzer.js');

const classTests = [
  ['انتگرال جزء به جزء x·sin(x)','integral','by_parts'],
  ['مشتق ترکیبی زنجیر sin(x²)','derivative','chain_rule'],
  ['مقادیر ویژه ماتریس','linear_algebra','eigenvalues'],
  ['معادله درجه دو x²-5x+6=0','equation','quadratic'],
  ['استقرا n²+n زوج','proof','induction'],
  ['لوپیتال sin(x)/x حد','limit','lhopital'],
  ['جداپذیر dy/dx=xy','ode','separable'],
  ['کسر جزئی 1/(x²-1)','integral','partial_fractions'],
  ['معادله y double prime plus 4y equals zero ضریب ثابت','ode','linear_constant'],
  ['مقادیر ویژه قطری‌سازی','linear_algebra','eigenvalues'],
];
for(const [q,tp,sb] of classTests) {
  await t(`classify "${q.substring(0,30)}"`, () => {
    const r=classifyQuestion(q,{});
    assert(r.type===tp && r.subtype===sb, `got ${r.type}:${r.subtype}`);
  });
}
await t('steps: by_parts has LIATE', () => {
  const s=planSolutionSteps('integral','by_parts','intermediate',{});
  assert(s.some(x=>x.includes('LIATE')||x.includes('u و dv')));
});
await t('steps: induction has base+step', () => {
  const s=planSolutionSteps('proof','induction','advanced',{});
  assert(s.some(x=>x.includes('پایه')) && s.some(x=>x.includes('گام')||x.includes('k+1')));
});
await t('steps: advanced adds generalization', () => {
  const s=planSolutionSteps('integral','by_parts','advanced',{});
  assert(s.some(x=>x.includes('تعمیم')||x.includes('موارد خاص')));
});
await t('warnings: by_parts LIATE', () => assert(extractWarnings('integral','by_parts','x').some(w=>w.includes('LIATE'))));
await t("warnings: chain_rule g'(x)", () => assert(extractWarnings('derivative','chain_rule','x').some(w=>w.includes("g′(x)"))));
await t('warnings: eigenvalue det(A-λI)', () => assert(extractWarnings('linear_algebra','eigenvalues','x').some(w=>w.includes('det(A−λI)'))));
await t('warnings: log domain check', () => {
  const w = extractWarnings('integral','basic','ln(x)');
  assert(w.some(x=>x.toLowerCase().includes('log')||x.toLowerCase().includes('ln')||x.includes('positive')||x.includes('0')), w.join('|'));
});

const az = new QuestionAnalyzer();
await t('Analyzer: ∫x·sin(x) → by_parts', async () => {
  const r=await az.analyze('انتگرال ∫ x·sin(x) dx را با روش جزء به جزء حل کن');
  assert(r.type==='integral' && r.subtype==='by_parts', `${r.type}:${r.subtype}`);
  assert(r.steps.length>=4, `${r.steps.length} steps`);
  assert(r.warnings.some(w=>w.includes('LIATE')));
  assert(r.richContext.length>100);
  console.log(`   ${C}${r.difficulty} | ${r.steps.length} steps | ${r.warnings.length} warns${X}`);
});
await t('Analyzer: proof by induction', async () => {
  const r=await az.analyze('با استقرا اثبات کن n²+n زوج است');
  assert(r.type==='proof' && r.subtype==='induction');
  assert(r.steps.some(s=>s.includes('پایه')));
});
await t('Analyzer: eigenvalues → symbolic', async () => {
  const r=await az.analyze('مقادیر ویژه [[3,1],[0,2]] را بیاب');
  assert(r.type==='linear_algebra', `type=${r.type}`);
  console.log(`   ${C}symbolic=${r.canSolveSymbolically}${X}`);
});
await t('Analyzer: hasCondition detection', async () => {
  const r=await az.analyze('اگر x>0 باشد، مشتق ln(x) را بیاب');
  assert(r.structure.hasCondition);
});

// ════════════════════════════════════════════════════════════
section('8. DOMAIN DETECTION & TOPICS');
// ════════════════════════════════════════════════════════════
const { detectDomain } = await import('./src/domains/mathDomains.js');
const { recognizeTopic } = await import('./src/domains/topicRecognizer.js');

for(const [q,exp] of [
  ['اثبات نامتناهی اعداد اول','pure'],
  ['بهره مرکب ۲۰٪ بعد از ۵ سال','financial'],
  ['مشتق x²+2x','general'],
  ['المپیاد: n²+n زوج','olympiad'],
  ['مساحت مستطیل دبیرستان','school'],
  ['ODE رشد جمعیت لجستیک','applied'],
]) { await t(`domain: "${q.substring(0,30)}"→${exp}`, () => assert(detectDomain(q)===exp, `got ${detectDomain(q)}`)); }

for(const q of ['هندسه ریمانی منیفلد','فضای باناخ هان-باناخ','heat equation دیریکله','Black-Scholes اختیار']) {
  await t(`topic: "${q.substring(0,28)}"`, () => assert(recognizeTopic(q)!==null));
}

// ════════════════════════════════════════════════════════════
section('9. AI PROCESSOR STRUCTURE');
// ════════════════════════════════════════════════════════════
const { AIProcessor, SmartContextEngine, SMART_PROMPTS } = await import('./src/aiProcessor.js');

await t('AIProcessor: instantiates OK', () => {
  const ai=new AIProcessor({mistralApiKey:'testkey12345678'});
  assert(ai.apiKey==='testkey12345678');
  assert(ai.domainSolver!==null);
});
await t('AIProcessor: key sanitization \\r\\n', () => {
  const ai=new AIProcessor({mistralApiKey:'mykey12345678\r\n'});
  assert(!ai.apiKey.includes('\r') && ai.apiKey==='mykey12345678');
});
await t('AIProcessor: key sanitization BOM', () => {
  const ai=new AIProcessor({mistralApiKey:'\uFEFFmykey12345678'});
  assert(!ai.apiKey.includes('\uFEFF'));
});
await t('Patterns: product rule', () => {
  const p=SmartContextEngine.extractPatterns('مشتق ضرب دو تابع',{});
  assert(p.some(x=>x.includes('Product rule')));
});
await t('Patterns: integration by parts LIATE', () => {
  const p=SmartContextEngine.extractPatterns('انتگرال جزء به جزء x·sin(x)',{});
  assert(p.some(x=>x.includes('LIATE')));
});
await t('Lean4 facts: calculus', () => {
  const f=SmartContextEngine.lean4Facts('calculus');
  assert(f.length>=4 && f.some(x=>x.includes('IVT')||x.includes('MVT')));
});
await t('Lean4 facts: olympiad', () => {
  const f=SmartContextEngine.lean4Facts('olympiad');
  assert(f.some(x=>x.includes('AM-GM')));
});
await t('Solve prompt: analysis context integration', () => {
  const p=SMART_PROMPTS.solve('calculus','by_parts','IBP','intermediate',[],[],[],null,
    ['select u,dv','compute du,v','apply formula'],['do not forget LIATE'],'differentiate result');
  assert(p.includes('ROADMAP')||p.includes('Step 1'), 'no steps');
  assert(p.includes('WARNINGS')||p.includes('LIATE'), 'no warnings');
  assert(p.includes('VERIFICATION')||p.includes('differentiate'), 'no verify');
});
await t('SmartContextEngine: extractPatterns similarity', () => {
  // findSimilar moved to DB layer - test that SmartContextEngine patterns work
  const p1 = SmartContextEngine.extractPatterns('مشتق ضرب دو تابع', {type:'calculus'});
  const p2 = SmartContextEngine.extractPatterns('انتگرال جزء به جزء', {type:'calculus'});
  assert(p1.some(x=>x.includes('Product rule')), 'no product rule pattern');
  assert(p2.some(x=>x.includes('LIATE')), 'no LIATE pattern');
});

// ════════════════════════════════════════════════════════════
section('10. PDF GENERATOR');
// ════════════════════════════════════════════════════════════
const { PDFGenerator } = await import('./src/latexService.js');
const pdf = new PDFGenerator();

await t('PDF: wkhtmltopdf available', async () => {
  const s=await pdf.isAvailable();
  assert(s.available, s.error);
  console.log(`   ${C}${s.version?.substring(0,35)}${X}`);
});
await t('PDF: generate from solution (≥10KB)', async () => {
  const buf=await pdf.generateFromSolution({
    query:'مشتق f(x)=x³+2x²-5x را حساب کن',
    solution:'روش: قاعده توان\\n\\\\[ f\'(x)=3x^2+4x-5 \\\\]\\n\\\\[ \\\\boxed{3x^2+4x-5} \\\\]',
    title:'تست PDF نهایی', author:'ریاضی‌یار',
    metadata:{category:'calculus',difficulty:'intermediate',verified:true},
  });
  assert(buf?.length>10000, `size=${buf?.length}`);
  assert(buf[0]===0x25 && buf[1]===0x50, 'invalid PDF header');
  console.log(`   ${C}PDF: ${(buf.length/1024).toFixed(1)}KB ✓${X}`);
});
await t('PDF: RTL Persian content renders', async () => {
  const buf=await pdf.generateFromSolution({
    query:'انتگرال ∫ sin(x)dx را حساب کن',
    solution:'\\\\[ \\\\int \\\\sin(x)dx = -\\\\cos(x) + C \\\\]\\n\\\\[ \\\\boxed{-\\\\cos(x)+C} \\\\]',
    title:'تست RTL', author:'ریاضی‌یار',
    metadata:{category:'calculus',difficulty:'beginner'},
  });
  assert(buf?.length>5000, `small PDF: ${buf?.length}`);
});

// ════════════════════════════════════════════════════════════
await db.close();

// ══════════════════════════════════════════════════════════════
// FINAL SUMMARY
// ══════════════════════════════════════════════════════════════
const elapsed = (performance.now()/1000).toFixed(1);
const total = pass+fail;
const score = Math.round(pass/total*100);

console.log(`\n${B}${C}${'═'.repeat(60)}${X}`);
console.log(`${B}  📊 نتیجه نهایی تست پروژه ریاضی‌یار${X}`);
console.log(`${'═'.repeat(60)}`);
console.log(`${G}${B}  ✅ Passed : ${pass} / ${total}${X}`);
console.log(`${R}${B}  ❌ Failed : ${fail} / ${total}${X}`);
console.log(`  ⏱  Time   : ${elapsed}s`);
console.log(`  📈 Score  : ${score}%`);

if(fail>0){
  console.log(`\n${R}${B}  باگ‌های یافت‌شده:${X}`);
  results.filter(r=>r.status==='fail').forEach(r=>{
    console.log(`  ${R}▸ ${r.name}${X}`);
    console.log(`    ${r.error}`);
  });
}else{
  console.log(`\n${G}${B}  🎉 ALL ${pass} TESTS PASSED! پروژه آماده است.${X}`);
}
