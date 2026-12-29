// src/services/pythonExec.js
// ════════════════════════════════════════════════════════════════
// Sandboxed Python execution for Tool-Integrated Reasoning (TIR) —
// runs short, AI-generated verification snippets (à la DeepMath /
// Qwen2.5-Math TIR: let the model write code instead of trusting its
// own mental arithmetic) and returns the printed result.
//
// This is defense-in-depth, NOT a hard security boundary. On Windows
// there is no cheap seccomp/cgroup-style jail available to a Node
// child process, so isolation here relies on: a static denylist of
// dangerous constructs, `python -I` (isolated mode — ignores
// PYTHONPATH/user site-packages), a stripped environment, a hard
// wall-clock timeout, and an output size cap. Only feed it code that
// originates from our own AI calls (not raw user input) and keep it
// off any deployment where that boundary matters more than this.
//
// mpmath (https://mpmath.org/) is allow-listed alongside the stdlib for
// arbitrary-precision checks (see ALLOWED_IMPORTS below). Because it's a
// third-party package and `-I` hides user site-packages, resolveMpmathDir()
// locates it once via our own trusted code and a `sys.path.insert` line is
// prepended to the (already-validated) script — the AI-generated code itself
// is never allowed to touch `sys`.
// ════════════════════════════════════════════════════════════════
import { spawn } from 'child_process';
import os from 'os';
import fs from 'fs/promises';
import path from 'path';
import { randomUUID } from 'crypto';

const DEFAULT_TIMEOUT_MS = 6000;
const MAX_OUTPUT_CHARS = 4000;
const MAX_CODE_CHARS = 6000;

const PYTHON_CANDIDATES = process.platform === 'win32'
  ? ['python', 'py']
  : ['python3', 'python'];

// Standard-library modules we allow the model to import. Anything
// else (os, sys, subprocess, socket, shutil, ctypes, multiprocessing,
// pathlib, requests, urllib, pickle, importlib, __import__, ...) is
// rejected before we ever spawn a process.
const ALLOWED_IMPORTS = new Set([
  'math', 'cmath', 'fractions', 'decimal', 'itertools', 'functools',
  'statistics', 'collections', 'operator', 're', 'random',
  // json — pure data serialization, zero I/O/attack surface. Used for
  // structured (multi-field) output from our own trusted scripts, e.g.
  // symbolicEngine.js's sympy-backed solve/simplify.
  'json',
  // mpmath — arbitrary-precision arithmetic (https://mpmath.org/), for
  // verification checks where double precision isn't tight enough to
  // confidently distinguish a correct answer from a near-miss (e.g.
  // ill-conditioned roots, high-order series, tiny inequality margins).
  'mpmath',
  // sympy — symbolic algebra (https://www.sympy.org/), for verification
  // checks that need EXACT symbolic manipulation rather than a numeric
  // plug-in (solve/simplify/factor an equation exactly, check two
  // expressions are identically equal — not just equal at sampled points,
  // exact integrals/derivatives/limits, rational-number arithmetic).
  'sympy',
]);

const DENY_PATTERNS = [
  /\bimport\s+os\b/, /\bimport\s+sys\b/, /\bimport\s+subprocess\b/,
  /\bimport\s+socket\b/, /\bimport\s+shutil\b/, /\bimport\s+ctypes\b/,
  /\bimport\s+multiprocessing\b/, /\bimport\s+pathlib\b/,
  /\bimport\s+requests\b/, /\bimport\s+urllib\b/, /\bimport\s+pickle\b/,
  /\bimport\s+importlib\b/, /\bimport\s+shelve\b/, /\bimport\s+sqlite3\b/,
  /\bfrom\s+os\b/, /\bfrom\s+sys\b/, /\bfrom\s+subprocess\b/,
  /__import__/, /\bopen\s*\(/, /\beval\s*\(/, /\bexec\s*\(/,
  /\bcompile\s*\(/, /\binput\s*\(/, /\bglobals\s*\(/, /\blocals\s*\(/,
  /\bgetattr\s*\(/, /\bsetattr\s*\(/, /\bdelattr\s*\(/,
  /\bos\./, /\bsys\./, /\bsubprocess\./, /\bsocket\./,
];

let cachedPythonCmd = null;

async function resolvePythonCommand() {
  if (cachedPythonCmd) return cachedPythonCmd;
  for (const cmd of PYTHON_CANDIDATES) {
    try {
      await new Promise((resolve, reject) => {
        const p = spawn(cmd, ['--version'], { stdio: 'ignore' });
        p.on('error', reject);
        p.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(`exit ${code}`))));
      });
      cachedPythonCmd = cmd;
      return cmd;
    } catch { /* try next candidate */ }
  }
  return null;
}

// `-I` (isolated mode) drops PYTHONPATH and the user site-packages dir, so a
// third-party lib like mpmath/sympy — installed via `pip install --user`
// rather than system-wide — becomes invisible to the sandboxed run even
// though a plain `python -c "import mpmath"` outside the sandbox finds it
// fine. We resolve its actual on-disk location once per package (outside
// the sandbox, via our own trusted Node code — never from AI-generated
// input) and cache it, so we can inject it back with a `sys.path.insert`
// line WE write ourselves.
const _pkgDirCache = new Map(); // pkgName -> string | false
async function resolvePackageDir(pkgName) {
  if (_pkgDirCache.has(pkgName)) return _pkgDirCache.get(pkgName);
  const pythonCmd = await resolvePythonCommand();
  if (!pythonCmd) { _pkgDirCache.set(pkgName, false); return false; }
  try {
    const dir = await new Promise((resolve, reject) => {
      const p = spawn(pythonCmd, ['-c', `import ${pkgName}, os; print(os.path.dirname(os.path.dirname(${pkgName}.__file__)))`]);
      let out = '';
      p.stdout.on('data', (d) => { out += d; });
      p.on('error', reject);
      p.on('exit', (code) => (code === 0 ? resolve(out.trim()) : reject(new Error(`exit ${code}`))));
    });
    _pkgDirCache.set(pkgName, dir || false);
  } catch {
    _pkgDirCache.set(pkgName, false);
  }
  return _pkgDirCache.get(pkgName);
}

function findViolation(code) {
  for (const pattern of DENY_PATTERNS) {
    if (pattern.test(code)) return pattern.source;
  }

  // `from X import a, b` — only the MODULE (X) needs allow-listing; the names
  // imported from it are attributes, not modules.
  for (const m of code.matchAll(/^\s*from\s+([a-zA-Z_][a-zA-Z0-9_.]*)\s+import\b/gm)) {
    const root = m[1].split('.')[0];
    if (!ALLOWED_IMPORTS.has(root)) return `disallowed import: ${m[1]}`;
  }

  // `import a, b as c, d` — every comma-separated module must be allow-listed,
  // not just the first one. `.` (dotall) is NOT set, so `.` stops at the line
  // end — this must NOT be `\s` in the character class, which would also match
  // `\n` and swallow the following line into the capture.
  for (const m of code.matchAll(/^\s*import\s+(.+)$/gm)) {
    const namesPart = m[1].split('#')[0]; // strip a trailing inline comment
    const names = namesPart.split(',').map(part => part.trim().split(/\s+as\s+/)[0].split('.')[0]).filter(Boolean);
    for (const name of names) {
      if (!ALLOWED_IMPORTS.has(name)) return `disallowed import: ${name}`;
    }
  }

  return null;
}

// Runs a short Python snippet in an isolated temp dir with a hard timeout.
// Returns { ok, stdout, stderr, blocked, reason, timedOut }.
export async function runPython(code, { timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
  if (typeof code !== 'string' || !code.trim()) {
    return { ok: false, blocked: true, reason: 'empty code' };
  }
  if (code.length > MAX_CODE_CHARS) {
    return { ok: false, blocked: true, reason: 'code too long' };
  }
  const violation = findViolation(code);
  if (violation) {
    return { ok: false, blocked: true, reason: `blocked construct: ${violation}` };
  }

  const pythonCmd = await resolvePythonCommand();
  if (!pythonCmd) {
    return { ok: false, blocked: true, reason: 'no python interpreter found on PATH' };
  }

  const workDir = await fs.mkdtemp(path.join(os.tmpdir(), 'mathsolver-py-'));
  const scriptPath = path.join(workDir, 'verify.py');

  // Only inject the sys.path shim when the (already-validated) code actually
  // imports one of these third-party packages — no point paying the extra
  // probe/spawn for the common stdlib-only case, and it keeps the written
  // file minimal otherwise.
  let finalCode = code;
  const thirdPartyDirs = new Set();
  for (const pkg of ['mpmath', 'sympy']) {
    if (new RegExp(`\\bimport\\s+${pkg}\\b|\\bfrom\\s+${pkg}\\b`).test(code)) {
      const dir = await resolvePackageDir(pkg);
      if (dir) thirdPartyDirs.add(dir);
    }
  }
  if (thirdPartyDirs.size) {
    const inserts = [...thirdPartyDirs]
      .map(d => `_sys.path.insert(0, "${d.replace(/\\/g, '\\\\')}")`)
      .join('; ');
    finalCode = `import sys as _sys; ${inserts}\n${code}`;
  }

  try {
    await fs.writeFile(scriptPath, finalCode, 'utf-8');

    const result = await new Promise((resolve) => {
      const child = spawn(pythonCmd, ['-I', '-B', scriptPath], {
        cwd: workDir,
        env: { PATH: process.env.PATH, PYTHONIOENCODING: 'utf-8' },
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      });

      let stdout = '';
      let stderr = '';
      let timedOut = false;

      const timer = setTimeout(() => {
        timedOut = true;
        child.kill('SIGKILL');
      }, timeoutMs);

      child.stdout.on('data', (d) => {
        if (stdout.length < MAX_OUTPUT_CHARS) stdout += d.toString('utf-8');
        else child.kill('SIGKILL');
      });
      child.stderr.on('data', (d) => {
        if (stderr.length < MAX_OUTPUT_CHARS) stderr += d.toString('utf-8');
      });

      child.on('error', (err) => {
        clearTimeout(timer);
        resolve({ ok: false, stdout: '', stderr: String(err.message || err), timedOut: false });
      });

      child.on('close', (exitCode) => {
        clearTimeout(timer);
        resolve({
          ok: !timedOut && exitCode === 0,
          stdout: stdout.slice(0, MAX_OUTPUT_CHARS),
          stderr: stderr.slice(0, MAX_OUTPUT_CHARS),
          timedOut,
          exitCode,
        });
      });
    });

    return result;
  } finally {
    fs.rm(workDir, { recursive: true, force: true }).catch(() => {});
  }
}

// یک‌بار در startup صدا زده می‌شود (نه در هر solve) — چون symbolicEngine.js حالا
// برایِ حلِ دقیق/نامعین/نامعادله/بردارِ ویژه به sympy وابسته است و بدونِ آن بی‌صدا
// به روشِ عددیِ ضعیف‌ترِ قبلی برمی‌گردد (fail-open در هر تابع)؛ این تابع همون
// وضعیت رو یک‌بار صریح لاگ می‌کند تا دیپلویمنت‌هایِ بدونِ Python نامرئی نمانند
export async function checkSymbolicPythonSupport() {
  const pythonCmd = await resolvePythonCommand();
  if (!pythonCmd) return { available: false, sympy: false, reason: 'no python interpreter found on PATH' };
  const run = await runPython('import sympy\nprint(sympy.__version__)', { timeoutMs: 8000 });
  if (!run.ok) return { available: true, sympy: false, reason: run.reason || run.stderr?.slice(0, 150) || 'sympy import failed' };
  return { available: true, sympy: true, version: (run.stdout || '').trim() };
}

export const _internal = { findViolation, resolvePythonCommand, ALLOWED_IMPORTS, DENY_PATTERNS };
export default { runPython, checkSymbolicPythonSupport };
