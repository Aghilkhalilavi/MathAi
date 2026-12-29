// src/services/enhancedPdfService.js
// ════════════════════════════════════════════════════════════════
// Enhanced PDF Service with Plotly Graphs & Math.js Integration
// Combines Puppeteer PDF generation with Plotly visualizations
// ════════════════════════════════════════════════════════════════

import { createRequire } from 'module';
import path from 'path';
import os from 'os';
import fs from 'fs';
import { fileURLToPath } from 'url';
import { extractTriangleSvg } from './geometryService.js';

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));

const puppeteer = require('puppeteer-core');
const math = require('mathjs');

const FONT_DIR = path.join(__dirname, '..', 'assets', 'fonts');
const RENDER_DIR = path.join(os.tmpdir(), 'riazi-yar-enhanced-pdf');
const KATEX_DIST = path.join(__dirname, '..', '..', 'node_modules', 'katex', 'dist');
const PLOTLY_SRC = path.join(__dirname, '..', '..', 'node_modules', 'plotly.js-dist-min', 'plotly.min.js');

let assetsReady = null;

// پیدا شد ۲۰۲۶-۰۹-۰۴ در بررسیِ کلیِ باگ‌هایِ PDF/LaTeX: قبلاً KaTeX (CSS+JS+
// auto-render) و Plotly از CDNِ خارجی (cdn.jsdelivr.net، cdn.plot.ly) لود
// می‌شدن — یعنی تولیدِ هر PDF به دسترسیِ اینترنتِ همون لحظه وابسته بود؛ روی
// همین ماشین که خودِ تلگرام هم بدونِ پراکسی مسدوده، این یعنی یک نقطه‌ی
// شکستِ نامرئی و متناوب برایِ کلِ خروجیِ PDF (وب + هر دو ربات). هر دو
// پکیج از قبل به‌عنوانِ dependency نصب بودن (katex، plotly.js-dist-min) —
// همینجا محلی کپی می‌شن (دقیقاً همون الگویِ فونتِ وزیرمتن)، هیچ درخواستِ
// شبکه‌ای در مسیرِ رندرِ PDF باقی نمی‌مونه
function ensureDir() {
  if (assetsReady) return assetsReady;
  assetsReady = (async () => {
    fs.mkdirSync(RENDER_DIR, { recursive: true });
    fs.mkdirSync(path.join(RENDER_DIR, 'fonts'), { recursive: true });
    for (const f of ['Vazirmatn-Regular.ttf', 'Vazirmatn-Bold.ttf']) {
      const dest = path.join(RENDER_DIR, f);
      if (!fs.existsSync(dest)) {
        const src = path.join(FONT_DIR, f);
        if (fs.existsSync(src)) fs.copyFileSync(src, dest);
      }
    }
    const copyIfMissing = (src, dest) => {
      if (!fs.existsSync(dest) && fs.existsSync(src)) fs.copyFileSync(src, dest);
    };
    copyIfMissing(path.join(KATEX_DIST, 'katex.min.css'), path.join(RENDER_DIR, 'katex.min.css'));
    copyIfMissing(path.join(KATEX_DIST, 'katex.min.js'), path.join(RENDER_DIR, 'katex.min.js'));
    copyIfMissing(path.join(KATEX_DIST, 'contrib', 'auto-render.min.js'), path.join(RENDER_DIR, 'auto-render.min.js'));
    copyIfMissing(PLOTLY_SRC, path.join(RENDER_DIR, 'plotly.min.js'));
    try {
      for (const f of fs.readdirSync(path.join(KATEX_DIST, 'fonts'))) {
        copyIfMissing(path.join(KATEX_DIST, 'fonts', f), path.join(RENDER_DIR, 'fonts', f));
      }
    } catch {}
  })();
  return assetsReady;
}

// ── Find system Chrome/Edge ────────────────────────────────────
function findBrowser() {
  if (process.env.PUPPETEER_EXECUTABLE_PATH && fs.existsSync(process.env.PUPPETEER_EXECUTABLE_PATH)) {
    return process.env.PUPPETEER_EXECUTABLE_PATH;
  }
  const candidates = process.platform === 'win32'
    ? [
        'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
        'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
        'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
      ]
    : process.platform === 'darwin'
    ? ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome']
    : ['/usr/bin/google-chrome', '/usr/bin/chromium'];
  
  return candidates.find(p => fs.existsSync(p)) || null;
}

// Optional Steel cloud browser: keep the local launch when STEEL_API_KEY is empty.
async function launchOnSteel(launchLocal, connect) {
  const key = process.env.STEEL_API_KEY?.trim()
  if (!key) return launchLocal()
  const { default: Steel } = await import('steel-sdk')
  const steel = new Steel({ steelAPIKey: key, maxRetries: 0 })
  const session = await steel.sessions.create({ timeout: 900000, inactivityTimeout: 300000 }, { maxRetries: 0 })
  const release = () => steel.sessions.release(session.id)
  try {
    const b = await connect(session.websocketUrl)
    let closed = false
    return Object.assign(b, {close: async () => {
      if (closed) return
      closed = true
      try { await b.disconnect() } finally { await release() }
    }})
  } catch {
    await release()
    throw new Error('Steel connection failed')
  }
}

// ── Math expression evaluation for graphing ────────────────────
function evaluateExpression(expr, x) {
  try {
    const node = math.parse(expr);
    const compiled = node.compile();
    return compiled.evaluate({ x });
  } catch {
    return NaN;
  }
}

// ── Generate plot data ─────────────────────────────────────────
function generatePlotData(expression, xMin = -10, xMax = 10, steps = 200) {
  const xValues = [];
  const yValues = [];
  const step = (xMax - xMin) / steps;
  
  for (let i = 0; i <= steps; i++) {
    const x = xMin + i * step;
    const y = evaluateExpression(expression, x);
    xValues.push(Math.round(x * 1000) / 1000);
    yValues.push(isFinite(y) ? Math.round(y * 1000) / 1000 : null);
  }
  
  return { x: xValues, y: yValues };
}

// ── Build enhanced HTML with Plotly graph ──────────────────────
function buildEnhancedHtml({ query, solution, title, author, metadata = {}, graphData = null, geometrySvg = null }) {
  const now = new Date().toLocaleDateString('fa-IR', { year: 'numeric', month: 'long', day: 'numeric' });
  const catFa = {
    calculus: 'حساب دیفرانسیل', algebra: 'جبر', linear_algebra: 'جبر خطی',
    geometry: 'هندسه', statistics: 'آمار', number_theory: 'نظریه اعداد', general: 'عمومی',
  };
  const cat = catFa[metadata.category] || metadata.category || 'ریاضی';
  const diff = { beginner: 'مقدماتی', intermediate: 'متوسط', advanced: 'پیشرفته' }[metadata.difficulty] || '';

  // Build graph section if data provided
  let graphSection = '';
  if (graphData && graphData.traces && graphData.traces.length > 0) {
    graphSection = `
    <div class="graph-container">
      <div class="graph-title">نمودار تابع</div>
      <div id="plotly-graph"></div>
    </div>
    <script src="plotly.min.js"></script>
    <script>
      const traces = ${JSON.stringify(graphData.traces)};
      const layout = {
        xaxis: { title: '${graphData.xLabel || 'x'}', gridcolor: '#e0e0e0', zerolinecolor: '#333' },
        yaxis: { title: '${graphData.yLabel || 'y'}', gridcolor: '#e0e0e0', zerolinecolor: '#333' },
        paper_bgcolor: '#ffffff',
        plot_bgcolor: '#f8f9fa',
        margin: { t: 30, r: 20, b: 40, l: 50 },
        showlegend: traces.length > 1,
        legend: { font: { size: 10 } }
      };
      const config = { responsive: true, displayModeBar: false, staticPlot: true };
      Plotly.newPlot('plotly-graph', traces, layout, config);
    </script>`;
  }

  // شکلِ مثلث (SVG) — اگه استخراج/حل موفق بود؛ fail-open (geometrySvg می‌تونه null باشه)
  let geometrySection = '';
  if (geometrySvg) {
    geometrySection = `
    <div class="graph-container">
      <div class="graph-title">شکلِ مسئله</div>
      <div style="display:flex;justify-content:center">${geometrySvg}</div>
    </div>`;
  }

  return `<!DOCTYPE html>
<html lang="fa" dir="rtl">
<head>
<meta charset="utf-8">
<link rel="stylesheet" href="katex.min.css">
<style>
  @font-face { font-family: 'Vazirmatn'; src: url('Vazirmatn-Regular.ttf') format('truetype'); font-weight: 400; }
  @font-face { font-family: 'Vazirmatn'; src: url('Vazirmatn-Bold.ttf') format('truetype'); font-weight: 700; }
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body {
    font-family: 'Vazirmatn', 'Segoe UI', sans-serif;
    direction: rtl;
    color: #1a1a2e;
    background: #ffffff;
    font-size: 13px;
    line-height: 1.8;
  }
  
  /* Header */
  .header {
    background: linear-gradient(135deg, #1a5c3a 0%, #0f4329 100%);
    color: #fff;
    padding: 24px 32px;
    display: flex;
    justify-content: space-between;
    align-items: center;
    box-shadow: 0 4px 12px rgba(0,0,0,0.15);
  }
  .header .brand {
    font-weight: 700;
    font-size: 18px;
    display: flex;
    align-items: center;
    gap: 12px;
  }
  .header .brand .logo {
    width: 40px;
    height: 40px;
    background: rgba(255,255,255,0.2);
    border-radius: 10px;
    display: flex;
    align-items: center;
    justify-content: center;
    font-size: 20px;
    font-weight: 700;
  }
  .header .brand small {
    display: block;
    font-weight: 400;
    font-size: 11px;
    opacity: 0.8;
    margin-top: 2px;
  }
  .header .title {
    font-size: 13px;
    opacity: 0.95;
    max-width: 50%;
    text-align: center;
    background: rgba(255,255,255,0.15);
    padding: 8px 16px;
    border-radius: 8px;
  }
  
  /* Content */
  .content {
    padding: 28px 36px;
    max-width: 800px;
    margin: 0 auto;
  }
  
  /* Meta line */
  .meta-line {
    color: #6b7280;
    font-size: 11px;
    text-align: left;
    margin-bottom: 16px;
    padding-bottom: 12px;
    border-bottom: 1px solid #e5e7eb;
  }
  
  /* Question box */
  .question-box {
    background: linear-gradient(135deg, #ecfdf5 0%, #d1fae5 100%);
    border: 2px solid #10b981;
    border-radius: 12px;
    padding: 16px 20px;
    margin-bottom: 20px;
    position: relative;
  }
  .question-box::before {
    content: '❓';
    position: absolute;
    top: -12px;
    right: 16px;
    background: #fff;
    padding: 0 8px;
    font-size: 16px;
  }
  .question-box .label {
    color: #059669;
    font-weight: 700;
    font-size: 12px;
    margin-bottom: 8px;
  }
  
  /* Solution section */
  .solution-title {
    color: #1a5c3a;
    font-weight: 700;
    font-size: 16px;
    border-bottom: 3px solid #1a5c3a;
    padding-bottom: 8px;
    margin-bottom: 16px;
    display: flex;
    align-items: center;
    gap: 8px;
  }
  .solution-title::before {
    content: '📝';
    font-size: 18px;
  }
  
  /* Steps */
  .solution p {
    margin: 0 0 12px;
    white-space: pre-wrap;
  }
  .solution strong {
    color: #1a5c3a;
    font-weight: 700;
  }
  .solution .md-heading {
    color: #1a5c3a;
    font-weight: 700;
    font-size: 14px;
    margin: 18px 0 8px;
  }
  .solution hr.md-hr {
    border: none;
    border-top: 1px dashed #c9d8e8;
    margin: 14px 0;
  }
  .solution ul, .solution ol {
    margin: 0 0 12px;
    padding-inline-start: 22px;
  }
  .solution li {
    margin-bottom: 6px;
  }
  .solution table.md-table {
    border-collapse: collapse;
    width: 100%;
    margin: 4px 0 14px;
    font-size: 12px;
  }
  .solution table.md-table th, .solution table.md-table td {
    border: 1px solid #c9d8e8;
    padding: 6px 10px;
    text-align: center;
  }
  .solution table.md-table th {
    background: #f0f4f8;
    color: #1a5c3a;
    font-weight: 700;
  }
  
  /* Math display */
  .katex, .katex-display { direction: ltr; unicode-bidi: isolate; }
  .katex .text { unicode-bidi: isolate; }
  .katex-display {
    margin: 14px 0;
    padding: 12px 16px;
    background: #f0f4f8;
    border: 1px solid #c9d8e8;
    border-radius: 8px;
    border-right: 4px solid #1a5c3a;
  }
  .katex-display > .katex {
    display: block;
    text-align: center;
  }
  
  /* Graph container */
  .graph-container {
    margin: 20px 0;
    padding: 16px;
    background: #f8fafc;
    border: 1px solid #e2e8f0;
    border-radius: 12px;
  }
  .graph-title {
    color: #1a5c3a;
    font-weight: 700;
    font-size: 13px;
    margin-bottom: 12px;
    text-align: center;
  }
  #plotly-graph {
    width: 100%;
    height: 350px;
  }
  
  /* Verified badge */
  .verified-badge {
    margin-top: 20px;
    padding: 12px 16px;
    background: linear-gradient(135deg, #ecfdf5 0%, #d1fae5 100%);
    border: 1px solid #10b981;
    border-radius: 8px;
    color: #059669;
    font-size: 11px;
    text-align: center;
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 8px;
  }
  .verified-badge::before {
    content: '✅';
    font-size: 14px;
  }
  
  /* Footer */
  .footer {
    position: fixed;
    bottom: 0;
    left: 0;
    right: 0;
    font-size: 9px;
    color: #6b7280;
    padding: 10px 36px;
    border-top: 1px solid #e5e7eb;
    display: flex;
    justify-content: space-between;
    background: #f9fafb;
  }
</style>
</head>
<body>
  <div class="header">
    <div class="brand">
      <div class="logo">Σ</div>
      <div>
        ریاضی‌یار
        <small>AI Math Solver</small>
      </div>
    </div>
    <div class="title">${escapeHtml((title || '').slice(0, 60))}</div>
  </div>
  
  <div class="content">
    <div class="meta-line">${escapeHtml(now)} &nbsp;·&nbsp; ${escapeHtml(cat)}${diff ? ' &nbsp;·&nbsp; ' + escapeHtml(diff) : ''}</div>
    
    ${query ? `<div class="question-box"><div class="label">سوال</div><div dir="auto">${markdownToHtml(query)}</div></div>` : ''}
    
    <div class="solution-title">راه‌حل</div>
    <div class="solution">${markdownToHtml(solution)}</div>
    
    ${graphSection}
    ${geometrySection}

    ${metadata.verified ? '<div class="verified-badge">پاسخ تأیید شده توسط موتور نمادین</div>' : ''}
  </div>
  
  <div class="footer">
    <span>riazi-yar.ir</span>
    <span>${escapeHtml(author || '')}</span>
  </div>
  
  <script src="katex.min.js"></script>
  <script src="auto-render.min.js"></script>
  <script>
    renderMathInElement(document.body, {
      delimiters: [
        { left: '\\\\[', right: '\\\\]', display: true },
        { left: '\\\\(', right: '\\\\)', display: false },
        { left: '\\\\begin{align*}', right: '\\\\end{align*}', display: true },
        { left: '\\\\begin{align}', right: '\\\\end{align}', display: true },
        { left: '\\\\begin{aligned}', right: '\\\\end{aligned}', display: true },
      ],
      throwOnError: false,
    });
  </script>
</body>
</html>`;
}

// ── Helper functions ───────────────────────────────────────────
// جداسازیِ دوطرفه (bidi) برایِ متنِ فارسیِ حاویِ بازه‌هایِ لاتین/ریاضی —
// dir="auto" روی کلِ باکسِ سوال، جهتِ راست‌به‌چپ را برایِ کلِ متن انتخاب می‌کند
// (چون اولین کاراکترِ قوی معمولاً فارسی است)، و بدونِ ایزوله‌سازیِ صریح،
// بازه‌هایِ لاتینِ داخلش (مثلِ "f(x) = x^2 + 3x") توسطِ الگوریتمِ بایدیِ
// یونیکد به‌هم‌ریخته نمایش داده می‌شوند (مثلاً "x3 + 2^x) = x(f"). دورِ هر
// بازه‌ی پیوسته‌ی غیرِعربی/فارسی، نشانه‌هایِ ایزوله‌یِ یونیکد (U+2066…U+2069)
// می‌گذاریم تا جهتِ آن بازه مستقل از متنِ اطرافش رندر شود ──
function isolateLatinRuns(text) {
  if (!text) return text;
  return String(text).replace(/[^؀-ۿ‌‏]+/g, m => `⁦${m}⁩`);
}

function escapeHtml(s) {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

// escape + بولدِ **...** + ایزوله‌سازیِ بازه‌هایِ لاتین/عددی (فرمول، شماره‌ی
// مرحله و…) — هرجا متنِ خامِ خط اضافه می‌شود از همینجا رد می‌شود، نه فقط
// جعبه‌ی سوال؛ بدونِ این، مثلاً شماره‌گذاریِ لاتینِ اثبات‌ها («1.», «2.») که
// AI (نه ما) داخلِ متنِ آزاد می‌نویسد، توسطِ الگوریتمِ بایدیِ RTL معکوس
// می‌شود («.1», «.2») — دیده شد ۲۰۲۶-۰۹-۰۵ در یک PDFِ واقعی
function inlineFormat(text) {
  const escaped = escapeHtml(isolateLatinRuns(text));
  return escaped
    // مدل گاهی به‌جای **bold**/*italic* مارک‌داون، دستورِ خامِ LaTeX خودش
    // (\textbf{}/\textit{}) رو می‌سازه — این‌ها را auto-render رندر نمی‌کند
    // (دستورِ متنیِ سند است، نه ریاضی)، پس بدونِ این تبدیل عینِ متنِ خام
    // چاپ می‌شدند (همون الگویی که قبلاً فقط در pdfServicePuppeteer.js —
    // ژنراتورِ پشتیبان که عملاً استفاده نمی‌شود — فیکس شده بود، نه اینجا
    // که واقعاً موتورِ فعالِ PDF است)
    .replace(/\\textbf\{([^{}]*)\}/g, '<strong>$1</strong>')
    .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
    .replace(/\\textit\{([^{}]*)\}/g, '<em>$1</em>')
    .replace(/(^|[^*])\*([^*\n]+)\*(?!\*)/g, '$1<em>$2</em>');
}

// پیدا شد ۲۰۲۶-۰۹-۰۵ در بررسیِ یک PDFِ واقعی: خروجیِ AI معمولاً Markdown
// کامل است (####عنوان، --- به‌عنوانِ جداکننده، فهرستِ خط‌تیره/شماره‌دار) ولی
// نسخه‌ی قبلیِ این تابع فقط **بولد** و پاراگراف‌بندی را می‌فهمید — یعنی
// «### گام ۱» و «---» عیناً به‌صورتِ متنِ خامِ «###»/«---» توی PDF چاپ
// می‌شدند. حالا خط‌به‌خط پارس می‌شود: تیتر (#..######)، خط‌جداکننده (---)،
// فهرستِ نقطه‌ای (- ) و فهرستِ شماره‌دار (1. )
function markdownToHtml(text) {
  if (!text) return '';
  const lines = String(text).split('\n');
  const blocks = [];
  let paragraph = [];
  let list = null; // { type: 'ul'|'ol', items: [] }

  const flushParagraph = () => {
    if (paragraph.length) {
      blocks.push(`<p>${inlineFormat(paragraph.join('\n'))}</p>`);
      paragraph = [];
    }
  };
  const flushList = () => {
    if (list) {
      blocks.push(`<${list.type}>${list.items.map(i => `<li>${inlineFormat(i)}</li>`).join('')}</${list.type}>`);
      list = null;
    }
  };

  for (let i = 0; i < lines.length; i++) {
    const rawLine = lines[i];
    const line = rawLine.trim();
    if (!line) { flushParagraph(); flushList(); continue; }

    // \begin{itemize}/\begin{enumerate} — مدل گاهی به‌جای فهرستِ مارک‌داون،
    // فهرستِ ساختاریِ خودِ LaTeX می‌سازد؛ KaTeX (چه با delimiterِ \[ \] چه
    // بدون آن) این محیط‌ها را اصلاً رندر نمی‌کند چون ریاضی نیستند — دستی به
    // <ul>/<ol> واقعی تبدیل می‌شوند (همون فیکسِ pdfServicePuppeteer.js)
    const envMatch = line.match(/^\\begin\{(itemize|enumerate)\}$/);
    if (envMatch) {
      flushParagraph(); flushList();
      const tag = envMatch[1] === 'itemize' ? 'ul' : 'ol';
      const endRe = new RegExp(`^\\\\end\\{${envMatch[1]}\\}$`);
      const itemLines = [];
      i++;
      while (i < lines.length && !endRe.test(lines[i].trim())) { itemLines.push(lines[i]); i++; }
      const items = itemLines.join('\n').split(/\\item\b/).map(s => s.trim()).filter(Boolean);
      if (items.length) blocks.push(`<${tag}>${items.map(it => `<li>${inlineFormat(it)}</li>`).join('')}</${tag}>`);
      continue;
    }

    // جدولِ مارک‌داون (| a | b |\n|---|---|\n| ... |) — بعدِ اضافه‌شدنِ
    // دستورالعملِ «جدولِ روشِ جایگزین» (Elicit-style) به پرامپتِ solve، مدل
    // این سینتکس رو تولید می‌کنه؛ بدونِ این پارس، عیناً چاپ می‌شد — همون
    // کلاسِ باگی که برایِ ###/--- قبلاً فیکس شد
    const tableHeaderMatch = line.match(/^\|(.+)\|$/);
    if (tableHeaderMatch && lines[i + 1] && /^\|[\s:|-]+\|$/.test(lines[i + 1].trim())) {
      flushParagraph(); flushList();
      const headerCells = tableHeaderMatch[1].split('|').map(c => c.trim());
      const rows = [];
      i += 2; // رد شدن از خطِ هدر و خطِ جداکننده‌ی |---|
      while (i < lines.length && /^\|(.+)\|$/.test(lines[i].trim())) {
        rows.push(lines[i].trim().match(/^\|(.+)\|$/)[1].split('|').map(c => c.trim()));
        i++;
      }
      i--; // برخلافِ itemize، خطِ توقف اینجا محتوایِ واقعیه (نه یه delimiterِ دورریختنی)، پس نباید بی‌پردازش رد بشه
      const theadHtml = `<thead><tr>${headerCells.map(c => `<th>${inlineFormat(c)}</th>`).join('')}</tr></thead>`;
      const tbodyHtml = rows.length ? `<tbody>${rows.map(r => `<tr>${r.map(c => `<td>${inlineFormat(c)}</td>`).join('')}</tr>`).join('')}</tbody>` : '';
      blocks.push(`<table class="md-table">${theadHtml}${tbodyHtml}</table>`);
      continue;
    }

    const headerMatch = line.match(/^#{1,6}\s+(.+)$/);
    if (headerMatch) {
      flushParagraph(); flushList();
      blocks.push(`<div class="md-heading">${inlineFormat(headerMatch[1])}</div>`);
      continue;
    }

    if (/^-{3,}$/.test(line)) {
      flushParagraph(); flushList();
      blocks.push('<hr class="md-hr">');
      continue;
    }

    const ulMatch = line.match(/^[-*]\s+(.+)$/);
    if (ulMatch) {
      flushParagraph();
      if (!list || list.type !== 'ul') { flushList(); list = { type: 'ul', items: [] }; }
      list.items.push(ulMatch[1]);
      continue;
    }

    // مدل گاهی به‌جایِ ارقامِ لاتین، از ارقامِ فارسی (۱، ۲، …) برایِ
    // شماره‌گذاری استفاده می‌کند («۱. متن») — دیده شد ۲۰۲۶-۰۹-۰۵ در یک PDFِ
    // واقعی: چون ارقامِ فارسی در محدوده‌ی یونیکدِ فارسی هستند، isolateLatinRuns
    // آن‌ها را دست‌نخورده می‌گذارد ولی نقطه‌ی بعدشان را جدا ایزوله می‌کند —
    // نتیجه یک نقطه‌ی جابه‌جاشده («۱ .متن») است؛ با تبدیلِ این خط به <ol>
    // واقعی (مثلِ شماره‌گذاریِ لاتین)، مرورگر خودش نشانه‌ی فهرست را درست
    // می‌چیند، نه اینکه رشته‌ی خام از الگوریتمِ بایدی رد شود
    const olMatch = line.match(/^[\d۰-۹]+[.\)]\s+(.+)$/);
    if (olMatch) {
      flushParagraph();
      if (!list || list.type !== 'ol') { flushList(); list = { type: 'ol', items: [] }; }
      list.items.push(olMatch[1]);
      continue;
    }

    flushList();
    paragraph.push(rawLine);
  }
  flushParagraph();
  flushList();
  return blocks.join('\n');
}

// ════════════════════════════════════════════════════════════════
// EnhancedPDFGenerator — Main export
// ════════════════════════════════════════════════════════════════
export class EnhancedPDFGenerator {
  constructor({ maxConcurrent = 3, maxFileSizeMB = 15 } = {}) {
    this.maxConcurrent = maxConcurrent;
    this.maxFileSizeMB = maxFileSizeMB;
    this.activeJobs = 0;
    this.queue = [];
    this.stats = { total: 0, errors: 0, graphsGenerated: 0 };
    this.executablePath = findBrowser();
    this.browserPromise = null;
  }

  async isAvailable() {
    if (!this.executablePath) return { available: false, reason: 'No Chrome/Edge found' };
    return { available: true, version: 'enhanced-puppeteer', compiler: this.executablePath };
  }

  // ── Main generation method ───────────────────────────────────
  async generateFromSolution({ query, solution, title, author, metadata = {} }) {
    if (this.activeJobs >= this.maxConcurrent) {
      return new Promise((resolve, reject) => {
        this.queue.push({ query, solution, title, author, metadata, resolve, reject });
      });
    }
    return this._generate({ query, solution, title, author, metadata });
  }

  async _generate({ query, solution, title = 'راه‌حل ریاضی', author = 'ریاضی‌یار AI', metadata = {} }) {
    if (!this.executablePath) throw new Error('مرورگر Chrome/Edge یافت نشد');
    this.activeJobs++;
    let page;
    let htmlPath;

    try {
      await ensureDir();

      // ── Try to extract graph data from solution ────────────────
      let graphData = null;
      try {
        graphData = this._extractGraphData(solution, metadata, query);
        if (graphData) this.stats.graphsGenerated++;
      } catch (e) {
        console.warn('[EnhancedPDF] Graph extraction failed:', e.message);
      }

      // ── تلاش برایِ شکلِ مثلث — فقط اگه گرافِ تابع نساخته باشیم (هر دو با
      // هم به‌ندرت معنا دارن)؛ fail-open کاملاً مستقل
      let geometrySvg = null;
      if (!graphData) {
        try { geometrySvg = extractTriangleSvg(`${query || ''}\n${solution || ''}`); }
        catch (e) { console.warn('[EnhancedPDF] Geometry extraction failed:', e.message); }
      }

      // ── Build HTML ────────────────────────────────────────────
      const html = buildEnhancedHtml({ query, solution, title, author, metadata, graphData, geometrySvg });
      htmlPath = path.join(RENDER_DIR, `render-${Date.now()}-${Math.random().toString(36).slice(2)}.html`);
      fs.writeFileSync(htmlPath, html, 'utf8');

      // ── Render PDF ────────────────────────────────────────────
      const browser = await launchOnSteel(
        () => puppeteer.launch({
          executablePath: this.executablePath,
          headless: true,
          args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage'],
        }),
        url => puppeteer.connect({ browserWSEndpoint: url })
      );
      try {
        page = await browser.newPage();
        await page.goto('file:///' + htmlPath.replace(/\\/g, '/'), { waitUntil: 'networkidle0', timeout: 30000 });
        await page.evaluate(() => document.fonts.ready);

        // Wait for Plotly to render if present
        if (graphData) {
          await page.waitForFunction(() => {
            const el = document.getElementById('plotly-graph');
            return el && el.children.length > 0;
          }, { timeout: 5000 }).catch(() => {});
        }

        const buf = Buffer.from(await page.pdf({
          format: 'A4',
          printBackground: true,
          margin: { top: '0mm', bottom: '14mm', left: '0mm', right: '0mm' },
        }));

        const sizeMB = buf.length / 1024 / 1024;
        if (sizeMB > this.maxFileSizeMB) throw new Error(`PDF بیش از حد بزرگ: ${sizeMB.toFixed(1)}MB`);

        this.stats.total++;
        return buf;

      } finally { await browser.close() }

    } catch (err) {
      this.stats.errors++;
      throw new Error(`خطا در ساخت PDF: ${err.message}`);
    } finally {
      if (page) await page.close().catch(() => {});
      if (htmlPath) fs.unlink(htmlPath, () => {});
      this.activeJobs--;
      this._processQueue();
    }
  }

  // ── تولیدِ عکسِ راه‌حل (برایِ رباتِ تلگرام — چون تلگرام خودش LaTeX رندر
  // نمی‌کند) — همان قالبِ HTMLِ اثبات‌شده‌ی مسیرِ PDF را دوباره‌استفاده می‌کند
  // (بدونِ تکرارِ منطقِ رندر/بیدی که امروز چندبار اصلاح شد)، فقط screenshot
  // می‌گیرد به‌جایِ pdf() — بدونِ صفحه‌بندیِ A4، یک عکسِ تک‌قطعه با ارتفاعِ کامل
  async generateImageFromSolution({ query, solution, title, author, metadata = {} }) {
    if (!this.executablePath) throw new Error('مرورگر Chrome/Edge یافت نشد');
    let page;
    let htmlPath;
    try {
      await ensureDir();

      let graphData = null;
      try { graphData = this._extractGraphData(solution, metadata, query); } catch (e) {
        console.warn('[EnhancedPDF] Graph extraction failed:', e.message);
      }
      let geometrySvg = null;
      if (!graphData) {
        try { geometrySvg = extractTriangleSvg(`${query || ''}\n${solution || ''}`); }
        catch (e) { console.warn('[EnhancedPDF] Geometry extraction failed:', e.message); }
      }

      const html = buildEnhancedHtml({ query, solution, title, author, metadata, graphData, geometrySvg });
      htmlPath = path.join(RENDER_DIR, `render-img-${Date.now()}-${Math.random().toString(36).slice(2)}.html`);
      fs.writeFileSync(htmlPath, html, 'utf8');

      const browser = await launchOnSteel(
        () => puppeteer.launch({
          executablePath: this.executablePath,
          headless: true,
          args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage'],
        }),
        url => puppeteer.connect({ browserWSEndpoint: url })
      );
      try {
        page = await browser.newPage();
        await page.setViewport({ width: 760, height: 900 });
        await page.goto('file:///' + htmlPath.replace(/\\/g, '/'), { waitUntil: 'networkidle0', timeout: 30000 });
        await page.evaluate(() => document.fonts.ready);

        if (graphData) {
          await page.waitForFunction(() => {
            const el = document.getElementById('plotly-graph');
            return el && el.children.length > 0;
          }, { timeout: 5000 }).catch(() => {});
        }

        return Buffer.from(await page.screenshot({ type: 'png', fullPage: true }));
      } finally { await browser.close() }

    } catch (err) {
      throw new Error(`خطا در ساختِ عکسِ راه‌حل: ${err.message}`);
    } finally {
      if (page) await page.close().catch(() => {});
      if (htmlPath) fs.unlink(htmlPath, () => {});
    }
  }

  // ── Normalize Persian/Arabic digits and unicode superscripts ──
  static _normalizeExpr(expr) {
    return expr
      .replace(/\\\[|\\\]|\\\(|\\\)|\$/g, '')
      .replace(/\*\*/g, '')
      .replace(/[۰-۹]/g, d => String(d.charCodeAt(0) - 0x06F0))
      .replace(/[٠-٩]/g, d => String(d.charCodeAt(0) - 0x0660))
      .replace(/[⁰¹²³⁴⁵⁶⁷⁸⁹]/g, d => '^' + '⁰¹²³⁴⁵⁶⁷⁸⁹'.indexOf(d))
      .trim();
  }

  // ── Extract a single clean expression from a clarified query ──
  static _expressionFromQuery(query) {
    if (!query) return null;
    const match = query.match(/(?:f\s*\(\s*x\s*\)|y)\s*=\s*([^\n\\$]+)/i);
    if (!match) return null;
    const expr = EnhancedPDFGenerator._normalizeExpr(match[1]);
    return expr || null;
  }

  // ── Extract graph data, preferring the clarified query over the
  //     free-form solution prose (which is unreliable to parse) ──
  _extractGraphData(solution, metadata, query) {
    const expressions = [];
    const fromQuery = EnhancedPDFGenerator._expressionFromQuery(query);
    if (fromQuery) expressions.push(fromQuery);

    if (expressions.length === 0 && solution) {
      const match = solution.match(/(?:f\s*\(\s*x\s*\)|y)\s*=\s*([^\n\\$]+)/i);
      if (match) {
        const expr = EnhancedPDFGenerator._normalizeExpr(match[1]);
        if (expr) expressions.push(expr);
      }
    }

    if (expressions.length === 0) return null;

    // Generate traces, keeping only ones with at least some finite points
    const colors = ['#1a5c3a', '#dc2626', '#2563eb'];
    const traces = expressions.slice(0, 3).map((expr, i) => {
      try {
        const data = generatePlotData(expr, -10, 10, 200);
        if (!data.y.some(v => v !== null)) return null;
        return {
          x: data.x,
          y: data.y,
          type: 'scatter',
          mode: 'lines',
          line: { color: colors[i], width: 2, shape: 'spline' },
          name: `f${i+1}(x)`,
        };
      } catch {
        return null;
      }
    }).filter(Boolean);

    if (traces.length === 0) return null;

    return {
      traces,
      xLabel: 'x',
      yLabel: 'y',
    };
  }

  _processQueue() {
    if (this.queue.length === 0 || this.activeJobs >= this.maxConcurrent) return;
    const job = this.queue.shift();
    this._generate(job).then(job.resolve).catch(job.reject);
  }

  getStats() { return { ...this.stats, activeJobs: this.activeJobs, queued: this.queue.length }; }

  async close() {
    if (this.browserPromise) {
      const browser = await this.browserPromise;
      await browser.close().catch(() => {});
    }
  }
}

export default EnhancedPDFGenerator;
