// src/services/symbolicCrossCheck.js
// ════════════════════════════════════════════════════════════════
// Deterministic, no-AI-call cross-check ("math-verify" idea from the
// accuracy research pass — see memory) for problem types the LOCAL
// symbolic engine can also independently solve (derivative, simplify,
// solveEquation, determinant, eigenvalue, expand): re-solve the
// clarified query with SymbolicEngine (free, instant, no AI call) and
// compare its answer against the AI's own \boxed{} final answer with
// sympy — catching wrong final answers before ever asking the AI to
// write its own verification snippet (pyNumericVerify.js/pyEqualityVerify.js).
//
// NOTE: the actual `math-verify` PyPI package (github.com/huggingface/Math-Verify)
// was tried first and found broken on this Windows + Python 3.14 environment —
// its internal timeout wrapper spawns a multiprocessing worker to enforce a parse
// timeout, and that wrapped function isn't picklable under Windows' `spawn` start
// method (`PicklingError: Can't pickle local object 'timeout.<locals>.decorator...'`),
// so its parse() silently returns [] for every input regardless of args. That's a
// library bug (its timeout design only works on fork-based platforms), not
// something fixable from our side — verified with a minimal repro before dropping
// it. We get the same "sympy-based deterministic equivalence" value by driving
// plain sympy ourselves (already allow-listed in pythonExec.js, no multiprocessing
// involved), reusing the LaTeX→expression normalization already proven in
// numericVerify.js's numeric-integral check.
// ════════════════════════════════════════════════════════════════
import { runPython } from './pythonExec.js';
import { extractBoxedLatex, latexExprToSympyStr } from './numericVerify.js';

// Only the symbolicEngine ops that produce a genuine closed-form final answer to
// compare — NOT integral()/limit() (numerical/approximate) or evaluate() (no
// meaningful "final expression" to disagree about at this granularity).
const SYMBOLIC_OPS = new Set(['derivative', 'simplify', 'solve', 'determinant', 'eigenvalue', 'expand']);

function buildScript(goldExpr, targetExpr) {
  // implicit_multiplication_application — AI-generated boxed answers routinely
  // write "3 x^{2}" (space, no explicit *) rather than "3*x^2"; plain sympify()
  // rejects that as a syntax error, so both sides go through sympy's own
  // implicit-multiplication transform instead of a bare sympify().
  return [
    'from sympy import simplify',
    'from sympy.parsing.sympy_parser import parse_expr, standard_transformations, implicit_multiplication_application',
    'T = standard_transformations + (implicit_multiplication_application,)',
    `gold = parse_expr(${JSON.stringify(goldExpr)}, transformations=T)`,
    `target = parse_expr(${JSON.stringify(targetExpr)}, transformations=T)`,
    'diff = simplify(gold - target)',
    'print("MATCH" if diff == 0 else "MISMATCH")',
  ].join('\n');
}

// Returns null when no check could be performed (fail-open — same contract as
// pyNumericVerify.js/pyEqualityVerify.js: never blocks a normal solve on its own).
// Otherwise { checked: true, ok, gold, target }.
export async function crossCheckWithSymbolicEngine(symbolicEngine, clarifiedQuery, solutionLatex) {
  if (!symbolicEngine) return null;

  let symResult;
  try { symResult = await symbolicEngine.autoSolve(clarifiedQuery); } catch { return null; }
  if (!symResult?.ok || symResult.requiresAI || symResult.isNumerical) return null;
  if (!SYMBOLIC_OPS.has(symResult.op)) return null;

  const goldLatex = symResult.latex || symResult.result;
  const targetLatex = extractBoxedLatex(solutionLatex);
  if (!goldLatex || !targetLatex) return null;

  let goldExpr, targetExpr;
  try {
    goldExpr = latexExprToSympyStr(goldLatex);
    targetExpr = latexExprToSympyStr(targetLatex);
    if (!goldExpr || !targetExpr) return null;
  } catch {
    return null;
  }

  try {
    const run = await runPython(buildScript(goldExpr, targetExpr), { timeoutMs: 8000 });
    if (!run.ok) return null; // sympy couldn't parse one side, or crashed — fail-open, no AI call was spent either way
    const line = (run.stdout || '').trim().split('\n').pop()?.trim();
    if (line !== 'MATCH' && line !== 'MISMATCH') return null;
    return { checked: true, ok: line === 'MATCH', gold: goldLatex, target: targetLatex, method: 'symbolic-engine+sympy' };
  } catch {
    return null;
  }
}

export default { crossCheckWithSymbolicEngine };
