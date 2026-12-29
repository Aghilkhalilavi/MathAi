// scripts/minif2f-benchmark.js
// ════════════════════════════════════════════════════════════════
// محکِ دقتِ واقعی با miniF2F (github.com/facebookresearch/miniF2F) — ۴۸۸
// سوالِ واقعیِ المپیادی (AMC/AIME/IMO) با متنِ طبیعی + جوابِ نهاییِ از
// قبل‌معلوم. برخلافِ evol-stress-test.js (که فقط با چکِ عددی/اطمینانِ خودِ
// سیستم قضاوت می‌کنه)، اینجا جوابِ درستِ **واقعی** رو از قبل داریم — پس
// می‌تونیم مستقیم بگیم «ریاضی‌یار درست جواب داد یا نه»، بدونِ هیچ حدسی.
//
// این ۶ سوال دستی از informal/test/*.json (شاخه‌ی main، بررسی‌شده ۲۰۲۶-۰۹-۰۹)
// انتخاب شدن — عمداً فقط اونایی که جوابِ نهاییِ عددیِ تمیز دارن (نه اثباتِ
// محض)، و «Show that it is X» (که خودِ جواب رو لو می‌ده) از متنِ سوال حذف شده
// تا تستِ واقعی باشه، نه فقط بازگردوندنِ همون عدد.
//
// اجرا:
//   node scripts/minif2f-benchmark.js
//   node scripts/minif2f-benchmark.js --server=http://localhost:3000
// ════════════════════════════════════════════════════════════════

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const envPath = path.join(__dirname, '../.env');
if (fs.existsSync(envPath)) {
  for (const line of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/);
    if (m) process.env[m[1]] = m[2].trim();
  }
}

const { generateToken } = await import('../src/middleware/auth.js');
const { _extractBoxedAnswer, _normalizeAnswerForVoting } = await import('../src/services/dualAI.js');

const args = Object.fromEntries(
  process.argv.slice(2).map(a => {
    const [k, v] = a.replace(/^--/, '').split('=');
    return [k, v ?? true];
  })
);
const SERVER = args.server || 'http://localhost:3000';
const ADMIN_USER_ID = process.env.STRESS_TEST_ADMIN_ID || 'b833866b-2645-4656-95e7-9d4a9035707e';
const ADMIN_EMAIL = process.env.STRESS_TEST_ADMIN_EMAIL || 'aghilkh76@gmail.com';

// منبع: raw.githubusercontent.com/facebookresearch/miniF2F/main/informal/test/*.json
// («Show that it is ...» که خودِ جواب رو لو می‌داد، عمداً از statement حذف شده)
const MINIF2F_PROBLEMS = [
  {
    id: 'aime_1983_p1',
    statement: 'Let $x$, $y$ and $z$ all exceed $1$ and let $w$ be a positive number such that $\\log_x w = 24$, $\\log_y w = 40$ and $\\log_{xyz} w = 12$. Find $\\log_z w$.',
    answer: '60',
  },
  {
    id: 'amc12_2000_p1',
    statement: 'Let $I, M,$ and $O$ be distinct positive integers such that the product $I \\cdot M \\cdot O = 2001$. What is the largest possible value of the sum $I + M + O$?',
    answer: '671',
  },
  {
    id: 'aime_1984_p1',
    statement: 'Find the value of $a_2+a_4+a_6+a_8+\\ldots+a_{98}$ if $a_1$, $a_2$, $a_3,\\ldots$ is an arithmetic progression with common difference $1$, and $a_1+a_2+a_3+\\ldots+a_{98}=137$.',
    answer: '93',
  },
  {
    id: 'aime_1987_p5',
    statement: 'Find $3x^2 y^2$ if $x$ and $y$ are integers such that $y^2 + 3x^2 y^2 = 30x^2 + 517$.',
    answer: '588',
  },
  {
    id: 'aime_1990_p4',
    statement: 'Find the positive solution to $\\frac{1}{x^2-10x-29}+\\frac{1}{x^2-10x-45}-\\frac{2}{x^2-10x-69}=0$.',
    answer: '13',
  },
  {
    id: 'amc12a_2021_p3',
    statement: 'The sum of two natural numbers is $17{,}402$. One of the two numbers is divisible by $10$. If the units digit of that number is erased, the other number is obtained. What is the difference of these two numbers?',
    answer: '14238',
  },
];

function stripMathDelimiters(s) {
  return (s || '').replace(/\\[[\]()]|\$/g, '');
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

async function main() {
  const token = generateToken(ADMIN_USER_ID, ADMIN_EMAIL, '30m', { isAdmin: true });
  console.log('\n' + '═'.repeat(65));
  console.log('📐 محکِ miniF2F — سوالاتِ واقعیِ AMC/AIME با جوابِ از قبل‌معلوم');
  console.log('═'.repeat(65));
  console.log(`${MINIF2F_PROBLEMS.length} سوال\n`);

  let correct = 0, wrong = 0, unparseable = 0;
  const wrongDetails = [];

  for (const p of MINIF2F_PROBLEMS) {
    let result;
    try {
      result = await solveViaServer(token, p.statement);
    } catch (e) {
      console.log(`[${p.id}] ❌ حل ناموفق: ${e.message}`);
      unparseable++;
      continue;
    }
    if (!result?.ok) {
      console.log(`[${p.id}] ❌ حل ناموفق: ${result?.error || 'نامشخص'}`);
      unparseable++;
      continue;
    }

    const boxed = _extractBoxedAnswer(result.latex || result.finalAnswerSummary || '');
    const given = _normalizeAnswerForVoting(stripMathDelimiters(boxed));
    const expected = _normalizeAnswerForVoting(p.answer);

    if (!boxed) {
      console.log(`[${p.id}] ⚠️  \\boxed{} پیدا نشد — قابلِ‌ارزیابیِ خودکار نیست (جوابِ درست: ${p.answer})`);
      unparseable++;
      continue;
    }

    const ok = given === expected;
    if (ok) {
      correct++;
      console.log(`[${p.id}] ✅ درست — جواب: ${boxed} (منبع: ${result.solverSource || 'ai'})`);
    } else {
      wrong++;
      wrongDetails.push({ id: p.id, expected: p.answer, got: boxed });
      console.log(`[${p.id}] ❌ غلط — داد: «${boxed}»، باید: «${p.answer}» (منبع: ${result.solverSource || 'ai'}, verified: ${!!result.verified})`);
    }
  }

  console.log('\n' + '═'.repeat(65));
  const evaluable = correct + wrong;
  const pct = evaluable ? Math.round((correct / evaluable) * 100) : 0;
  console.log(`✅ نتیجه: ${correct}/${evaluable} درست (${pct}٪) — ${unparseable} تا قابلِ‌ارزیابیِ خودکار نبودن`);
  if (wrongDetails.length) {
    console.log('\nموارد غلط:');
    wrongDetails.forEach(w => console.log(`  - ${w.id}: داد «${w.got}»، باید «${w.expected}»`));
  }
  console.log('═'.repeat(65) + '\n');
}

main().catch(err => {
  console.error('\n❌ خطا:', err.message);
  process.exit(1);
});
