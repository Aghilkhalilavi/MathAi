// scripts/evol-stress-test.js
// ════════════════════════════════════════════════════════════════
// استرس‌تستِ خودکارِ دقت با «تکامل‌دادنِ سوال» — الهام از Evol-Instruct
// (روشِ WizardLM/WizardMath: github.com/nlpxucan/WizardLM). خودِ اون روش
// برایِ ساختنِ دیتایِ fine-tuning استفاده می‌شه (آموزشِ مدل)، ولی این پروژه
// مدلی رو خودش آموزش نمی‌ده — پس همون *تکنیکِ پرامپتی* رو در inference-time
// به‌کار می‌بریم: یه سوالِ ساده رو با AI «سخت‌تر» می‌کنیم (قید اضافه، اعداد
// پیچیده‌تر، تعمیمِ حالتِ خاص به حالتِ کلی، ...)، بعد جوابِ AI به نسخه‌ی
// سخت‌شده رو با ابزارهایِ verification (چکِ عددیِ مستقل) امتحان می‌کنیم.
// هدف: پیدا کردنِ همون کلاسِ باگی که امروز با انتگرال‌هایِ ناسره پیدا شد،
// قبل از اینکه یه کاربرِ واقعی بهش بخوره.
//
// اجرا:
//   node scripts/evol-stress-test.js
//   node scripts/evol-stress-test.js --rounds=2       (هر سوال ۲ بار پشتِ‌سرهم سخت‌تر بشه)
//   node scripts/evol-stress-test.js --server=http://localhost:3000
// ════════════════════════════════════════════════════════════════

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// همون لودرِ دستیِ .env که server.js خودش داره — چون این اسکریپت جدا از
// server.js اجرا می‌شه و هیچ‌وقت اون importِ اولیه رو نمی‌بینه
const envPath = path.join(__dirname, '../.env');
if (fs.existsSync(envPath)) {
  for (const line of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/);
    if (m) process.env[m[1]] = m[2].trim();
  }
}

const { generateToken } = await import('../src/middleware/auth.js');
const { checkDefiniteIntegral } = await import('../src/services/numericVerify.js');

const args = Object.fromEntries(
  process.argv.slice(2).map(a => {
    const [k, v] = a.replace(/^--/, '').split('=');
    return [k, v ?? true];
  })
);
const ROUNDS = Number(args.rounds) || 2;
const SERVER = args.server || 'http://localhost:3000';
const ADMIN_USER_ID = process.env.STRESS_TEST_ADMIN_ID || 'b833866b-2645-4656-95e7-9d4a9035707e';
const ADMIN_EMAIL = process.env.STRESS_TEST_ADMIN_EMAIL || 'aghilkh76@gmail.com';

// ── سوال‌هایِ بذریِ «انتگرالی» — با پرامپتِ تکاملِ محدودشده (پایین) تکامل
// می‌یابن تا فرمِ ∫...dxِ قابلِ‌چک حفظ بشه؛ عمداً چندتا با بازه‌یِ بی‌نهایت
// هم هست تا فیکسِ امروزِ checkDefiniteIntegral هم امتحان بشه
const INTEGRAL_SEEDS = [
  '∫₀¹ x² dx را محاسبه کن',
  '∫₀² x·e^x dx را محاسبه کن',
  '∫₁^∞ 1/x² dx را محاسبه کن',
  '∫₀^∞ x·e^{-x} dx را محاسبه کن',
];

// ── سوال‌هایِ بذریِ عمومی — با پرامپتِ تکاملِ آزاد (پایین)، برایِ تنوعِ
// حوزه و کشفِ مواردِ سختِ غیرِانتگرالی (که evol-stress-testِ اول هم پیدا کرد:
// اطمینانِ پایین رویِ اثبات/معادله‌یِ مختلط)
const GENERAL_SEEDS = [
  'مشتق f(x) = x³ + 2x را حساب کن',
  'ثابت کن حاصل‌ضرب دو عدد فرد، فرد است',
  'معادله x² - 5x + 6 = 0 را حل کن',
  'مجموع ۱+۲+...+n را با استقرا ثابت کن',
];

// ── پرامپتِ تکاملِ محدودشده برایِ انتگرال‌ها — پیدا شد ۲۰۲۶-۰۹-۰۹ در اجرایِ
// اول: پرامپتِ آزاد اغلب انتگرال رو توی روایتِ انتزاعی («در یک فضایِ متریکِ
// کامل...») می‌پیچید که parserِ checkDefiniteIntegral نمی‌تونست ازش دربیاره
// — نرخِ قابلِ‌چک‌بودن ۰٪ شد. این نسخه صریحاً می‌گه فرمِ ∫...dx رو نگه دار
const EVOLVE_INTEGRAL_PROMPT = `You are making a definite-integral problem harder, using ONLY one of these strategies:
1. Replace the integrand with a more complex function (e.g., add a log, exponential, or higher power).
2. Replace simple bounds with more complex ones (larger numbers, or an infinite bound like ∞).
3. Increase the polynomial degree or combine two functions in the integrand.
CRITICAL: the result MUST remain a single, self-contained definite integral written explicitly as "∫_{a}^{b} <integrand> dx" (LaTeX \\int_{a}^{b} notation is fine) — do NOT wrap it in unrelated abstract framing (no metric spaces, no vector spaces, no unrelated theory). Output ONLY the new integral problem statement in Persian (فارسی) plus the LaTeX integral, nothing else.`;

// ── پرامپتِ تکاملِ آزاد — همون استراتژی‌هایِ عمومیِ Evol-Instruct
// (WizardLM)، برایِ سوال‌هایِ غیرِانتگرالی که نیازی به فرمِ خاص ندارن
const EVOLVE_SYSTEM_PROMPT = `You are rewriting a math problem to make it strictly harder, using one of these strategies (pick the one that fits best):
1. Add a constraint or condition to the problem.
2. Replace simple numbers with more complex ones (fractions, larger numbers, or irrational constants).
3. Generalize a specific case into a more general one (e.g., a specific bound into an infinite/improper bound, or a specific n into a proof for all n).
4. Increase the number of reasoning steps required.
5. Combine the problem with one more related concept.
Rewrite ONLY the problem statement in Persian (فارسی), staying mathematically valid and solvable. Output ONLY the new problem statement, nothing else — no explanation, no solution.`;

async function callMistral(messages) {
  const res = await fetch('https://api.mistral.ai/v1/chat/completions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${process.env.MISTRAL_API_KEY}` },
    body: JSON.stringify({ model: process.env.MISTRAL_MODEL || 'ministral-14b-latest', messages, temperature: 0.7, max_tokens: 300 }),
  });
  if (!res.ok) throw new Error(`Mistral ${res.status}: ${(await res.text()).slice(0, 200)}`);
  const data = await res.json();
  return data.choices?.[0]?.message?.content?.trim() || null;
}

async function evolve(question, isIntegral) {
  return callMistral([
    { role: 'system', content: isIntegral ? EVOLVE_INTEGRAL_PROMPT : EVOLVE_SYSTEM_PROMPT },
    { role: 'user', content: question },
  ]);
}

async function solveViaServer(token, query) {
  const res = await fetch(`${SERVER}/api/solve`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({ query, requestPdf: false }),
  });
  if (!res.ok) return { ok: false, error: `HTTP ${res.status}` };
  return res.json();
}

async function runSeeds(seeds, isIntegral, token, stats) {
  for (const seed of seeds) {
    let current = seed;
    for (let round = 1; round <= ROUNDS; round++) {
      stats.total++;
      let evolved;
      try {
        evolved = await evolve(current, isIntegral);
      } catch (e) {
        console.log(`⚠️  تکامل ناموفق برایِ «${current.slice(0, 40)}...»: ${e.message}`);
        break;
      }
      if (!evolved) break;

      console.log(`\n[${isIntegral ? 'انتگرالی' : 'عمومی'} — دورِ ${round}] ${evolved.slice(0, 90)}${evolved.length > 90 ? '...' : ''}`);

      let result;
      try {
        result = await solveViaServer(token, evolved);
      } catch (e) {
        console.log(`  ❌ حل ناموفق: ${e.message}`);
        current = evolved;
        continue;
      }
      if (!result?.ok) {
        console.log(`  ❌ حل ناموفق: ${result?.error || 'نامشخص'}`);
        current = evolved;
        continue;
      }

      const solutionText = result.latex || result.finalAnswerSummary || '';
      console.log(`  ✅ حل شد — منبع: ${result.solverSource || (result.fromSymbolic ? 'symbolic' : result.fromKnowledgeBase ? 'knowledge_base' : 'ai')}, اطمینان: ${Math.round((result.confidence || 0) * (result.confidence > 1 ? 1 : 100))}٪, verified: ${!!result.verified}`);

      // چکِ مستقلِ عددی — همونی که امروز باگِ انتگرالِ ناسره رو پیدا کرد
      const numericCheck = checkDefiniteIntegral(evolved, solutionText);
      if (numericCheck?.checked) {
        stats.checkedCount++;
        if (!numericCheck.ok) {
          stats.flagged++;
          console.log(`  🚩 مغایرت با چکِ عددیِ مستقل! محاسبه‌شده: ${numericCheck.computed}, ادعاشده: ${numericCheck.claimed}`);
        } else {
          console.log(`  ✓ چکِ عددیِ مستقل تأیید کرد (محاسبه‌شده: ${numericCheck.computed})`);
        }
      } else if (result.verified === false || (result.confidence && result.confidence < 0.6)) {
        // چکِ عددی قابلِ‌اجرا نبود، ولی خودِ سیستم هم به جوابش مطمئن نبود —
        // ارزشِ گزارش‌شدن داره، ولی «باگِ تأییدشده» نیست، فقط «موردِ سخت»
        stats.hardCases++;
        console.log(`  ⚠️  چکِ عددی قابلِ‌اجرا نبود، ولی خودِ سیستم هم اطمینانِ پایینی داشت — موردِ سخت، نه لزوماً باگ`);
      } else {
        // پیدا شد ۲۰۲۶-۰۹-۰۹: قبلاً این حالت (نه قابلِ‌چک، نه سختِ‌آشکار)
        // هیچ خروجی‌ای نداشت — یعنی گزارش ناقص بود، معلوم نمی‌شد اصلاً چک
        // انجام شد یا نه. حالا صریحاً می‌گیم که هیچ‌کدوم از ابزارهایِ ما
        // نتونستن این مورد رو بسنجن (نه تأیید، نه رد)
        console.log(`  ℹ️  نه چکِ عددی قابلِ‌اجرا بود، نه اطمینانِ سیستم پایین — بدونِ سیگنالِ اضافه`);
      }

      current = evolved; // دورِ بعدی، همین نسخه‌ی سخت‌شده رو دوباره سخت‌تر کن
    }
  }
}

async function main() {
  const token = generateToken(ADMIN_USER_ID, ADMIN_EMAIL, '30m', { isAdmin: true });
  console.log('\n' + '═'.repeat(65));
  console.log('🧬 استرس‌تستِ خودکار با تکامل‌دادنِ سوال (Evol-Instruct-style)');
  console.log('═'.repeat(65));
  console.log(`${INTEGRAL_SEEDS.length} سوالِ بذریِ انتگرالی + ${GENERAL_SEEDS.length} سوالِ بذریِ عمومی، هرکدوم × ${ROUNDS} دورِ تکامل\n`);

  const stats = { flagged: 0, checkedCount: 0, hardCases: 0, total: 0 };
  await runSeeds(INTEGRAL_SEEDS, true, token, stats);
  await runSeeds(GENERAL_SEEDS, false, token, stats);

  console.log('\n' + '═'.repeat(65));
  console.log(`✅ تمام شد — ${stats.total} سوالِ تکامل‌یافته`);
  console.log(`   ${stats.checkedCount} تا با چکِ عددیِ مستقل قابلِ‌ارزیابی بودن (${stats.flagged} تا مغایرتِ تأییدشده)`);
  console.log(`   ${stats.hardCases} تا موردِ سختِ اطمینانِ‌پایین (بدونِ باگِ تأییدشده)`);
  console.log('═'.repeat(65) + '\n');
}

main().catch(err => {
  console.error('\n❌ خطا:', err.message);
  process.exit(1);
});
