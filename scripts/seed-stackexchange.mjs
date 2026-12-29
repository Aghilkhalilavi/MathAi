// scripts/seed-stackexchange.mjs
// ════════════════════════════════════════════════════════════════
// وارد کردن سوال‌های واقعی و پاسخ‌های پذیرفته‌شدهٔ math.stackexchange.com
// به پایگاه دانش (knowledge_base) — سوال+پاسخ واقعی، ترجمه به فارسی،
// طبقه‌بندی با همان QuestionAnalyzer محلی که در مسیر حل واقعی استفاده
// می‌شود (نه یک نگاشت جداگانه) تا در حل سوالات کاربران واقعاً قابل‌بازیابی
// باشد — همان درسی که از باگ «taxonomy mismatch» قبلی گرفته شد.
//
// اجرا:
//   node scripts/seed-stackexchange.mjs --count=10
//   node scripts/seed-stackexchange.mjs --count=50 --tag=integration
//   node scripts/seed-stackexchange.mjs --dry   (بدون ذخیره در دیتابیس)
// ════════════════════════════════════════════════════════════════

import 'dotenv/config';
import { DatabaseManager, normalizeQueryKey } from '../src/database.js';
import { AIProcessor } from '../src/aiProcessor.js';
import { QuestionAnalyzer } from '../src/analysis/questionAnalyzer.js';
import { detectDomain } from '../src/domains/mathDomains.js';

const args = Object.fromEntries(
  process.argv.slice(2).map(a => {
    const [k, v] = a.replace(/^--/, '').split('=');
    return [k, v ?? true];
  })
);
const COUNT = Number(args.count) || 10;
const TAG = args.tag || null; // e.g. "calculus", "integration", "linear-algebra"
const DRY = !!args.dry;

const SE_API = 'https://api.stackexchange.com/2.3';

// ── ۱. دریافت سوالات پرامتیاز و پاسخ‌داده‌شده از math.stackexchange ──
async function fetchQuestions(count) {
  const params = new URLSearchParams({
    site: 'math.stackexchange',
    sort: 'votes',
    order: 'desc',
    filter: 'withbody',
    pagesize: String(Math.min(count * 2, 100)), // بیشتر می‌گیریم چون بعضی‌ها accepted answer ندارند
  });
  if (TAG) params.set('tagged', TAG);

  const res = await fetch(`${SE_API}/questions?${params}`);
  if (!res.ok) throw new Error(`StackExchange API error: ${res.status}`);
  const data = await res.json();
  return (data.items || []).filter(q => q.accepted_answer_id).slice(0, count);
}

async function fetchAcceptedAnswers(answerIds) {
  if (!answerIds.length) return {};
  const params = new URLSearchParams({
    site: 'math.stackexchange',
    filter: 'withbody',
  });
  const res = await fetch(`${SE_API}/answers/${answerIds.join(';')}?${params}`);
  if (!res.ok) throw new Error(`StackExchange API error (answers): ${res.status}`);
  const data = await res.json();
  const byId = {};
  for (const a of data.items || []) byId[a.answer_id] = a;
  return byId;
}

// ── ۲. پاک‌سازی HTML → متن ساده (نگه‌داشتن نماد ریاضی $...$/$$...$$) ──
function htmlToText(html) {
  return String(html || '')
    .replace(/<pre[^>]*>([\s\S]*?)<\/pre>/gi, (_, code) => '\n```\n' + stripTags(code) + '\n```\n')
    .replace(/<code[^>]*>([\s\S]*?)<\/code>/gi, (_, code) => '`' + stripTags(code) + '`')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p>/gi, '\n\n')
    .replace(/<li[^>]*>/gi, '\n• ')
    .replace(/<[^>]+>/g, '')
    .replace(/&gt;/g, '>').replace(/&lt;/g, '<').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
function stripTags(s) { return String(s || '').replace(/<[^>]+>/g, ''); }

// ── ۳. ترجمه به فارسی با Mistral (یک تماس برای عنوان+سوال+پاسخ) ──
// خروجی JSON نیست عمداً — محتوای LaTeX پر از بک‌اسلش است (\frac, \textrm, ...)
// و مدل به‌طور قابل‌اعتماد آن‌ها را برای JSON escape نمی‌کند (باعث JSON.parse
// خطا می‌شد)؛ فرمت متنی با جداکننده کاملاً این مشکل را دور می‌زند
async function translateToPersian(ai, title, questionBody, answerBody) {
  const prompt = `Translate this math Q&A from English to Persian (Farsi). Keep ALL math notation exactly as-is (LaTeX $...$/$$...$$, symbols, formulas, code blocks, backslashes) — only translate the surrounding natural-language prose.

Return the result as plain text using EXACTLY this format (no JSON, no markdown fences, no extra commentary):
###TITLE###
<translated title>
###QUESTION###
<translated question>
###ANSWER###
<translated answer>

TITLE: ${title}

QUESTION:
${questionBody.slice(0, 2000)}

ACCEPTED ANSWER:
${answerBody.slice(0, 2500)}`;

  const { content } = await ai._callQueued([
    { role: 'system', content: 'You are a precise technical translator specializing in mathematics. Never alter formulas or LaTeX. Follow the requested output format exactly.' },
    { role: 'user', content: prompt },
  ], { temperature: 0.1, maxTokens: 3000 });

  const titleMatch = content.match(/###TITLE###\s*([\s\S]*?)\s*###QUESTION###/);
  const questionMatch = content.match(/###QUESTION###\s*([\s\S]*?)\s*###ANSWER###/);
  const answerMatch = content.match(/###ANSWER###\s*([\s\S]*)/);

  if (!titleMatch || !questionMatch || !answerMatch) {
    throw new Error('پاسخ ترجمه با فرمت مورد انتظار مطابقت نداشت');
  }
  return {
    title: titleMatch[1].trim(),
    question: questionMatch[1].trim(),
    answer: answerMatch[1].trim(),
  };
}

// ── ۴. حلقهٔ اصلی ──────────────────────────────────────────────
async function main() {
  console.log(`📥 دریافت ${COUNT} سوال پرامتیاز از math.stackexchange.com${TAG ? ` (تگ: ${TAG})` : ''}...`);
  const questions = await fetchQuestions(COUNT);
  console.log(`✅ ${questions.length} سوال با پاسخ پذیرفته‌شده پیدا شد`);

  const answersById = await fetchAcceptedAnswers(questions.map(q => q.accepted_answer_id));

  const db = new DatabaseManager();
  if (!DRY) await db.connect();

  const apiKey = (process.env.MISTRAL_API_KEY || '').replace(/\r/g, '').replace(/﻿/g, '').trim();
  const ai = new AIProcessor({ mistralApiKey: apiKey });
  const analyzer = new QuestionAnalyzer();

  let saved = 0, skipped = 0, failed = 0;

  for (const q of questions) {
    const answer = answersById[q.accepted_answer_id];
    if (!answer) { skipped++; continue; }

    try {
      const qBody = htmlToText(q.body);
      const aBody = htmlToText(answer.body);
      if (qBody.length < 20 || aBody.length < 20) { skipped++; continue; }

      console.log(`\n🔄 [${saved + skipped + failed + 1}/${questions.length}] "${q.title.slice(0, 60)}..."`);

      const translated = await translateToPersian(ai, q.title, qBody, aBody);

      // طبقه‌بندی با همان classifier محلی که در مسیر حل واقعی استفاده می‌شود —
      // نه یک نگاشت تگ جداگانه — تا واژگان category با آنچه mathSolver.js واقعاً
      // جستجو می‌کند یکی باشد (درس گرفته‌شده از باگ قبلی)
      const combinedText = `${translated.title}\n${translated.question}`;
      const deep = await analyzer.analyze(combinedText);
      const domain = detectDomain(combinedText);

      const rawQuery = translated.title;
      const clarifiedQuery = translated.question;
      const queryKey = normalizeQueryKey(rawQuery);
      const latexSolution = translated.answer;

      console.log(`   نوع: ${deep.type}/${deep.subtype} | دامنه: ${domain} | سختی: ${deep.difficulty}`);

      if (!DRY) {
        await db.saveKnowledgeEntry({
          queryKey,
          clarifiedQuery,
          rawQuery,
          category: deep.type,
          difficulty: deep.difficulty,
          solutionMethod: `math.stackexchange.com (امتیاز: ${q.score})`,
          latexSolution,
          domain,
          verified: true, // پاسخ پذیرفته‌شدهٔ یک سایت پرسش‌وپاسخ واقعی — نه حدس AI
          confidence: 0.85,
          verificationMethod: 'stackexchange_accepted_answer',
        });
      }
      saved++;
      console.log(`   ✅ ذخیره شد${DRY ? ' (dry-run، واقعاً ذخیره نشد)' : ''}`);
    } catch (err) {
      failed++;
      console.warn(`   ❌ خطا: ${err.message?.slice(0, 150)}`);
    }
  }

  console.log(`\n═══════════════════════════════════════`);
  console.log(`نتیجه: ${saved} ذخیره شد | ${skipped} رد شد | ${failed} خطا`);
  process.exit(0);
}

main().catch(err => { console.error('خطای کلی:', err); process.exit(1); });
