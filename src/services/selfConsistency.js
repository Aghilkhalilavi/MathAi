// src/services/selfConsistency.js
// ════════════════════════════════════════════════════════════════
// Self-consistency majority voting — Wang et al. 2022 ("Self-Consistency
// Improves Chain-of-Thought Reasoning"): sample the same problem
// independently at different temperatures, extract each attempt's final
// numeric answer, and trust whichever answer a plurality of samples agree
// on. This is the exact strategy used by the evaluation/inference harnesses
// of Qwen2.5-Math, DeepSeek-Math and MetaMath — not a single model's
// internal architecture, but the sampling procedure they all run on top of
// their base model.
//
// Used here only as a last-resort escalation (see mathSolver.js §5c4) after
// the cheaper single-shot Python TIR check has already flagged a mismatch
// AND one guided self-correction attempt has failed to fix it — sampling
// costs several extra AI calls, so it is not run on every request.
// ════════════════════════════════════════════════════════════════

// Groups candidate solutions by their extracted numeric value (rounded to
// 6 decimal places to absorb floating-point noise) and returns the group
// with the most votes. Ties keep the first-seen group (the original
// corrected attempt, passed first by the caller).
export function majorityVoteByValue(candidates, extractValue) {
  const groups = new Map(); // key: rounded value string -> { value, solutions: [] }

  for (const solution of candidates) {
    if (!solution) continue;
    const value = extractValue(solution);
    if (value === null || !Number.isFinite(value)) continue;
    const key = value.toFixed(6);
    if (!groups.has(key)) groups.set(key, { value, solutions: [] });
    groups.get(key).solutions.push(solution);
  }

  if (groups.size === 0) return null;

  let winner = null;
  for (const group of groups.values()) {
    if (!winner || group.solutions.length > winner.solutions.length) winner = group;
  }

  return {
    value: winner.value,
    votes: winner.solutions.length,
    totalSamples: candidates.filter(Boolean).length,
    solution: winner.solutions[0],
  };
}

export default { majorityVoteByValue };
