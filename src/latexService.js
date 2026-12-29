// src/latexService.js — PDF Generator با wkhtmltopdf (primary) + pdflatex (fallback)
import { PDFKitGenerator } from './pdfService.js';
import { exec } from 'child_process';
import { promisify } from 'util';
import fs from 'fs/promises';
import path from 'path';
import os from 'os';
import crypto from 'crypto';

const execPromise = promisify(exec);

// ════════════════════════════════════════════════════════════
// HTML → PDF با wkhtmltopdf (هیچ وابستگی خارجی نیاز ندارد)
// ════════════════════════════════════════════════════════════

function latexToHtmlMath(latex) {
  if (!latex) return '';

  // ── ۰. HTML escape اول (امنیت XSS) ──
  let html = latex
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');

  // ── ۱. علامت‌گذاری موقت برای & هم‌تراز کردن align — قبل از خرابی توسط \text{} ──
  // این کار باید قبل از استخراج \text{} انجام شود چون داخل \text{...} ممکن است هیچ & نباشد،
  // اما بعداً یک regex عمومی همه‌ی &amp; باقیمانده را به‌عنوان marker می‌بیند.
  html = html
    // خطوط جدید
    .replace(/\n/g, '<br>')
    // \text{...} — محتوای متنی باید حفظ شود، نه حذف (باگ قبلی: کل برچسب گام‌ها پاک می‌شد)
    .replace(/\\text\{([^{}]*)\}/g, '$1')
    // display math blocks: \[ ... \]
    .replace(/\\\[/g, '<div class="dmath">')
    .replace(/\\\]/g, '</div>')
    // inline math: \( ... \)
    .replace(/\\\(/g, '<span class="imath">')
    .replace(/\\\)/g, '</span>')
    // align/align* و cases environments
    .replace(/\\begin\{align\*?\}/g, '<div class="dmath align">')
    .replace(/\\end\{align\*?\}/g, '</div>')
    .replace(/\\begin\{equation\*?\}/g, '<div class="dmath">')
    .replace(/\\end\{equation\*?\}/g, '</div>')
    .replace(/\\begin\{cases\}/g, '<div class="dmath cases">')
    .replace(/\\end\{cases\}/g, '</div>')
    // boxed answer
    .replace(/\\boxed\{([^{}]+)\}/g, '<span class="boxed">$1</span>')
    // خط جدید LaTeX (\\) → <br> — قبل از تبدیل مارکر align
    .replace(/\\\\/g, '<br>')
    // مارکر align (&amp; باقیمانده از escape اولیه) → فاصله‌گذاری، نه هر & دلخواه کاربر
    .replace(/&amp;/g, '&nbsp;&nbsp;')
    .replace(/\\quad|\\qquad/g, '&nbsp;&nbsp;')
    .replace(/\\left|\\right/g, '')
    // فرمول‌های رایج (توجه: regex غیرتودرتو — کسرها/رادیکال‌های تودرتو کامل پشتیبانی نمی‌شوند)
    .replace(/\\frac\{([^{}]+)\}\{([^{}]+)\}/g, '<span class="frac"><span class="num">$1</span><span class="den">$2</span></span>')
    .replace(/\\sqrt\{([^{}]+)\}/g, '√<span class="radical">($1)</span>')
    .replace(/\\sqrt\s+/g, '√')
    .replace(/\\overline\{([^{}]+)\}/g, '<span style="text-decoration:overline">$1</span>')
    .replace(/\\vec\{([^{}]+)\}/g, '<span style="text-decoration:overline">$1</span>')
    .replace(/\^(\{[^{}]+\}|[^{\\])/g, (_, exp) => `<sup>${exp.replace(/^\{|\}$/g,'')}</sup>`)
    .replace(/_(\{[^{}]+\}|[^{\\])/g, (_, sub) => `<sub>${sub.replace(/^\{|\}$/g,'')}</sub>`)
    // حروف یونانی
    .replace(/\\alpha/g, 'α').replace(/\\beta/g, 'β').replace(/\\gamma/g, 'γ')
    .replace(/\\delta/g, 'δ').replace(/\\epsilon/g, 'ε').replace(/\\theta/g, 'θ')
    .replace(/\\lambda/g, 'λ').replace(/\\mu/g, 'μ').replace(/\\pi/g, 'π')
    .replace(/\\sigma/g, 'σ').replace(/\\tau/g, 'τ').replace(/\\phi/g, 'φ')
    .replace(/\\omega/g, 'ω').replace(/\\infty/g, '∞').replace(/\\partial/g, '∂')
    .replace(/\\nabla/g, '∇').replace(/\\pm/g, '±').replace(/\\mp/g, '∓')
    .replace(/\\cdot/g, '·').replace(/\\times/g, '×').replace(/\\div/g, '÷')
    .replace(/\\leq/g, '≤').replace(/\\geq/g, '≥').replace(/\\neq/g, '≠')
    .replace(/\\approx/g, '≈').replace(/\\equiv/g, '≡').replace(/\\sim/g, '~')
    .replace(/\\rightarrow/g, '→').replace(/\\leftarrow/g, '←').replace(/\\Rightarrow/g, '⟹')
    .replace(/\\Leftrightarrow|\\iff/g, '⟺')
    .replace(/\\in/g, '∈').replace(/\\notin/g, '∉').replace(/\\subset/g, '⊂').replace(/\\subseteq/g, '⊆')
    .replace(/\\cup/g, '∪').replace(/\\cap/g, '∩').replace(/\\forall/g, '∀').replace(/\\exists/g, '∃')
    .replace(/\\emptyset|\\varnothing/g, '∅').replace(/\\land/g, '∧').replace(/\\lor/g, '∨').replace(/\\neg/g, '¬')
    .replace(/\\int/g, '∫').replace(/\\sum/g, '∑').replace(/\\prod/g, '∏')
    .replace(/\\lim/g, 'lim').replace(/\\sin/g, 'sin').replace(/\\cos/g, 'cos')
    .replace(/\\tan/g, 'tan').replace(/\\ln/g, 'ln').replace(/\\log/g, 'log')
    .replace(/\\exp/g, 'exp').replace(/\\max/g, 'max').replace(/\\min/g, 'min')
    .replace(/\\mathbb\{R\}/g, 'ℝ').replace(/\\mathbb\{N\}/g, 'ℕ')
    .replace(/\\mathbb\{Z\}/g, 'ℤ').replace(/\\mathbb\{Q\}/g, 'ℚ')
    .replace(/\\mathbb\{C\}/g, 'ℂ')
    // حذف دستورات باقیمانده LaTeX که هندل نشدند (بعد از \text{} که قبلاً استخراج شد)
    .replace(/\\[a-zA-Z]+[*]?\{[^{}]*\}/g, '')
    .replace(/\\[a-zA-Z]+/g, '')
    .replace(/\{|\}/g, '');

  return html;
}

function buildPdfHtml({ query, solution, title = 'راه‌حل ریاضی', author = 'ریاضی‌یار AI', metadata = {} }) {
  const now = new Date().toLocaleDateString('fa-IR', {
    year: 'numeric', month: 'long', day: 'numeric',
  });

  const solutionHtml = latexToHtmlMath(solution);

  return `<!DOCTYPE html>
<html dir="rtl" lang="fa">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${title}</title>
  <style>
    /* ── Base ── */
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body {
      font-family: 'Tahoma', 'Arial', 'Segoe UI', sans-serif;
      font-size: 13pt;
      line-height: 2;
      color: #1a1a1a;
      direction: rtl;
      padding: 0;
      background: #fff;
    }

    /* ── Page layout ── */
    .page { max-width: 100%; padding: 2cm 2.5cm; }

    /* ── Header ── */
    .header {
      display: flex;
      justify-content: space-between;
      align-items: center;
      border-bottom: 3px solid #2d6a4f;
      padding-bottom: 12px;
      margin-bottom: 24px;
    }
    .header-logo {
      font-size: 20pt;
      font-weight: bold;
      color: #2d6a4f;
      display: flex;
      align-items: center;
      gap: 8px;
    }
    .header-logo .sigma {
      background: #2d6a4f;
      color: white;
      width: 40px;
      height: 40px;
      border-radius: 10px;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      font-size: 22pt;
    }
    .header-meta { font-size: 9pt; color: #666; text-align: left; }

    /* ── Question box ── */
    .question-box {
      background: #e8f5e9;
      border: 2px solid #2d6a4f;
      border-radius: 10px;
      padding: 16px 20px;
      margin-bottom: 24px;
    }
    .question-label {
      font-weight: bold;
      color: #2d6a4f;
      font-size: 11pt;
      margin-bottom: 6px;
      display: flex;
      align-items: center;
      gap: 6px;
    }
    .question-text {
      font-size: 12pt;
      line-height: 1.8;
      color: #1a1a1a;
    }

    /* ── Solution ── */
    .solution-title {
      font-size: 14pt;
      font-weight: bold;
      color: #2d6a4f;
      margin-bottom: 16px;
      display: flex;
      align-items: center;
      gap: 8px;
    }
    .solution-body {
      font-size: 12pt;
      line-height: 2.2;
    }

    /* ── Math display ── */
    .dmath {
      display: block;
      text-align: center;
      background: #f8f9fa;
      border: 1px solid #e0e0e0;
      border-radius: 8px;
      padding: 12px 20px;
      margin: 12px 0;
      font-family: 'Courier New', 'DejaVu Sans Mono', monospace;
      font-size: 13pt;
      overflow-x: auto;
      direction: ltr;
    }
    .imath {
      font-family: 'Courier New', monospace;
      font-size: 12pt;
      background: #f0f0f0;
      padding: 1px 4px;
      border-radius: 3px;
      direction: ltr;
      display: inline-block;
    }
    .align {
      text-align: right;
    }
    .frac {
      display: inline-flex;
      flex-direction: column;
      align-items: center;
      vertical-align: middle;
      font-size: 11pt;
      direction: ltr;
    }
    .frac .num {
      border-bottom: 1px solid #333;
      padding: 0 4px 2px;
      text-align: center;
    }
    .frac .den { padding: 2px 4px 0; text-align: center; }
    .radical { font-style: italic; }
    .boxed {
      display: inline-block;
      border: 2px solid #1a1a1a;
      padding: 4px 12px;
      border-radius: 4px;
      font-weight: bold;
      background: #fffde7;
      font-family: 'Courier New', monospace;
      font-size: 13pt;
      direction: ltr;
    }

    /* ── Steps ── */
    .step {
      margin: 12px 0;
      padding: 10px 16px;
      border-right: 4px solid #2d6a4f;
      background: #f9fafb;
      border-radius: 0 8px 8px 0;
    }
    .step-num {
      font-weight: bold;
      color: #2d6a4f;
      font-size: 10pt;
    }

    /* ── Answer highlight ── */
    .final-answer {
      margin-top: 20px;
      padding: 16px 20px;
      background: #fff8e1;
      border: 2px solid #f59e0b;
      border-radius: 10px;
      text-align: center;
    }
    .final-answer-label {
      font-weight: bold;
      color: #92400e;
      margin-bottom: 8px;
      font-size: 11pt;
    }
    .final-answer .dmath {
      background: transparent;
      border: none;
      margin: 0;
    }

    /* ── Footer ── */
    .footer {
      margin-top: 40px;
      padding-top: 12px;
      border-top: 1px solid #ddd;
      display: flex;
      justify-content: space-between;
      font-size: 9pt;
      color: #888;
    }
    .footer-brand { color: #2d6a4f; font-weight: bold; }

    /* ── Metadata row ── */
    .meta-row {
      display: flex;
      gap: 16px;
      flex-wrap: wrap;
      margin-bottom: 20px;
      font-size: 9pt;
    }
    .meta-badge {
      background: #e8f5e9;
      color: #2d6a4f;
      border: 1px solid #a5d6a7;
      border-radius: 20px;
      padding: 2px 12px;
      font-weight: bold;
    }
  </style>
</head>
<body>
<div class="page">

  <!-- Header -->
  <div class="header">
    <div class="header-logo">
      <span class="sigma">∑</span>
      ریاضی‌یار
    </div>
    <div class="header-meta">
      <div>${now}</div>
      <div>${author}</div>
    </div>
  </div>

  <!-- Metadata badges -->
  ${metadata.category || metadata.difficulty ? `
  <div class="meta-row">
    ${metadata.category ? `<span class="meta-badge">📚 ${metadata.category}</span>` : ''}
    ${metadata.difficulty ? `<span class="meta-badge">🎯 ${metadata.difficulty}</span>` : ''}
    ${metadata.method ? `<span class="meta-badge">🔧 ${metadata.method}</span>` : ''}
    ${metadata.verified ? `<span class="meta-badge">✅ تأیید شده</span>` : ''}
  </div>` : ''}

  <!-- Question -->
  <div class="question-box">
    <div class="question-label">❓ سوال:</div>
    <div class="question-text" dir="auto">${query.replace(/\n/g, '<br>')}</div>
  </div>

  <!-- Solution -->
  <div class="solution-title">🧮 راه‌حل گام‌به‌گام:</div>
  <div class="solution-body">${solutionHtml}</div>

  <!-- Footer -->
  <div class="footer">
    <span class="footer-brand">ریاضی‌یار — math-solver.ai</span>
    <span>این سند توسط هوش مصنوعی تولید شده است</span>
  </div>

</div>
</body>
</html>`;
}

// ════════════════════════════════════════════════════════════
// PDF Generator — wkhtmltopdf primary, pdflatex secondary
// ════════════════════════════════════════════════════════════
export class PDFGenerator {
  constructor({
    compiler = 'pdflatex',
    timeoutSeconds = 30,
    maxConcurrent = 3,
    maxFileSizeMB = 10,
    keepTempFiles = false,
  } = {}) {
    this.compiler = compiler;
    this.timeout = timeoutSeconds * 1000;
    this.tmpDir = path.join(os.tmpdir(), 'mathsolver_pdf');
    this.maxConcurrent = maxConcurrent;
    this.maxFileSizeMB = maxFileSizeMB;
    this.keepTempFiles = keepTempFiles;
    this.pdfKitFallback = new PDFKitGenerator({ maxConcurrent, maxFileSizeMB });
    this.activeJobs = 0;
    this.queue = [];
    this._wkhtmlAvailable = null;
    this._pdflatexAvailable = null;
    this.stats = { total: 0, errors: 0, wkhtmlUsed: 0, pdflatexUsed: 0 };
  }

  async init() {
    await fs.mkdir(this.tmpDir, { recursive: true }).catch(() => {});
  }

  async isAvailable() {
    // Check wkhtmltopdf
    try {
      const { stdout } = await execPromise('wkhtmltopdf --version', { timeout: 5000 });
      this._wkhtmlAvailable = true;
      return { available: true, version: stdout.split('\n')[0], compiler: 'wkhtmltopdf' };
    } catch {}

    // Check pdflatex
    try {
      const { stdout } = await execPromise('pdflatex --version', { timeout: 5000 });
      this._pdflatexAvailable = true;
      return { available: true, version: stdout.split('\n')[0], compiler: 'pdflatex' };
    } catch {}

    return { available: false, error: 'Neither wkhtmltopdf nor pdflatex found' };
  }

  async generatePdf(latexDocument, title = 'Math Solution') {
    if (this.activeJobs >= this.maxConcurrent) {
      return new Promise((resolve, reject) => this.queue.push({ latexDocument, title, resolve, reject }));
    }
    return this._generate(latexDocument, title);
  }

  // Main: generate PDF from HTML (wkhtmltopdf) or fall back to pdflatex
  async generateFromSolution({ query, solution, title = 'راه‌حل ریاضی', author = 'ریاضی‌یار AI', metadata = {} }) {
    if (this.activeJobs >= this.maxConcurrent) {
      return new Promise((resolve, reject) => this.queue.push({ query, solution, title, author, metadata, resolve, reject }));
    }
    
    // First try wkhtmltopdf
    if (this._wkhtmlAvailable) {
      try {
        return await this._generateHtmlPdf({ query, solution, title, author, metadata });
      } catch (err) {
        console.warn('wkhtmltopdf failed, falling back to pdflatex:', err.message);
      }
    }
    
    // Fall back to pdflatex with LaTeX conversion
    try {
      const latex = buildLatexDocument({ query, solution, title, author });
      return await this._generate(latex, title);
    } catch (err) {
      try {
        return await this.pdfKitFallback.generateFromSolution({ query, solution, title, author, metadata });
      } catch (fallbackError) {
        throw new AggregateError([err, fallbackError],
          `PDF generation failed: ${err.message}; ${fallbackError.message}`);
      }
    }
  }

  async _generateHtmlPdf({ query, solution, title, author, metadata }) {
    this.activeJobs++;
    await this.init();

    const hash = crypto.randomBytes(6).toString('hex');
    const htmlFile = path.join(this.tmpDir, `math_${hash}.html`);
    const pdfFile  = path.join(this.tmpDir, `math_${hash}.pdf`);

    try {
      const html = buildPdfHtml({ query, solution, title, author, metadata });
      await fs.writeFile(htmlFile, html, 'utf-8');

      const cmd = [
        'wkhtmltopdf',
        '--quiet',
        '--page-size A4',
        '--margin-top 20mm',
        '--margin-bottom 20mm',
        '--margin-left 15mm',
        '--margin-right 15mm',
        '--encoding utf-8',
        '--disable-smart-shrinking',
        '--print-media-type',
        `"${htmlFile}"`,
        `"${pdfFile}"`,
      ].join(' ');

      await execPromise(cmd, { timeout: this.timeout });

      const buf = await fs.readFile(pdfFile);
      const sizeMB = buf.length / 1024 / 1024;
      if (sizeMB > this.maxFileSizeMB) throw new Error(`PDF too large: ${sizeMB.toFixed(1)}MB`);

      this.stats.total++;
      this.stats.wkhtmlUsed++;
      return buf;

    } catch (err) {
      this.stats.errors++;
      // Try fallback to pdflatex with HTML converted to LaTeX
      try {
        console.warn('wkhtmltopdf failed, trying pdflatex fallback:', err.message);
        const latex = buildLatexDocument({ query, solution, title, author });
        const buf = await this._generateLatexToPdf(latex, hash);
        this.stats.pdflatexUsed++;
        return buf;
      } catch (fallbackErr) {
        throw new Error(`PDF generation failed: ${err.message} (fallback: ${fallbackErr.message})`);
      }
    } finally {
      this.activeJobs--;
      if (!this.keepTempFiles) {
        fs.unlink(htmlFile).catch(() => {});
        fs.unlink(pdfFile).catch(() => {});
      }
      this._processQueue();
    }
  }

  // Helper method for pdflatex fallback from HTML
  async _generateLatexToPdf(latex, hash) {
    const texFile = path.join(this.tmpDir, `math_${hash}.tex`);
    const pdfFile = path.join(this.tmpDir, `math_${hash}.pdf`);

    try {
      await fs.writeFile(texFile, latex, 'utf-8');
      const cmd = `pdflatex -interaction=nonstopmode -halt-on-error -output-directory="${this.tmpDir}" "${texFile}"`;
      await execPromise(cmd, { timeout: this.timeout });
      const buf = await fs.readFile(pdfFile);
      const sizeMB = buf.length / 1024 / 1024;
      if (sizeMB > this.maxFileSizeMB) throw new Error(`PDF too large: ${sizeMB.toFixed(1)}MB`);
      return buf;
    } finally {
      if (!this.keepTempFiles) {
        for (const ext of ['.tex', '.pdf', '.log', '.aux']) {
          fs.unlink(path.join(this.tmpDir, `math_${hash}${ext}`)).catch(() => {});
        }
      }
    }
  }

  // Legacy: generate from LaTeX source (pdflatex)
  async _generate(latexDocument, title) {
    this.activeJobs++;
    await this.init();

    const hash = crypto.randomBytes(6).toString('hex');
    const texFile = path.join(this.tmpDir, `math_${hash}.tex`);
    const pdfFile = path.join(this.tmpDir, `math_${hash}.pdf`);

    try {
      await fs.writeFile(texFile, latexDocument, 'utf-8');
      const cmd = `pdflatex -interaction=nonstopmode -halt-on-error -output-directory="${this.tmpDir}" "${texFile}"`;
      await execPromise(cmd, { timeout: this.timeout });

      const buf = await fs.readFile(pdfFile);
      this.stats.total++;
      this.stats.pdflatexUsed++;
      return buf;

    } catch (err) {
      this.stats.errors++;
      throw new Error(`pdflatex failed: ${err.message}`);
    } finally {
      this.activeJobs--;
      if (!this.keepTempFiles) {
        for (const ext of ['.tex', '.pdf', '.log', '.aux']) {
          fs.unlink(path.join(this.tmpDir, `math_${hash}${ext}`)).catch(() => {});
        }
      }
      this._processQueue();
    }
  }

  _processQueue() {
    if (this.queue.length > 0 && this.activeJobs < this.maxConcurrent) {
      const next = this.queue.shift();
      if (next.solution !== undefined) {
        this._generateHtmlPdf(next).then(next.resolve).catch(next.reject);
      } else {
        this._generate(next.latexDocument, next.title).then(next.resolve).catch(next.reject);
      }
    }
  }

  async cleanup() {
    try { await fs.rm(this.tmpDir, { recursive: true, force: true }); } catch {}
  }

  getStats() { return { ...this.stats, activeJobs: this.activeJobs, queued: this.queue.length }; }
}

// ════════════════════════════════════════════════════════════
// LaTeX utility functions
// ════════════════════════════════════════════════════════════
export function cleanLatexFromAI(input) {
  if (!input) return '';
  let latex = String(input);
  latex = latex.replace(/^```(?:latex|math|tex)?\s*/im, '').replace(/\s*```\s*$/im, '');
  latex = latex.replace(/\\usepackage\{[^}]*\}/g, '').replace(/\\documentclass[^}]*\}/g, '');
  latex = latex.replace(/\\begin\{document\}/g, '').replace(/\\end\{document\}/g, '');
  latex = replaceUnicodeMath(latex);
  return latex.trim();
}

export function validateLatexBraces(latex) {
  let depth = 0;
  for (const ch of latex) {
    if (ch === '{') depth++;
    else if (ch === '}') { depth--; if (depth < 0) return false; }
  }
  return depth === 0;
}

// حذفِ آکولادهایِ واقعاً بی‌جفت + ثبتِ لاگِ توضیحیِ ساده (الهام از TeXbrain:
// خطایِ خامِ کامپایلر → توضیحِ قابل‌فهم).
//
// پیدا شد ۲۰۲۶-۰۹-۰۴ — باگِ واقعی و پرتکرار: نسخه‌ی قبلی وقتی *هرجایِ* متن یک
// آکولادِ بی‌جفت پیدا می‌کرد، همه‌یِ آکولادهایِ کلِ متن را حذف می‌کرد — یعنی یک
// «}» اضافیِ تنها در انتهایِ یک راه‌حلِ ۲۰۰۰ کاراکتری، ده‌ها گروهِ کاملاً معتبرِ
// دیگر (مثلِ \frac{a}{b}، \sqrt{x+1}) را هم قبل از رسیدن به رندر خراب می‌کرد —
// دقیقاً همین تابع رویِ خروجیِ نهاییِ solve()/explain() صدا زده می‌شود
// (verifyAgent.js، mathSolver.js)، پس این یعنی خرابیِ نمایشِ ریاضی برایِ کلِ
// راه‌حل، نه فقط بخشِ خراب. حالا یک پاسِ stack-based فقط دقیقاً همان
// آکولادهایی که واقعاً جفت ندارند را برمی‌دارد (باز‌هایِ بی‌جفت که تا آخر رویِ
// پشته می‌مانند، و بسته‌هایی که چیزی برایِ بستن ندارند) — جفت‌هایِ متعادل
// (اکثریتِ قریب‌به‌اتفاقِ متن) دست‌نخورده می‌مانند.
export function sanitizeLatexBraces(latex, { db, context = 'unknown' } = {}) {
  if (validateLatexBraces(latex)) return latex;

  const chars = [...latex];
  const openStack = []; // اندیس‌هایِ «{» که هنوز جفتِ «}» پیدا نکرده‌اند
  const toRemove = new Set();
  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i];
    const escaped = chars[i - 1] === '\\'; // \{ یا \} — آکولادِ تحت‌اللفظی، نه گروه‌بندی
    if (ch === '{' && !escaped) openStack.push(i);
    else if (ch === '}' && !escaped) {
      if (openStack.length) openStack.pop(); // جفت شد — هردو دست‌نخورده می‌مانند
      else toRemove.add(i); // بستنِ بی‌جفت
    }
  }
  for (const idx of openStack) toRemove.add(idx); // باز‌هایِ باقی‌مانده هم بی‌جفت‌اند

  let opens = 0, closes = 0;
  for (const ch of latex) { if (ch === '{') opens++; else if (ch === '}') closes++; }
  const diff = opens - closes;
  const reason = diff > 0
    ? `${diff} تا آکولادِ باز «{» بدونِ بسته‌شدن`
    : `${-diff} تا آکولادِ بسته «}» اضافه/بی‌جفت`;

  if (db?.saveLog) {
    db.saveLog({
      type: 'latex_sanitize',
      message: `✂️ LaTeX نامتوازن در «${context}» پاک‌سازی شد — ${reason} (فقط ${toRemove.size} آکولادِ بی‌جفت حذف شد، نه کلِ متن)`,
      context,
      opens, closes,
      preview: previewLatex(latex, 150),
    }).catch(() => {});
  }

  return chars.filter((_, i) => !toRemove.has(i)).join('');
}

export function sanitizeLatex(latex) {
  const dangerous = ['\\write18', '\\input{', '\\include{', '\\usepackage{',
    '\\documentclass', '\\RequirePackage', '\\LoadClass', '\\openin', '\\openout'];
  for (const cmd of dangerous) {
    if (latex.includes(cmd)) return latex.replace(new RegExp(cmd.replace(/[{}\\]/g, '\\$&') + '.*?\\}', 'g'), '');
  }
  return latex;
}

export function hasDangerousCommands(latex) {
  return /\\write18|\\openin|\\openout|\\input\{|\\include\{/.test(latex);
}

export function buildLatexDocument({ query, solution, title = 'راه‌حل ریاضی', author = 'ریاضی‌یار AI' }) {
  return `\\documentclass[12pt,a4paper]{article}
\\usepackage[utf8]{inputenc}
\\usepackage[T1]{fontenc}
\\usepackage{amsmath,amssymb,amsfonts}
\\usepackage{geometry}
\\geometry{margin=2cm}
\\usepackage{xcolor}
\\definecolor{moss}{RGB}{45,106,79}
\\begin{document}
\\title{${title}}
\\author{${author}}
\\maketitle
\\section*{سوال}
${query}
\\section*{راه‌حل}
${solution}
\\end{document}`;
}

export function replaceUnicodeMath(text) {
  const map = {
    '×': '\\times', '÷': '\\div', '±': '\\pm', '∓': '\\mp',
    '≤': '\\leq', '≥': '\\geq', '≠': '\\neq', '≈': '\\approx',
    '∞': '\\infty', '∑': '\\sum', '∏': '\\prod', '∫': '\\int',
    'π': '\\pi', 'α': '\\alpha', 'β': '\\beta', 'γ': '\\gamma',
    'δ': '\\delta', 'θ': '\\theta', 'λ': '\\lambda', 'μ': '\\mu',
    'σ': '\\sigma', 'φ': '\\phi', 'ω': '\\omega', '∂': '\\partial',
    '→': '\\rightarrow', '←': '\\leftarrow', '⟹': '\\Rightarrow', '⟺': '\\iff', '↔': '\\leftrightarrow',
    'ℝ': '\\mathbb{R}', 'ℕ': '\\mathbb{N}', 'ℤ': '\\mathbb{Z}',
    'ℚ': '\\mathbb{Q}', 'ℂ': '\\mathbb{C}',
    '∈': '\\in', '∉': '\\notin', '⊂': '\\subset', '⊆': '\\subseteq',
    '∪': '\\cup', '∩': '\\cap', '∀': '\\forall', '∃': '\\exists',
    '∅': '\\emptyset', '∧': '\\land', '∨': '\\lor', '¬': '\\neg',
  };
  for (const [uni, latex] of Object.entries(map)) {
    text = text.replaceAll(uni, latex);
  }
  return text;
}

export function normalizeQueryKey(text) {
  if (!text) return '';
  return String(text)
    .toLowerCase()
    .replace(/[؟!،؛.?!,;]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .substring(0, 500);
}

export function escapeLatex(text) {
  return String(text).replace(/[&%$#_{}~^\\]/g, c => `\\${c}`);
}

export function previewLatex(latex, maxLength = 200) {
  return latex ? latex.substring(0, maxLength) + (latex.length > maxLength ? '...' : '') : '';
}

export default { PDFGenerator, cleanLatexFromAI, validateLatexBraces, sanitizeLatex, sanitizeLatexBraces,
  hasDangerousCommands, buildLatexDocument, replaceUnicodeMath, normalizeQueryKey,
  escapeLatex, previewLatex };
