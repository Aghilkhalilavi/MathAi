// src/services/pyEqualityVerify.js
// ════════════════════════════════════════════════════════════════
// TIR check for claimed point/expression equalities — a different
// failure mode than pyNumericVerify.js (which only checks the FINAL
// \boxed{} number). This catches internal claims like "F(a) = F(b)"
// (e.g. a non-injectivity / counterexample argument) that same-model
// self-critique tends to wave through because the surrounding algebra
// reads as plausible, even when the claimed equality is false once you
// actually substitute the numbers.
// ════════════════════════════════════════════════════════════════
import { runPython } from './pythonExec.js';

const TOLERANCE = 1e-6;

function parseResult(stdout) {
  const line = (stdout || '').trim().split('\n').pop()?.trim();
  if (!line || /^SKIP$/i.test(line)) return null;
  const num = Number(line);
  return Number.isFinite(num) ? num : null;
}

async function runOnce(ai, query, solutionLatex) {
  let code;
  try {
    code = await ai.equalityCheckSnippet(query, solutionLatex);
  } catch {
    return null;
  }
  if (!code || /^SKIP\b/i.test(code.trim())) return { checked: false, skipped: true };

  const run = await runPython(code, { timeoutMs: 6000 });
  if (!run.ok) return { checked: false, skipped: true, executionError: run.reason || run.stderr?.slice(0, 200) };

  const diff = parseResult(run.stdout);
  if (diff === null) return { checked: false, skipped: true };

  return { checked: true, ok: diff <= TOLERANCE, diff, code };
}

// Returns null when no check could be performed (fail-open). Otherwise
// { checked: true, ok: boolean, diff: number, code } — ok:false means the
// solution asserted an equality that does NOT actually hold under substitution.
export async function checkClaimedEquality(ai, query, solutionLatex) {
  if (typeof ai?.equalityCheckSnippet !== 'function') return null;

  const first = await runOnce(ai, query, solutionLatex);
  if (!first || first.ok !== false) return first;

  // مثل pyProofVerify.js — یک رد از یک اجرای تک، می‌تواند از باگِ خودِ اسکریپتِ
  // تولیدشده باشد نه از خطای واقعی راه‌حل؛ قبل از پایین‌آوردنِ قطعیِ confidence
  // یک‌بار دیگر (با کد تازه) چک می‌کنیم
  const second = await runOnce(ai, query, solutionLatex);
  if (!second || second.ok !== false) return second || first;
  return { ...first, doubleChecked: true };
}

export default { checkClaimedEquality };
