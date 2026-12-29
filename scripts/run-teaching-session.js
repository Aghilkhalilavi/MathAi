// scripts/run-teaching-session.js
// اجرای دستی یا زمان‌بندی‌شده (cron/Task Scheduler) یک جلسه آموزشی روزانه
// استفاده:
//   node scripts/run-teaching-session.js              → جلسه عادی (اگر امروز اجرا نشده)
//   node scripts/run-teaching-session.js --force       → اجرای اجباری حتی اگر امروز انجام شده
//   node scripts/run-teaching-session.js --minutes=10  → محدود به ۱۰ دقیقه (برای تست)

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

const args = process.argv.slice(2);
const force = args.includes('--force');
const minutesArg = args.find(a => a.startsWith('--minutes='));
const maxDurationMs = minutesArg ? parseInt(minutesArg.split('=')[1]) * 60000 : 60 * 60 * 1000;

async function main() {
  console.log('🎓 شروع جلسه خودآموزی دستی...\n');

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
  const result = await teacher.runDailySession({ maxDurationMs, force });

  console.log('\n' + '═'.repeat(50));
  if (result.skipped) {
    console.log(`⏭️  جلسه امروز رد شد: ${result.reason}`);
  } else {
    console.log(`✅ جلسه تمام شد — وضعیت: ${result.status}`);
    console.log(`   📚 مباحث پوشش داده شده : ${result.lessonsCount}`);
    console.log(`   🧠 مفاهیم جدید یادگرفته : ${result.questionsLearned}`);
    console.log(`   ⚡ از حافظه (بدون توکن) : ${result.cachedHits}`);
    console.log(`   🔢 توکن مصرفی          : ${result.tokensUsed}`);
    console.log(`   ⏱️  مدت زمان            : ${Math.round(result.durationMs / 1000)} ثانیه`);
  }
  console.log('═'.repeat(50) + '\n');

  const report = await teacher.getProgressReport();
  console.log(`📊 سطح فعلی: ${report.currentLevel.fa} (${report.currentLevel.index}/${report.currentLevel.total})`);
  console.log(`📈 کل دانش ذخیره‌شده: ${report.facts.totalFacts || 0} مفهوم در ${report.facts.topicsLearned || 0} موضوع`);
  console.log(`💰 میانگین اطمینان: ${Math.round((report.facts.avgConfidence || 0) * 100)}٪\n`);

  await db.close();
  process.exit(0);
}

main().catch(err => {
  console.error('❌ خطا:', err.message);
  process.exit(1);
});
