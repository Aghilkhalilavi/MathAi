// src/pdfService.js
// ════════════════════════════════════════════════════════════════
// PDF Generator با pdfkit — خالص Node.js، بدون وابستگی خارجی
// بدون wkhtmltopdf، بدون pdflatex، بدون MiKTeX
// کاملاً Cross-platform: Windows + Linux + Mac
//
// ویژگی‌ها:
//  • تبدیل LaTeX به Unicode (∫ ∑ π λ ...)
//  • پشتیبانی از متن فارسی/عربی (RTL)
//  • رنگ‌بندی گام‌های حل مسئله
//  • جعبه جواب نهایی با برجسته‌سازی
//  • Header و Footer با برند ریاضی‌یار
//  • صادرات مستقیم به Buffer (بدون فایل temp)
//  • Queue داخلی برای concurrency control
// ════════════════════════════════════════════════════════════════

import { createRequire } from 'module';
import path from 'path';
import { fileURLToPath } from 'url';
const require = createRequire(import.meta.url);
const PDFDocument = require('pdfkit');
const arabicReshaperPkg = require('arabic-reshaper');
const { convertArabic } = arabicReshaperPkg;
const bidiFactory = require('bidi-js');
const bidi = (bidiFactory.default || bidiFactory)();

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FONT_REGULAR = path.join(__dirname, 'assets', 'fonts', 'Vazirmatn-Regular.ttf');
const FONT_BOLD    = path.join(__dirname, 'assets', 'fonts', 'Vazirmatn-Bold.ttf');

// ── Shape Persian/Arabic text: join letters + reorder for visual (LTR-drawn) rendering ──
function shape(text) {
  if (!text) return '';
  return text.split('\n').map(line => {
    if (!line) return line;
    const reshaped = convertArabic(line);
    const levels = bidi.getEmbeddingLevels(reshaped);
    return bidi.getReorderedString(reshaped, levels, 0, reshaped.length);
  }).join('\n');
}

// ── Brand colors ──────────────────────────────────────────────
const COLORS = {
  moss:        '#1a5c3a',
  mossBg:      '#e8f5e9',
  mossDark:    '#0f4329',
  mossLight:   '#52b788',
  ink:         '#141811',
  ink2:        '#3d4540',
  ink3:        '#6e7570',
  paper:       '#f5f4f0',
  paperDark:   '#e4e0d2',
  mathBg:      '#f0f4f8',
  mathBorder:  '#c9d8e8',
  stepBg:      '#fafafa',
  answerBg:    '#e8f5e9',
  answerBorder:'#2d6a4f',
  errorRed:    '#dc2626',
  white:       '#ffffff',
};

// ── LaTeX → Unicode text converter ───────────────────────────
function latexToText(latex) {
  if (!latex) return '';
  return latex
    // Math environments — strip markers, keep content
    .replace(/\\\[/g,  ' ').replace(/\\\]/g,  ' ')
    .replace(/\\\(/g,  ' ').replace(/\\\)/g,  ' ')
    .replace(/\\begin\{[a-z*]+\}/g, '').replace(/\\end\{[a-z*]+\}/g, '')
    .replace(/\\boxed\{([^}]+)\}/g, '[ $1 ]')
    // Fractions
    .replace(/\\frac\{([^}]+)\}\{([^}]+)\}/g, '($1)/($2)')
    // Roots
    .replace(/\\sqrt\{([^}]+)\}/g, '√($1)').replace(/\\sqrt/g, '√')
    // Superscripts/subscripts
    .replace(/\^\{([^}]+)\}/g, '^$1').replace(/\^([^{])/g, '^$1')
    .replace(/_\{([^}]+)\}/g,  '_$1').replace(/_([^{])/g,  '_$1')
    // Greek letters
    .replace(/\\alpha/g,'α') .replace(/\\beta/g,'β')  .replace(/\\gamma/g,'γ')
    .replace(/\\delta/g,'δ') .replace(/\\epsilon/g,'ε').replace(/\\theta/g,'θ')
    .replace(/\\lambda/g,'λ').replace(/\\mu/g,'μ')    .replace(/\\nu/g,'ν')
    .replace(/\\xi/g,'ξ')   .replace(/\\pi/g,'π')    .replace(/\\rho/g,'ρ')
    .replace(/\\sigma/g,'σ') .replace(/\\tau/g,'τ')   .replace(/\\phi/g,'φ')
    .replace(/\\psi/g,'ψ')  .replace(/\\omega/g,'ω')
    .replace(/\\Gamma/g,'Γ').replace(/\\Delta/g,'Δ')  .replace(/\\Theta/g,'Θ')
    .replace(/\\Lambda/g,'Λ').replace(/\\Pi/g,'Π')   .replace(/\\Sigma/g,'Σ')
    .replace(/\\Phi/g,'Φ')  .replace(/\\Psi/g,'Ψ')   .replace(/\\Omega/g,'Ω')
    // Math symbols
    .replace(/\\infty/g,'∞').replace(/\\partial/g,'∂').replace(/\\nabla/g,'∇')
    .replace(/\\pm/g,'±')  .replace(/\\mp/g,'∓')     .replace(/\\cdot/g,'·')
    .replace(/\\times/g,'×').replace(/\\div/g,'÷')   .replace(/\\circ/g,'∘')
    .replace(/\\leq/g,'≤') .replace(/\\geq/g,'≥')    .replace(/\\neq/g,'≠')
    .replace(/\\approx/g,'≈').replace(/\\equiv/g,'≡').replace(/\\sim/g,'~')
    .replace(/\\subset/g,'⊂').replace(/\\supset/g,'⊃').replace(/\\in/g,'∈')
    .replace(/\\cup/g,'∪') .replace(/\\cap/g,'∩')    .replace(/\\emptyset/g,'∅')
    .replace(/\\rightarrow/g,'→').replace(/\\leftarrow/g,'←')
    .replace(/\\Rightarrow/g,'⟹').replace(/\\Leftarrow/g,'⟸')
    .replace(/\\leftrightarrow/g,'↔').replace(/\\Leftrightarrow/g,'⟺')
    .replace(/\\int/g,'∫')  .replace(/\\oint/g,'∮')  .replace(/\\iint/g,'∬')
    .replace(/\\sum/g,'∑')  .replace(/\\prod/g,'∏')
    .replace(/\\lim/g,'lim').replace(/\\sin/g,'sin')  .replace(/\\cos/g,'cos')
    .replace(/\\tan/g,'tan').replace(/\\ln/g,'ln')    .replace(/\\log/g,'log')
    .replace(/\\exp/g,'exp').replace(/\\max/g,'max')  .replace(/\\min/g,'min')
    .replace(/\\det/g,'det').replace(/\\dim/g,'dim')  .replace(/\\ker/g,'ker')
    .replace(/\\mathbb\{R\}/g,'ℝ').replace(/\\mathbb\{N\}/g,'ℕ')
    .replace(/\\mathbb\{Z\}/g,'ℤ').replace(/\\mathbb\{Q\}/g,'ℚ')
    .replace(/\\mathbb\{C\}/g,'ℂ')
    .replace(/\\mathcal\{([A-Z])\}/g,'$1')
    .replace(/\\text\{([^}]+)\}/g,'$1')
    .replace(/\\mathrm\{([^}]+)\}/g,'$1')
    .replace(/\\quad/g,' ').replace(/\\qquad/g,'  ').replace(/\\,/g,' ')
    .replace(/\\!/g,'')    .replace(/\\\\/g,'\n')   .replace(/\\\s/g,' ')
    // Remove remaining LaTeX commands
    .replace(/\\[a-zA-Z]+\*?\{[^}]*\}/g,'').replace(/\\[a-zA-Z]+\*?/g,'')
    .replace(/[{}]/g,'').replace(/&/g,'  ').trim();
}

// ── Parse solution into structured sections ───────────────────
function parseSolution(solution) {
  if (!solution) return [];
  const lines = solution.split('\n');
  const sections = [];

  for (const raw of lines) {
    const line = raw.trim();
    if (!line) { sections.push({ type: 'spacer' }); continue; }

    // Heading: **text:** or **** 
    if (/^\*\*.*\*\*$/.test(line) || /^\*\*[^*]+:\*\*/.test(line)) {
      const text = line.replace(/\*\*/g, '').replace(/:$/, '');
      sections.push({ type: 'heading', text: latexToText(text) });
      continue;
    }

    // Boxed answer: \boxed{...} — checked before generic math blocks since
    // boxed formulas are usually also wrapped in \[ ... \]
    if (line.includes('\\boxed{') || line.includes('جواب نهایی') || line.includes('boxed')) {
      sections.push({ type: 'answer', text: latexToText(line) });
      continue;
    }

    // Display math block: \[ ... \] or standalone formula
    if (line.startsWith('\\[') || line.startsWith('\\begin{')) {
      sections.push({ type: 'math', text: latexToText(line) });
      continue;
    }

    // Step: گام N: or Step N: or N.
    if (/^(گام|مرحله|Step|قدم)\s*[۱-۹\d]/.test(line) || /^\*\*(گام|مرحله|Step)/.test(line)) {
      sections.push({ type: 'step', text: latexToText(line.replace(/\*\*/g, '')) });
      continue;
    }

    // Inline math (contains \[ or common formulas)
    if (line.includes('\\(') || line.includes('\\[') || /[∫∑∏√±×÷αβγδ]/.test(line)) {
      sections.push({ type: 'formula', text: latexToText(line) });
      continue;
    }

    // Regular text
    sections.push({ type: 'text', text: latexToText(line) });
  }

  return sections.filter((s, i, arr) =>
    !(s.type === 'spacer' && arr[i - 1]?.type === 'spacer')
  );
}

// ── Page header / footer helpers ──────────────────────────────
function drawHeader(doc, title) {
  const w = doc.page.width;

  // Green bar
  doc.rect(0, 0, w, 58).fill(COLORS.moss);

  // Logo circle: Σ
  doc.save();
  doc.circle(w - 36, 29, 18).fillOpacity(0.15).fill('#fff');
  doc.restore();
  doc.circle(w - 36, 29, 18).fill(COLORS.mossDark);
  doc.fillColor('#fff').fontSize(16).font('Vazir-Bold').text('Σ', w - 44, 19, { width: 18, align: 'center' });

  // Brand name
  doc.fillColor('#fff').fontSize(11).font('Vazir-Bold')
     .text('Riazi-Yar', 50, 16, { continued: false });
  doc.fillColor('rgba(255,255,255,0.7)').fontSize(8).font('Vazir')
     .text('AI Math Solver', 50, 30);

  // Title
  doc.fillColor('#fff').fontSize(10).font('Vazir')
     .text(shape(title.substring(0, 60)), w / 2, 22, { align: 'center', width: w / 2 - 60 });

  doc.fillColor(COLORS.ink);
}

function drawFooter(doc, pageNum, totalPages) {
  const w  = doc.page.width;
  const y  = doc.page.height - 42;
  const now = new Date().toLocaleDateString('fa-IR', { year:'numeric', month:'long', day:'numeric' });

  doc.save()
     .rect(0, y, w, 42).fill(COLORS.paper)
     .restore();

  doc.rect(0, y, w, 1).fill(COLORS.paperDark);

  // Footer sits inside the bottom margin — temporarily zero it out so
  // pdfkit doesn't treat these coordinates as overflow and silently add blank pages.
  const savedBottom = doc.page.margins.bottom;
  doc.page.margins.bottom = 0;

  doc.fillColor(COLORS.ink3).fontSize(8).font('Vazir')
     .text('riazi-yar.ir', 50, y + 14, { lineBreak: false })
     .text(shape(now), 0, y + 14, { width: w - 50, align: 'right', lineBreak: false });
  if (totalPages > 1) {
    doc.text(`${pageNum} / ${totalPages}`, 0, y + 26, { width: w - 50, align: 'center', lineBreak: false });
  }

  doc.page.margins.bottom = savedBottom;
  doc.fillColor(COLORS.ink);
}

// ── Horizontal divider ────────────────────────────────────────
function hRule(doc, margin, color = COLORS.paperDark) {
  const y = doc.y + 6;
  doc.moveTo(margin, y).lineTo(doc.page.width - margin, y)
     .strokeColor(color).lineWidth(0.5).stroke();
  doc.moveDown(0.4);
}

// ── Main PDF builder ──────────────────────────────────────────
function buildPdf({ query, solution, title = 'راه‌حل ریاضی', author = 'ریاضی‌یار AI', metadata = {} }) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({
      size:    'A4',
      margins: { top: 75, bottom: 55, left: 50, right: 50 },
      info: {
        Title:    title,
        Author:   author,
        Subject:  'Math Solution',
        Creator:  'ریاضی‌یار AI | riazi-yar.ir',
        Producer: 'pdfkit',
        Keywords: metadata.category || 'math',
      },
      autoFirstPage: true,
      bufferPages:   true,
    });

    doc.registerFont('Vazir', FONT_REGULAR);
    doc.registerFont('Vazir-Bold', FONT_BOLD);

    const chunks = [];
    doc.on('data',  c   => chunks.push(c));
    doc.on('end',   ()  => resolve(Buffer.concat(chunks)));
    doc.on('error', err => reject(err));

    const ML = 50; // margin left/right
    const CW = doc.page.width - ML * 2; // content width

    // ── Page 1 header ─────────────────────────────────────────
    drawHeader(doc, title);

    // ── Date + category line ──────────────────────────────────
    const now = new Date().toLocaleDateString('fa-IR', { year:'numeric', month:'long', day:'numeric' });
    const catFa = { calculus:'حساب دیفرانسیل', algebra:'جبر', linear_algebra:'جبر خطی',
      geometry:'هندسه', statistics:'آمار', number_theory:'نظریه اعداد', general:'عمومی' };
    const cat   = catFa[metadata.category] || metadata.category || 'ریاضی';
    const diff  = { beginner:'مقدماتی', intermediate:'متوسط', advanced:'پیشرفته' }[metadata.difficulty] || '';

    doc.fillColor(COLORS.ink3).fontSize(8).font('Vazir')
       .text(shape(`${now}   ·   ${cat}${diff ? '  ·  ' + diff : ''}`), ML, doc.y + 6, { align: 'right', width: CW });
    doc.moveDown(0.6);

    // ── Question box ──────────────────────────────────────────
    if (query) {
      const qText = latexToText(query);
      const qH    = Math.max(50, qText.split('\n').length * 16 + 30);

      doc.roundedRect(ML, doc.y, CW, qH, 8).fill(COLORS.mossBg).stroke(COLORS.moss);

      const qStartY = doc.y - qH;
      doc.fillColor(COLORS.moss).fontSize(9).font('Vazir-Bold')
         .text(shape('سوال'), ML + 12, qStartY + 10, { align: 'right', width: CW - 24 });
      doc.fillColor(COLORS.ink).fontSize(10.5).font('Vazir')
         .text(shape(qText), ML + 12, qStartY + 25, { width: CW - 24, lineGap: 3, align: 'right' });

      doc.y = qStartY + qH + 14;
    }

    // ── Solution sections ─────────────────────────────────────
    doc.fillColor(COLORS.moss).fontSize(11).font('Vazir-Bold')
       .text(shape('راه‌حل'), ML, doc.y, { align: 'right', width: CW });
    doc.moveDown(0.5);
    hRule(doc, ML, COLORS.moss);

    const sections = parseSolution(solution);
    let stepCounter = 0;

    for (const sec of sections) {
      // Check if we need a new page
      if (doc.y > doc.page.height - 120) {
        doc.addPage();
        drawHeader(doc, title);
        doc.y = 80;
      }

      switch (sec.type) {

        case 'heading':
          doc.moveDown(0.4);
          doc.fillColor(COLORS.moss).fontSize(10.5).font('Vazir-Bold')
             .text(shape(sec.text), ML, doc.y, { width: CW, align: 'right' });
          doc.moveDown(0.2);
          break;

        case 'step': {
          stepCounter++;
          doc.moveDown(0.3);
          // Step number circle
          const sx = ML;
          const sy = doc.y;
          doc.circle(sx + 10, sy + 7, 10).fill(COLORS.moss);
          doc.fillColor('#fff').fontSize(8).font('Vazir-Bold')
             .text(String(stepCounter), sx + 4, sy + 2.5, { width: 12, align: 'center' });
          // Step text
          doc.fillColor(COLORS.ink).fontSize(10).font('Vazir-Bold')
             .text(shape(sec.text), sx + 26, sy, { width: CW - 26, align: 'right' });
          doc.moveDown(0.15);
          break;
        }

        case 'math':
        case 'formula': {
          doc.moveDown(0.2);
          const mText = sec.text;
          const mH    = Math.max(30, mText.split('\n').length * 14 + 16);
          const mY    = doc.y;

          doc.roundedRect(ML + 20, mY, CW - 40, mH, 6)
             .fill(COLORS.mathBg).stroke(COLORS.mathBorder);
          doc.fillColor(COLORS.ink).fontSize(11).font('Vazir')
             .text(shape(mText), ML + 28, mY + 8, { width: CW - 56, align: 'center', lineGap: 2 });

          doc.y = mY + mH + 8;
          break;
        }

        case 'answer': {
          doc.moveDown(0.5);
          const aText = sec.text.replace(/جواب نهایی[:\s]*/,'').replace(/^\[|\]$/g,'').trim();
          const aH    = Math.max(42, aText.split('\n').length * 16 + 20);
          const aY    = doc.y;

          // Label
          doc.fillColor(COLORS.answerBorder).fontSize(9).font('Vazir-Bold')
             .text(shape('جواب نهایی'), ML, aY - 2, { align: 'right', width: CW });

          doc.roundedRect(ML, aY + 12, CW, aH, 8)
             .fill(COLORS.answerBg).stroke(COLORS.answerBorder);

          doc.fillColor(COLORS.mossDark).fontSize(13).font('Vazir-Bold')
             .text(shape(aText || sec.text), ML + 12, aY + 12 + (aH - 16) / 2, {
                width: CW - 24, align: 'center',
             });

          doc.y = aY + aH + 22;
          break;
        }

        case 'text': {
          const t = sec.text;
          if (!t.trim()) break;
          doc.fillColor(COLORS.ink2).fontSize(10).font('Vazir')
             .text(shape(t), ML + 4, doc.y, { width: CW - 4, lineGap: 2, align: 'right' });
          doc.moveDown(0.2);
          break;
        }

        case 'spacer':
          doc.moveDown(0.25);
          break;
      }
    }

    // ── Verified badge ────────────────────────────────────────
    if (metadata.verified) {
      doc.moveDown(0.8);
      hRule(doc, ML, COLORS.mossLight);
      doc.fillColor(COLORS.mossLight).fontSize(8).font('Vazir')
         .text(shape('پاسخ تأیید شده توسط موتور نمادین'), ML, doc.y + 4, { align: 'center', width: CW });
    }

    // ── Finalize: add footers to all pages ────────────────────
    const totalPages = doc.bufferedPageRange().count;
    for (let i = 0; i < totalPages; i++) {
      doc.switchToPage(i);
      drawFooter(doc, i + 1, totalPages);
    }

    doc.end();
  });
}

// ════════════════════════════════════════════════════════════
// PDFKitGenerator — drop-in replacement for PDFGenerator
// Matches the same interface as src/latexService.js PDFGenerator
// ════════════════════════════════════════════════════════════
export class PDFKitGenerator {
  constructor({ maxConcurrent = 3, maxFileSizeMB = 15 } = {}) {
    this.maxConcurrent = maxConcurrent;
    this.maxFileSizeMB = maxFileSizeMB;
    this.activeJobs    = 0;
    this.queue         = [];
    this.stats         = { total: 0, errors: 0, cacheHits: 0 };
  }

  // ── Availability check (always true — no external deps) ───
  async isAvailable() {
    return { available: true, version: 'pdfkit@0.19.1', compiler: 'pdfkit (Node.js)' };
  }

  // ── Main generate method (same signature as wkhtmltopdf ver) ─
  async generateFromSolution({ query, solution, title, author, metadata }) {
    if (this.activeJobs >= this.maxConcurrent) {
      return new Promise((resolve, reject) => {
        this.queue.push({ query, solution, title, author, metadata, resolve, reject });
      });
    }
    return this._generate({ query, solution, title, author, metadata });
  }

  async _generate({ query, solution, title = 'راه‌حل ریاضی', author = 'ریاضی‌یار AI', metadata = {} }) {
    this.activeJobs++;
    try {
      const buf = await buildPdf({ query, solution, title, author, metadata });

      const sizeMB = buf.length / 1024 / 1024;
      if (sizeMB > this.maxFileSizeMB) throw new Error(`PDF بیش از حد بزرگ است: ${sizeMB.toFixed(1)}MB`);

      this.stats.total++;
      return buf;

    } catch (err) {
      this.stats.errors++;
      throw new Error(`خطا در ساخت PDF: ${err.message}`);
    } finally {
      this.activeJobs--;
      this._processQueue();
    }
  }

  _processQueue() {
    if (this.queue.length === 0 || this.activeJobs >= this.maxConcurrent) return;
    const job = this.queue.shift();
    this._generate(job).then(job.resolve).catch(job.reject);
  }

  getStats() { return { ...this.stats, activeJobs: this.activeJobs, queued: this.queue.length }; }
}

export default PDFKitGenerator;
