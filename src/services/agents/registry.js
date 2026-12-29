// src/services/agents/registry.js
// ════════════════════════════════════════════════════════════════
// AgentRegistry — الهام‌گرفته از الگوی «Solver agent» در DrMAS
// (https://github.com/langfengQ/DrMAS): چند «ایجنتِ» محلی رسمی‌شده که
// هر کدام یک راهِ ممکنِ حل را امتحان می‌کنند، به‌ترتیبِ ثبت اجرا می‌شوند،
// و اولینی که موفق شود (`ok:true`) کوتاه‌مدار می‌کند — دقیقاً همان
// چیزی که قبلاً به‌صورت سه بلوکِ هاردکدِ پشت‌سرهم (کش → پایگاه‌دانش →
// موتور نمادین) توی mathSolver.js نوشته شده بود.
//
// هر ایجنت باید `id` (نامِ مرحله برای decisionTrace — باید دقیقاً با
// مقادیرِ از پیش‌موجود در public/admin.html هم‌خوان بماند)، `source`،
// و متدِ `async attempt(ctx)` داشته باشد که یکی از این دو را برمی‌گرداند:
//   { ok: true,  confidence, decision, reason, result }
//   { ok: false, confidence, decision, reason }
// ════════════════════════════════════════════════════════════════
export class AgentRegistry {
  constructor() {
    this.agents = [];
  }

  register(agent) {
    this.agents.push(agent);
    return this;
  }

  // به‌ترتیبِ ثبت هر ایجنت را امتحان می‌کند و در اولین موفقیت (`ok:true`)
  // بلافاصله برمی‌گردد. هر ایجنت خودش مسئولِ صدازدنِ `ctx.trace(...)` در
  // لحظه‌ی درستِ داخلِ `attempt()`ـش است (نه اینجا) — چون برایِ مسیرهایِ
  // موفق، آن تصمیم باید *قبل* از فراخوانیِ `_logQuery` داخلِ خودِ ایجنت در
  // آرایه‌ی decisionTrace ثبت شده باشد (`_logQuery` همان لحظه از رویِ همین
  // آرایه یک اسنپ‌شاتِ JSON ذخیره می‌کند)، وگرنه ردِ تصمیمِ خودِ همان ایجنتِ
  // موفق از قلم می‌افتاد.
  // پیدا شد ۲۰۲۶-۰۹-۰۴ — قبلاً وقتی هیچ ایجنتی موفق نمی‌شد، فقط {ok:false}
  // بدونِ هیچ اطلاعاتی برمی‌گشت — تلاشِ (ناموفقِ) موتورِ نمادین کاملاً دور
  // ریخته می‌شد. حالا اگر آخرین ایجنتی که تلاش کرد یک attempted (نتیجه‌ی
  // خامِ تلاشش، حتی اگر مطمئن نبود) برگردانده باشد، آن هم بیرون می‌آید —
  // caller (mathSolver.js) می‌تواند این را به‌عنوانِ راهنما به AI بدهد
  async runUntilHandled(ctx) {
    let lastAttempted;
    for (const agent of this.agents) {
      const outcome = await agent.attempt(ctx);
      if (outcome.ok) return outcome;
      if (outcome.attempted !== undefined) lastAttempted = outcome.attempted;
    }
    return { ok: false, attempted: lastAttempted };
  }
}

export default AgentRegistry;
