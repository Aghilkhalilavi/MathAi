// src/services/pythonBridge.js
// Bridge: calls Python math-solver-bot as a subprocess for AI reasoning
// The Python project's AIProcessor handles clarify → analyze → solve pipeline
// Falls back to JS AIProcessor if Python is unavailable

import { spawn } from 'child_process';
import path from 'path';
import { fileURLToPath } from 'url';
import fs from 'fs/promises';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PYTHON_PROJECT = path.resolve(__dirname, '../../python-service');
const BRIDGE_SCRIPT = path.join(PYTHON_PROJECT, 'app.py');

// ──────────────────────────────────────────────────────────────
// Configuration
// ──────────────────────────────────────────────────────────────
const DEFAULT_CONFIG = {
  timeoutMs: 120_000,
  maxRetries: 2,
  retryDelay: 1000,
  pythonCommand: process.platform === 'win32' ? 'python' : 'python3',
  maxConcurrent: 5,
  bridgeScript: BRIDGE_SCRIPT,
};

// ──────────────────────────────────────────────────────────────
// Connection Pool Manager
// ──────────────────────────────────────────────────────────────
class PythonProcessPool {
  constructor(config = {}) {
    this.config = { ...DEFAULT_CONFIG, ...config };
    this.pool = [];
    this.activeProcesses = 0;
    this.queue = [];
    this.isShuttingDown = false;
    this.stats = {
      totalCalls: 0,
      successfulCalls: 0,
      failedCalls: 0,
      totalTime: 0,
      processRestarts: 0,
    };
  }

  async acquire() {
    if (this.isShuttingDown) {
      throw new Error('Process pool is shutting down');
    }

    // Check if we have an available process
    const available = this.pool.find(p => !p.busy);
    if (available) {
      available.busy = true;
      available.lastUsed = Date.now();
      return available;
    }

    // If we're at max capacity, wait
    if (this.pool.length >= this.config.maxConcurrent) {
      return new Promise((resolve, reject) => {
        this.queue.push({ resolve, reject });
      });
    }

    // Create a new process
    const process = await this._createProcess();
    this.pool.push(process);
    process.busy = true;
    process.lastUsed = Date.now();
    return process;
  }

  release(process) {
    if (!process) return;
    
    process.busy = false;
    process.lastUsed = Date.now();
    
    // Process next in queue
    if (this.queue.length > 0) {
      const next = this.queue.shift();
      this.acquire().then(p => next.resolve(p)).catch(e => next.reject(e));
    }
  }

  async _createProcess() {
    try {
      // Check if bridge script exists
      await fs.access(this.config.bridgeScript);
    } catch {
      throw new Error(`Python bridge script not found: ${this.config.bridgeScript}`);
    }

    const env = {
      ...process.env,
      PYTHONIOENCODING: 'utf-8',
      PYTHONPATH: PYTHON_PROJECT,
    };

    const child = spawn(this.config.pythonCommand, [this.config.bridgeScript], {
      cwd: PYTHON_PROJECT,
      env,
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    let stdout = '';
    let stderr = '';
    let isAlive = true;

    child.stdout.on('data', (data) => {
      stdout += data.toString('utf-8');
    });

    child.stderr.on('data', (data) => {
      stderr += data.toString('utf-8');
    });

    child.on('error', (error) => {
      console.error('Python process error:', error);
      isAlive = false;
    });

    child.on('exit', (code) => {
      isAlive = false;
      if (code !== 0) {
        console.warn(`Python process exited with code ${code}`);
        if (stderr) console.warn('Stderr:', stderr.slice(0, 500));
      }
    });

    return {
      child,
      stdout: '',
      stderr: '',
      busy: false,
      lastUsed: Date.now(),
      isAlive: () => isAlive && child.exitCode === null,
      reset: () => {
        stdout = '';
        stderr = '';
      },
      getStdout: () => stdout,
      getStderr: () => stderr,
    };
  }

  async cleanup() {
    this.isShuttingDown = true;
    
    // Kill all processes
    for (const process of this.pool) {
      try {
        process.child.kill('SIGTERM');
      } catch {}
    }
    
    // Clear queue
    for (const item of this.queue) {
      item.reject(new Error('Process pool shutting down'));
    }
    this.queue = [];
  }

  getStats() {
    return {
      ...this.stats,
      poolSize: this.pool.length,
      activeProcesses: this.activeProcesses,
      queueLength: this.queue.length,
      isShuttingDown: this.isShuttingDown,
    };
  }
}

// ──────────────────────────────────────────────────────────────
// Bridge Caller
// ──────────────────────────────────────────────────────────────
class PythonBridgeCaller {
  constructor(config = {}) {
    this.config = { ...DEFAULT_CONFIG, ...config };
    this.pool = new PythonProcessPool(this.config);
    this._available = null;
    this._lastCheck = 0;
    this._checkInterval = 30000; // 30 seconds
  }

  async call(action, payload, timeoutMs = null) {
    const startTime = Date.now();
    const timeout = timeoutMs || this.config.timeoutMs;
    let process = null;
    let attempts = 0;

    while (attempts < this.config.maxRetries) {
      try {
        process = await this.pool.acquire();
        
        const result = await this._executeWithTimeout(process, action, payload, timeout);
        
        // Update stats
        this.pool.stats.totalCalls++;
        this.pool.stats.successfulCalls++;
        this.pool.stats.totalTime += Date.now() - startTime;
        
        this.pool.release(process);
        return result;
        
      } catch (error) {
        if (process) {
          // Process might be dead, remove it from pool
          const index = this.pool.pool.indexOf(process);
          if (index !== -1) {
            this.pool.pool.splice(index, 1);
            this.pool.stats.processRestarts++;
          }
          try { process.child.kill('SIGKILL'); } catch {}
        }
        
        attempts++;
        this.pool.stats.failedCalls++;
        
        if (attempts < this.config.maxRetries) {
          await new Promise(r => setTimeout(r, this.config.retryDelay * attempts));
        } else {
          throw new Error(`Bridge call failed after ${attempts} attempts: ${error.message}`);
        }
      }
    }
    
    throw new Error('Bridge call failed');
  }

  async _executeWithTimeout(process, action, payload, timeoutMs) {
    return new Promise((resolve, reject) => {
      const input = JSON.stringify({ action, payload }) + '\n';
      
      process.reset();
      process.child.stdin.write(input);
      process.child.stdin.end();

      const timer = setTimeout(() => {
        reject(new Error(`Bridge timeout after ${timeoutMs}ms`));
      }, timeoutMs);

      const onData = (data) => {
        process.stdout += data.toString('utf-8');
      };

      const onError = (data) => {
        process.stderr += data.toString('utf-8');
      };

      process.child.stdout.on('data', onData);
      process.child.stderr.on('data', onError);

      const onClose = (code) => {
        clearTimeout(timer);
        process.child.stdout.removeListener('data', onData);
        process.child.stderr.removeListener('data', onError);

        if (code !== 0 && !process.stdout.trim()) {
          return reject(new Error(`Python exited ${code}: ${process.stderr.slice(0, 300)}`));
        }

        try {
          const lines = process.stdout.trim().split('\n');
          const lastLine = lines[lines.length - 1];
          const result = JSON.parse(lastLine);
          
          if (result.ok === false) {
            reject(new Error(result.error || 'Python bridge returned error'));
          } else {
            resolve(result);
          }
        } catch (error) {
          reject(new Error(`Python returned non-JSON: ${process.stdout.slice(0, 300)}`));
        }
      };

      process.child.on('close', onClose);
      process.child.on('error', (err) => {
        clearTimeout(timer);
        reject(err);
      });
    });
  }

  async checkAvailability() {
    const now = Date.now();
    if (this._available !== null && (now - this._lastCheck) < this._checkInterval) {
      return this._available;
    }

    try {
      await this.call('ping', {}, 5000);
      this._available = true;
    } catch {
      this._available = false;
    }
    this._lastCheck = now;
    return this._available;
  }

  async cleanup() {
    await this.pool.cleanup();
  }

  getStats() {
    return {
      pool: this.pool.getStats(),
      available: this._available,
      lastCheck: this._lastCheck ? new Date(this._lastCheck).toISOString() : null,
    };
  }
}

// ──────────────────────────────────────────────────────────────
// Singleton instance
// ──────────────────────────────────────────────────────────────
let _bridgeCaller = null;

function getBridgeCaller(config = {}) {
  if (!_bridgeCaller) {
    _bridgeCaller = new PythonBridgeCaller(config);
  }
  return _bridgeCaller;
}

// ──────────────────────────────────────────────────────────────
// Public API
// ──────────────────────────────────────────────────────────────
export async function isPythonAvailable() {
  const caller = getBridgeCaller();
  return caller.checkAvailability();
}

export async function callPython(action, payload, timeoutMs = null) {
  const caller = getBridgeCaller();
  return caller.call(action, payload, timeoutMs);
}

export async function cleanupPythonBridge() {
  if (_bridgeCaller) {
    await _bridgeCaller.cleanup();
    _bridgeCaller = null;
  }
}

export function getPythonBridgeStats() {
  if (_bridgeCaller) {
    return _bridgeCaller.getStats();
  }
  return null;
}

// ──────────────────────────────────────────────────────────────
// PythonAIBridge — same interface as JS AIProcessor
// ──────────────────────────────────────────────────────────────
export class PythonAIBridge {
  constructor(jsAiFallback, config = {}) {
    this.jsFallback = jsAiFallback;
    this.config = config;
    this.caller = getBridgeCaller(config);
    // بدون این سه فیلد، this.ai.enableVerification در mathSolver.js همیشه
    // undefined/falsy بود و کل حلقهٔ verify/self-correct (پایپ‌لاین IMO25) رد
    // می‌شد — هر حل بدون هیچ تأییدی مستقیم verified=true, confidence=0.7 می‌گرفت
    this.enableVerification    = jsAiFallback?.enableVerification    ?? true;
    this.enableSelfCorrection  = jsAiFallback?.enableSelfCorrection  ?? true;
    this.verificationThreshold = jsAiFallback?.verificationThreshold ?? 0.72;
    this.stats = {
      callsByType: {
        clarify: { total: 0, python: 0, fallback: 0 },
        analyze: { total: 0, python: 0, fallback: 0 },
        solve: { total: 0, python: 0, fallback: 0 },
        solveZeroShot: { total: 0, python: 0, fallback: 0 },
        explain: { total: 0, python: 0, fallback: 0 },
      },
    };
  }

  async _isAvailable() {
    return this.caller.checkAvailability();
  }

  _recordStats(type, usedPython) {
    if (this.stats.callsByType[type]) {
      this.stats.callsByType[type].total++;
      if (usedPython) {
        this.stats.callsByType[type].python++;
      } else {
        this.stats.callsByType[type].fallback++;
      }
    }
  }

  async clarify(rawQuery) {
    const available = await this._isAvailable();
    
    if (available) {
      try {
        const r = await this.caller.call('clarify', { query: rawQuery });
        this._recordStats('clarify', true);
        return r.result;
      } catch (e) {
        console.warn('[Bridge] clarify failed, using JS fallback:', e.message);
      }
    }
    
    this._recordStats('clarify', false);
    return this.jsFallback.clarify(rawQuery);
  }

  async analyze(clarifiedQuery) {
    const available = await this._isAvailable();
    
    if (available) {
      try {
        const r = await this.caller.call('analyze', { query: clarifiedQuery });
        this._recordStats('analyze', true);
        
        if (r.result) {
          // Handle both string and object responses
          const data = typeof r.result === 'string' ? JSON.parse(r.result) : r.result;
          return data;
        }
        throw new Error('No result from analyze');
      } catch (e) {
        console.warn('[Bridge] analyze failed, using JS fallback:', e.message);
      }
    }
    
    this._recordStats('analyze', false);
    return this.jsFallback.analyze(clarifiedQuery);
  }

  async solve(clarifiedQuery, analysis) {
    const available = await this._isAvailable();
    
    if (available) {
      try {
        const analysisStr = typeof analysis === 'object' ? JSON.stringify(analysis) : String(analysis);
        const r = await this.caller.call('solve', { 
          query: clarifiedQuery, 
          analysis: analysisStr 
        });
        this._recordStats('solve', true);
        return r.result;
      } catch (e) {
        console.warn('[Bridge] solve failed, using JS fallback:', e.message);
      }
    }
    
    this._recordStats('solve', false);
    return this.jsFallback.solve(clarifiedQuery, analysis);
  }

  async solveZeroShot(query) {
    const available = await this._isAvailable();
    
    if (available) {
      try {
        const r = await this.caller.call('zero_shot', { query });
        this._recordStats('solveZeroShot', true);
        return r.result;
      } catch (e) {
        console.warn('[Bridge] zero_shot failed, using JS fallback:', e.message);
      }
    }
    
    this._recordStats('solveZeroShot', false);
    // Fallback: use full pipeline
    const clarified = await this.jsFallback.clarify(query);
    const analysis = await this.jsFallback.analyze(clarified);
    return this.jsFallback.solve(clarified, analysis);
  }

  async explain(topic) {
    const available = await this._isAvailable();
    
    if (available) {
      try {
        const r = await this.caller.call('explain', { topic });
        this._recordStats('explain', true);
        return r.result;
      } catch (e) {
        console.warn('[Bridge] explain failed, using JS fallback:', e.message);
      }
    }
    
    this._recordStats('explain', false);
    return this.jsFallback.explain(topic);
  }

  async getTextAnswer(prompt) {
    // Text answers always use JS fallback
    return this.jsFallback.getTextAnswer(prompt);
  }

  async summarize(query, solution) {
    // KB enrichment always uses JS fallback — needs the exact structured
    // JSON schema (key_technique/insight/...) that AIProcessor.summarize() produces
    return this.jsFallback.summarize ? this.jsFallback.summarize(query, solution) : null;
  }

  // Verify/Self-Correct/Self-Improve/ClarifyQuestions — فقط AIProcessor واقعی
  // پیاده‌سازی دارد؛ بدون delegate، حلقهٔ verify اصلاً اجرا نمی‌شود (چون
  // enableVerification هم ست نبود) یا throw بی‌صدا می‌خورد
  async verify(query, solution) {
    return this.jsFallback.verify
      ? this.jsFallback.verify(query, solution)
      : { correct: true, confidence: 0.7, verification_method: 'fallback-unavailable', issues: [] };
  }

  async selfCorrect(query, solution, issues, correctedSteps) {
    return this.jsFallback.selfCorrect
      ? this.jsFallback.selfCorrect(query, solution, issues, correctedSteps)
      : null;
  }

  async selfImprove(query, solution) {
    return this.jsFallback.selfImprove
      ? this.jsFallback.selfImprove(query, solution)
      : null;
  }

  async clarifyQuestions(query) {
    return this.jsFallback.clarifyQuestions
      ? this.jsFallback.clarifyQuestions(query)
      : { questions: [] };
  }

  // TIR verification snippets always use JS fallback — only AIProcessor has
  // the pythonVerify/equalityVerify/proofVerify prompts; without these, the
  // fail-open guards in pyNumericVerify.js/pyEqualityVerify.js/pyProofVerify.js
  // silently skip all TIR verification on this bridge
  async numericCheckSnippet(query, solution) {
    return this.jsFallback.numericCheckSnippet ? this.jsFallback.numericCheckSnippet(query, solution) : null;
  }

  async equalityCheckSnippet(query, solution) {
    return this.jsFallback.equalityCheckSnippet ? this.jsFallback.equalityCheckSnippet(query, solution) : null;
  }

  async proofCheckSnippet(query, solution) {
    return this.jsFallback.proofCheckSnippet ? this.jsFallback.proofCheckSnippet(query, solution) : null;
  }

  async checkContradiction(query) {
    return this.jsFallback.checkContradiction ? this.jsFallback.checkContradiction(query) : { contradictory: false, reason: null };
  }

  async finalAnswerSummary(query, solution) {
    return this.jsFallback.finalAnswerSummary ? this.jsFallback.finalAnswerSummary(query, solution) : null;
  }

  async extractScriptStages(rawText) {
    return this.jsFallback.extractScriptStages ? this.jsFallback.extractScriptStages(rawText) : { stages: [] };
  }

  async extractFactsFromText(rawText) {
    return this.jsFallback.extractFactsFromText ? this.jsFallback.extractFactsFromText(rawText) : { facts: [] };
  }

  getStats() {
    return {
      bridge: this.caller.getStats(),
      calls: this.stats.callsByType,
    };
  }

  async cleanup() {
    await this.caller.cleanup();
  }
}

// ──────────────────────────────────────────────────────────────
// Default export
// ──────────────────────────────────────────────────────────────
export default {
  PythonAIBridge,
  PythonBridgeCaller,
  isPythonAvailable,
  callPython,
  cleanupPythonBridge,
  getPythonBridgeStats,
};