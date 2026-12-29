// scripts/run-full-training.js
// اجرای آموزش کامل همه ۹ سطح — بدون محدودیت زمانی
// استفاده:
//   node scripts/run-full-training.js              → آموزش کامل
//   node scripts/run-full-training.js --dry        → فقط نمایش برنامه بدون اجرا
//   node scripts/run-full-training.js --level=5    → فقط سطح ۵ و بالاتر

import { readFileSync, existsSync } from 'fs';
import { resolve, dirname } from 'path';
import { fileURLToPath } from 'url';

const _dir = dirname(fileURLToPath(import.meta.url));
const envPath = resolve(_dir, '../.env');
if (existsSync(envPath)) {
  for (const line of readFileSync(envPath, 'utf-8').split('\n')) {
    const t = line.trim();
    if (t.startsWith('#') || !t.includes('=')) continue;
    const i = t.indexOf('=');
    const k = t.substring(0, i).trim();
    const v = t.substring(i + 1).trim().replace(/\r/g, '');
    if (k && v) process.env[k] = v;
  }
}

import { DatabaseManager } from '../src/database.js';
import { AIProcessor } from '../src/aiProcessor.js';
import { attachTeachingMethods } from '../src/teaching/teachingDb.js';
import { TeacherService } from '../src/teaching/teacherService.js';
import { LEVELS, CURRICULUM } from '../src/teaching/curriculum.js';

const args = process.argv.slice(2);
const dry = args.includes('--dry');
const levelArg = args.find(a => a.startsWith('--level='));
const startLevel = levelArg ? parseInt(levelArg.split('=')[1]) : 1;

async function main() {
  console.log('🎓 آموزش کامل — ۹ سطح ریاضی\n');
  console.log('═'.repeat(60));

  // نمایش خلاصه برنامه
  let totalTopics = 0;
  for (const lvl of LEVELS) {
    const topics = CURRICULUM[lvl.key] || [];
    totalTopics += topics.length;
    console.log(`  سطح ${lvl.id}: ${lvl.fa} — ${topics.length} موضوع`);
  }
  console.log(`\n  جمع کل: ${LEVELS.length} سطح، ${totalTopics} موضوع`);
  console.log('═'.repeat(60));

  if (dry) {
    console.log('\n⚠️  حالت پیش‌نمایش — اجرای واقعی انجام نشد');
    process.exit(0);
  }

  const db = new DatabaseManager();
  await db.connect();
  attachTeachingMethods(db);

  const apiKey = (process.env.MISTRAL_API_KEY || '').trim();
  if (!apiKey) {
    console.error('❌ MISTRAL_API_KEY در .env تنظیم نشده');
    process.exit(1);
  }

  const ai = new AIProcessor({
    mistralApiKey: apiKey,
    model: process.env.MISTRAL_MODEL || 'mistral-large-latest',
  });

  const teacher = new TeacherService({ ai, db, logger: console });

  console.log('\n🚀 شروع آموزش کامل...\n');
  const t0 = Date.now();

  const result = await teacher.runFullTraining({
    onProgress: ({ level, topic, fromCache, conceptsLearned, tokensUsed, summary }) => {
      const icon = fromCache ? '⚡' : '✅';
      console.log(`  ${icon} [${level}] ${topic}`);
    },
  });

  const duration = Math.round((Date.now() - t0) / 1000);
  console.log('\n' + '═'.repeat(60));
  console.log('✅ آموزش کامل پایان یافت!');
  console.log(`   📚 مباحث پوشش داده شده : ${result.lessonsCount}`);
  console.log(`   🧠 مفاهیم جدید یادگرفته : ${result.questionsLearned}`);
  console.log(`   ⚡ از حافظه (بدون توکن) : ${result.cachedHits}`);
  console.log(`   🔢 توکن مصرفی          : ${result.tokensUsed}`);
  console.log(`   ⏱️  مدت زمان            : ${duration} ثانیه`);
  console.log('═'.repeat(60));

  const report = await teacher.getProgressReport();
  console.log(`\n📊 سطح فعلی: ${report.currentLevel.fa} (${report.currentLevel.index}/${report.currentLevel.total})`);
  console.log(`📈 کل دانش: ${report.facts.totalFacts || 0} مفهوم`);
  console.log(`💰 میانگین اطمینان: ${Math.round((report.facts.avgConfidence || 0) * 100)}٪`);

  await db.close();
  process.exit(0);
}

main().catch(err => {
  console.error('❌ خطا:', err.message);
  process.exit(1);
});
