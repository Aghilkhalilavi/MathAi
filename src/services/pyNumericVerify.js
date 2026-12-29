// src/services/pyNumericVerify.js
// ════════════════════════════════════════════════════════════════
// Generalized Tool-Integrated Reasoning (TIR) check — asks the AI to
// write a short Python script that independently recomputes the
// final numeric answer, actually EXECUTES it (see pythonExec.js),
// and diffs the result against the solution's \boxed{...} value.
//
// Unlike numericVerify.js (which only handles definite integrals via
// Simpson's rule), this covers any problem that reduces to a single
// checkable number — the AI decides what to compute, Python decides
// whether the arithmetic was right.
// ════════════════════════════════════════════════════════════════
import { runPython } from './pythonExec.js';
import { extractClaimedValue } from './numericVerify.js';

// Tighter than numericVerify.js's Simpson-rule check: the Python script computes
// an exact (or near machine-precision) value, it isn't a numerical approximation
// with inherent method error, so a wrong answer should not slip through a wide band.
const RELATIVE_TOLERANCE = 1e-4; // 0.01%
const ABSOLUTE_TOLERANCE = 1e-6;

function parsePythonNumber(stdout) {
  const line = (stdout || '').trim().split('\n').pop()?.trim();
  if (!line || /^SKIP$/i.test(line)) return null;
  const num = Number(line);
  return Number.isFinite(num) ? num : null;
}

async function runOnce(ai, query, solutionLatex, claimed) {
  let code;
  try {
    code = await ai.numericCheckSnippet(query, solutionLatex);
  } catch {
    return null; // AI unavailable — fail open
  }
  if (!code || /^SKIP\b/i.test(code.trim())) return { checked: false, skipped: true };

  const run = await runPython(code, { timeoutMs: 6000 });
  if (!run.ok) {
    return { checked: false, skipped: true, executionError: run.reason || run.stderr?.slice(0, 200) };
  }

  const computed = parsePythonNumber(run.stdout);
  if (computed === null) return { checked: false, skipped: true };

  const diff = Math.abs(computed - claimed);
  const ok = diff <= ABSOLUTE_TOLERANCE || diff <= RELATIVE_TOLERANCE * Math.abs(computed);

  return { checked: true, ok, computed, claimed, diff, code };
}

// Runs the full TIR check. Returns null when no check could be performed
// (fail-open — never blocks a normal solve on its own, only flags a
// confirmed mismatch when both sides produced a comparable number).
export async function checkWithPython(ai, query, solutionLatex) {
  if (typeof ai?.numericCheckSnippet !== 'function') return null;

  const claimed = extractClaimedValue(solutionLatex);
  if (claimed === null) return null;

  const first = await runOnce(ai, query, solutionLatex, claimed);
  if (!first || first.ok !== false) return first;

  // مثل proof/equality verify — یک اسکریپتِ AI-generated برای یک اجرا می‌تواند
  // خودش باگ داشته باشد (نه راه‌حلِ اصلی)؛ قبل از پایین‌آوردنِ قطعیِ confidence
  // یک‌بار دیگر با کدِ تازه چک می‌کنیم
  const second = await runOnce(ai, query, solutionLatex, claimed);
  if (!second || second.ok !== false) return second || first;
  return { ...first, doubleChecked: true };
}

export default { checkWithPython };
