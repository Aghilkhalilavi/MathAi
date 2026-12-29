'use strict';
/**
 * hostRead.js — خواندنِ «فقط‌خواندنیِ» مکالمه‌هایِ شخصیِ تلگرام از استخرِ لیدِ هاست (با توکنِ ورودِ همین کنسول)
 *
 * چرا: خواندنِ دوبارهٔ چت‌ها از تلگرام‌وب روی لیدهایِ عمیقِ لیست جواب نمی‌دهد؛ ولی همین پیام‌ها از قبل روی هاست ذخیره‌اند
 * (مکالمه‌هایِ platform=tg_personal). این مسیر آن‌ها را برایِ Studio برمی‌گرداند؛ هیچ چتی در تلگرام باز نمی‌شود و هیچ پیامی نمی‌رود.
 *
 * GET /api/host-read/convs   (فقط از همین رایانه)  → { ok, conversations, chats: { <telegram_id>: { title, messages:[{id,own,text,ts}] } } }
 *   - فقط پیام‌هایی که شناسهٔ واقعیِ تلگرام دارند (platform_msg_id = telegram:<id>:<msgId>)؛ پیامِ نوشته‌شده در پنل (queued/sent) نیست،
 *     تا بعداً هنگامِ ارسال به هاست تکراری ساخته نشود. ts = زمانِ UTC هاست.
 */
const MAX_PAGES = 6, PAGE = 100, CONCURRENCY = 4;

module.exports = function createHostRead({ callHost, getState, json, isLoopback }) {
  async function unwrap(path) {
    const st = getState();
    const r = await callHost('GET', path, null, st.token, st.host, 60000);
    if (r.status === 401) { const e = new Error('وارد SmartBot نیستید'); e.status = 401; throw e; }
    if (r.status >= 400 || !r.data) { const e = new Error('HTTP ' + r.status); e.status = 502; throw e; }
    return r.data.data !== undefined ? r.data.data : r.data;
  }
  async function handle(req, res) {
    if (!isLoopback(req)) return json(res, 403, { ok: false, message: 'فقط از خودِ همین رایانه' });
    if (!getState().token) return json(res, 401, { ok: false, message: 'کنسول وارد SmartBot نیست' });
    try {
      const convs = [];
      for (let page = 1; page <= MAX_PAGES; page++) {
        const d = await unwrap(`/api/conversations?platform=tg_personal&limit=${PAGE}&page=${page}`);
        const list = (d && d.conversations) || [];
        convs.push(...list);
        if (list.length < PAGE) break;
      }
      const chats = {};
      let idx = 0;
      async function worker() {
        while (idx < convs.length) {
          const c = convs[idx++];
          try {
            const d = await unwrap(`/api/conversations/${encodeURIComponent(c.id)}/messages`);
            const out = [];
            for (const m of (d && d.messages) || []) {
              const mm = /^telegram:(-?\d+):(\d+)$/.exec(String(m.platform_msg_id || ''));
              const text = String(m.content || '').trim();
              if (!mm || !text) continue;
              out.push({ id: Number(mm[2]), own: m.role === 'assistant', text: text.slice(0, 2000), ts: String(m.created_at || '').slice(0, 19) });
            }
            const pid = String(c.platform_id || ''); if (!pid) continue;
            chats[pid] = { title: (c.lead && c.lead.full_name) || '', messages: out.sort((a, b) => a.id - b.id) };
          } catch (e) { if (e.status === 401) throw e; /* یک مکالمه خراب نباید همه را بیندازد */ }
        }
      }
      await Promise.all(Array.from({ length: CONCURRENCY }, worker));
      return json(res, 200, { ok: true, conversations: convs.length, chats });
    } catch (e) { return json(res, e.status || 500, { ok: false, message: String(e.message || e).slice(0, 160) }); }
  }
  return { handle };
};
