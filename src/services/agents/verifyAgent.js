// src/services/agents/verifyAgent.js
// ════════════════════════════════════════════════════════════════
// «Verifier» — الهام از الگویِ Verifier در DrMAS
// (https://github.com/langfengQ/DrMAS)، جایی که مثالِ رسمیِ ریاضیِ آن‌ها
// دقیقاً یک حلقه‌ی Solver+Verifier است. این کلاس کلِ آبشارِ تأییدِ IMO25
// (self-improve → verify/self-correct → تأییدِ عددیِ انتگرال → TIR
// پایتون → ادعایِ تساوی → ادعایِ اثبات → رأی‌گیریِ self-consistency) را که
// قبلاً مستقیم توی solve() نوشته شده بود، در یک واحدِ مستقل با ورودی/
// خروجیِ مشخص جمع می‌کند. منطقِ داخل عیناً همان کدِ قبلی است — این
// استخراج فقط شکل را عوض می‌کند، نه رفتار را.
import { cleanLatexFromAI, sanitizeLatexBraces } from '../../latexService.js';
import { checkDefiniteIntegral, extractClaimedValue } from '../numericVerify.js';
import { checkWithPython } from '../pyNumericVerify.js';
import { checkClaimedEquality } from '../pyEqualityVerify.js';
import { checkProofClaim } from '../pyProofVerify.js';
import { majorityVoteByValue } from '../selfConsistency.js';
import { crossCheckWithSymbolicEngine } from '../symbolicCrossCheck.js';

function _delay(ms) { return new Promise(r => setTimeout(r, ms)); }

export class VerifyAgent {
  constructor({ ai, stats, verifyPassesRequired, verifyMaxIterations, verifyIterationDelayMs, symbolic, db }) {
    this.ai = ai;
    this.stats = stats;
    this.verifyPassesRequired = verifyPassesRequired;
    this.verifyMaxIterations = verifyMaxIterations;
    this.verifyIterationDelayMs = verifyIterationDelayMs;
    this.symbolic = symbolic;
    this.db = db;
  }

  // analysis به‌صورت رفرنس پاس داده می‌شود و مستقیم mutate می‌شود (همان
  // رفتارِ قبلی: numericVerification/pythonVerification/equalityVerification/
  // proofVerification رویِ همان آبجکتِ analysis که solve() نگه داشته ست می‌شوند)
  async run({ clarified, solution, analysis, similarSolutions, hint }) {
    let verified = false;
    let confidence = 0.5;
    let verificationMethod = null;

    if (this.ai.enableVerification) {
      // ۵a. Self-improvement — یک‌بار بازبینی خود مدل قبل از ورود به حلقه verify
      if (typeof this.ai.selfImprove === 'function') {
        try {
          const improved = await this.ai.selfImprove(clarified, solution);
          if (improved && improved.trim().length > 50) solution = cleanLatexFromAI(improved);
        } catch (e) { console.warn('[SelfImprove]', e.message?.substring(0, 60)); }
      }

      // ۵b. حلقهٔ Verify → Correct: پذیرش پس از verifyPassesRequired تأیید متوالی
      this.stats.verifications++;
      let consecutivePasses = 0;
      // اگر ai.verify() حتی یک‌بار هم موفق نشود (rate-limit/قطعیِ حساب/شبکه — دقیقاً
      // همان خطای «This model is not available in your subscription tier» که این
      // جلسه بارها دیده شد)، confidence روی مقدار پیش‌فرضِ دست‌نخورده (۰.۵) و
      // verified روی false می‌ماند — که دقیقاً همان امضایی‌ست که یک بازبینیِ واقعی و
      // نتیجتاً کم‌اطمینان تولید می‌کند. این دو حالت («هرگز واقعاً بازبینی نشد» در
      // برابر «بازبینی شد و کم‌اطمینان بود») باید قابل‌تشخیص باشند، وگرنه یک اثباتِ
      // کاملاً درست که صرفاً قربانیِ خرابیِ زیرساخت شده، دقیقاً مثل یک اثباتِ واقعاً
      // مردود به نظر می‌رسد (کشف‌شده هنگام بررسیِ سوالِ «فاصله‌ی اعداد اول»)
      let verifySucceededOnce = false;
      for (let iter = 0; iter < this.verifyMaxIterations && consecutivePasses < this.verifyPassesRequired; iter++) {
        if (iter > 0) await _delay(this.verifyIterationDelayMs); // فاصله بین درخواست‌ها برای جلوگیری از rate-limit

        let vResult;
        try {
          vResult = await this.ai.verify(clarified, solution);
          verifySucceededOnce = true;
        } catch (e) {
          console.warn('[Verify]', e.message?.substring(0, 80));
          break; // API در دسترس نیست (مثلاً rate limit) — راه‌حل بدون تأیید نهایی برگردانده می‌شود
        }
        confidence = vResult.confidence;
        verificationMethod = vResult.verification_method;

        const passed = vResult.correct && vResult.confidence >= this.ai.verificationThreshold;
        if (passed) {
          consecutivePasses++;
          continue;
        }

        consecutivePasses = 0; // یک شکست، شمارندهٔ تأیید متوالی را صفر می‌کند
        if (!this.ai.enableSelfCorrection || !vResult.issues?.length) break; // چیزی برای اصلاح گزارش نشده

        this.stats.corrections++;
        try {
          await _delay(this.verifyIterationDelayMs);
          const corrected = await this.ai.selfCorrect(clarified, solution, vResult.issues, vResult.correctedSteps || []);
          if (corrected && corrected.trim().length > 50) solution = cleanLatexFromAI(corrected);
        } catch (e) {
          console.warn('[SelfCorrect]', e.message?.substring(0, 80));
          break; // اصلاح شکست خورد — از حلقه خارج شو، وضعیت verified=false باقی می‌ماند
        }
      }
      verified = consecutivePasses >= this.verifyPassesRequired;
      if (!verifySucceededOnce) verificationMethod = 'unavailable';
    } else {
      verified = true;
      confidence = 0.7;
    }

    // ── ۵c. تأیید عددی مستقل برای انتگرال‌های معین ─────────────
    let numericMismatch = null;
    const isIntegralType = analysis.type === 'integral'
      || (analysis.type === 'calculus' && /integr/i.test(analysis.subtype || ''));
    if (isIntegralType) {
      try {
        const numericCheck = checkDefiniteIntegral(clarified, solution);
        if (numericCheck?.checked) {
          analysis.numericVerification = numericCheck;
          if (!numericCheck.ok) {
            verified = false;
            confidence = Math.min(confidence, 0.3);
            numericMismatch = { computed: numericCheck.computed, claimed: numericCheck.claimed, via: 'Simpson numerical integration' };
            console.warn(`[NumericVerify] Mismatch: computed=${numericCheck.computed} claimed=${numericCheck.claimed}`);
          }
        }
      } catch (nvErr) { console.warn('[NumericVerify]', nvErr.message?.substring(0, 80)); }
    }

    // ── ۵c1.5. تأیید قطعی و رایگان (بدون AI): مقایسه با پاسخِ مستقلِ موتور
    // نمادین با sympy — پیش از هر تلاشِ دیگری که نیاز به یک فراخوانیِ AI برای
    // نوشتنِ اسکریپتِ تأیید دارد (۵c2/۵c2b زیر). فقط برایِ نوعِ سوالاتی که
    // symbolicEngine واقعاً می‌تواند مستقل حل کند (مشتق/ساده‌سازی/معادله/
    // دترمینان/مقادیرِ ویژه/بسط) — برایِ بقیه (اثبات، انتگرالِ نامعین، ...) این
    // چک چیزی برنمی‌گرداند و رفتارِ قبلی بدونِ تغییر ادامه پیدا می‌کند ──
    let symbolicMismatch = null;
    try {
      const symCheck = await crossCheckWithSymbolicEngine(this.symbolic, clarified, solution);
      if (symCheck?.checked) {
        analysis.symbolicCrossCheck = symCheck;
        if (!symCheck.ok) {
          verified = false;
          confidence = Math.min(confidence, 0.3);
          symbolicMismatch = { gold: symCheck.gold, target: symCheck.target };
          console.warn(`[SymbolicCrossCheck] Mismatch: symbolic-engine=${symCheck.gold} claimed=${symCheck.target}`);
        }
      }
    } catch (scErr) { console.warn('[SymbolicCrossCheck]', scErr.message?.substring(0, 80)); }

    // ── ۵c2. Tool-Integrated Reasoning: تأیید عددی عمومی با اجرای واقعی پایتون ──
    if (!analysis.numericVerification?.checked) {
      try {
        const pyCheck = await checkWithPython(this.ai, clarified, solution);
        if (pyCheck?.checked) {
          analysis.pythonVerification = pyCheck;
          if (!pyCheck.ok) {
            verified = false;
            confidence = Math.min(confidence, 0.3);
            numericMismatch = { computed: pyCheck.computed, claimed: pyCheck.claimed, via: 'independently executed Python script' };
            console.warn(`[PyVerify] Mismatch: python=${pyCheck.computed} claimed=${pyCheck.claimed}`);
          }
        }
      } catch (pvErr) { console.warn('[PyVerify]', pvErr.message?.substring(0, 80)); }
    }

    // ── ۵c2b. Tool-Integrated Reasoning: تأیید ادعاهای تساوی با جایگذاری واقعی ──
    let equalityMismatch = null;
    try {
      const eqCheck = await checkClaimedEquality(this.ai, clarified, solution);
      if (eqCheck?.checked) {
        analysis.equalityVerification = eqCheck;
        if (!eqCheck.ok) {
          verified = false;
          confidence = Math.min(confidence, 0.25);
          equalityMismatch = { diff: eqCheck.diff };
          console.warn(`[EqualityVerify] Claimed equality does not hold under substitution — diff=${eqCheck.diff}`);
        }
      }
    } catch (eqErr) { console.warn('[EqualityVerify]', eqErr.message?.substring(0, 80)); }

    // ── ۵c2c. Tool-Integrated Reasoning: راستی‌آزمایی ادعای اصلی اثبات ──
    let proofMismatch = null;
    const looksLikeProof = analysis.type === 'proof' || !!analysis._deepAnalysis?.structure?.hasProof;
    if (looksLikeProof) {
      try {
        const proofCheck = await checkProofClaim(this.ai, clarified, solution, this.db);
        if (proofCheck?.checked) {
          analysis.proofVerification = proofCheck;
          if (!proofCheck.ok) {
            verified = false;
            confidence = Math.min(confidence, 0.25);
            proofMismatch = { diff: proofCheck.diff };
            console.warn(`[ProofVerify] Proof's main claim does not hold numerically — diff=${proofCheck.diff}`);
          }
        }
      } catch (pfErr) { console.warn('[ProofVerify]', pfErr.message?.substring(0, 80)); }
    }

    // ── ۵c3. یک تلاش برای اصلاح، هدایت‌شده با نتیجهٔ واقعی محاسبه‌شده ──
    if ((symbolicMismatch || numericMismatch || equalityMismatch || proofMismatch) && this.ai.enableSelfCorrection && typeof this.ai.selfCorrect === 'function') {
      try {
        const issues = [];
        if (symbolicMismatch) {
          issues.push(`An independent local symbolic solver computed a different final answer for this exact problem: it gets ${symbolicMismatch.gold}, but your solution's boxed answer is ${symbolicMismatch.target}, and these are NOT mathematically equivalent. Re-derive the final expression from scratch (re-check differentiation/simplification rules, sign errors, or algebraic missteps) rather than just replacing the boxed value.`);
        }
        if (numericMismatch) {
          issues.push(`The final answer is numerically inconsistent with an independent computation: your solution claims ${numericMismatch.claimed}, but ${numericMismatch.via} gives ${numericMismatch.computed}. Find and fix the actual computational or algebraic error that caused this discrepancy — do not simply replace the boxed number without correcting the step that produced it.`);
        }
        if (equalityMismatch) {
          issues.push(`Your solution asserts that two specific substituted values/points are equal (or that a claimed equality holds), but independently evaluating both sides with those exact numbers gives a nonzero difference of ${equalityMismatch.diff} — the claimed equality is FALSE. Re-examine that substitution step (check for sign errors, mixed-up variables, or an invalid inference) and fix the actual argument, not just the final wording.`);
        }
        if (proofMismatch) {
          issues.push(`The main claim of this proof does NOT hold when tested numerically on concrete cases (discrepancy of ${proofMismatch.diff}) — the theorem as stated (or as you've transcribed it) is either false, or your proof establishes the wrong statement. Re-derive the claim from the problem itself, check the direction of any inequality, and re-verify against the concrete test cases before re-proving.`);
        }
        this.stats.corrections++;
        const corrected = await this.ai.selfCorrect(clarified, solution, issues, []);
        if (corrected && corrected.trim().length > 50) {
          solution = cleanLatexFromAI(corrected);
          let stillBad = false;
          if (symbolicMismatch) {
            const symRecheck = await crossCheckWithSymbolicEngine(this.symbolic, clarified, solution);
            if (symRecheck?.checked) {
              analysis.symbolicCrossCheck = symRecheck;
              if (!symRecheck.ok) stillBad = true;
            }
          }
          if (numericMismatch) {
            const recheck = analysis.numericVerification?.checked
              ? checkDefiniteIntegral(clarified, solution)
              : await checkWithPython(this.ai, clarified, solution);
            if (recheck?.checked) {
              if (analysis.numericVerification?.checked) analysis.numericVerification = recheck;
              else analysis.pythonVerification = recheck;
              if (!recheck.ok) stillBad = true;
            }
          }
          if (equalityMismatch) {
            const eqRecheck = await checkClaimedEquality(this.ai, clarified, solution);
            if (eqRecheck?.checked) {
              analysis.equalityVerification = eqRecheck;
              if (!eqRecheck.ok) stillBad = true;
            }
          }
          if (proofMismatch) {
            const pfRecheck = await checkProofClaim(this.ai, clarified, solution, this.db);
            if (pfRecheck?.checked) {
              analysis.proofVerification = pfRecheck;
              if (!pfRecheck.ok) stillBad = true;
            }
          }
          if (!stillBad) {
            verified = true;
            confidence = Math.max(confidence, 0.75);
          }
        }
      } catch (corrErr) { console.warn('[PyVerify-Correct]', corrErr.message?.substring(0, 80)); }
    }

    // ── ۵c4. Self-consistency (رأی‌گیری اکثریت) — آخرین تلاش وقتی حتی اصلاح
    // هدایت‌شده هم جواب را درست نکرد.
    if (numericMismatch && !verified && typeof this.ai.solve === 'function') {
      try {
        const rawSamples = await Promise.all(
          [0.35, 0.55].map(t => this.ai.solve(clarified, analysis, similarSolutions, hint, { temperatureOverride: t }))
        );
        // DualAIEngine.solve() returns {content, provider}; the single-provider
        // AIProcessor.solve() returns a bare string — accept either shape.
        const extraSamples = rawSamples.map(r => cleanLatexFromAI(typeof r === 'string' ? r : r?.content));
        const candidates = [solution, ...extraSamples]; // current (corrected) attempt votes first on ties
        const winner = majorityVoteByValue(candidates, extractClaimedValue);

        if (winner && winner.votes >= 2) {
          const recheck = analysis.numericVerification?.checked
            ? checkDefiniteIntegral(clarified, winner.solution)
            : await checkWithPython(this.ai, clarified, winner.solution);
          if (recheck?.checked && recheck.ok) {
            solution = winner.solution;
            if (analysis.numericVerification?.checked) analysis.numericVerification = recheck;
            else analysis.pythonVerification = recheck;
            verified = true;
            confidence = Math.max(confidence, 0.7);
            console.warn(`[SelfConsistency] Adopted majority answer (${winner.votes}/${winner.totalSamples} samples agreed): ${winner.value}`);
          }
        }
      } catch (scErr) { console.warn('[SelfConsistency]', scErr.message?.substring(0, 80)); }
    }

    // LaTeX safety
    solution = sanitizeLatexBraces(solution, { db: this.db, context: 'verify' });

    return { solution, verified, confidence, verificationMethod, numericMismatch, equalityMismatch, proofMismatch, symbolicMismatch };
  }
}

export default VerifyAgent;
