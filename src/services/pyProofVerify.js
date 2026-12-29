// src/services/pyProofVerify.js
// ════════════════════════════════════════════════════════════════
// TIR spot-check for the MAIN claim of a proof — not a real theorem
// prover (no script can "prove" a statement), but an independent
// numeric check that catches a large practical fraction of failures:
// a proof of a claim that is simply false (wrong inequality direction,
// wrong formula), or a proof whose prose reads as rigorous but whose
// final stated result doesn't hold once you plug in numbers. This is
// the proof-shaped counterpart to pyEqualityVerify.js, which targets
// internal equality claims rather than the theorem statement itself.
// ════════════════════════════════════════════════════════════════
import { runPython } from './pythonExec.js';

const TOLERANCE = 1e-6;

function parseResult(stdout) {
  const line = (stdout || '').trim().split('\n').pop()?.trim();
  if (!line || /^SKIP$/i.test(line)) return null;
  const num = Number(line);
  return Number.isFinite(num) ? num : null;
}

// یک بار تولید+اجرا. اگر اجرا با خطا شکست بخورد (باگِ سینتکسی/رانتایمِ
// خودِ اسکریپت — نه ایرادِ اثبات)، قبلاً بی‌صدا skip می‌شد (fail-open کامل،
// حتی یک تلاش هم نمی‌شد). حالا یک تلاشِ تعمیر می‌کنیم: خطایِ واقعیِ پایتون
// را به AI برمی‌گردانیم تا اسکریپت را تعمیر کند (سریع‌تر/کم‌ریسک‌تر از
// بازنویسیِ کامل) و یک‌بار دیگر اجرا می‌کنیم — فقط اگر تعمیر هم شکست
// بخورد، واقعاً skip می‌شود.
async function runOnce(ai, query, solutionLatex, opts = {}) {
  let code;
  try {
    code = await ai.proofCheckSnippet(query, solutionLatex, opts);
  } catch {
    return null;
  }
  if (!code || /^SKIP\b/i.test(code.trim())) return { checked: false, skipped: true };

  let run = await runPython(code, { timeoutMs: 8000 });
  if (!run.ok) {
    const err = run.reason || run.stderr?.slice(0, 500) || 'unknown execution error';
    if (typeof ai.proofCheckSnippetRepair === 'function') {
      let repaired;
      try { repaired = await ai.proofCheckSnippetRepair(query, solutionLatex, code, err); } catch { repaired = null; }
      if (repaired && !/^SKIP\b/i.test(repaired.trim())) {
        const repairRun = await runPython(repaired, { timeoutMs: 8000 });
        if (repairRun.ok) {
          const diff = parseResult(repairRun.stdout);
          if (diff !== null) return { checked: true, ok: diff <= TOLERANCE, diff, code: repaired, repaired: true };
        }
      }
    }
    return { checked: false, skipped: true, executionError: err };
  }

  const diff = parseResult(run.stdout);
  if (diff === null) return { checked: false, skipped: true };

  return { checked: true, ok: diff <= TOLERANCE, diff, code };
}

// Returns null when no check could be performed (fail-open). Otherwise
// { checked: true, ok: boolean, diff: number, code } — ok:false means the
// proof's main claim does NOT actually hold on the tested cases.
// `db` (optional) — اگر داده شود، نتیجه در جدولِ logs ثبت می‌شود (fire-and-
// forget، هرگز جلوی چک را نمی‌گیرد) تا دیدِ واقعی از عملکردِ این چک به‌دست
// بیاید (چند درصد واقعاً چک می‌شود، چند درصد اجرا نمی‌شود، چند درصد رد
// می‌شود) — همون الگویِ symbolic_gaps/admin_audit که امروز اضافه شد.
export async function checkProofClaim(ai, query, solutionLatex, db = null) {
  if (typeof ai?.proofCheckSnippet !== 'function') return null;

  const first = await runOnce(ai, query, solutionLatex);
  let final;
  if (!first || first.ok !== false) {
    final = first;
  } else {
    // یک اسکریپت تولیدشده توسط AI برای یک اجرا می‌تواند خودش اشتباه/شکننده باشد
    // (نه اینکه اثباتِ کاربر غلط باشد) — کشف‌شده در تست زنده: یک اثباتِ کاملاً
    // درست («مجموع دو عدد فرد زوج است») یک‌بار diff=1 گرفت (رد کاذب) و بار دیگر
    // با همان ورودی درست تشخیص داده شد. قبل از این‌که یک نتیجهٔ «رد» قطعی و
    // confidence راه‌حل را پایین بیاورد، یک تلاشِ دومِ واقعاً مستقل می‌خواهیم —
    // priorFailure به proofCheckSnippet می‌گوید اسکریپتِ کاملاً تازه بنویسد
    // (نه صرفاً تکرارِ کورکورانه‌ی همون پرامپت با همون دما)
    const second = await runOnce(ai, query, solutionLatex, { priorFailure: { diff: first.diff, code: first.code } });
    final = (!second || second.ok !== false) ? (second || first) : { ...first, doubleChecked: true };
  }

  if (db?.saveLog) {
    db.saveLog({
      type: 'proof_check',
      message: final == null
        ? '⏭️ چکِ عددیِ اثبات: قابلِ‌اجرا نبود (ai.proofCheckSnippet در دسترس نیست)'
        : final.checked
          ? (final.ok ? `✅ چکِ عددیِ اثبات: ادعا تأیید شد (diff=${final.diff})` : `❌ چکِ عددیِ اثبات: ادعا رد شد (diff=${final.diff}${final.doubleChecked ? '، دوبار تأیید' : ''})`)
          : `⏭️ چکِ عددیِ اثبات: skip شد${final.executionError ? ' — خطایِ اجرا: ' + String(final.executionError).slice(0, 400) : ''}`,
      queryPreview: String(query).slice(0, 150),
      checked: final?.checked ?? false,
      ok: final?.ok ?? null,
      repaired: final?.repaired ?? false,
      // پیدا شد ۲۰۲۶-۰۹-۰۴ — قبلاً پیامِ نمایشی در ۱۵۰ کاراکتر بریده می‌شد، که
      // برایِ خطاهایِ Pythonِ چندخطی معمولاً فقط تکه‌ی اولِ بی‌فایده (شیمِ
      // sys.path که خودمون تزریق می‌کنیم) رو نشون می‌داد، نه خطِ واقعیِ خطا —
      // اینجا کاملِ خطا (تا سقفِ ۵۰۰ کاراکتریِ خودِ pythonExec.js) رو هم جدا
      // ذخیره می‌کنیم تا با کوئریِ مستقیم به ستونِ data قابلِ‌بازیابی باشه
      fullExecutionError: final?.executionError ?? null,
    }).catch(() => {});
  }

  return final;
}

export default { checkProofClaim };
