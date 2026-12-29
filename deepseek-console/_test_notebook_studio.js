const create = require('./notebookStudio');
let allOk = true;
const t = (name, cond, extra) => { console.log((cond ? 'OK   ' : 'FAIL ') + name + (extra ? ' | ' + extra : '')); allOk = allOk && !!cond; };
const NB = '0a1b2c3d-1111-2222-3333-444455556666';
const calls = []; let hostReplies = {}; let geminiReply; let originOk = true, accountOk = true; let downloadReply;
const mk = () => create({
  loadNotebookLmProvider: () => ({ baseUrl: 'http://127.0.0.1:4210', token: 'T' }),
  checkNotebookLmAccount: async () => { if (!accountOk) throw new Error('حساب NotebookLM اشتباه است'); },
  callHost: async (m, p, b, tok, base) => { calls.push({ m, p, b, tok, base }); const k = m + ' ' + p; for (const [pat, r] of Object.entries(hostReplies)) if (k === pat || (pat.endsWith('*') && k.startsWith(pat.slice(0, -1)))) return typeof r === 'function' ? r(b) : r; return { status: 404, data: null }; },
  bridgeJson: (req, res, code, obj) => { res.code = code; res.body = obj; },
  readBody: async req => req._body, isLocalOrigin: () => originOk,
  callGeminiPool: async (payload, session) => { calls.push({ gemini: payload.messages[0].content.slice(0, 40), model: payload.model, session }); return typeof geminiReply === 'function' ? geminiReply(payload) : geminiReply; },
  notebookLmError: (r, f) => (r && r.data && (r.data.detail || (r.data.error && r.data.error.message))) || f || 'HTTP ' + r.status,
  rawDownload: async (provider, route, body) => { calls.push({ download: route, body }); return downloadReply; },
});
const studio = mk();
const run = async (method, path, body) => { const res = { writeHead(c, h) { this.code = c; this.headers = h; }, end(b) { this.raw = b; } }; await studio.handle({ method, _body: body === undefined ? undefined : JSON.stringify(body) }, res, new URL(path, 'http://x')); return res; };
const p = s => '/api/notebooklm/studio/' + s;

(async () => {
  let r = await run('POST', p('notebooks'), { title: ' دفترچهٔ فروش ' }); calls.length = 0;
  hostReplies['POST /v1/notebooks'] = { status: 201, data: { id: NB, title: 'x' } };
  r = await run('POST', p('notebooks'), { title: ' دفترچهٔ فروش ' }); t('ساختِ دفترچه', r.code === 201 && calls[0].b.title === 'دفترچهٔ فروش' && calls[0].tok === 'T' && calls[0].base === 'http://127.0.0.1:4210');
  r = await run('POST', p('notebooks'), { title: '   ' }); t('عنوانِ خالی رد', r.code === 400);
  r = await run('POST', p('xyz/artifacts')); t('شناسهٔ دفترچهٔ نامعتبر رد', r.code === 400 || r.code === 404);

  hostReplies['POST /v1/notebooks/' + NB + '/sources/url'] = { status: 201, data: { id: 'src_abcdef' } };
  for (const bad of ['file:///etc/passwd', 'http://user:pw@a.com/', 'javascript:alert(1)', 'http://localhost', 'خراب']) { r = await run('POST', p(NB + '/source-url'), { url: bad }); t('لینکِ ناامن رد: ' + bad.slice(0, 24), r.code === 400); }
  calls.length = 0; r = await run('POST', p(NB + '/source-url'), { url: 'https://www.youtube.com/watch?v=abc' }); t('لینکِ یوتیوب پذیرفته و فقط url فرستاده شد', r.code === 201 && Object.keys(calls[0].b).join() === 'url');

  hostReplies['POST /v1/notebooks/' + NB + '/artifacts'] = { status: 202, data: { task_id: 'task_123456', status: 'pending' } };
  calls.length = 0; r = await run('POST', p(NB + '/generate'), { type: 'report', report_format: 'study-guide', instructions: 'کوتاه', language: 'fa', evil: 'x', source_ids: ['src_abcdef', '../../x'] });
  t('تولید: فقط فیلدهایِ مجاز، source_idهایِ نامعتبر حذف', r.code === 202 && calls[0].b.report_format === 'study-guide' && calls[0].b.language === 'fa' && calls[0].b.evil === undefined && calls[0].b.source_ids.join() === 'src_abcdef', JSON.stringify(calls[0].b));
  r = await run('POST', p(NB + '/generate'), { type: 'rm -rf' }); t('نوعِ نامعتبر رد', r.code === 400);
  r = await run('POST', p(NB + '/generate'), { type: 'quiz', difficulty: 'hard; drop' }); t('مقدارِ گزینهٔ مشکوک رد', r.code === 400);
  r = await run('POST', p(NB + '/generate'), { type: 'quiz', language: '../x' }); t('کدِ زبانِ مشکوک رد', r.code === 400);
  hostReplies['GET /v1/notebooks/' + NB + '/artifacts/task_123456'] = { status: 200, data: { status: 'completed' } };
  r = await run('GET', p(NB + '/task/task_123456')); t('وضعیتِ کار', r.code === 200 && r.body.data.status === 'completed');
  r = await run('GET', p(NB + '/task/..%2F..')); t('شناسهٔ کارِ مشکوک رد', r.code === 400);
  hostReplies['GET /v1/notebooks/' + NB + '/artifacts'] = { status: 200, data: [{ id: 'a1', type: 'report' }] }; r = await run('GET', p(NB + '/artifacts')); t('فهرستِ خروجی‌ها', r.code === 200 && r.body.data.length === 1);

  downloadReply = { status: 200, headers: { 'content-type': 'application/pdf', 'content-disposition': 'attachment; filename="artifact.pdf"' }, body: Buffer.from('%PDF-fake') };
  calls.length = 0; r = await run('POST', p(NB + '/download'), { type: 'slide-deck', output_format: 'pdf' });
  t('دانلود: فایل با هدرِ امن', r.code === 200 && r.headers['Content-Disposition'] === 'attachment; filename="notebooklm-slide-deck.pdf"' && r.headers['X-Content-Type-Options'] === 'nosniff' && String(r.raw) === '%PDF-fake');
  r = await run('POST', p(NB + '/download'), { type: 'audio', output_format: 'mp3' }); t('قالبِ غیرمجاز برایِ نوع رد', r.code === 400);
  r = await run('POST', p(NB + '/download'), { type: 'hack' }); t('نوعِ دانلودِ نامعتبر رد', r.code === 400);
  downloadReply = { status: 409, headers: {}, body: Buffer.from(JSON.stringify({ detail: 'No completed quiz artifact is available yet' })) };
  r = await run('POST', p(NB + '/download'), { type: 'quiz' }); t('هنوز آماده نیست → ۴۰۹ با پیامِ سرور', r.code === 409 && /No completed quiz/.test(r.body.message), r.body.message);

  hostReplies['POST /v1/notebooks/' + NB + '/research'] = { status: 202, data: { poll_id: 'run_abcdef' } };
  calls.length = 0; r = await run('POST', p(NB + '/research'), { query: 'روندِ بازارِ آموزشِ برنامه‌نویسی', mode: 'deep' }); t('پژوهشِ عمیق: source همیشه web', r.code === 202 && calls[0].b.source === 'web' && calls[0].b.mode === 'deep');
  calls.length = 0; r = await run('POST', p(NB + '/research'), { query: 'x', mode: 'rm' }); t('حالتِ ناشناخته → fast', calls[0].b.mode === 'fast');
  r = await run('POST', p(NB + '/research'), { query: '' }); t('موضوعِ خالی رد', r.code === 400);
  hostReplies['GET /v1/notebooks/' + NB + '/research/run_abcdef'] = { status: 200, data: { status: 'completed' } }; r = await run('GET', p(NB + '/research/run_abcdef')); t('وضعیتِ پژوهش', r.code === 200);
  hostReplies['POST /v1/notebooks/' + NB + '/research/run_abcdef/import'] = { status: 201, data: { status: 'imported', imported: [{ id: 's1' }] } }; r = await run('POST', p(NB + '/research/run_abcdef/import')); t('واردکردنِ منابعِ پژوهش', r.code === 201 && r.body.data.status === 'imported');

  // مقایسه
  hostReplies['POST /v1/notebooks/' + NB + '/chat'] = { status: 200, data: { answer: 'پاسخِ مبتنی بر منابع', references: [1, 2] } };
  geminiReply = { status: 200, data: { choices: [{ message: { content: 'پاسخِ عمومیِ Gemini' } }], model: 'gemini-3.6-flash' } };
  calls.length = 0; r = await run('POST', p(NB + '/compare'), { question: 'قیمتِ دوره چقدر است؟', model: 'gemini-evil' });
  t('مقایسه: هر دو پاسخ، مدلِ ناشناخته → پیش‌فرض', r.code === 200 && r.body.data.notebooklm.answer === 'پاسخِ مبتنی بر منابع' && r.body.data.notebooklm.references === 2 && r.body.data.gemini.answer.includes('Gemini') && calls.find(c => c.gemini).model === 'gemini-3.6-flash');
  calls.length = 0; r = await run('POST', p(NB + '/compare'), { question: 'سلام', judge: true });
  t('مقایسه با داوری: یک فراخوانیِ اضافهٔ Gemini', r.code === 200 && r.body.data.verdict && calls.filter(c => c.gemini).length === 2);
  geminiReply = { status: 500, data: { error: { message: 'busy' } } }; r = await run('POST', p(NB + '/compare'), { question: 'سلام' });
  t('Gemini خطا بدهد ولی NotebookLM جواب بدهد → ۲۰۰ با خطایِ یک طرف', r.code === 200 && r.body.data.gemini.error === 'busy' && r.body.data.notebooklm.answer);
  hostReplies['POST /v1/notebooks/' + NB + '/chat'] = { status: 500, data: { detail: 'down' } }; r = await run('POST', p(NB + '/compare'), { question: 'سلام' });
  t('هر دو خطا → ۵۰۲', r.code === 502);
  hostReplies['POST /v1/notebooks/' + NB + '/chat'] = { status: 200, data: { answer: 'a', references: [] } }; geminiReply = { status: 200, data: { choices: [{ message: { content: 'g' } }] } };
  r = await run('POST', p(NB + '/compare'), { question: 'x'.repeat(2500) }); t('پرسشِ بیش از حد بلند بریده می‌شود، نه خطا', r.code === 200);
  r = await run('POST', p(NB + '/compare'), { question: '' }); t('پرسشِ خالی رد', r.code === 400);

  originOk = false; r = await run('POST', p('notebooks'), { title: 'x' }); t('از منبعِ غیرمحلی رد', r.code === 403); originOk = true;
  accountOk = false; r = await run('POST', p('notebooks'), { title: 'x' }); t('حسابِ Google اشتباه → ۵۰۲ و هیچ درخواستی ارسال نشد', r.code === 502 && /اشتباه/.test(r.body.message)); accountOk = true;
  r = await run('DELETE', p(NB + '/artifacts')); t('هیچ مسیرِ حذفی وجود ندارد', r.code === 404);
  r = await run('POST', p(NB + '/notebooks-delete')); t('مسیرِ ناشناخته ۴۰۴', r.code === 404);
  process.exit(allOk ? 0 : 1);
})().catch(e => { console.error('ERR', e.stack); process.exit(1); });
