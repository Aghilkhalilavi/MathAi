// آزمونِ accountLogins.js — بدونِ هیچ رمز یا اتصالِ واقعی؛ همه‌چیز ساختگی
const fs = require('fs'), os = require('os'), path = require('path'), { EventEmitter } = require('events');
const create = require('./accountLogins');
let allOk = true;
const t = (name, cond, extra) => { console.log((cond ? 'OK   ' : 'FAIL ') + name + (extra ? ' | ' + extra : '')); allOk = allOk && !!cond; };

(async () => {
  // ۱) DPAPI واقعی روی همین PC (رشتهٔ ساختگی)
  const secret = 'dummy-Pass-' + Math.random().toString(36).slice(2);
  const enc = await create.dpapiEncrypt(secret);
  t('DPAPI: رمزنگاری انجام شد و متنِ ساده در خروجی نیست', enc && !enc.includes(secret) && Buffer.from(enc, 'base64').length > 40);
  t('DPAPI: رمزگشایی همان رشته را برمی‌گرداند', (await create.dpapiDecrypt(enc)) === secret);
  try { await create.dpapiDecrypt('AAAA'); t('DPAPI: بلوکِ خراب خطا می‌دهد', false); } catch { t('DPAPI: بلوکِ خراب خطا می‌دهد', true); }

  // ۲) parser ورود با پاسخ‌هایِ ساختگیِ DeepSeek
  const fakeReq = (status, bodyObj, raw) => (options, cb) => {
    const req = new EventEmitter(); req.destroy = () => {}; let sent = '';
    req.end = body => { sent = body; const res = new EventEmitter(); res.statusCode = status; res.setEncoding = () => {};
      setImmediate(() => { cb(res); res.emit('data', raw !== undefined ? raw : JSON.stringify(bodyObj)); res.emit('end'); }); fakeReq.last = JSON.parse(body); };
    return req;
  };
  let r = await create.loginDeepSeek({ identifier: 'u@example.com', password: 'p' }, { request: fakeReq(200, { code: 0, msg: '', data: { biz_code: 0, biz_msg: '', biz_data: { user: { token: 'TOKEN_NEW_' + 'x'.repeat(20) } } } }) });
  t('ورودِ موفق: توکن از biz_data.user.token', r.ok && r.token.startsWith('TOKEN_NEW_'));
  t('بدنهٔ ورود: email پر، mobile خالی، device_id و os موجود', fakeReq.last.email === 'u@example.com' && fakeReq.last.mobile === '' && fakeReq.last.device_id.length > 20 && fakeReq.last.os === 'web');
  r = await create.loginDeepSeek({ identifier: 'u@example.com', password: 'p' }, { request: fakeReq(200, { code: 0, data: { user: { token: 'OLDSHAPE_' + 'y'.repeat(20) } } }) });
  t('ساختارِ قدیمیِ پاسخ (data.user.token) هم خوانده می‌شود', r.ok && r.token.startsWith('OLDSHAPE_'));
  r = await create.loginDeepSeek({ identifier: 'u@example.com', password: 'bad' }, { request: fakeReq(200, { code: 40001, msg: 'Password incorrect', data: null }) });
  t('رمزِ غلط → ok=false با پیامِ DeepSeek', !r.ok && /Password incorrect/.test(r.message), r.message);
  r = await create.loginDeepSeek({ identifier: 'u@example.com', password: 'p' }, { request: fakeReq(200, { code: 0, data: { biz_code: 1, biz_msg: 'need captcha verification', biz_data: null } }) });
  t('captcha تشخیص داده شد', !r.ok && /captcha/.test(r.message), r.message);
  r = await create.loginDeepSeek({ identifier: 'u@example.com', password: 'p' }, { request: fakeReq(403, null, '<html>Cloudflare challenge</html>') });
  t('صفحهٔ HTML/Cloudflare → پیامِ قابل‌فهم', !r.ok && /captcha|تأیید/.test(r.message), r.message);
  r = await create.loginDeepSeek({ identifier: '09121234567', password: 'p', areaCode: '+98' }, { request: fakeReq(200, { code: 0, data: { biz_data: { user: { token: 'M_' + 'z'.repeat(20) } } } }) });
  t('موبایل: mobile پر (فقط رقم) و email خالی', r.ok && fakeReq.last.mobile === '09121234567' && fakeReq.last.email === '' && fakeReq.last.area_code === '+98');

  // ۲-ب) حسابِ معلق: همان پیامِ واقعیِ DeepSeek
  const SUSP = 'Due to violation of user policies, your account has been suspended until October 8, 2026 13:11. If you have any questions, please contact us';
  r = await create.loginDeepSeek({ identifier: 'u@example.com', password: 'p' }, { request: fakeReq(200, { code: 40004, msg: SUSP, data: null }) });
  t('تعلیق تشخیص داده شد و زمانش خوانده شد', !r.ok && r.suspended === true && Number.isFinite(r.suspendedUntil) && new Date(r.suspendedUntil).getFullYear() === 2026 && new Date(r.suspendedUntil).getMonth() === 9 && new Date(r.suspendedUntil).getDate() === 8, r.message.slice(0, 70));
  r = await create.loginDeepSeek({ identifier: 'u@example.com', password: 'p' }, { request: fakeReq(200, { code: 0, data: { biz_code: 5, biz_msg: 'account suspended', biz_data: null } }) });
  t('تعلیق بدونِ تاریخ هم تشخیص داده شد', !r.ok && r.suspended === true && !Number.isFinite(r.suspendedUntil));
  r = await create.loginDeepSeek({ identifier: 'u@example.com', password: 'bad' }, { request: fakeReq(200, { code: 40001, msg: 'Password incorrect', data: null }) });
  t('رمزِ غلط تعلیق حساب نمی‌شود', !r.ok && !r.suspended);

  // ۳) جریانِ کامل: ذخیره ← آزمایش ← تازه‌سازی ← backoff ← توقف
  const file = path.join(os.tmpdir(), 'al-test-' + Date.now() + '.json');
  const hostCalls = []; let hostReply = { status: 200, data: { success: true, data: { id: 'acc1', status: 'ok', last_error: '' } } };
  let loginReply = { ok: true, token: 'FRESH_TOKEN_' + 'q'.repeat(20) }; let adminToken = 'ADMIN';
  let clock = 1_000_000;
  const outs = [];
  const mkRes = () => { const o = { code: 0, body: null }; return { o, writeHead: c => { o.code = c; }, end: b => { o.body = JSON.parse(b); } }; };
  const al = create({
    baseDir: os.tmpdir(), file, getState: () => ({ token: adminToken }), now: () => clock,
    callHost: async (m, p, b, tok) => { hostCalls.push([m, p, b && Object.keys(b), tok]); if (m === 'GET') return { status: 200, data: { success: true, data: { accounts: statusAccounts } } }; return hostReply; },
    json: (res, code, obj) => { res.writeHead(code); res.end(JSON.stringify(obj)); },
    readBody: async req => req._body, isLoopback: req => req._local !== false, isLocalOrigin: () => true,
    encrypt: async p => 'ENC(' + Buffer.from(p).toString('base64') + ')', decrypt: async b => Buffer.from(b.slice(4, -1), 'base64').toString(),
    login: async () => loginReply, checkEveryMs: 1e9,
  });
  let statusAccounts = [];
  const call = async (method, url, body, local = true) => { const res = mkRes(); await al.handle({ method, _body: body && JSON.stringify(body), _local: local }, res, new URL(url, 'http://x')); return res.o; };

  let o = await call('PUT', '/api/logins/acc1', { name: 'account_2', identifier: 'u@example.com', password: 'S3cret!pass' });
  t('ذخیره: موفق و پاسخ بدونِ رمز/توکن', o.code === 200 && o.body.data.hasPassword && o.body.data.identifierMasked === 'u***@example.com' && !JSON.stringify(o.body).includes('S3cret'), JSON.stringify(o.body.data));
  const onDisk = fs.readFileSync(file, 'utf8');
  t('روی دیسک: رمزِ متن‌ساده نیست', !onDisk.includes('S3cret!pass'));
  o = await call('PUT', '/api/logins/acc1', { password: 'N3wPass!!' }); t('عوضِ فقط رمز: ایمیلِ ذخیره‌شده حفظ شد', o.code === 200 && o.body.data.identifierMasked === 'u***@example.com');
  o = await call('PUT', '/api/logins/never-saved', { password: 'p' }); t('حسابِ جدید بدونِ ایمیل → ۴۰۰', o.code === 400);
  o = await call('PUT', '/api/logins/acc1', { identifier: 'u@example.com' }); t('عوضِ فقط ایمیل: رمزِ ذخیره‌شده حفظ شد', o.code === 200 && o.body.data.hasPassword);
  o = await call('GET', '/api/logins'); t('لیست: بدونِ رمز', o.code === 200 && o.body.data.length === 1 && !JSON.stringify(o.body).includes('enc') && !JSON.stringify(o.body).includes('ENC('));
  o = await call('PUT', '/api/logins/acc1', { identifier: 'x', password: 'p' }, false); t('ذخیره از راه دور (غیر loopback) ممنوع', o.code === 403);
  o = await call('POST', '/api/logins/acc1/test', null, false); t('آزمایش از راه دور ممنوع', o.code === 403);

  hostCalls.length = 0;
  o = await call('POST', '/api/logins/acc1/test'); t('آزمایشِ ورود: موفق و هیچ‌چیز به هاست نرفت', o.code === 200 && hostCalls.length === 0, o.body.message);
  hostCalls.length = 0;
  o = await call('POST', '/api/logins/acc1/refresh');
  t('تازه‌سازی: PUT با فقط کلیدِ secret و توکنِ ادمین', o.code === 200 && hostCalls[0][0] === 'PUT' && hostCalls[0][1] === '/api/settings/deepseek/gateway/accounts/acc1/secret' && hostCalls[0][2].join() === 'secret' && hostCalls[0][3] === 'ADMIN', JSON.stringify(hostCalls[0]));
  t('در درخواستِ هاست رمز نبود', !JSON.stringify(hostCalls).includes('S3cret'));
  o = await call('GET', '/api/logins'); t('lastOkAt ثبت شد و خطا خالی', o.body.data[0].lastOkAt === clock && o.body.data[0].lastError === '');

  adminToken = null; o = await call('POST', '/api/logins/acc1/refresh'); t('بدونِ نشستِ ادمین → پیامِ واضح و توکن نفرستاد', o.code === 502 && /وارد/.test(o.body.message), o.body.message); adminToken = 'ADMIN';
  loginReply = { ok: false, message: 'ورود رد شد: Password incorrect' }; hostCalls.length = 0;
  o = await call('POST', '/api/logins/acc1/refresh'); t('رمزِ غلط → ۵۰۲ و هیچ PUT ای به هاست نرفت (توکنِ قبلی سالم)', o.code === 502 && hostCalls.length === 0 && /Password incorrect/.test(o.body.message));

  // بررسیِ دوره‌ای
  statusAccounts = [{ id: 'acc1', status: 'cooldown', last_error: 'create session failed: Authorization Failed (invalid token)' }, { id: 'accOK', status: 'ok', last_error: '' }];
  loginReply = { ok: true, token: 'FRESH2_' + 'w'.repeat(20) }; hostCalls.length = 0; clock += 31 * 60 * 1000;   // بعد از backoff
  let c = await al.checkOnce(); t('دوره‌ای: حسابِ نامعتبر با رمزِ ذخیره تازه شد', c.refreshed && c.refreshed.length === 1 && c.refreshed[0].id === 'acc1' && c.refreshed[0].ok, JSON.stringify(c));
  statusAccounts = [{ id: 'acc1', status: 'ok', last_error: '' }]; hostCalls.length = 0; c = await al.checkOnce();
  t('دوره‌ای: حسابِ سالم دست نخورد (هیچ ورودی نشد)', c.refreshed && c.refreshed.length === 0 && hostCalls.filter(h => h[0] === 'PUT').length === 0);
  statusAccounts = [{ id: 'acc9', status: 'cooldown', last_error: 'invalid token' }]; c = await al.checkOnce();
  t('دوره‌ای: حسابِ بدونِ رمزِ ذخیره دست نخورد', c.refreshed && c.refreshed.length === 0);

  // backoff و توقفِ بعد از ۳ شکست
  loginReply = { ok: false, message: 'ورود رد شد: x' }; statusAccounts = [{ id: 'acc1', status: 'cooldown', last_error: 'invalid token' }];
  let attempts = 0; const origLogin = loginReply;
  for (let i = 0; i < 6; i++) { clock += 31 * 60 * 1000; const before = clock; const r2 = await al.checkOnce(); if (r2.refreshed && r2.refreshed.length) attempts++; }
  t('بعد از ۳ شکست، خودکار متوقف شد (نه بی‌نهایت تلاش)', attempts === 3, 'attempts=' + attempts);
  o = await call('GET', '/api/logins'); t('وضعیتِ توقف نمایش داده می‌شود', !!o.body.data[0].pausedUntil && o.body.data[0].failures >= 3);
  clock += 13 * 3600 * 1000; loginReply = { ok: true, token: 'FRESH3_' + 'e'.repeat(20) }; c = await al.checkOnce();
  t('بعد از ۱۲ ساعت دوباره تلاش می‌کند و موفق می‌شود', c.refreshed && c.refreshed.length === 1 && c.refreshed[0].ok, JSON.stringify(c));

  // حسابِ معلق در جریانِ کامل
  clock = 2_000_000_000_000 / 1000; const until = Date.parse('October 8, 2026 13:11');
  loginReply = { ok: false, suspended: true, suspendedUntil: clock + 5 * 3600 * 1000, message: 'حسابِ DeepSeek معلق شده است: x' };
  clock = 1_000_000; loginReply = { ok: false, suspended: true, suspendedUntil: clock + 5 * 3600 * 1000, message: 'حسابِ DeepSeek معلق شده است: x' };
  o = await call('PUT', '/api/logins/acc1', { identifier: 'u@example.com', password: 'P4ss!word' });
  hostCalls.length = 0; o = await call('POST', '/api/logins/acc1/refresh');
  t('تعلیق: ورود شکست و حساب «معلق» علامت خورد', o.code === 502);
  o = await call('GET', '/api/logins'); t('لیست: suspended=true و pausedUntil حدودِ ۶ ساعتِ بعد', o.body.data[0].suspended === true && o.body.data[0].pausedUntil === clock + 6 * 3600 * 1000, String(o.body.data[0].pausedUntil - clock));
  loginReply = { ok: true, token: 'FRESH4_' + 'r'.repeat(20) };
  o = await call('POST', '/api/logins/acc1/refresh'); t('در دورهٔ تعلیق، دستی هم بدونِ force اجرا نمی‌شود (۴۲۳)', o.code === 423 && /معلق/.test(o.body.message), o.body.message.slice(0, 60));
  statusAccounts = [{ id: 'acc1', status: 'cooldown', last_error: 'invalid token' }]; clock += 31 * 60 * 1000; c = await al.checkOnce();
  t('در دورهٔ تعلیق، بررسیِ خودکار هیچ ورودی نمی‌زند', c.refreshed && c.refreshed.length === 0, JSON.stringify(c));
  o = await call('POST', '/api/logins/acc1/refresh?force=1'); t('با force=1 می‌شود (تصمیمِ کاربر)، موفق و نشانهٔ تعلیق پاک شد', o.code === 200);
  o = await call('GET', '/api/logins'); t('بعد از موفقیت: suspended=false', o.body.data[0].suspended === false && !o.body.data[0].pausedUntil);
  o = await call('DELETE', '/api/logins/acc1'); t('حذفِ اطلاعاتِ ورود', o.code === 200 && JSON.parse(fs.readFileSync(file, 'utf8')).accounts.acc1 === undefined);
  try { fs.unlinkSync(file); } catch {}
  process.exit(allOk ? 0 : 1);
})().catch(e => { console.error('ERR', e.stack); process.exit(1); });
