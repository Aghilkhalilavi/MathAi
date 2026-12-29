// src/services/agents/fastPathAgents.js
// ════════════════════════════════════════════════════════════════
// «کاندیدهایِ Solver» — الهام از الگویِ Solver در DrMAS
// (https://github.com/langfengQ/DrMAS): سه ایجنتِ محلیِ رایگان که پیش از
// AI امتحان می‌شوند. منطقِ داخلِ هرکدام عیناً همان بلوک‌هایی است که قبلاً
// مستقیم توی mathSolver.js نوشته شده بود — این استخراج فقط شکلِ کد را
// تغییر می‌دهد، نه رفتار را (نامِ مراحل/decision در decisionTrace، شکلِ
// خروجی، و اثراتِ جانبی مثل cache.set/saveKnowledgeEntry/logQuery باید
// بیت‌به‌بیت با قبل یکسان بمانند — public/admin.html این رشته‌ها را
// هاردکد دارد).
import { detectDomain, MATH_DOMAINS } from '../../domains/mathDomains.js';
import { checkDefiniteIntegral } from '../numericVerify.js';
import { _extractBoxedAnswer, _normalizeAnswerForVoting } from '../dualAI.js';

// تعدادِ نمونه‌ای که برایِ رأی‌گیریِ AI موقعِ بازبینیِ دوره‌ای دوباره پرسیده
// می‌شه — الهام از OpenMathInstruct-2 (رأیِ اکثریت رویِ چند نمونه به‌عنوانِ
// سیگنالِ صحت)، ولی به مقیاسِ واقع‌بینانه برایِ یه سرویسِ زنده (نه ۳۲-۵۱۲
// نمونه‌ی اونا که برایِ ساختِ دیتاستِ آفلاین بود)
const KB_AI_RECHECK_SAMPLES = 3;

// احتمالِ بازبینیِ دوره‌ایِ یک entryِ verified در KnowledgeBaseAgent — طبقِ
// درخواستِ صریحِ کاربر (۲۰۲۶-۰۹-۰۸)، عمداً کم نگه داشته شده تا رویِ اکثرِ
// درخواست‌ها هیچ هزینه‌ی اضافه‌ای (یه انتگرال‌گیریِ عددیِ اضافه) نداشته باشه
const KB_SPOT_CHECK_PROBABILITY = 0.05;

// ── کش ──────────────────────────────────────────────────────────
export class CacheAgent {
  constructor({ cache, stats, logQuery, ensurePdf }) {
    this.id = 'cache';
    this.source = 'cache';
    this.cache = cache;
    this.stats = stats;
    this.logQuery = logQuery;
    this.ensurePdf = ensurePdf;
  }

  async attempt(ctx) {
    const { userId, query, cacheKey, startTime, requestPdf, decisionTrace, trace } = ctx;
    const cached = this.cache.get(cacheKey);
    if (!cached) return { ok: false };

    this.stats.cacheHits++;
    trace('cache', 'cache', 100, 'used_cache', 'پاسخ این سوال قبلاً محاسبه و کش شده بود');
    await this.logQuery(userId, query, cached.clarifiedQuery, 'cached', cached.method, Date.now() - startTime, {
      solverSource: 'cache', mathType: cached.type, difficulty: cached.difficulty, mathDomain: cached.mathDomain,
      // پیدا شد ۲۰۲۶-۰۹-۰۹ حینِ بررسیِ جدولِ «روش‌های حل» در تحلیلِ ادمین: این
      // فراخوانی هیچ‌وقت confidence نمی‌فرستاد، پس ستونِ confidence برایِ همه‌ی
      // بازدیدهایِ کش همیشه NULL می‌موند و «دقتِ» نمایش‌داده‌شده برایِ روشِ cache
      // همیشه ۰٪ بود — درحالی‌که cached.confidence (۰-۱۰۰) از همون حلِ اصلی موجوده
      confidence: cached.confidence != null ? cached.confidence / 100 : null,
      decisionTrace: JSON.stringify(decisionTrace),
      // پیدا شد ۲۰۲۶-۰۹-۰۸: سقفِ ۴۰۰۰ کاراکتر حل‌هایِ چندمرحله‌ایِ بلند رو وسطِ
      // یک بلاکِ \begin{align*} قطع می‌کرد و PDFِ ادمین (که از همین answer
      // بازسازی می‌شه) رو با LaTeXِ خامِ رندرنشده می‌ساخت — بالا بردیم به ۲۰۰۰۰
      answer: typeof cached.solution === 'string' ? cached.solution.slice(0, 20000) : null,
    });
    const cachedPdf = await this.ensurePdf(cached, requestPdf);
    return { ok: true, result: { ok: true, ...cached, ...cachedPdf, fromCache: true, fromKnowledgeBase: false } };
  }
}

// ── پایگاه دانش ─────────────────────────────────────────────────
export class KnowledgeBaseAgent {
  constructor({ db, cache, stats, logQuery, ensurePdf, entryToResult, ai }) {
    this.id = 'knowledge_base';
    this.source = 'knowledge_base';
    this.db = db;
    this.cache = cache;
    this.stats = stats;
    this.logQuery = logQuery;
    this.ensurePdf = ensurePdf;
    this.entryToResult = entryToResult;
    this.ai = ai; // برایِ رأی‌گیریِ AI موقعِ بازبینیِ دوره‌ای (اختیاری — fail-open اگه نده)
  }

  async attempt(ctx) {
    const { userId, query, queryKey, cacheKey, startTime, requestPdf, decisionTrace, trace } = ctx;
    const knownEntry = await this.db.getKnowledgeEntry(queryKey);
    if (!knownEntry || !knownEntry.verified) return { ok: false };

    // پیدا شد ۲۰۲۶-۰۹-۰۸ در حسابرسیِ زنده: یه entryِ verified هیچ‌وقت دوباره
    // چک نمی‌شه — یه باگِ نادرِ SymPy (∫x²dx=0) یه‌بار verified:true خورد و
    // برایِ همیشه با اطمینانِ کامل سرو می‌شد. با احتمالِ کمِ ۵٪ (بدونِ هزینه‌ی
    // محسوس روی بقیه‌ی ۹۵٪ درخواست‌ها)، همون چکِ عددیِ مستقلِ SymbolicAgent
    // رو دوباره روی ادعایِ ذخیره‌شده اجرا می‌کنیم؛ مغایرتِ تأییدشده بی‌صدا
    // demote می‌شه (fail-open: همین درخواست هنوز جوابِ فعلی رو می‌گیره — که
    // اگه واقعاً غلط باشه یه جوابِ اشتباهه، ولی دفعه‌یِ بعد دیگه بی‌چون‌وچرا
    // ازش استفاده نمی‌شه، مسیرِ عادی می‌ره سراغِ SymbolicAgent/AI)
    if (Math.random() < KB_SPOT_CHECK_PROBABILITY) {
      const spotCheck = checkDefiniteIntegral(query, knownEntry.latexSolution);
      if (spotCheck?.checked && !spotCheck.ok) {
        await this.db.demoteKnowledgeEntry(queryKey).catch(() => {});
        trace(
          'knowledge_base', 'knowledge_base', 0, 'contradiction_detected',
          `بازبینیِ دوره‌ای مغایرت پیدا کرد (محاسبه‌شده: ${spotCheck.computed}, ادعاشده: ${spotCheck.claimed}) — این entry دیگه verified نیست`
        );
        return { ok: false };
      }
      // پیدا شد ۲۰۲۶-۰۹-۰۹ (الهام از OpenMathInstruct-2): چکِ عددی فقط
      // انتگرالِ معین رو می‌فهمه — برایِ بقیه‌ی انواعِ سوال (مشتق، معادله،
      // اثبات، ...) هیچ راهِ خودکاری برایِ بازبینیِ دوره‌ای نبود. وقتی چکِ
      // عددی قابلِ‌اجرا نیست (spotCheck.checked نیست)، به‌جایِ ولش‌کردن، یه
      // رأی‌گیریِ چندباره با AI رو در پس‌زمینه (بدونِ بلاک‌کردنِ همین
      // درخواست — چون نتیجه فقط برایِ «دفعه‌یِ بعد» مهمه، نه همینِ الان)
      // اجرا می‌کنیم. همین‌طور fail-open: اگه ai تزریق نشده باشه، رد می‌شیم
      if (!spotCheck?.checked && this.ai) {
        this._aiMajorityRecheck(queryKey, query, knownEntry).catch(() => {});
      }
    }

    this.stats.knowledgeHits++;
    trace('knowledge_base', 'knowledge_base', Math.round((knownEntry.confidence || 0.9) * 100), 'used_kb', 'مدخل تأییدشده‌ای در پایگاه دانش پیدا شد');
    await this.db.touchKnowledgeEntry(queryKey);
    const result = this.entryToResult(knownEntry, true);
    this.cache.set(cacheKey, result);
    await this.logQuery(userId, query, knownEntry.clarifiedQuery, 'knowledge_base', knownEntry.solutionMethod, Date.now() - startTime, {
      solverSource: 'knowledge_base', mathType: knownEntry.category, difficulty: knownEntry.difficulty, mathDomain: knownEntry.domain,
      confidence: knownEntry.confidence, decisionTrace: JSON.stringify(decisionTrace),
      // پیدا شد ۲۰۲۶-۰۹-۰۸: همون فیکسِ سقفِ CacheAgent — نگاه کن به کامنتِ بالا
      answer: typeof result.solution === 'string' ? result.solution.slice(0, 20000) : null,
    });
    const kbPdf = await this.ensurePdf(result, requestPdf);
    return { ok: true, result: { ok: true, ...result, ...kbPdf, fromCache: false } };
  }

  // پیدا شد ۲۰۲۶-۰۹-۰۹ (الهام از رأیِ اکثریتِ OpenMathInstruct-2): برایِ
  // entryهایی که checkDefiniteIntegral نمی‌فهمدشون (اکثرِ پایگاه‌دانش —
  // مشتق، معادله، اثبات، فاکتورگیری، ...)، این تنها راهِ خودکارِ بازبینیِ
  // دوره‌ایه. عمداً async و بدونِ await صدا زده می‌شه (نگاه کن به caller) —
  // نتیجه‌اش فقط برایِ دفعه‌یِ بعد اهمیت داره، نباید همین کاربر رو معطلِ
  // ۲-۳ فراخوانیِ اضافه‌یِ AI کنه
  async _aiMajorityRecheck(queryKey, query, knownEntry) {
    const storedAnswer = _extractBoxedAnswer(knownEntry.latexSolution);
    if (!storedAnswer) return; // بدونِ \boxed{} قابلِ‌مقایسه نیست — fail-open
    const normalizedStored = _normalizeAnswerForVoting(storedAnswer);
    if (!normalizedStored) return;

    const messages = [
      { role: 'system', content: 'Solve this math problem independently and show your work. End your response with the final answer in \\boxed{}.' },
      { role: 'user', content: query },
    ];
    const samples = await Promise.all(
      Array.from({ length: KB_AI_RECHECK_SAMPLES }, () =>
        this.ai._callQueued(messages, { temperature: 0.4, maxTokens: 800 }).catch(() => null)
      )
    );
    const freshAnswers = samples
      .filter(Boolean)
      .map(s => _normalizeAnswerForVoting(_extractBoxedAnswer(s.content)))
      .filter(Boolean);
    if (freshAnswers.length < 2) return; // نمونه‌ی کافی برایِ رأی‌گیری نداریم

    const counts = new Map();
    for (const a of freshAnswers) counts.set(a, (counts.get(a) || 0) + 1);
    const [majorityAnswer, majorityCount] = [...counts.entries()].sort((a, b) => b[1] - a[1])[0];

    // فقط وقتی demote کن که ۲+ نمونه‌ی تازه با هم توافق دارن (رأیِ اکثریتِ
    // واقعی، نه یه نمونه‌ی تک‌افتاده) و اون توافق با ادعایِ ذخیره‌شده فرق داره
    if (majorityCount >= 2 && majorityAnswer !== normalizedStored) {
      await this.db.demoteKnowledgeEntry(queryKey).catch(() => {});
      console.warn(`[KB-spot-check] رأیِ اکثریتِ AI (${majorityCount}/${freshAnswers.length}) با entryِ ذخیره‌شده مغایرت داشت — demote شد: ${queryKey.slice(0, 80)}`);
    }
  }
}

// ── موتور نمادین — یک کلاسِ قابل‌استفاده‌ی مجدد برایِ هر دو تلاش
// (روی سوالِ خام پیش از AI، و دوباره روی سوالِ شفاف‌شده بعد از clarify) ──
export class SymbolicAgent {
  // stepId: 'symbolic_early' یا 'symbolic_clarified' — نامِ مرحله در
  // decisionTrace، تا نمودارِ زنده بتواند این دو تلاش را جدا نشان دهد
  constructor({ symbolic, analyzer, db, cache, pdf, stepId, threshold = 60 }) {
    this.id = stepId;
    this.source = 'symbolic';
    this.symbolic = symbolic;
    this.analyzer = analyzer;
    this.db = db;
    this.cache = cache;
    this.pdf = pdf;
    this.threshold = threshold;
  }

  // ctx.query در اینجا همان متنی است که باید امتحان شود — برایِ تلاشِ
  // زودهنگام سوالِ خامِ کاربر، برایِ تلاشِ دوم سوالِ شفاف‌شده (clarified)
  async attempt(ctx) {
    const { userId, query, requestPdf, startTime, decisionTrace, trace, logQuery } = ctx;

    let symbolicResult = null;
    try { symbolicResult = await this.symbolic.autoSolve(query); } catch {}

    // آستانه‌ی اطمینان: زیر این عدد حتی اگر موتور نمادین فنی موفق شده باشد
    // (مثلاً با fallback عددی روی عبارتی که تمیز استخراج نشده)، مستقیم
    // trust نمی‌کنیم — می‌گذاریم مسیرِ عادی (که خودش AI را هم صدا می‌زند)
    // ادامه پیدا کند — معادلِ «وقتی محلی مطمئن نیست، لایه‌ی پشتیبان کمک می‌کند»
    const confident = !!(symbolicResult && symbolicResult.ok && !symbolicResult.requiresAI && (symbolicResult.confidence ?? 0) >= this.threshold);
    trace(
      this.id, this.source, symbolicResult?.confidence ?? 0,
      confident ? 'trusted_local' : (symbolicResult?.ok ? 'low_confidence_continue' : 'not_applicable'),
      symbolicResult?.reason || `موتور نمادین روی ${this.id === 'symbolic_early' ? 'سوال خام' : 'سوال شفاف‌شده'} امتحان نشد`
    );

    // «AI به موتورِ نمادین درس می‌دهد» — نسخه‌ی کم‌ریسک: نه اجرایِ خودکارِ کد،
    // فقط ثبتِ اینکه موتورِ نمادین روی چه نوع سوالی مطمئن نبود (پس به AI
    // اسکالیت شد). فقط رویِ تلاشِ اول (symbolic_early) ثبت می‌شود تا یک سوال
    // دوبار (هم خام هم شفاف‌شده) شمرده نشود؛ fail-open، هرگز نباید solve را کند/خراب کند
    if (!confident && this.id === 'symbolic_early' && typeof this.db?.recordSymbolicGap === 'function') {
      this.db.recordSymbolicGap({
        op: symbolicResult?.op || 'evaluate',
        queryPreview: query,
        reason: symbolicResult?.reason,
      }).catch(() => {});
    }
    // طبقِ درخواستِ صریحِ کاربر (۲۰۲۶-۰۹-۰۴) — حتی وقتی موتورِ نمادین به‌اندازه‌ی
    // کافی مطمئن نیست که مستقیم جواب بده، تلاشِ خامش (عملیاتِ تشخیص‌داده‌شده،
    // نتیجه‌ی جزئی/عددیِ احتمالی، دلیلِ عدمِ اطمینان) دور ریخته نمی‌شود — به
    // caller (mathSolver.js) برمی‌گردد تا به‌عنوانِ راهنما به AI داده بشه، نه
    // اینکه AI کاملاً از صفر شروع کنه. attempted فقط وقتی معنادار است که
    // autoSolve() واقعاً چیزی برای گفتن داشته (نه استثنایِ خام)
    if (!confident) return { ok: false, attempted: symbolicResult };

    const deepAnalysis0 = await this.analyzer.analyze(query);
    const analysis0 = { type: deepAnalysis0.type, subtype: deepAnalysis0.subtype, difficulty: deepAnalysis0.difficulty };
    const stepsJoined = (symbolicResult.steps || []).join(' | ');
    const boxed = '\\[ \\boxed{' + (symbolicResult.latex || symbolicResult.result) + '} \\]';
    const symSol = stepsJoined ? (stepsJoined + '\n' + boxed) : boxed;
    const symDomain0 = detectDomain(query);
    const symConfidence0 = symbolicResult.confidence / 100;

    // پیدا شد ۲۰۲۶-۰۹-۰۸ در حسابرسیِ زنده: تا اینجا verified:true فقط به
    // این دلیل هاردکد می‌شد که «از موتورِ نمادین اومده» — بدونِ هیچ چکِ
    // مستقلی. یه بارِ واقعی SymPy روی ∫x²dx یه جوابِ غلط داد («=0»، به‌خاطرِ
    // جایگذاریِ اشتباهِ کران‌ها)، همون‌جا verified:true خورد و برایِ همیشه
    // توی knowledge_base موند — هر سوالِ بعدیِ عیناً همون، همون جوابِ غلط رو
    // با اطمینانِ ۱۰۰٪ می‌گرفت. checkDefiniteIntegral (که قبلاً فقط توی
    // verifyAgent.js/مسیرِ AI استفاده می‌شد) یه انتگرال‌گیریِ عددیِ کاملاً
    // مستقل انجام می‌ده — fail-open است (اگه سوال انتگرالِ معین نباشه یا
    // قابلِ‌پارس نباشه null برمی‌گردونه و رفتار دقیقاً مثلِ قبل می‌مونه)،
    // فقط وقتی صراحتاً مغایرت پیدا کنه جلویِ ذخیره‌شدنِ verified:true رو می‌گیره
    const numericCheck = checkDefiniteIntegral(query, symSol);
    if (numericCheck?.checked && !numericCheck.ok) {
      trace(
        'verification', 'symbolic', 0, 'contradiction_detected',
        `چکِ عددیِ مستقل با ادعایِ موتورِ نمادین مغایرت داشت (محاسبه‌شده: ${numericCheck.computed}, ادعاشده: ${numericCheck.claimed}) — به AI سپرده شد`
      );
      return { ok: false, attempted: symbolicResult };
    }
    if (numericCheck?.checked && numericCheck.ok) {
      trace('verification', 'symbolic', 100, 'passed', 'چکِ عددیِ مستقل ادعایِ موتورِ نمادین را تأیید کرد');
    }

    await this.db.saveKnowledgeEntry({
      queryKey: ctx.queryKey, clarifiedQuery: query, rawQuery: ctx.rawQuery ?? query, category: analysis0.type,
      difficulty: analysis0.difficulty, solutionMethod: symbolicResult.method, latexSolution: symSol,
      domain: symDomain0, verified: true, confidence: symConfidence0,
    });
    const symResult = { solution: symSol, clarifiedQuery: query, method: symbolicResult.method, type: analysis0.type, difficulty: analysis0.difficulty, analysis: analysis0, verified: true, confidence: symbolicResult.confidence };
    this.cache.set(ctx.cacheKey, symResult);
    await this.db.incrementUsage(userId);
    await logQuery(userId, ctx.rawQuery ?? query, query, 'symbolic', symbolicResult.method, Date.now() - startTime, {
      solverSource: 'symbolic', mathType: analysis0.type, difficulty: analysis0.difficulty, mathDomain: symDomain0,
      verified: true, confidence: symConfidence0, decisionTrace: JSON.stringify(decisionTrace),
      // پیدا شد ۲۰۲۶-۰۹-۰۸: همون فیکسِ سقفِ CacheAgent — نگاه کن به کامنتِ بالا
      answer: typeof symSol === 'string' ? symSol.slice(0, 20000) : null,
    });

    let symPdfBuffer0 = null, symPdfAvailable0 = false;
    if (requestPdf && this.pdf) {
      try {
        symPdfBuffer0 = await this.pdf.generateFromSolution({ query, solution: symSol, title: 'راه‌حل نمادین', author: 'ریاضی‌یار AI', metadata: { category: analysis0.type, difficulty: analysis0.difficulty, verified: true } });
        if (symPdfBuffer0) symPdfAvailable0 = true;
      } catch (pdfErr) {
        console.warn('Symbolic PDF error:', pdfErr.message?.substring(0, 60));
        this.db?.saveLog?.({ type: 'pdf_error', message: `❌ تولیدِ PDF ناموفق (موتورِ نمادین): ${pdfErr.message}`, queryPreview: String(query).slice(0, 150) }).catch(() => {});
      }
    }

    return {
      ok: true,
      result: {
        ok: true, ...symResult, latex: symSol, fromCache: false, fromKnowledgeBase: false, fromSymbolic: true,
        pdfAvailable: symPdfAvailable0, pdfBuffer: symPdfBuffer0, usedSimilar: 0, mathDomain: symDomain0,
        mathDomainFa: MATH_DOMAINS[symDomain0]?.nameFa || 'عمومی', topic: null, references: [], webSources: [],
        roadmap: symbolicResult.steps || [],
      },
    };
  }
}

// ── پاسخِ انجمن (Math StackExchange) ────────────────────────────
// به‌درخواستِ صریحِ کاربر (۲۰۲۶-۰۹-۰۹): اگر برایِ همین سوال، یه پاسخِ
// پذیرفته‌شده و پرِبازخوردِ واقعی روی Math StackExchange پیدا بشه، به‌جایِ
// اینکه AI از صفر (با ریسکِ خطایِ استدلالِ خودش — که evol-stress-test همین
// امروز چندتا موردِ واقعی‌شو پیدا کرد) حل کنه، همون پاسخِ تأییدشده‌ی انجمن
// رو مبنا قرار می‌دیم و فقط از AI می‌خوایم قالب‌بندی/ترجمه کنه (نه بازحل).
// fail-open در همه‌جا: هر شکستی (بدونِ تطبیقِ کافی، بدونِ AI، مغایرتِ چکِ
// عددی) بی‌صدا به مسیرِ عادی (AI pipeline) برمی‌گرده — این آژانس هیچ‌وقت
// نباید solve رو خراب/بلاک کنه.
const SE_MIN_SCORE = 3; // حداقلِ امتیازِ سوال (بیشترین بازخورد) رویِ SE
const SE_SIMILARITY_THRESHOLD = 0.28; // حداقلِ هم‌پوشانیِ توکن‌هایِ ریاضی برایِ رد نکردنِ تطبیق
const SE_FETCH_TIMEOUT = 8000;
const safeFetch = typeof fetch === 'function' ? fetch : () => Promise.reject(new Error('fetch not available'));

// هم‌پوشانیِ توکن‌هایِ *ریاضی* (نه کلماتِ زبانِ طبیعی) بینِ سوالِ کاربر (که
// اغلب فارسیه) و عنوان/متنِ سوالِ انگلیسیِ SE — چون کلماتِ فارسی/انگلیسی
// اصلاً هم‌پوشانی ندارن، تنها سیگنالِ زبان‌مستقلِ قابل‌اعتماد، خودِ نمادهای
// ریاضیه (اعداد، متغیرها، توابع، عملگرها)
function mathTokens(text) {
  const STOP = new Set(['the','and','for','dx','dy','dz','of','is','a','an','to','in','on','find','solve','prove','show','compute','calculate','what','value','let']);
  const matches = String(text || '').match(/[a-zA-Z0-9](?:[a-zA-Z0-9_^{}.]|\\[a-zA-Z]+)*/g) || [];
  return new Set(matches.map(t => t.toLowerCase()).filter(t => t.length >= 1 && !STOP.has(t)));
}
function jaccard(setA, setB) {
  if (!setA.size || !setB.size) return 0;
  let inter = 0;
  for (const t of setA) if (setB.has(t)) inter++;
  return inter / (setA.size + setB.size - inter);
}
function htmlToText(html) {
  return String(html || '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&gt;/g, '>').replace(/&lt;/g, '<').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/\s+/g, ' ').trim();
}

export class CommunityAnswerAgent {
  constructor({ ai, pdf, db, cache, minScore = SE_MIN_SCORE, similarityThreshold = SE_SIMILARITY_THRESHOLD }) {
    this.id = 'community';
    this.source = 'community';
    this.ai = ai;
    this.pdf = pdf;
    this.db = db;
    this.cache = cache;
    this.minScore = minScore;
    this.similarityThreshold = similarityThreshold;
  }

  async _findBestMatch(query, signal) {
    const searchTerm = String(query).slice(0, 200);
    const url = `https://api.stackexchange.com/2.3/search/advanced?order=desc&sort=votes&q=${encodeURIComponent(searchTerm)}&accepted=True&site=math&filter=withbody&pagesize=5`;
    const res = await safeFetch(url, { signal, headers: { 'User-Agent': 'MathSolverBot/1.0' } });
    if (!res.ok) return null;
    const data = await res.json();
    const candidates = (data.items || []).filter(q => q.accepted_answer_id && q.score >= this.minScore);
    if (!candidates.length) return null;

    // فقط با عنوان (نه بدنه‌ی طولانیِ سوال) مقایسه می‌کنیم — بدنه با صدها
    // توکنِ اضافه، هم‌پوشانیِ Jaccard رو حتی برایِ تطبیقِ کاملِ عنوان (real
    // test: امتیاز ۵۲۷، تشابهِ عنوان=۱٫۰) به مقادیرِ ناچیز (~۰٫۰۶) رقیق می‌کرد
    const queryTokens = mathTokens(query);
    let best = null, bestSim = 0;
    for (const c of candidates) {
      const sim = jaccard(queryTokens, mathTokens(c.title));
      if (sim > bestSim) { bestSim = sim; best = c; }
    }
    if (!best || bestSim < this.similarityThreshold) return null;
    return { question: best, similarity: bestSim };
  }

  async attempt(ctx) {
    const { userId, query, requestPdf, startTime, decisionTrace, trace, logQuery, cacheKey } = ctx;
    if (!this.ai) return { ok: false };

    const ctrl = new AbortController();
    const tid = setTimeout(() => ctrl.abort(), SE_FETCH_TIMEOUT);
    let match;
    try {
      match = await this._findBestMatch(query, ctrl.signal);
    } catch {
      match = null;
    } finally {
      clearTimeout(tid);
    }
    if (!match) {
      trace('community', 'community', 0, 'not_applicable', 'پاسخِ پذیرفته‌شده و مشابهِ کافی روی Math StackExchange پیدا نشد');
      return { ok: false };
    }

    const { question } = match;
    let answerBody = '';
    try {
      const aUrl = `https://api.stackexchange.com/2.3/answers/${question.accepted_answer_id}?order=desc&sort=votes&site=math&filter=withbody`;
      const ar = await safeFetch(aUrl, { headers: { 'User-Agent': 'MathSolverBot/1.0' } });
      if (ar.ok) {
        const ad = await ar.json();
        answerBody = htmlToText(ad.items?.[0]?.body || '');
      }
    } catch { /* fail-open below */ }
    if (!answerBody) {
      trace('community', 'community', 0, 'not_applicable', 'متنِ پاسخِ پذیرفته‌شده قابلِ‌دریافت نبود');
      return { ok: false };
    }

    // چکِ عددیِ مستقل — همون ابزاری که امروز چندین باگِ واقعیِ AI رو پیدا کرد؛
    // اگه پاسخِ «معتبرِ» انجمن با محاسبه‌ی مستقلِ ما مغایرت داشت، بهش اعتماد نمی‌کنیم
    const numericCheck = checkDefiniteIntegral(query, answerBody);
    if (numericCheck?.checked && !numericCheck.ok) {
      trace('community', 'community', 0, 'contradiction_detected', `چکِ عددیِ مستقل با پاسخِ انجمن مغایرت داشت (محاسبه‌شده: ${numericCheck.computed}, ادعاشده: ${numericCheck.claimed}) — نادیده گرفته شد`);
      return { ok: false };
    }
    const verified = !!(numericCheck?.checked && numericCheck.ok);
    const confidence = verified ? 95 : Math.min(85, 50 + question.score * 2);

    // نقشِ AI اینجا فقط قالب‌بندی/ترجمه‌ست، نه حل — طبقِ درخواستِ صریحِ کاربر
    const messages = [
      {
        role: 'system',
        content: 'You are given a question and its accepted, community-verified answer from Math Stack Exchange. Your ONLY job is to typeset it: reproduce the same mathematical content and reasoning steps faithfully in clean LaTeX, write a brief natural Persian narration around the steps, and end with the final answer in \\boxed{}. Do NOT re-derive, re-check, add, remove, or alter any mathematical step or the final answer — just format and translate the surrounding prose to Persian.',
      },
      { role: 'user', content: `Original question: ${query}\n\nMath StackExchange question: ${question.title}\n\nAccepted answer:\n${answerBody.slice(0, 3000)}` },
    ];
    let formatted;
    try {
      const response = await this.ai._callQueued(messages, { temperature: 0.2, maxTokens: 1500 });
      formatted = response?.content?.trim();
    } catch {
      formatted = null;
    }
    if (!formatted) {
      trace('community', 'community', 0, 'not_applicable', 'قالب‌بندیِ AI رویِ پاسخِ انجمن ناموفق بود');
      return { ok: false };
    }

    trace('community', 'community', confidence, 'used_community', `پاسخِ پذیرفته‌شده‌ی انجمن استفاده شد (امتیازِ سوال: ${question.score}, تشابه: ${Math.round(match.similarity * 100)}٪)`);

    const result = {
      solution: formatted, latex: formatted, clarifiedQuery: query, method: 'community_stackexchange',
      type: null, difficulty: null, verified, confidence,
      fromCache: false, fromKnowledgeBase: false, fromSymbolic: false,
      references: [{ title: question.title, url: question.link }],
      webSources: [{ source: 'MathStackExchange', url: question.link, title: question.title }],
    };
    this.cache.set(cacheKey, result);
    if (verified && this.db?.saveKnowledgeEntry) {
      await this.db.saveKnowledgeEntry({
        queryKey: ctx.queryKey, clarifiedQuery: query, rawQuery: ctx.rawQuery ?? query, category: null,
        difficulty: null, solutionMethod: 'community_stackexchange', latexSolution: formatted,
        domain: null, verified: true, confidence: confidence / 100,
      }).catch(() => {});
    }
    await logQuery(userId, ctx.rawQuery ?? query, query, 'community', 'community_stackexchange', Date.now() - startTime, {
      // confidence اینجا باید کسرِ ۰-۱ باشه (قراردادِ ستونِ DB — نگاه کن به
      // symConfidence0 در SymbolicAgent)، نه عددِ ۰-۱۰۰ای که در result.confidence
      // برایِ نمایش به کاربر برمی‌گرده؛ فراموش‌کردنِ این تقسیم باعث شد میانگینِ
      // «دقتِ» این روش در تحلیلِ ادمین ۸۵۰۰٪ نمایش داده بشه (پیدا شد ۲۰۲۶-۰۹-۰۹)
      solverSource: 'community', confidence: confidence / 100, decisionTrace: JSON.stringify(decisionTrace),
      answer: formatted.slice(0, 20000),
    });

    let pdfBuffer = null, pdfAvailable = false;
    if (requestPdf && this.pdf) {
      try {
        pdfBuffer = await this.pdf.generateFromSolution({ query, solution: formatted, title: 'راه‌حل مبتنی بر انجمن', author: 'ریاضی‌یار AI', metadata: { verified } });
        if (pdfBuffer) pdfAvailable = true;
      } catch (pdfErr) {
        console.warn('Community-answer PDF error:', pdfErr.message?.substring(0, 60));
      }
    }

    return { ok: true, result: { ok: true, ...result, pdfAvailable, pdfBuffer } };
  }
}
