'use strict';
/**
 * notebookStudio.js — استودیوی NotebookLM + Gemini در کنسول (قانونِ کاربر ۲۰۲۶-۱۰-۰۷)
 *
 * بر پایهٔ سرورِ REST محلیِ notebooklm-py (پورت ۴۲۱۰) که فقط روی loopback است. تا قبل از این، کنسول فقط
 * «فهرستِ دفترچه/منابع، افزودنِ متن و پرسش» را داشت. این ماژول اضافه می‌کند:
 *   • ساختِ دفترچه و افزودنِ منبع از لینک (وب/یوتیوب)
 *   • تولیدِ خروجی‌هایِ استودیو (گزارش، کوییز، فلش‌کارت، نقشهٔ ذهنی، جدول، صوت، اسلاید، اینفوگرافیک) + وضعیت + دانلود
 *   • پژوهشِ وب (سریع/عمیق) و واردکردنِ منابعِ یافت‌شده
 *   • مقایسهٔ هم‌زمانِ NotebookLM (مبتنی بر منابع) و Gemini (دانشِ عمومی) و داوریِ اختیاریِ Gemini
 * همهٔ مسیرها فقط از همین صفحه (isLocalOrigin)، با اعتبارسنجیِ سخت‌گیرانه؛ هیچ حذفِ دفترچه/منبعی ندارد.
 */
const http = require('http');

const NB_RE = /^[a-f0-9-]{36}$/i;
const ID_RE = /^[A-Za-z0-9_-]{6,80}$/;
const OPT_RE = /^[a-z0-9-]{1,32}$/;
const GENERATE_TYPES = ['audio', 'video', 'slide-deck', 'quiz', 'flashcards', 'infographic', 'data-table', 'mind-map', 'report'];
const DOWNLOAD_TYPES = { audio: ['.m4a'], video: ['.mp4'], 'slide-deck': ['.pdf', '.pptx'], infographic: ['.png'], report: ['.md'], 'mind-map': ['.json'], 'data-table': ['.csv'], quiz: ['.json', '.md', '.html'], flashcards: ['.json', '.md', '.html'] };
const FORMAT_CHOICES = { 'slide-deck': ['pdf', 'pptx'], quiz: ['json', 'markdown', 'html'], flashcards: ['json', 'markdown', 'html'] };
const OPTION_FIELDS = ['report_format', 'audio_format', 'audio_length', 'quantity', 'difficulty', 'video_format', 'style', 'deck_format', 'deck_length', 'orientation', 'detail', 'map_kind'];
const GEMINI_MODELS = new Set(['gemini-3.7-flash', 'gemini-3.6-flash', 'gemini-3.5-flash', 'gemini-3.5-flash-thinking', 'gemini-3.5-flash-thinking-lite', 'gemini-flash-lite']);

module.exports = function createNotebookStudio(deps) {
  const { loadNotebookLmProvider, checkNotebookLmAccount, callHost, bridgeJson, readBody, isLocalOrigin, callGeminiPool, notebookLmError } = deps;
  const rawDownload = deps.rawDownload || defaultRawDownload;

  function defaultRawDownload(provider, route, body, timeoutMs = 180000) {
    return new Promise((resolve, reject) => {
      const u = new URL(provider.baseUrl.replace(/\/+$/, '') + route);
      const payload = JSON.stringify(body);
      const req = http.request({ hostname: u.hostname, port: u.port || undefined, path: u.pathname, method: 'POST', timeout: timeoutMs,
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + provider.token, 'Content-Length': Buffer.byteLength(payload) } }, res => {
        const chunks = []; let size = 0;
        res.on('data', c => { size += c.length; if (size > 300 * 1024 * 1024) { req.destroy(new Error('حجمِ خروجی بیش از حد است')); return; } chunks.push(c); });
        res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
      });
      req.on('timeout', () => req.destroy(new Error('مهلتِ دانلود تمام شد')));
      req.on('error', reject); req.end(payload);
    });
  }

  const bad = (req, res, code, message) => bridgeJson(req, res, code, { success: false, message });
  const parseBody = async req => { try { return JSON.parse((await readBody(req)) || '{}'); } catch { return null; } };
  const str = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

  async function proxy(req, res, provider, method, route, body, timeoutMs = 120000) {
    const r = await callHost(method, route, body, provider.token, provider.baseUrl, timeoutMs);
    return bridgeJson(req, res, r.status || 502, { success: r.status >= 200 && r.status < 300, data: r.data, message: r.status >= 400 ? notebookLmError(r) : undefined });
  }

  async function handle(req, res, url) {
    if (!isLocalOrigin(req)) return bad(req, res, 403, 'مبدأ درخواست مجاز نیست');
    const parts = url.pathname.split('/').filter(Boolean).slice(3);   // بعد از api/notebooklm/studio
    const provider = loadNotebookLmProvider();
    try {
      await checkNotebookLmAccount(provider);
      // ساختِ دفترچه
      if (req.method === 'POST' && parts.length === 1 && parts[0] === 'notebooks') {
        const b = await parseBody(req); const title = b && str(b.title, 160);
        if (!title) return bad(req, res, 400, 'عنوانِ دفترچه لازم است (حداکثر ۱۶۰ نویسه)');
        return proxy(req, res, provider, 'POST', '/v1/notebooks', { title });
      }
      const nb = parts[0], sub = parts[1];
      if (!nb || !NB_RE.test(nb)) return bad(req, res, 400, 'شناسهٔ دفترچه نامعتبر است');
      const base = `/v1/notebooks/${nb}`;

      if (req.method === 'POST' && sub === 'source-url' && parts.length === 2) {
        const b = await parseBody(req); const link = b && str(b.url, 2000);
        let ok = false; try { const p = new URL(link); ok = ['http:', 'https:'].includes(p.protocol) && !p.username && !p.password && p.hostname.includes('.'); } catch {}
        if (!ok) return bad(req, res, 400, 'لینک باید http(s) معتبر و بدونِ نام‌کاربری/رمز باشد');
        return proxy(req, res, provider, 'POST', `${base}/sources/url`, { url: link });
      }
      if (req.method === 'GET' && sub === 'artifacts' && parts.length === 2) return proxy(req, res, provider, 'GET', `${base}/artifacts`);
      if (req.method === 'POST' && sub === 'generate' && parts.length === 2) {
        const b = await parseBody(req); const type = b && str(b.type, 30);
        if (!GENERATE_TYPES.includes(type)) return bad(req, res, 400, 'نوعِ خروجی نامعتبر است');
        const body = { type, instructions: str(b.instructions, 2000) };
        const lang = str(b.language, 12); if (lang) { if (!/^[A-Za-z-]{2,12}$/.test(lang)) return bad(req, res, 400, 'کدِ زبان نامعتبر است'); body.language = lang; }
        for (const f of OPTION_FIELDS) { const v = str(b[f], 40); if (v) { if (!OPT_RE.test(v)) return bad(req, res, 400, `مقدارِ ${f} نامعتبر است`); body[f] = v; } }
        if (Array.isArray(b.source_ids)) { const ids = b.source_ids.map(x => String(x)).filter(x => ID_RE.test(x)).slice(0, 50); if (ids.length) body.source_ids = ids; }
        return proxy(req, res, provider, 'POST', `${base}/artifacts`, body, 60000);
      }
      if (req.method === 'GET' && sub === 'task' && parts.length === 3) {
        if (!ID_RE.test(parts[2])) return bad(req, res, 400, 'شناسهٔ کار نامعتبر است');
        return proxy(req, res, provider, 'GET', `${base}/artifacts/${parts[2]}`);
      }
      if (req.method === 'POST' && sub === 'download' && parts.length === 2) {
        const b = await parseBody(req); const type = b && str(b.type, 30);
        if (!DOWNLOAD_TYPES[type]) return bad(req, res, 400, 'نوعِ خروجی برایِ دانلود نامعتبر است');
        const body = { type }; const fmt = str(b.output_format, 12);
        if (fmt) { if (!(FORMAT_CHOICES[type] || []).includes(fmt)) return bad(req, res, 400, 'قالبِ خروجی برایِ این نوع مجاز نیست'); body.output_format = fmt; }
        const r = await rawDownload(provider, `${base}/artifacts/download`, body);
        if (r.status !== 200) { let msg = 'خروجی هنوز آماده نیست یا دانلود نشد'; try { const j = JSON.parse(r.body.toString('utf8')); msg = notebookLmError({ status: r.status, data: j }, msg); } catch {} return bad(req, res, r.status === 409 ? 409 : 502, msg); }
        const cd = String(r.headers['content-disposition'] || '');
        const ext = (cd.match(/filename="?[^"]*?(\.[A-Za-z0-9]{1,6})"?/) || [])[1] || DOWNLOAD_TYPES[type][0];
        res.writeHead(200, { 'Content-Type': String(r.headers['content-type'] || 'application/octet-stream'), 'Content-Length': r.body.length, 'Content-Disposition': `attachment; filename="notebooklm-${type}${ext.toLowerCase()}"`, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
        return res.end(r.body);
      }
      if (req.method === 'POST' && sub === 'research' && parts.length === 2) {
        const b = await parseBody(req); const query = b && str(b.query, 600);
        if (!query) return bad(req, res, 400, 'موضوعِ پژوهش لازم است');
        const mode = b.mode === 'deep' ? 'deep' : 'fast';
        return proxy(req, res, provider, 'POST', `${base}/research`, { query, source: 'web', mode }, 60000);
      }
      if (req.method === 'GET' && sub === 'research' && parts.length === 3) {
        if (!ID_RE.test(parts[2])) return bad(req, res, 400, 'شناسهٔ پژوهش نامعتبر است');
        return proxy(req, res, provider, 'GET', `${base}/research/${parts[2]}`);
      }
      if (req.method === 'POST' && sub === 'research' && parts.length === 4 && parts[3] === 'import') {
        if (!ID_RE.test(parts[2])) return bad(req, res, 400, 'شناسهٔ پژوهش نامعتبر است');
        return proxy(req, res, provider, 'POST', `${base}/research/${parts[2]}/import`, null, 180000);
      }
      // مقایسهٔ NotebookLM (مبتنی بر منابعِ دفترچه) و Gemini (دانشِ عمومی)؛ داوریِ اختیاری
      if (req.method === 'POST' && sub === 'compare' && parts.length === 2) {
        const b = await parseBody(req); const question = b && str(b.question, 2000);
        if (!question) return bad(req, res, 400, 'پرسش لازم است (حداکثر ۲۰۰۰ نویسه)');
        const model = GEMINI_MODELS.has(b.model) ? b.model : 'gemini-3.6-flash';
        const [nl, gm] = await Promise.allSettled([
          callHost('POST', `${base}/chat`, { question, conversation_id: null }, provider.token, provider.baseUrl, 120000),
          callGeminiPool({ model, messages: [{ role: 'user', content: question }], stream: false }, 'notebook-compare-gemini'),
        ]);
        const out = { question, notebooklm: null, gemini: null, verdict: null };
        if (nl.status === 'fulfilled' && nl.value.status === 200) out.notebooklm = { answer: String(nl.value.data?.answer || ''), references: Array.isArray(nl.value.data?.references) ? nl.value.data.references.length : 0 };
        else out.notebooklm = { error: nl.status === 'fulfilled' ? notebookLmError(nl.value) : String(nl.reason?.message || nl.reason) };
        const reply = gm.status === 'fulfilled' ? gm.value.data?.choices?.[0]?.message?.content : null;
        out.gemini = reply ? { answer: String(reply), model: gm.value.data?.model || model } : { error: gm.status === 'fulfilled' ? (gm.value.data?.error?.message || 'Gemini پاسخ معتبر نداد') : String(gm.reason?.message || gm.reason) };
        if (b.judge === true && out.notebooklm.answer && out.gemini.answer) {
          const prompt = `پرسش: ${question}\n\nپاسخ A (مبتنی بر منابعِ اختصاصیِ دفترچه):\n${out.notebooklm.answer.slice(0, 5000)}\n\nپاسخ B (دانشِ عمومی):\n${out.gemini.answer.slice(0, 5000)}\n\nدر ۴ تا ۶ خطِ فارسی بگو: ۱) کجا با هم هم‌خوانند ۲) کجا تناقض دارند ۳) برایِ فروش‌یار/تصمیم کدام را باید معتبرتر دانست و چرا (پاسخِ A فقط از منابعِ خودِ ما می‌آید). چیزی از خودت نساز.`;
          try {
            const j = await callGeminiPool({ model, messages: [{ role: 'user', content: prompt }], stream: false }, 'notebook-compare-judge');
            const t = j.data?.choices?.[0]?.message?.content; out.verdict = t ? String(t) : null;
          } catch (e) { out.verdict = null; }
        }
        if (out.notebooklm.error && out.gemini.error) return bridgeJson(req, res, 502, { success: false, message: 'هر دو سرویس خطا دادند', data: out });
        return bridgeJson(req, res, 200, { success: true, data: out });
      }
      return bad(req, res, 404, 'عملیاتِ استودیو پیدا نشد');
    } catch (error) { return bad(req, res, 502, error.message || 'NotebookLM در دسترس نیست'); }
  }
  return { handle, GENERATE_TYPES };
};
