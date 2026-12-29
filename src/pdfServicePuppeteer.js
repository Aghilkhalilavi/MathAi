// src/pdfServicePuppeteer.js
// ════════════════════════════════════════════════════════════════
// PDF Generator با Puppeteer (Chromium headless)
// جایگزین pdfkit — از موتور رندر واقعی مرورگر برای متن فارسی/RTL و KaTeX
// استفاده می‌کند، پس بدون شکستگی/جابه‌جایی حروف یا سرریز باکس‌ها.
// ════════════════════════════════════════════════════════════════

import { createRequire } from 'module';
import path from 'path';
import os from 'os';
import fs from 'fs';
import { fileURLToPath } from 'url';

const require = createRequire(import.meta.url);
const puppeteer = require('puppeteer-core');

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FONT_DIR  = path.join(__dirname, 'assets', 'fonts');
const KATEX_DIR = path.dirname(require.resolve('katex/dist/katex.min.css'));

// Directory where static render assets (katex css/js/fonts, app fonts) are
// staged once, and where per-render HTML files are written. Kept outside
// node_modules so relative file:// asset resolution is stable.
const RENDER_DIR = path.join(os.tmpdir(), 'riazi-yar-pdf-render');

let assetsReady = null;

function copyDirSync(src, dest) {
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, entry.name);
    const d = path.join(dest, entry.name);
    if (entry.isDirectory()) copyDirSync(s, d);
    else fs.copyFileSync(s, d);
  }
}

function ensureAssets() {
  if (assetsReady) return assetsReady;
  assetsReady = (async () => {
    fs.mkdirSync(RENDER_DIR, { recursive: true });

    const katexCssDest = path.join(RENDER_DIR, 'katex.min.css');
    if (!fs.existsSync(katexCssDest)) fs.copyFileSync(path.join(KATEX_DIR, 'katex.min.css'), katexCssDest);

    const katexJsSrc = require.resolve('katex/dist/katex.min.js');
    const katexJsDest = path.join(RENDER_DIR, 'katex.min.js');
    if (!fs.existsSync(katexJsDest)) fs.copyFileSync(katexJsSrc, katexJsDest);

    const autoRenderSrc = require.resolve('katex/dist/contrib/auto-render.min.js');
    const autoRenderDest = path.join(RENDER_DIR, 'auto-render.min.js');
    if (!fs.existsSync(autoRenderDest)) fs.copyFileSync(autoRenderSrc, autoRenderDest);

    const fontsDestDir = path.join(RENDER_DIR, 'fonts');
    if (!fs.existsSync(fontsDestDir)) copyDirSync(path.join(KATEX_DIR, 'fonts'), fontsDestDir);

    for (const f of ['Vazirmatn-Regular.ttf', 'Vazirmatn-Bold.ttf']) {
      const dest = path.join(RENDER_DIR, f);
      if (!fs.existsSync(dest)) fs.copyFileSync(path.join(FONT_DIR, f), dest);
    }
  })();
  return assetsReady;
}

// ── find a system Chrome/Edge install (no bundled-Chromium download) ──
function findBrowserExecutable() {
  if (process.env.PUPPETEER_EXECUTABLE_PATH && fs.existsSync(process.env.PUPPETEER_EXECUTABLE_PATH)) {
    return process.env.PUPPETEER_EXECUTABLE_PATH;
  }
  const candidates = process.platform === 'win32'
    ? [
        'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
        'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
        'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
        'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
      ]
    : process.platform === 'darwin'
    ? [
        '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
        '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
        '/Applications/Chromium.app/Contents/MacOS/Chromium',
      ]
    : [
        '/usr/bin/google-chrome',
        '/usr/bin/google-chrome-stable',
        '/usr/bin/chromium-browser',
        '/usr/bin/chromium',
        '/usr/bin/microsoft-edge',
      ];
  return candidates.find(p => fs.existsSync(p)) || null;
}

// ── escape + light markdown → HTML (bold, paragraphs, line breaks) ────
// KaTeX auto-render handles \[ \] and \( \) delimiters itself, so those
// are left intact in the escaped text.
function escapeHtml(s) {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

// کشف‌شده در تست زنده (بررسی PDF واقعی): مدل اغلب یک بلوکِ کاملِ
// \begin{align*}...\end{align*} می‌سازد (نه خط‌به‌خط \[ ... \] طبق پرامپت)،
// و \begin{itemize}/\item برای فهرستِ «تأیید و بررسی صحت». چون auto-render
// فقط دنبالِ \[ \] / \( \) می‌گردد (نه محیط‌های خامِ LaTeX)، این بلوک‌ها
// اصلاً رندر نمی‌شدند — عین متنِ خامِ LaTeX (\begin{align*}, \text{...}, &, \\)
// توی PDF چاپ می‌شد، و چون این متنِ مخلوطِ فارسی/LaTeX هیچ ایزوله‌سازیِ bidi
// نداشت (برخلافِ خروجیِ واقعیِ KaTeX که `unicode-bidi: isolate` دارد)، ترتیبِ
// نمایش هم به‌هم می‌ریخت. این دو تابع، بعد از escapeHtml، این محیط‌ها را به
// چیزی قابل‌رندر تبدیل می‌کنند — itemize/enumerate به <ul>/<ol> واقعی
// (چون KaTeX اصلاً محیط‌های ساختاریِ سند را رندر نمی‌کند، نه فقط مسئله‌ی
// delimiter)، و align*/align/equation/gather به همان بلوک با \[ \] دورش تا
// auto-render پیدایش کند.
function convertLatexListsToHtml(escapedText) {
  return escapedText.replace(
    /\\begin\{(itemize|enumerate)\}([\s\S]*?)\\end\{\1\}/g,
    (_m, env, body) => {
      const tag = env === 'itemize' ? 'ul' : 'ol';
      const items = body.split(/\\item\b/).map(s => s.trim()).filter(Boolean);
      if (!items.length) return '';
      return `<${tag}>${items.map(it => `<li>${it}</li>`).join('')}</${tag}>`;
    }
  );
}

function wrapBareLatexEnvironments(escapedText) {
  return escapedText.replace(
    /\\begin\{(align\*?|equation\*?|gather\*?)\}[\s\S]*?\\end\{\1\}/g,
    (m) => `\\[ ${m} \\]`
  );
}

// NOTE: line breaks are kept as literal "\n" (rendered via CSS white-space:
// pre-wrap) rather than <br> tags. KaTeX's auto-render walks DOM text nodes
// independently, so a <br> between "\[" and the formula on the next line
// would split them into separate text nodes and the delimiter pair would
// never be detected in the same node.
function markdownToHtml(text) {
  if (!text) return '';
  const escaped = escapeHtml(text);
  const withLists = convertLatexListsToHtml(escaped);
  const withWrappedMath = wrapBareLatexEnvironments(withLists);
  // مدل گاهی به‌جای **bold** مارک‌داون، دستورِ \textbf{...} خودِ LaTeX رو
  // می‌سازه — بدون این تبدیل، هم بولد نمی‌شد و هم چون یک دستورِ LTR-ایِ
  // بدون ایزوله‌سازی وسطِ جریانِ RTL فارسی می‌موند، آکولادِ بسته‌ش با
  // mirroring دوطرفه‌ی یونیکد برعکس (شبیهِ آکولادِ باز) نمایش داده می‌شد
  // مدل گاهی «### Step ...» (هدینگِ مارک‌داون) یا «*Proof:*» (ایتالیکِ تک‌ستاره)
  // هم می‌نویسد — بدون این دو تبدیل، عینِ متنِ خام («###»، «*») چاپ می‌شد
  const withHeadings = withWrappedMath.replace(/^#{1,6}\s+(.+)$/gm, '<strong>$1</strong>');
  const withLatexBold = withHeadings.replace(/\\textbf\{([^{}]*)\}/g, '<strong>$1</strong>');
  const withBold = withLatexBold
    .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[^*])\*([^*\n]+)\*(?!\*)/g, '$1<em>$2</em>');
  const paragraphs = withBold.split(/\n{2,}/).map(p => p.trim()).filter(Boolean);
  return paragraphs.map(p => `<p>${p}</p>`).join('\n');
}

const CAT_FA = {
  calculus: 'حساب دیفرانسیل', algebra: 'جبر', linear_algebra: 'جبر خطی',
  geometry: 'هندسه', statistics: 'آمار', number_theory: 'نظریه اعداد', general: 'عمومی',
};
const DIFF_FA = { beginner: 'مقدماتی', intermediate: 'متوسط', advanced: 'پیشرفته' };

function buildHtml({ query, solution, title, author, metadata = {} }) {
  const now = new Date().toLocaleDateString('fa-IR', { year: 'numeric', month: 'long', day: 'numeric' });
  const cat = CAT_FA[metadata.category] || metadata.category || 'ریاضی';
  const diff = DIFF_FA[metadata.difficulty] || '';

  return `<!DOCTYPE html>
<html lang="fa" dir="rtl">
<head>
<meta charset="utf-8">
<link rel="stylesheet" href="katex.min.css">
<style>
  @font-face { font-family: 'Vazirmatn'; src: url('Vazirmatn-Regular.ttf') format('truetype'); font-weight: 400; }
  @font-face { font-family: 'Vazirmatn'; src: url('Vazirmatn-Bold.ttf') format('truetype'); font-weight: 700; }
  * { box-sizing: border-box; }
  body {
    font-family: 'Vazirmatn', sans-serif;
    direction: rtl;
    color: #141811;
    margin: 0;
    padding: 0;
    font-size: 13px;
    line-height: 1.9;
  }
  .header {
    background: #1a5c3a;
    color: #fff;
    padding: 18px 28px;
    display: flex;
    justify-content: space-between;
    align-items: center;
  }
  .header .brand { font-weight: 700; font-size: 15px; }
  .header .brand small { display: block; font-weight: 400; font-size: 10px; opacity: .75; }
  .header .title { font-size: 12px; opacity: .9; max-width: 55%; text-align: center; }
  .content { padding: 22px 28px; }
  .meta-line { color: #6e7570; font-size: 10.5px; text-align: left; margin-bottom: 10px; }
  .question-box {
    background: #e8f5e9;
    border: 1px solid #1a5c3a;
    border-radius: 8px;
    padding: 12px 16px;
    margin-bottom: 18px;
  }
  .question-box .label { color: #1a5c3a; font-weight: 700; font-size: 11px; margin-bottom: 6px; }
  .solution-title {
    color: #1a5c3a;
    font-weight: 700;
    font-size: 14px;
    border-bottom: 2px solid #1a5c3a;
    padding-bottom: 6px;
    margin-bottom: 14px;
  }
  .solution p { margin: 0 0 10px; white-space: pre-wrap; }
  .solution strong { color: #1a5c3a; }
  /* Math must always render left-to-right regardless of the surrounding
     RTL page direction, otherwise the browser's bidi algorithm reorders
     KaTeX's absolutely-positioned sub-elements and the equation reads
     backwards (e.g. "0 = 6 + 5x - x^2" instead of "x^2 - 5x + 6 = 0"). */
  .katex, .katex-display { direction: ltr; unicode-bidi: isolate; }
  .katex .text { unicode-bidi: isolate; }
  .katex-display { margin: 10px 0; }
  .katex-display > .katex {
    background: #f0f4f8;
    border: 1px solid #c9d8e8;
    border-radius: 6px;
    padding: 10px 14px;
    display: block;
  }
  .verified-badge {
    margin-top: 16px;
    padding-top: 10px;
    border-top: 1px solid #b7e4c7;
    color: #52b788;
    font-size: 10px;
    text-align: center;
  }
  .footer {
    position: fixed;
    bottom: 0; left: 0; right: 0;
    font-size: 9px;
    color: #6e7570;
    padding: 8px 28px;
    border-top: 1px solid #e4e0d2;
    display: flex;
    justify-content: space-between;
  }
</style>
</head>
<body>
  <div class="header">
    <div class="brand">Riazi-Yar<small>AI Math Solver</small></div>
    <div class="title">${escapeHtml((title || '').slice(0, 60))}</div>
  </div>
  <div class="content">
    <div class="meta-line">${escapeHtml(now)} &nbsp;·&nbsp; ${escapeHtml(cat)}${diff ? ' &nbsp;·&nbsp; ' + escapeHtml(diff) : ''}</div>
    ${query ? `<div class="question-box"><div class="label">سوال</div><div dir="auto">${markdownToHtml(query)}</div></div>` : ''}
    <div class="solution-title">راه‌حل</div>
    <div class="solution">${markdownToHtml(solution)}</div>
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
      ],
      throwOnError: false,
    });
  </script>
</body>
</html>`;
}

export class PuppeteerPDFGenerator {
  constructor({ maxConcurrent = 3, maxFileSizeMB = 15 } = {}) {
    this.maxConcurrent = maxConcurrent;
    this.maxFileSizeMB = maxFileSizeMB;
    this.activeJobs = 0;
    this.queue = [];
    this.stats = { total: 0, errors: 0 };
    this.executablePath = findBrowserExecutable();
    this.browserPromise = null;
  }

  async isAvailable() {
    if (!this.executablePath) return { available: false, reason: 'no Chrome/Edge executable found' };
    return { available: true, version: 'puppeteer-core (system Chrome)', compiler: this.executablePath };
  }

  async _getBrowser() {
    if (!this.browserPromise) {
      this.browserPromise = puppeteer.launch({
        executablePath: this.executablePath,
        headless: true,
        args: ['--no-sandbox', '--disable-setuid-sandbox'],
      });
    }
    return this.browserPromise;
  }

  async generateFromSolution({ query, solution, title, author, metadata }) {
    if (this.activeJobs >= this.maxConcurrent) {
      return new Promise((resolve, reject) => {
        this.queue.push({ query, solution, title, author, metadata, resolve, reject });
      });
    }
    return this._generate({ query, solution, title, author, metadata });
  }

  async _generate({ query, solution, title = 'راه‌حل ریاضی', author = 'ریاضی‌یار AI', metadata = {} }) {
    if (!this.executablePath) throw new Error('مرورگر Chrome/Edge برای تولید PDF پیدا نشد. لطفاً Chrome یا Edge را نصب کنید.');
    this.activeJobs++;
    let page;
    let htmlPath;
    try {
      await ensureAssets();

      const html = buildHtml({ query, solution, title, author, metadata });
      htmlPath = path.join(RENDER_DIR, `render-${Date.now()}-${Math.random().toString(36).slice(2)}.html`);
      fs.writeFileSync(htmlPath, html, 'utf8');

      const browser = await this._getBrowser();
      page = await browser.newPage();
      await page.goto('file:///' + htmlPath.replace(/\\/g, '/'), { waitUntil: 'networkidle0', timeout: 30000 });
      await page.evaluate(() => document.fonts.ready);

      const buf = Buffer.from(await page.pdf({
        format: 'A4',
        printBackground: true,
        margin: { top: '0mm', bottom: '14mm', left: '0mm', right: '0mm' },
      }));

      const sizeMB = buf.length / 1024 / 1024;
      if (sizeMB > this.maxFileSizeMB) throw new Error(`PDF بیش از حد بزرگ است: ${sizeMB.toFixed(1)}MB`);

      this.stats.total++;
      return buf;
    } catch (err) {
      this.stats.errors++;
      const errMsg = err.message || 'نامشخص';
      if (errMsg.includes('timeout') || errMsg.includes('Timeout')) {
        throw new Error('ساخت PDF زمان‌بر شد — لطفاً دوباره تلاش کنید');
      }
      throw new Error(`خطا در ساخت PDF: ${errMsg}`);
    } finally {
      if (page) await page.close().catch(() => {});
      if (htmlPath) fs.unlink(htmlPath, () => {});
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

  async close() {
    if (this.browserPromise) {
      const browser = await this.browserPromise;
      await browser.close().catch(() => {});
    }
  }
}

export default PuppeteerPDFGenerator;
