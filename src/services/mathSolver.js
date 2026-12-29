// src/services/mathSolver.js — موتور حل با verification + یادگیری
//
// ── معماریِ Agent Registry (الهام از DrMAS، github.com/langfengQ/DrMAS) ──
// «کاندیدهایِ Solver» (کش/پایگاه‌دانش/موتور نمادین) و «Verifier» (آبشارِ
// تأییدِ IMO25) به src/services/agents/ منتقل شدند — آن‌ها تنها بخش‌هایی
// از solve() بودند که واقعاً تصمیمِ شاخه‌ای/جایگزین دارند (دقیقاً معادلِ
// مثالِ ریاضیِ DrMAS: یک Solver + یک Verifier). بقیه‌ی solve() (clarify،
// تحلیلِ عمیق، جستجوی وب/آکادمیک، انتخابِ اسکریپت، ذخیره/PDF/لاگِ نهایی)
// آماده‌سازیِ ترتیبی‌ست، نه تصمیمِ ایجنتی، پس همان‌جا inline می‌ماند.
import { cleanLatexFromAI, buildLatexDocument, sanitizeLatexBraces } from '../latexService.js';
import { MathContextEngine } from '../context/academicSearch.js';
import { classifyMathTopic } from '../context/mathTopicClassifier.js';
import { detectDomain, MATH_DOMAINS } from '../domains/mathDomains.js';
import { TYPE_TO_KEYWORDS, mapDomainToCurriculumCategory } from '../teaching/curriculum.js';
import { QuestionAnalyzer, normalizeAiType } from '../analysis/questionAnalyzer.js';
import { buildAlgorithmContext, ANALOGICAL, WOLFRAM_PIPELINE, leastToMostDecompose } from '../analysis/mathAlgorithms.js';
import { WebSearchService } from './webSearchService.js';
import { recognizeTopic } from '../domains/topicRecognizer.js';
import { SymbolicEngine } from './symbolicEngine.js';
import { normalizeQueryKey } from '../database.js';
import logger from '../logger.js';
import { AgentRegistry } from './agents/registry.js';
import { CacheAgent, KnowledgeBaseAgent, SymbolicAgent, CommunityAnswerAgent } from './agents/fastPathAgents.js';
import { VerifyAgent } from './agents/verifyAgent.js';

// طبقِ درخواستِ صریحِ کاربر (۲۰۲۶-۰۹-۰۴: «حتی تلاشِ ناموفقش هم بعنوان کمک به
// ai بفرسته») — تلاشِ (نامطمئنِ) موتورِ نمادین را به یک جمله‌ی راهنما برایِ AI
// تبدیل می‌کند، نه اینکه کاملاً دور ریخته شود. عمداً می‌گوید «تأییدنشده» تا AI
// آن را به‌عنوانِ پاسخِ نهایی قبول نکند، فقط سرنخ/شروعِ کار
function _buildSymbolicHint(attempted, isEnglish) {
  if (!attempted) return null;
  const parts = [];
  if (attempted.op) parts.push(isEnglish ? `detected operation type: ${attempted.op}` : `نوعِ عملیاتِ تشخیص‌داده‌شده: ${attempted.op}`);
  const partial = attempted.latex || attempted.result;
  if (partial) {
    parts.push(isEnglish
      ? `unconfirmed partial result from the symbolic engine: ${partial} (confidence ${attempted.confidence ?? 0}%)`
      : `نتیجه‌ی جزئیِ تأییدنشده از موتورِ نمادین: ${partial} (اطمینان ${attempted.confidence ?? 0}٪)`);
  }
  if (attempted.reason) parts.push(isEnglish ? `why it wasn't trusted: ${attempted.reason}` : `دلیلِ عدمِ اعتماد: ${attempted.reason}`);
  if (!parts.length) return null;
  return (isEnglish
    ? '[Symbolic engine attempt — NOT a verified answer, just a starting hint, re-derive independently]: '
    : '[تلاشِ موتورِ نمادین — پاسخِ تأییدشده نیست، فقط راهنمایِ شروع، خودت مستقل حساب کن]: '
  ) + parts.join('؛ ');
}

export class MathSolverService {
  constructor({ ai, db, pdf, cache, limiter }) {
    this.ai = ai;
    this.db = db;
    this.pdf = pdf;
    this.cache = cache;
    this.limiter = limiter;
    this.symbolic = new SymbolicEngine();
    this.analyzer = new QuestionAnalyzer();
    this.contextEngine = new MathContextEngine({
      timeout: 12000, maxPapers: 4, enabled: process.env.ACADEMIC_SEARCH !== 'false',
      useSemanticScholar: true, useOpenAlex: true,
    });
    this.web = new WebSearchService({ enabled: process.env.WEB_SEARCH !== 'false', maxSources: 4 });
    // IMO25 pipeline (arXiv:2507.15855) — پذیرش فقط پس از N تأیید متوالی، رد پس از حداکثر M تکرار
    // مقادیر پیش‌فرض کمتر از مقاله (که ۵/۱۰ بود) تا با rate limit سطح رایگان Mistral سازگار باشد؛
    // برای وفاداری کامل به مقاله، VERIFY_PASSES_REQUIRED=5 و VERIFY_MAX_ITERATIONS=10 را در .env تنظیم کنید
    this.verifyPassesRequired  = Number(process.env.VERIFY_PASSES_REQUIRED) || 2;
    this.verifyMaxIterations   = Number(process.env.VERIFY_MAX_ITERATIONS) || 4;
    this.verifyIterationDelayMs = Number(process.env.VERIFY_ITERATION_DELAY_MS) || 1200;
    this.stats = {
      totalRequests: 0,
      contextEnrichments: 0,
      cacheHits: 0,
      knowledgeHits: 0,
      aiCalls: 0,
      verifications: 0,
      corrections: 0,
      pdfGenerations: 0,
      errors: 0,
    };

    // ── کاندیدهایِ Solver — به‌ترتیبِ ثبت امتحان می‌شوند، اولین موفق
    // کوتاه‌مدار می‌کند (کش → پایگاه‌دانش → موتور نمادین رویِ سوالِ خام) ──
    const agentDeps = {
      cache: this.cache, db: this.db, stats: this.stats, ai: this.ai,
      logQuery: (...args) => this._logQuery(...args),
      ensurePdf: (...args) => this._ensurePdf(...args),
      entryToResult: (...args) => this._entryToResult(...args),
    };
    this.fastPathRegistry = new AgentRegistry()
      .register(new CacheAgent(agentDeps))
      .register(new KnowledgeBaseAgent(agentDeps))
      .register(new SymbolicAgent({ symbolic: this.symbolic, analyzer: this.analyzer, db: this.db, cache: this.cache, pdf: this.pdf, stepId: 'symbolic_early' }))
      .register(new CommunityAnswerAgent({ ai: this.ai, pdf: this.pdf, db: this.db, cache: this.cache }));

    // تلاشِ دومِ موتورِ نمادین (بعد از clarify) همان کلاس را با stepId متفاوت
    // دوباره می‌سازد — منطق مشترک است، فقط برچسبِ decisionTrace فرق دارد
    this.symbolicAfterClarify = new SymbolicAgent({ symbolic: this.symbolic, analyzer: this.analyzer, db: this.db, cache: this.cache, pdf: this.pdf, stepId: 'symbolic_clarified' });

    this.verifyAgent = new VerifyAgent({
      ai: this.ai, stats: this.stats,
      verifyPassesRequired: this.verifyPassesRequired,
      verifyMaxIterations: this.verifyMaxIterations,
      verifyIterationDelayMs: this.verifyIterationDelayMs,
      symbolic: this.symbolic,
      db: this.db,
    });
  }

  // پیدا شد ۲۰۲۶-۰۹-۰۵ (الهام از الگویِ «streaming» ربات‌هایِ AI دیگر روی
  // گیت‌هاب — چون خودِ حل ما مرحله‌به‌مرحله/تأییدشده است، نه یک جریانِ خامِ
  // توکن، معادلِ منطقی‌اش این است: هر مرحله‌ی واقعیِ decisionTrace را زنده به
  // callback بده تا ربات‌ها بتوانند پیامِ «در حالِ حل...» را به‌جایِ سکوتِ چند
  // دقیقه‌ای، مرحله‌به‌مرحله ادیت کنند — دقیقاً همون دردی که امروز با تایم‌اوتِ
  // پایپ‌لاینِ طولانی کشف شد)
  async solve({ userId, query, requestPdf = false, isAdmin = false, hint = '', clarify = false, onProgress = null }) {
    const startTime = Date.now();
    this.stats.totalRequests++;

    let pdfBuffer = null;
    let pdfAvailable = false;
    // ── مسیرِ تصمیم — ردِ گام‌به‌گامِ اینکه کدام لایه (کش/پایگاه‌دانش/موتور
    // نمادین/AI) تصمیم گرفت و با چه اطمینانی. قبلاً هیچ‌جا ثبت نمی‌شد؛ حالا در
    // متادیتای _logQuery ذخیره می‌شود تا هم در جدولِ ادمین قابل‌نمایش باشد
    // هم در نمای زنده. یک تابعِ کوچکِ کمکی به‌جای تکرارِ push در هر نقطه.
    const decisionTrace = [];
    const trace = (step, source, confidence, decision, reason) => {
      decisionTrace.push({ step, source, confidence: confidence ?? null, decision, reason, ms: Date.now() - startTime });
      if (onProgress) { try { onProgress({ step, source, confidence, decision, reason }); } catch {} }
    };
    try {
      // ── ۱. Rate limit ─────────────────────────────────────────────
      // Admin bypasses rate limit
      if (!isAdmin) {
        const rateCheck = this.limiter.check(userId);
        if (!rateCheck.allowed) {
          return { ok: false, error: `نرخ درخواست تمام شد. ${Math.ceil(rateCheck.waitSeconds)} ثانیه صبر کنید.`, waitSeconds: rateCheck.waitSeconds };
        }
      }

      // ── ۲-۳b. کاندیدهایِ Solver — کش → پایگاه‌دانش → موتور نمادین (سوالِ خام) ──
      // قبلاً این سه، سه بلوکِ هاردکدِ پشت‌سرهم بودند؛ حالا یک AgentRegistry
      // (الهام از DrMAS) به‌ترتیب امتحانشان می‌کند و اولین موفق را برمی‌گرداند.
      // موتورِ نمادینِ زودهنگام قبلاً *قبل* از هر تماسِ AI امتحان می‌شد (تا حتی
      // ساده‌ترین سوال قربانیِ صف/ریت‌لیمیتِ Mistral نشود) — همان رفتار حفظ شده.
      const queryKey = normalizeQueryKey(query);
      const cacheKey = `solve:${queryKey}`;
      const fastPath = await this.fastPathRegistry.runUntilHandled({
        userId, query, rawQuery: query, queryKey, cacheKey, requestPdf, startTime, decisionTrace, trace,
        logQuery: (...args) => this._logQuery(...args),
      });
      if (fastPath.ok) return fastPath.result;

      // ── ۴. AI Pipeline ─────────────────────────────────────────────
      this.stats.aiCalls++;
      trace('ai_pipeline', 'ai', null, 'escalated_to_ai', 'موتور محلی نتوانست حل کند یا اطمینانِ کافی نداشت');

      // پیدا شد ۲۰۲۶-۰۹-۰۵ (به‌درخواستِ کاربر): جستجویِ وب قبلاً فقط *بعدِ*
      // clarify+تحلیلِ‌عمیق+دانشِ‌مشترک شروع می‌شد — یعنی یک فراخوانیِ شبکه‌ایِ
      // کند دقیقاً وقتی شروع می‌شد که همه‌چیزِ دیگر هم تمام شده بود. اینجا زودتر
      // (همون لحظه‌ای که می‌فهمیم به AI افتاده‌ایم، با سوالِ خام) کلیک می‌شود تا
      // هم‌زمان با clarify/تحلیل/دانشِ‌مشترک در پس‌زمینه اجرا شود — نتیجه‌اش
      // پایین‌تر (خطِ ۴c2 قبلی) await می‌شود، نه اینکه اونجا از صفر start بشه.
      // قبل از کش/پایگاه‌دانش/موتورِ نمادین عمداً *نه* — آن‌ها رایگان و آنی‌اند،
      // وصل‌کردنِ هر سوال (حتی تکراری‌های کش) به یک جستجویِ شبکه‌ای فقط تأخیرِ
      // خالص اضافه می‌کند بدونِ هیچ فایده‌ای برایِ سوالی که همین الان جواب دارد
      const webContextPromise = this.web.getContext(query).catch(() => null);

      // ۴-optional. Clarifying questions — اگر کاربر خواسته باشد
      if (clarify) {
        try {
          const clarifyResult = await this.ai.clarifyQuestions(query);
          if (clarifyResult && clarifyResult.questions && clarifyResult.questions.length > 0) {
            return {
              ok: true,
              clarifyingQuestions: clarifyResult.questions,
              message: 'لطفاً به سوالات تکمیلی پاسخ دهید تا پاسخ دقیق‌تری دریافت کنید.',
            };
          }
        } catch (e) {
          // If clarify fails, continue with normal solve
          console.warn('[ClarifyQuestions] Error, continuing with normal solve:', e.message);
        }
      }

      // ۴a. Clarify
      let clarified = query;
      let aiUnavailableError = null;
      try {
        clarified = await this.ai.clarify(query);
        // محافظِ نشتِ استدلال — کشف‌شده در تست زنده: مدل‌های reasoning-محورِ
        // ارائه‌دهنده‌های رایگان (مثلاً روی OpenRouter) گاهی به‌جای اطاعت از
        // «فقط سوالِ تمیز را برگردان»، کل زنجیره‌ی فکریشان را در پاسخ می‌نویسند
        // («The user is asking about... Interpretation:... Known results:...»)
        // — این متنِ آلوده بعداً به‌جایِ سوالِ واقعی به کلِ خط‌لوله (analyze/solve)
        // داده می‌شد. چون نمی‌شود روی اطاعتِ مدل از پرامپت حساب کرد، این یک
        // شبکه‌ی ایمنیِ مستقل از مدل است: پرامپتِ clarify صریحاً می‌گوید خروجی
        // حداکثر ۳۰۰ کاراکتر باشد؛ اگر عملاً خیلی بلندتر شد یا نشانه‌های آشکارِ
        // فکرکردنِ بلندبالا داشت، این پاسخ قابل‌اعتماد نیست — به سوالِ خام برمی‌گردیم.
        const looksLikeLeakedReasoning = clarified.length > 400
          || /^(the user is asking|interpretation:|known results:|let me think|i need to|the query:)/i.test(clarified.trim());
        if (looksLikeLeakedReasoning) {
          console.warn('[Clarify] Discarding suspected reasoning-leak, falling back to raw query:', clarified.slice(0, 80));
          clarified = query;
        }
      } catch (error) {
        aiUnavailableError = error;
        console.warn('AI clarification unavailable; attempting local solver:', error.code || error.message);
      }
      if (!clarified || clarified.trim() === 'IGNORE') {
        return { ok: false, error: 'این سوال یک مسئله ریاضی نیست. لطفاً یک سوال ریاضی مانند معادله، مشتق یا هندسه بپرسید.', errorType: 'non_math' };
      }
      // پیش‌چکِ صحتِ خودِ سوال (نه راه‌حل) — الهام از github.com/OpenDCAI/MathQ-Verify
      // (چارچوبی برای فیلترکردنِ سوالاتِ ریاضیِ ناقص/متناقض قبل از تلاش برای حل).
      // قبلاً اگر شرایطِ خودِ سوال ذاتاً غیرممکن بود (مثلاً «مثلثی قائم‌الزاویه که هر
      // سه زاویه‌اش ۷۰ درجه است»)، سیستم بی‌صدا یک حلقه‌ی کاملِ حل+تأیید را روی یک
      // سوالِ بی‌معنا اجرا می‌کرد. تلاشِ اول این چک را داخلِ خودِ clarify جا داده بود
      // (بدون تماسِ AI اضافه) ولی در تستِ زنده کاملاً غیرقابل‌اعتماد بود — یک تماسِ
      // مستقل با استدلالِ گام‌به‌گامِ صریح (checkContradiction) جایگزینش شد؛ هزینه‌اش
      // یک تماسِ AI اضافه روی هر سوال است، عمداً پذیرفته شده برای قابلیت‌اعتماد.
      // fail-open: اگر خودِ این چک شکست بخورد، هرگز جلوی حلِ عادی را نمی‌گیرد.
      if (!aiUnavailableError) {
        try {
          const contradictionCheck = await this.ai.checkContradiction(clarified);
          trace(
            'question_check', 'ai', null,
            contradictionCheck.contradictory ? 'contradiction_detected' : 'passed',
            contradictionCheck.contradictory ? contradictionCheck.reason : 'شرایط سوال سازگار به‌نظر می‌رسید'
          );
          if (contradictionCheck.contradictory) {
            return {
              ok: false,
              error: `این سوال شرایط متناقضی دارد: ${contradictionCheck.reason}`,
              errorType: 'contradiction',
            };
          }
        } catch (ccErr) {
          console.warn('[CheckContradiction]', ccErr.message?.substring(0, 80));
        }
      }
      // محافظ زبان: clarify گاهی کلمات فارسی (مثل «برای») را داخل سوال انگلیسی تزریق می‌کند
      // (با اینکه پرامپت‌اش صریحاً گفته «همان زبان ورودی» باشد) — این کلمهٔ نشتی باعث می‌شد
      // مراحل بعدی (solve/analyze) فکر کنند کل سوال فارسی است و پاسخ فارسی بدهند.
      // اگر ورودی خام فارسی نداشت ولی clarified دارد، به سوال خام (بدون clarify) برمی‌گردیم.
      const PERSIAN_RE = /[؀-ۿ]/;
      if (!PERSIAN_RE.test(query) && PERSIAN_RE.test(clarified)) {
        clarified = query;
      }

      // ۴b. Deep Analysis — لایه تحلیل ۷ مرحله‌ای (محلی، رایگان، بدون تماس API)
      const deepAnalysis = await this.analyzer.analyze(clarified);

      // فراخوانی AI analyze() فقط وقتی لازم است که تحلیل محلی موضوع را نشناخته باشد
      // (type/subtype === 'general'). این یک تماس واقعی به Mistral در هر درخواست بود —
      // با توجه به rate-limit سخت‌گیرانهٔ این حساب (که باعث «AI call failed after all
      // retries» می‌شد)، حذف این تماس برای اکثر سوالات شناخته‌شده فشار روی rate-limit را
      // کم می‌کند بدون افت کیفیت محسوس، چون همان اطلاعات از deepAnalysis محلی می‌آید.
      const needsAiAnalysis = deepAnalysis.type === 'general' && deepAnalysis.subtype === 'general';
      let analysis = {};
      if (needsAiAnalysis && !aiUnavailableError) {
        try {
          analysis = await this.ai.analyze(clarified);
          // واژگان type این مسیر با classifier محلی فرق دارد (calculus/algebra/...)
          // — به واژگان محلی نگاشت می‌شود تا self-teaching/دانش‌مشترک/الگوریتم‌ها کار کنند
          if (analysis.type) analysis.type = normalizeAiType(analysis.type, analysis.subtype);
        } catch (error) {
          aiUnavailableError = error;
          console.warn('AI analysis unavailable; continuing with local analysis:', error.code || error.message);
        }
      }

      // الحاق نتایج تحلیل عمیق به analysis object
      analysis.type       = analysis.type       || deepAnalysis.type;
      analysis.subtype    = analysis.subtype     || deepAnalysis.subtype;
      analysis.difficulty = analysis.difficulty  || deepAnalysis.difficulty;
      analysis.approach   = analysis.approach    || deepAnalysis.steps?.join(' → ');
      analysis._deepAnalysis   = deepAnalysis;
      analysis._richContext    = deepAnalysis.richContext;
      analysis._analysisContext = deepAnalysis.richContext;  // alias
      analysis._solutionSteps  = deepAnalysis.steps;
      analysis._warnings       = deepAnalysis.warnings;
      analysis._verifyStrategy = deepAnalysis.verificationStrategy;
      // override domain hint
      if (!analysis.domain_hint) analysis.domain_hint = deepAnalysis.domain;

      // طبقِ درخواستِ کاربر — تلاشِ (نامطمئنِ) موتورِ نمادین رویِ سوالِ خام هم
      // به AI داده می‌شود، نه دور ریخته شود
      const symbolicHint = _buildSymbolicHint(fastPath.attempted, !PERSIAN_RE.test(query));
      if (symbolicHint) {
        analysis._symbolicHint = symbolicHint;
        analysis._analysisContext = (analysis._analysisContext || '') + '\n\n' + symbolicHint;
      }

      // ۴c. Find similar solved problems (یادگیری از قبل)
      let similarSolutions = [];
      try {
        similarSolutions = await this.db.getSimilarEntries(clarified, analysis.type, 3);
      } catch {}

      // ۴c-bis. دانش خودآموخته (Self-Teaching) — کاهش توکن با دانش فشرده قبلی
      // topic در learned_facts عبارت کامل فارسی curriculum است (مثلاً «مشتق و قوانین
      // مشتق‌گیری») در حالی که analysis.type اسلاگ انگلیسی classifier است (مثلاً
      // «derivative») — این دو مستقیماً match نمی‌شوند، پس با کلیدواژه‌های نگاشت‌شده
      // (فارسی + انگلیسی، چون سوال کاربر می‌تواند به هر دو زبان باشد) جستجوی fuzzy می‌کنیم
      let learnedFactContext = null;
      try {
        const factKeywords = TYPE_TO_KEYWORDS[analysis.type];
        if (factKeywords && typeof this.db.getLearnedFactsByKeyword === 'function') {
          const facts = await this.db.getLearnedFactsByKeyword(factKeywords, 2);
          if (facts?.length) {
            learnedFactContext = facts
              .map(f => `[دانش پیش‌آموخته — اطمینان ${Math.round((f.confidence||0.5)*100)}٪]: ${f.fact}`)
              .join('\n');
            analysis._learnedFactContext = learnedFactContext;
            analysis._analysisContext = (analysis._analysisContext || '') + '\n\n' + learnedFactContext;
          }
        }
      } catch {}

      // ۴c-ter. دانش مشترک تأییدشده از سایر کاربران (User-Taught Knowledge)
      // درس‌هایی که کاربران به AI یاد داده‌اند و توسط Mistral تأیید شده‌اند.
      // shared_knowledge.category از داور با واژگان detectDomain() پر می‌شود
      // (school/general/pure/applied/financial/olympiad) — نه اسلاگ classifier —
      // پس باید detectDomain(clarified) پاس داده شود، نه analysis.type
      let sharedKnowledgeContext = null;
      try {
        const sharedKeywords = TYPE_TO_KEYWORDS[analysis.type];
        if (sharedKeywords && typeof this.db.findSharedKnowledge === 'function') {
          const shared = await this.db.findSharedKnowledge(sharedKeywords, detectDomain(clarified), 2);
          if (shared?.length) {
            sharedKnowledgeContext = shared
              .map(s => `[دانش از کاربر «${s.authorName || 'ناشناس'}» — موضوع: ${s.topic}]: ${s.fact}`)
              .join('\n');
            analysis._sharedKnowledgeContext = sharedKnowledgeContext;
            analysis._sharedKnowledgeIds = shared.map(s => s.id);
            analysis._analysisContext = (analysis._analysisContext || '') + '\n\n' + sharedKnowledgeContext;
          }
        }
      } catch {}

      // ۴c2. جستجوی موضوع در اینترنت — context غنی برای AI. جستجو خودش خیلی
      // زودتر (بلافاصله بعدِ افتادن به مسیرِ AI، با سوالِ خام) در پس‌زمینه
      // start شده — اینجا فقط منتظرِ نتیجه‌اش می‌مانیم، نه اینکه از نو بزنیمش
      let webContext = null;
      try {
        const webResult = await webContextPromise;
        if (webResult?.context) {
          webContext = webResult;
          console.log(`[WebSearch] Topic: ${webResult.topicNameFa} | Sources: ${webResult.sources?.length || 0}`);
        }
        // پیدا شد ۲۰۲۶-۰۹-۰۵ (به‌درخواستِ کاربر): تا امروز جستجویِ وب هیچ ردِ
        // پایِ در decisionTrace نداشت — یعنی پنلِ «مسیر تصمیم زنده» اصلاً
        // نمی‌توانست این مرحله را به‌عنوانِ یک «محله»یِ واقعی نشان بدهد. حالا
        // مثلِ بقیه‌ی مراحل trace می‌شود، هم وقتی منبعی پیدا شد هم وقتی نشد
        trace('web', 'web', webContext ? 80 : 0, webContext ? 'web_context_used' : 'web_context_unavailable',
          webContext ? `دانشِ وب برایِ موضوعِ «${webContext.topicNameFa}» با ${webContext.sources?.length || 0} منبع پیدا شد` : 'موضوعِ قابل‌تشخیصی برایِ جستجویِ وب پیدا نشد');
      } catch (we) { console.warn('[WebSearch] error:', we.message?.substring(0, 60)); }

      // ۴c-academic. جستجوی آکادمیک موازی (arXiv + Wikipedia + MathWorld)
      let academicContext = null;
      const contextPromise = this.contextEngine.enrichQuery(clarified).catch(() => null);
      // ⚠️ awaited later before AI solve call

      // ۴d-sym. Symbolic Engine — قبل از AI (رایگان، فوری، دقیق)
      try {
        const symAttempt2 = await this.symbolicAfterClarify.attempt({
          userId, query: clarified, rawQuery: query, queryKey, cacheKey, requestPdf, startTime, decisionTrace, trace,
          logQuery: (...args) => this._logQuery(...args),
        });
        if (symAttempt2.ok) return symAttempt2.result;
        const symbolicHint2 = _buildSymbolicHint(symAttempt2.attempted, !PERSIAN_RE.test(clarified));
        if (symbolicHint2 && symbolicHint2 !== analysis._symbolicHint) {
          analysis._symbolicHint = symbolicHint2;
          analysis._analysisContext = (analysis._analysisContext || '') + '\n\n' + symbolicHint2;
        }
      } catch (se) { console.warn('[SymbolicEngine] AI fallback:', se.message); }

      // ۴d. Await academic context (started in parallel)
      try {
        academicContext = await contextPromise;
        if (academicContext?.context) {
          analysis._academicContext = academicContext.context.substring(0, 1200);
          this.stats.contextEnrichments++;
        }
      } catch {}

      // ۴d. Solve — با similar solutions + web + academic + deep analysis context
      if (webContext) analysis._webContext = webContext.context;
      // توجه: analysis._analysisContext قبلاً در خط ۱۶۴ به deepAnalysis.richContext
      // مقداردهی شده و بعد در خطوط ۱۹۲/۲۱۳ با learnedFactContext/sharedKnowledgeContext
      // غنی شده — اینجا نباید دوباره روی آن بازنویسی شود، وگرنه همان context ذخیره‌شده
      // (دانش خودآموخته + دانش مشترک) دقیقاً قبل از فراخوانی حل AI پاک می‌شد

      // ── Algorithm Context از تحقیق سایت‌های بزرگ ──────────────
      try {
        const algoCtx = buildAlgorithmContext(clarified, {
          type:       analysis.type       || deepAnalysis.type,
          subtype:    analysis.subtype    || deepAnalysis.subtype,
          difficulty: analysis.difficulty || deepAnalysis.difficulty,
          domain:     detectDomain(clarified),
          structure:  deepAnalysis.structure,
        });
        if (algoCtx) {
          analysis._algoContext  = algoCtx;
          // Merge into the combined context
          analysis._analysisContext = (analysis._analysisContext || '') + '\n\n' + algoCtx;
        }
        // Analogical worked example
        const analogy = ANALOGICAL.findAnalogy(analysis.type, analysis.subtype);
        if (analogy) analysis._analogyContext = analogy;
        // Wolfram-style routing
        const routing = WOLFRAM_PIPELINE.route({ type: analysis.type, subtype: analysis.subtype, domain: detectDomain(clarified) });
        analysis._solverRoute = routing;
      } catch (algoErr) {
        console.warn('[Algorithms]', algoErr.message?.substring(0,60));
      }

      // ── ۴e. اسکریپت‌های حل مسئلهٔ خودِ کاربر — انتخاب مرتبط با موضوع سوال ──
      // اول همهٔ اسکریپت‌های فعال با کانال solve ترکیب می‌شدند (بدون توجه به
      // موضوع)، که یعنی مثلاً روش «حل انتگرال» روی یک سوال هندسه هم تزریق
      // می‌شد. حالا با همون TYPE_TO_KEYWORDS که برای خودآموزی/دانش مشترک
      // استفاده می‌شود، عنوان هر اسکریپت با analysis.type فعلی مچ می‌شود و
      // فقط اسکریپت(های) واقعاً مرتبط انتخاب می‌شوند — نه لزوماً همه، نه لزوماً یکی
      try {
        if (typeof this.db.getActiveScriptsForChannel === 'function') {
          const activeScripts = await this.db.getActiveScriptsForChannel(userId, 'solve');
          if (activeScripts.length) {
            // «همیشه اعمال شود» — صرف‌نظر از موضوع سوال همیشه انتخاب می‌شود
            // (مثلاً یک روش عمومی «گام‌به‌گام و کامل حل کن»)؛ جدا از این،
            // اسکریپت‌های موضوع‌محور فقط با تطبیق analysis.type انتخاب می‌شوند
            const always = activeScripts.filter(s => s.alwaysApply);
            const keywords = (TYPE_TO_KEYWORDS[analysis.type] || []).map(k => k.toLowerCase());
            const topicMatched = keywords.length
              ? activeScripts.filter(s => !s.alwaysApply && keywords.some(k => s.title.toLowerCase().includes(k)))
              : [];
            const selected = [...always, ...topicMatched];
            if (selected.length) {
              analysis._userScriptGuidance = selected.map(s => {
                if (s.promptText && s.promptText.trim()) {
                  return `### روش «${s.title}»:\n${s.promptText.trim()}`;
                }
                const lines = (s.stages || []).map((st, i) => `${i + 1}. ${st.title}${st.saveInstruction ? ' — ' + st.saveInstruction : ''}`);
                return `### روش «${s.title}»:\n${lines.join('\n')}`;
              }).join('\n\n');
            }
          }
        }
      } catch (scriptErr) {
        console.warn('[UserScriptGuidance]', scriptErr.message?.substring(0, 80));
      }

      trace(
        'user_script', 'script', analysis._userScriptGuidance ? 100 : null,
        analysis._userScriptGuidance ? 'script_applied' : 'no_script_matched',
        analysis._userScriptGuidance
          ? `اسکریپت سفارشی کاربر به پرامپت AI اضافه شد (موضوع: ${analysis.type || 'general'})`
          : 'هیچ اسکریپت سفارشی‌ای برای این موضوع پیدا نشد'
      );

      const solveResult = await this.ai.solve(clarified, analysis, similarSolutions, hint);
      // DualAIEngine.solve() returns {content, provider} (whichever of Mistral/
      // MiMo/Qwen/Cohere actually won); the single-provider engines (AIProcessor,
      // NodeAIBridge) return a bare string — always Mistral in that case.
      const providerUsed = (solveResult && typeof solveResult === 'object') ? (solveResult.provider || 'mistral') : 'mistral';
      let solution = (solveResult && typeof solveResult === 'object') ? solveResult.content : solveResult;
      solution = cleanLatexFromAI(solution);

      // ── ۵. Self-Improvement + Iterative Verify/Correct + TIR (IMO25 pipeline) ──
      // Huang & Yang, "Winning Gold at IMO 2025 with a Model-Agnostic
      // Verification-and-Refinement Pipeline" (arXiv:2507.15855). کلِ این آبشار
      // (self-improve → verify/correct loop → تأیید عددی انتگرال → TIR پایتون →
      // ادعای تساوی → ادعای اثبات → self-consistency) در VerifyAgent (الهام از
      // نقشِ Verifier در DrMAS) جمع شده — منطق عیناً همان کد قبلی است.
      const verifyOutcome = await this.verifyAgent.run({ clarified, solution, analysis, similarSolutions, hint });
      solution = verifyOutcome.solution;

      // پیدا شد ۲۰۲۶-۰۹-۰۹ در تستِ زنده: سوالی که تماماً فارسی بود (فقط با چندتا
      // برچسبِ تک‌حرفیِ لاتین مثلِ A/B/C/D) گاهی یک پاسخِ کاملاً انگلیسی می‌گرفت —
      // با اینکه پرامپت‌هایِ solve/selfImprove صراحتاً می‌گن «همون زبانِ سوال رو
      // حفظ کن»، این یک تصمیمِ خودِ مدله، نه چیزی که بشه با کد تضمینش کرد. پس
      // یک شبکه‌ی ایمنیِ قطعی (مستقل از تبعیتِ مدل از پرامپت): اگه سوال فارسی
      // بود ولی پاسخِ نهایی حتی یک حرفِ فارسی هم نداشت، یک تماسِ اصلاحیِ ارزان
      // (فقط ترجمه، نه حل‌کردنِ دوباره) می‌زنیم. fail-open: هر شکستی همون
      // پاسخِ انگلیسی رو نگه می‌داره، بهتر از هیچ‌جواب‌دادن است
      if (PERSIAN_RE.test(query) && !PERSIAN_RE.test(solution) && typeof this.ai?._callQueued === 'function') {
        try {
          const translated = await this.ai._callQueued([
            { role: 'system', content: 'Translate the surrounding prose of this math solution into fluent Persian (فارسی). Do NOT translate, alter, or re-derive any LaTeX, formulas, numbers, or the \\boxed{} answer — copy them exactly as-is. Only translate the natural-language explanation text.' },
            { role: 'user', content: solution },
          ], { temperature: 0.1, maxTokens: 4500 });
          if (translated?.content && PERSIAN_RE.test(translated.content)) {
            solution = translated.content.trim();
          }
        } catch (e) {
          console.warn('[LanguageSafetyNet] ترجمه به فارسی ناموفق بود:', e.message?.substring(0, 80));
        }
      }

      let verified = verifyOutcome.verified;
      let confidence = verifyOutcome.confidence;
      let verificationMethod = verifyOutcome.verificationMethod;
      // یک اثباتِ کاملاً درست که صرفاً به‌خاطر خرابیِ زیرساختِ verify (rate-limit/
      // قطعیِ حساب) هرگز واقعاً بازبینی نشده، بدونِ این ثبت، دقیقاً مثلِ یک اثباتِ
      // واقعاً کم‌اطمینان به نظر می‌رسید (confidence روی پیش‌فرضِ دست‌نخورده ۰.۵
      // می‌ماند) — این trace این دو حالت را از هم جدا می‌کند
      trace(
        'verification', 'ai', Math.round((confidence ?? 0) * 100),
        verificationMethod === 'unavailable' ? 'verify_unavailable' : (verified ? 'verified' : 'low_confidence'),
        verificationMethod === 'unavailable'
          ? 'زیرساختِ تأیید در دسترس نبود (مثلاً محدودیتِ حساب/نرخ) — این عدم‌تأیید به‌معنیِ رد شدنِ راه‌حل نیست'
          : (verified ? 'راه‌حل با اطمینانِ کافی تأیید شد' : 'راه‌حل بازبینی شد اما به آستانه‌ی تأیید نرسید')
      );

      // ── ۵d. خلاصهٔ کوتاه جواب نهایی — بعد از اتمام کامل verify/correct/TIR ──
      // قبلاً چیزی بین «حل کامل گام‌به‌گام» و «فقط عدد داخل boxed{}» نبود؛ این
      // یک تماس کوتاه و ارزان روی همون راه‌حل نهایی‌شده است (نه یک solve مستقل)،
      // برای نمایش بالای صفحه/اعلان/PDF بدون نیاز به خوندن کل اشتقاق
      let finalAnswerSummary = null;
      if (typeof this.ai.finalAnswerSummary === 'function') {
        try {
          finalAnswerSummary = await this.ai.finalAnswerSummary(clarified, solution);
        } catch (faErr) { console.warn('[FinalAnswerSummary]', faErr.message?.substring(0, 80)); }
      }

      // ── ۶. Save to knowledge base (با metadata یادگیری) ──────────
      await this.db.saveKnowledgeEntry({
        queryKey,
        clarifiedQuery: clarified,
        rawQuery: query,
        category: analysis.type,
        difficulty: analysis.difficulty,
        solutionMethod: analysis.approach,
        latexSolution: solution,
        domain: detectDomain(clarified),
        verified,
        confidence,
        verificationMethod,
      });

      // ── ۶b. Enrich KB with AI summary (async, non-blocking) ───────
      // این حل موفق و تأییدشده هم به knowledge_base (برای few-shot حل‌های آینده)
      // و هم به learned_facts (برای اینکه چرخهٔ خودآموزی هم از حل سوالات واقعی
      // کاربران یاد بگیرد، نه فقط از curriculum) غنی می‌شود
      if (this.ai?.summarize && confidence >= 0.7) {
        this.ai.summarize(clarified, solution).then(summary => {
          if (summary?.key_technique) {
            this.db.saveKnowledgeEntry({
              queryKey, clarifiedQuery: clarified, rawQuery: query,
              category: analysis.type, difficulty: analysis.difficulty,
              solutionMethod: summary.key_technique,
              latexSolution: solution,
              domain: detectDomain(clarified),
              verified, confidence,
            }).catch(err => console.warn('[KB-Enrich] saveKnowledgeEntry failed:', err.message));

            const factKeyword = TYPE_TO_KEYWORDS[analysis.type]?.[0];
            if (factKeyword && typeof this.db.saveLearnedFact === 'function') {
              const factParts = [summary.key_technique];
              if (summary.insight) factParts.push(summary.insight);
              if (summary.when_to_use) factParts.push(`کاربرد: ${summary.when_to_use}`);
              if (summary.common_error) factParts.push(`خطای رایج: ${summary.common_error}`);
              this.db.saveLearnedFact({
                category: mapDomainToCurriculumCategory(detectDomain(clarified)),
                topic: factKeyword,
                level: 'user_solved',
                fact: factParts.join(' — '),
                latex: summary.formula_used || null,
                examples: JSON.stringify(summary.similar_problems || []),
                confidence,
              }).catch(err => console.warn('[KB-Enrich] saveLearnedFact failed:', err.message));
            }
          }
        }).catch(err => console.warn('[KB-Enrich] summarize() failed:', err.message));
      }

      // ── ۷. Cache ──────────────────────────────────────────────────
      const resultData = {
        solution,
        clarifiedQuery: clarified,
        method: analysis.approach,
        type: analysis.type,
        difficulty: analysis.difficulty,
        analysis,
        verified,
        confidence,
        finalAnswerSummary,
      };
      this.cache.set(cacheKey, resultData);

      // ── ۸. PDF ────────────────────────────────────────────────────
      if (requestPdf && this.pdf) {
        try {
          if (typeof this.pdf.generateFromSolution === 'function') {
            pdfBuffer = await this.pdf.generateFromSolution({
              query: clarified, solution,
              title: 'راه‌حل ریاضی', author: 'ریاضی‌یار AI',
              metadata: { category: analysis?.type, difficulty: analysis?.difficulty, verified },
            });
          } else {
            const { buildLatexDocument } = await import('../latexService.js');
            const doc = buildLatexDocument({ query: clarified, solution, title: 'Math Solution' });
            pdfBuffer = await this.pdf.generatePdf(doc);
          }
          if (pdfBuffer) { pdfAvailable = true; this.stats.pdfGenerations++; }
        } catch (e) {
          console.warn('PDF error:', e.message);
          this.db?.saveLog?.({ type: 'pdf_error', message: `❌ تولیدِ PDF ناموفق (مسیرِ AI): ${e.message}`, queryPreview: String(query).slice(0, 150) }).catch(() => {});
        }
      }

      // اگر از دانش مشترک کاربران استفاده شد، useCount آن را افزایش بده
      if (analysis._sharedKnowledgeIds?.length && typeof this.db.touchSharedKnowledge === 'function') {
        for (const skId of analysis._sharedKnowledgeIds) {
          try { await this.db.touchSharedKnowledge(skId); } catch {}
        }
      }

      await this.db.incrementUsage(userId);
      await this._logQuery(userId, query, clarified, 'solved', analysis.approach, Date.now() - startTime, {
        solverSource: 'ai',
        mathType: analysis.type,
        mathSubtype: analysis.subtype,
        difficulty: analysis.difficulty,
        mathDomain: detectDomain(clarified),
        topicFa: webContext?.topicNameFa || null,
        approachUsed: analysis.approach,
        confidence,
        tokensUsed: this.ai.stats?.totalTokens ? Math.round(this.ai.stats.totalTokens / Math.max(1, this.ai.stats.totalCalls)) : null,
        verified,
        pdfGenerated: pdfAvailable,
        decisionTrace: JSON.stringify(decisionTrace),
        providerUsed,
        // پیدا شد ۲۰۲۶-۰۹-۰۸ در تستِ زنده: سقفِ قبلیِ ۴۰۰۰ کاراکتر باعث می‌شد
        // حل‌هایِ چندمرحله‌ایِ بلند (هر مرحله یک بلاکِ \begin{align*} جدا) دقیقاً
        // وسطِ یک بلاک قطع بشن — یعنی \end{align*} اون بلاک هیچ‌وقت ذخیره
        // نمی‌شد. بعداً /api/admin/queries/:id/pdf دقیقاً همین answerِ بریده رو
        // بازِ عینِ کاملِ حل فرض می‌کنه و PDF می‌سازه؛ نتیجه: LaTeXِ خامِ
        // رندرنشده وسطِ PDF. سقف رو به ۲۰۰۰۰ (هم‌ردیفِ FACT_CHAR_CAPِ
        // teacherService.js) بالا بردیم تا عملاً هیچ حلِ واقعی‌ای بریده نشه
        answer: typeof solution === 'string' ? solution.slice(0, 20000) : null,
      });

      return {
        ok: true,
        solution,
        latex: solution,
        clarifiedQuery: clarified,
        clarified,
        analysis,
        finalAnswerSummary,
        fromCache: false,
        fromKnowledgeBase: false,
        pdfAvailable,
        pdfBuffer,
        method: analysis.approach,
        type: analysis.type,
        difficulty: analysis.difficulty,
        verified,
        confidence: Math.round(confidence * 100),
        usedSimilar: similarSolutions.length,
        mathDomain: detectDomain(clarified),
        mathDomainFa: MATH_DOMAINS[detectDomain(clarified)]?.nameFa || 'عمومی',
        topic: webContext?.topicNameFa || null,
        topicEn: webContext?.topicNameEn || null,
        references: webContext?.books?.slice(0, 3) || [],
        webSources: (webContext?.sources || []).slice(0, 3).map(s => ({ name: s.source, type: s.type, url: s.url })),
        // پیدا شد ۲۰۲۶-۰۹-۰۶ در بررسیِ دقیقِ ادعایِ «Elicit-style ✓»: این سه
        // خط اسمِ فیلدهایی رو می‌خوند که MathContextEngine.enrichQuery()
        // اصلاً برنمی‌گردونه (topics/papers/recommendedBooks جایی وجود
        // ندارن — شکلِ واقعیِ خروجی topic/sources[].papers/books هست)، پس
        // این سه فیلد همیشه [] بودن، صرف‌نظر از این‌که جستجویِ آکادمیک
        // واقعاً مقاله/کتاب پیدا کرده باشه یا نه — متنِ context به AI
        // درست می‌رسید (این بخشِ دیگه‌ای از کد بود)، فقط نمایشِ منابع به
        // خودِ کاربر همیشه خالی می‌موند
        academicTopics: academicContext?.topic ? [{ nameFa: academicContext.topic, nameEn: academicContext.topicNameEn }] : [],
        // Semantic Scholar/OpenAlex (۲۰۲۶-۰۹-۰۶) هم مثلِ arXiv یک آرایه‌ی
        // papers تولید می‌کنن — هر سه رو با هم جمع می‌کنیم تا همون باگِ
        // «محاسبه‌شده ولی هیچ‌وقت نشون‌داده‌نشده» برایِ منبع‌هایِ تازه تکرار نشه
        arxivPapers: (academicContext?.sources || [])
          .filter(s => ['arXiv', 'SemanticScholar', 'OpenAlex'].includes(s?.source))
          .flatMap(s => s.papers || [])
          .slice(0, 3),
        recommendedBooks: academicContext?.books?.slice(0, 2) || [],
        // نقشه حل (roadmap) — از تحلیل عمیق محلی (QuestionAnalyzer) می‌آید که همیشه رایگان
        // و بدون تماس AI محاسبه می‌شود؛ برای نمایش «نقشهٔ مراحل» در تب جدید پنل کاربر
        roadmap: analysis._solutionSteps || deepAnalysis?.steps || [],
      };

    } catch (error) {
      this.stats.errors++;
      console.error('Solve error:', error);
      await this._logQuery(userId, query, null, 'error', null, Date.now() - startTime, { errorMessage: error.message, decisionTrace: JSON.stringify(decisionTrace) });
      let userError = 'خطا در پردازش مسئله. لطفاً دوباره تلاش کنید.';
      if (error.code === 'DAILY_LIMIT_EXCEEDED' || error.message.includes('سقف توکن')) {
        userError = 'سقف توکن روزانه به پایان رسید. فردا دوباره تلاش کنید.';
      } else if (error.code === 'AI_AUTH_FAILED') {
        userError = 'کلید API نامعتبر است. لطفاً MISTRAL_API_KEY را در فایل .env تنظیم کنید.';
      } else if (error.code === 'AI_NOT_CONFIGURED') {
        userError = 'سرویس AI پیکربندی نشده است. برای پرسش‌های پشتیبانی‌شده، حل‌کنندهٔ محلی همچنان در دسترس است.';
      } else if (error.code === 'AI_RATE_LIMITED' || error.status === 429) {
        userError = 'محدودیت API. لطفاً چند ثانیه صبر کنید.';
      } else if (error.code === 'AI_TIMEOUT' || error.message.includes('Timeout') || error.message.includes('timeout')) {
        userError = 'پاسخ AI طول کشید. لطفاً دوباره تلاش کنید.';
      }
      return { ok: false, error: userError, errorCode: error.code, detail: error.message };
    }
  }

  async explain({ userId, topic, requestPdf = false, isAdmin = false }) {
    const startTime = Date.now();
    this.stats.totalRequests++;

    try {
      if (!isAdmin) {
        const rateCheck = this.limiter.check(userId);
        if (!rateCheck.allowed) {
          return { ok: false, error: 'نرخ درخواست تمام شد.', waitSeconds: rateCheck.waitSeconds };
        }
      }

      const cacheKey = `explain:${normalizeQueryKey(topic)}`;
      const cached = this.cache.get(cacheKey);
      if (cached) {
        this.stats.cacheHits++;
        return { ok: true, ...cached, fromCache: true };
      }

      const explainResult = await this.ai.explain(topic);
      const providerUsed = (explainResult && typeof explainResult === 'object') ? (explainResult.provider || 'mistral') : 'mistral';
      let explanation = (explainResult && typeof explainResult === 'object') ? explainResult.content : explainResult;
      explanation = cleanLatexFromAI(explanation);
      explanation = sanitizeLatexBraces(explanation, { db: this.db, context: 'explain' });

      const resultData = { explanation, latex: explanation };
      this.cache.set(cacheKey, resultData);

      await this._logQuery(userId, `Explain: ${topic}`, topic, 'explained', 'explain', Date.now() - startTime, { providerUsed, answer: typeof explanation === 'string' ? explanation.slice(0, 20000) : null });

      let pdfBuffer = null, pdfAvailable = false;
      if (requestPdf && this.pdf) {
        try {
          pdfBuffer = await (this.pdf.generateFromSolution
            ? this.pdf.generateFromSolution({ query: topic, solution: explanation, title: 'راه‌حل ریاضی', author: 'ریاضی‌یار AI', metadata: {} })
            : this.pdf.generatePdf('', 'Math Solution'));
          if (pdfBuffer) { pdfAvailable = true; this.stats.pdfGenerations++; }
        } catch {}
      }

      return { ok: true, explanation, latex: explanation, fromCache: false, pdfAvailable, pdfBuffer };

    } catch (error) {
      this.stats.errors++;
      return { ok: false, error: 'خطا در توضیح موضوع.' };
    }
  }

  // بازخورد کاربر — تقویت یادگیری
  async submitFeedback({ queryKey, rating, userId }) {
    try {
      if (!queryKey || rating < 1 || rating > 5) {
        return { ok: false, error: 'اطلاعات نامعتبر' };
      }
      await this.db.rateKnowledgeEntry(queryKey, rating / 5);
      // invalidate cache if low rating
      if (rating <= 2) {
        const key = `solve:${queryKey}`;
        this.cache.delete?.(key);
        // پیدا شد ۲۰۲۶-۰۹-۰۸: حذفِ کشِ درون‌حافظه‌ای به‌تنهایی کافی نیست —
        // KnowledgeBaseAgent مستقیم از پایگاه‌دانشِ پایدار (verified=true)
        // می‌خونه و دفعه‌ی بعد همون جوابِ بد رو دوباره کش می‌کنه. اگه ۲+ نفر
        // رأیِ منفی بدن، خودِ verified رو هم false کن تا واقعاً دیگه سرو نشه
        try {
          const feedback = await this.db.recordKnowledgeNegativeFeedback(queryKey);
          if (feedback?.demoted) {
            logger.warn(`[Feedback] پایگاه‌دانش demote شد (verified=false) بعدِ ${feedback.count} رأیِ منفی: ${queryKey}`);
          }
        } catch { /* fail-open — بازخورد نباید کلِ submitFeedback رو خراب کنه */ }
      }
      return { ok: true };
    } catch (e) {
      return { ok: false, error: e.message };
    }
  }

  // اگر PDF درخواست شده اما در نتیجهٔ cache/knowledge-base موجود نیست، حالا بساز
  async _ensurePdf(result, requestPdf) {
    if (!requestPdf || !this.pdf || result.pdfBuffer) return {};
    try {
      const pdfBuffer = await this.pdf.generateFromSolution({
        query: result.clarifiedQuery,
        solution: result.solution || result.latex,
        title: 'راه‌حل ریاضی',
        author: 'ریاضی‌یار AI',
        metadata: { category: result.type, difficulty: result.difficulty },
      });
      this.stats.pdfGenerations++;
      return { pdfAvailable: true, pdfBuffer };
    } catch (err) {
      logger.error('[PDF] _ensurePdf failed: ' + (err?.message || err));
      this.db?.saveLog?.({ type: 'pdf_error', message: `❌ تولیدِ PDF ناموفق (کش/پایگاه‌دانش): ${err?.message || err}` }).catch(() => {});
      return { pdfError: err?.message || 'خطای نامشخص در ساخت PDF' };
    }
  }

  // Helper ها
  _entryToResult(entry, fromKnowledgeBase = false) {
    return {
      solution: entry.latexSolution,
      latex: entry.latexSolution,
      clarifiedQuery: entry.clarifiedQuery,
      method: entry.solutionMethod,
      type: entry.category,
      difficulty: entry.difficulty,
      fromKnowledgeBase,
      verified: !!entry.verified,
      confidence: Math.round((entry.confidence || 0.5) * 100),
    };
  }

  async _logQuery(userId, rawQuery, clarifiedQuery, status, method, ms, meta = null) {
    // این تابع دو الگوی فراخوانی متفاوت داره: بعضی جاها (خطا) یک رشته‌ی
    // errorMessage پاس می‌دن، بیشتر جاها (cached/knowledge_base/symbolic/solved)
    // یک آبجکت متادیتا (mathType/difficulty/mathDomain/confidence/...) — قبلاً این
    // تابع فقط رشته رو پشتیبانی می‌کرد و آبجکت رو مستقیم به‌عنوان errorMessage
    // به better-sqlite3 پاس می‌داد. better-sqlite3 وقتی یک آبجکتِ خام به‌عنوان
    // یکی از پارامترهای positional ببینه، اون رو named-parameters فرض می‌کنه و
    // چون placeholderهای «?» اسم ندارن، RangeError («Too few parameter values»)
    // می‌ندازه — که با catch{} پایین بی‌صدا قورت داده می‌شد. نتیجه: تقریباً هیچ
    // solve موفقی (cached/knowledge_base/symbolic/solved — همه با آبجکت متادیتا
    // صدا می‌زدن) توی جدول queries ذخیره نمی‌شد، فقط شمارنده‌ی سبک users.totalQueries
    // (که مسیر جدایی داره) درست بالا می‌رفت. همین باعث می‌شد آمار وابسته به این
    // جدول (موضوعات پوشش‌داده/دقت پاسخ‌ها در داشبورد، سوالات امروز/نمودار فعالیت
    // روزانه در پنل ادمین) خالی/صفر بمونن با اینکه کاربر واقعاً ده‌ها سوال حل کرده بود.
    const isErrorString = typeof meta === 'string';
    const metaObj = (meta && typeof meta === 'object') ? meta : {};
    try {
      await this.db.logQuery({
        userId,
        rawQuery,
        clarifiedQuery: clarifiedQuery || rawQuery,
        status,
        solutionMethod: method,
        providerUsed: status === 'cached' ? 'cache' : status === 'knowledge_base' ? 'knowledge_base' : 'mistral',
        processingTimeMs: ms,
        errorMessage: isErrorString ? meta : null,
        ...metaObj,
      });
    } catch {}
  }

  getStats() {
    const hit = this.stats.cacheHits + this.stats.knowledgeHits;
    return {
      ...this.stats,
      hitRate: this.stats.totalRequests > 0
        ? ((hit / this.stats.totalRequests) * 100).toFixed(1) + '%' : '0%',
      verificationRate: this.stats.aiCalls > 0
        ? ((this.stats.verifications / this.stats.aiCalls) * 100).toFixed(1) + '%' : '0%',
      correctionRate: this.stats.verifications > 0
        ? ((this.stats.corrections / this.stats.verifications) * 100).toFixed(1) + '%' : '0%',
    };
  }
}

export default MathSolverService;
