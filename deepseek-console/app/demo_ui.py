"""صفحه‌ی دموی منظمِ web2api (/demo): معرفی، مدل‌های زنده، امتحان سریع، قابلیت‌ها و شروع سریع."""

DEMO_HTML = r"""<!DOCTYPE html>
<html lang="fa" dir="rtl">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>دموی web2api</title>
<link rel="icon" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 100 100'%3E%3Ctext y='.9em' font-size='90'%3E%E2%9A%A1%3C/text%3E%3C/svg%3E">
<style>
  :root{--bg:#0b0d12;--panel:#12151c;--panel2:#181c25;--line:#232834;--text:#e8eaef;--muted:#8d95a5;--brand:#6d8bff;--brand2:#8f6bff;--ok:#3ddc84;--bad:#ff6363}
  *{box-sizing:border-box}
  html{scroll-behavior:smooth}
  body{margin:0;font-family:Tahoma,"Segoe UI",system-ui,sans-serif;background:var(--bg);color:var(--text);line-height:1.8}
  a{color:inherit;text-decoration:none}
  .wrap{max-width:1040px;margin:0 auto;padding:0 20px}
  header.top{position:sticky;top:0;z-index:10;background:rgba(11,13,18,.88);backdrop-filter:blur(10px);border-bottom:1px solid var(--line)}
  .bar{display:flex;align-items:center;gap:14px;height:58px}
  .logo{display:flex;align-items:center;gap:10px;font-weight:800}
  .logo i{width:30px;height:30px;border-radius:9px;background:linear-gradient(145deg,var(--brand),var(--brand2));display:grid;place-items:center;font-style:normal;color:#fff}
  nav{margin-right:auto;display:flex;gap:4px;flex-wrap:wrap}
  nav a{color:var(--muted);font-size:13px;padding:6px 12px;border-radius:8px}
  nav a:hover{color:var(--text);background:var(--panel2)}
  .btn{display:inline-block;border:0;cursor:pointer;font:inherit;font-weight:700;color:#fff;background:linear-gradient(135deg,var(--brand),var(--brand2));padding:10px 20px;border-radius:11px}
  .btn:disabled{opacity:.5;cursor:default}
  .btn.ghost{background:transparent;border:1px solid var(--line);color:var(--text)}
  .btn.ghost:hover{background:var(--panel2)}
  .hero{padding:72px 20px 48px;text-align:center}
  .hero h1{font-size:clamp(28px,5vw,46px);line-height:1.35;margin:0 0 14px}
  .hero h1 span{background:linear-gradient(135deg,var(--brand),var(--brand2));-webkit-background-clip:text;background-clip:text;color:transparent}
  .hero p{color:var(--muted);max-width:640px;margin:0 auto 26px;font-size:16px}
  .cta{display:flex;gap:10px;justify-content:center;flex-wrap:wrap}
  .stats{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:12px;margin:44px 0 0}
  .stat{background:var(--panel);border:1px solid var(--line);border-radius:14px;padding:16px}
  .stat b{display:block;font-size:26px}
  .stat small{color:var(--muted)}
  section{padding:44px 0;border-top:1px solid var(--line)}
  section h2{font-size:22px;margin:0 0 6px}
  section>.wrap>p.lead{color:var(--muted);margin:0 0 22px}
  .grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(230px,1fr));gap:14px}
  .card{background:var(--panel);border:1px solid var(--line);border-radius:16px;padding:18px}
  .card h3{margin:0 0 6px;font-size:16px}
  .card p{margin:0;color:var(--muted);font-size:14px}
  .card .ic{font-size:24px;margin-bottom:8px}
  .chips{display:flex;flex-wrap:wrap;gap:8px}
  .chip{font-size:12px;padding:5px 12px;border-radius:999px;border:1px solid var(--line);background:var(--panel2);color:var(--muted)}
  .chip b{color:var(--text);font-weight:600}
  .group{margin-bottom:16px}
  .group h4{margin:0 0 8px;font-size:14px;color:var(--muted)}
  .try{display:grid;gap:10px}
  .row{display:flex;gap:8px;flex-wrap:wrap}
  input,select,textarea{font:inherit;color:var(--text);background:var(--panel2);border:1px solid var(--line);border-radius:10px;padding:10px 12px;min-width:0}
  input:focus,select:focus,textarea:focus{outline:none;border-color:var(--brand)}
  .grow{flex:1;min-width:180px}
  .out{min-height:90px;white-space:pre-wrap;background:var(--panel2);border:1px solid var(--line);border-radius:12px;padding:14px;font-size:14px}
  .out.err{color:var(--bad)}
  .hint{font-size:12px;color:var(--muted)}
  pre{direction:ltr;text-align:left;background:#0a0c10;border:1px solid var(--line);border-radius:12px;padding:14px;overflow:auto;font-size:13px;margin:0;position:relative}
  .copy{position:absolute;top:8px;left:8px;font-size:11px;padding:3px 9px;border-radius:7px;border:1px solid var(--line);background:var(--panel2);color:var(--muted);cursor:pointer}
  .tabs{display:flex;gap:6px;margin-bottom:10px}
  .tabs button{font:inherit;font-size:13px;color:var(--muted);background:transparent;border:1px solid var(--line);border-radius:9px;padding:6px 14px;cursor:pointer}
  .tabs button.on{color:var(--text);background:var(--panel2);border-color:var(--brand)}
  footer{padding:28px 0 40px;border-top:1px solid var(--line);color:var(--muted);font-size:13px;text-align:center}
  .dot{display:inline-block;width:8px;height:8px;border-radius:50%;background:var(--bad);margin-left:6px}
  .dot.ok{background:var(--ok);box-shadow:0 0 8px rgba(61,220,132,.7)}
  @media(max-width:700px){nav{display:none}.hero{padding-top:48px;padding-bottom:36px}}
</style>
</head>
<body>

<header class="top"><div class="wrap bar">
  <a href="#top" class="logo"><i>⚡</i> web2api</a>
  <nav>
    <a href="#models">مدل‌ها</a><a href="#try">امتحان</a><a href="#features">قابلیت‌ها</a><a href="#start">شروع سریع</a>
  </nav>
  <a href="/admin" class="btn ghost" style="padding:7px 16px">داشبورد</a>
</div></header>

<main id="top">
<div class="wrap hero">
  <h1>یک دروازه‌ی <span>OpenAI-سازگار</span><br>برای چند هوش‌مصنوعی</h1>
  <p>DeepSeek، Gemini و Grok را با یک آدرس و یک کلید استفاده کن؛ همراه با دستیار کدنویسی، NotebookLM و مدیریت کلید کاربران.</p>
  <div class="cta">
    <a href="#try" class="btn">امتحان زنده</a>
    <a href="/agent" class="btn ghost">دستیار کدنویسی</a>
    <a href="/chat" class="btn ghost">چت</a>
  </div>
  <div class="stats">
    <div class="stat"><b id="sModels">—</b><small>مدل در دسترس</small></div>
    <div class="stat"><b id="sProviders">—</b><small>ارائه‌دهنده</small></div>
    <div class="stat"><b id="sAccounts">—</b><small>حساب سالم</small></div>
    <div class="stat"><b><span class="dot" id="sDot"></span><span id="sHealth">…</span></b><small>وضعیت سرور</small></div>
  </div>
</div>

<section id="models"><div class="wrap">
  <h2>مدل‌ها</h2>
  <p class="lead">فهرست زنده از <code>/v1/models</code>؛ هر مدل خودکار به ارائه‌دهنده‌ی خودش می‌رود.</p>
  <div id="modelGroups"><span class="hint">در حال بارگذاری…</span></div>
</div></section>

<section id="try"><div class="wrap">
  <h2>امتحان زنده</h2>
  <p class="lead">یک پیام بفرست و پاسخ را ببین. کلید فقط در مرورگر خودت می‌ماند.</p>
  <div class="card try">
    <div class="row">
      <input id="key" type="password" class="grow" placeholder="کلید API (w2a-… یا API_KEY مالک)" dir="ltr" autocomplete="off">
      <select id="model" class="grow"></select>
    </div>
    <div class="row">
      <textarea id="prompt" rows="2" class="grow" placeholder="مثلاً: قضیه‌ی فیثاغورس را در دو جمله توضیح بده"></textarea>
      <button class="btn" id="send">ارسال</button>
    </div>
    <div class="out" id="out">پاسخ اینجا نمایش داده می‌شود.</div>
    <span class="hint" id="meta"></span>
  </div>
</div></section>

<section id="features"><div class="wrap">
  <h2>قابلیت‌ها</h2>
  <p class="lead">همه‌چیز از یک داشبورد مدیریت می‌شود.</p>
  <div class="grid">
    <div class="card"><div class="ic">🔀</div><h3>چند ارائه‌دهنده</h3><p>DeepSeek، Gemini و Grok پشت یک API؛ چرخش خودکار بین حساب‌های سالم.</p></div>
    <div class="card"><div class="ic">🔐</div><h3>کلیدهای جدا</h3><p>برای هر پروژه یا نفر کلید مجزا بساز؛ مصرف هرکدام جدا شمارش می‌شود.</p></div>
    <div class="card"><div class="ic">🧩</div><h3>دستیار کدنویسی</h3><p>مثل Claude Code: درخت فایل، دیف خط‌به‌خط، تأیید قبل از نوشتن و پیش‌نمایش زنده.</p></div>
    <div class="card"><div class="ic">📓</div><h3>NotebookLM</h3><p>ساخت notebook، افزودن منبع و پرسش با ارجاع به منبع از داخل داشبورد.</p></div>
    <div class="card"><div class="ic">🧮</div><h3>ریاضی‌یار</h3><p>حل گام‌به‌گام مسائل ریاضی با موتور نمادین و چند مدل هوش‌مصنوعی.</p></div>
    <div class="card"><div class="ic">📡</div><h3>استریم SSE</h3><p>پاسخ تکه‌تکه با همان قالب OpenAI؛ سازگار با ابزارهای موجود.</p></div>
  </div>
</div></section>

<section id="start"><div class="wrap">
  <h2>شروع سریع</h2>
  <p class="lead">آدرس پایه <code dir="ltr" id="base"></code> است.</p>
  <div class="tabs" id="tabs">
    <button data-t="curl" class="on">curl</button><button data-t="py">Python</button><button data-t="js">JavaScript</button>
  </div>
  <pre id="code"><button class="copy" id="copy">کپی</button><code id="codeText"></code></pre>
</div></section>
</main>

<footer><div class="wrap">web2api · فقط برای اهداف آموزشی و پژوهشی · <a href="/admin" style="text-decoration:underline">داشبورد</a></div></footer>

<script>
const $ = s => document.querySelector(s);
const base = location.origin + '/v1';
$('#base').textContent = base;

const PROV = {'deepseek-web':'DeepSeek','gemini-web':'Gemini','grok-web':'Grok'};
let models = [];

async function init(){
  try{
    const r = await fetch('/v1/models'); const j = await r.json();
    models = j.data || [];
  }catch(e){}
  const groups = {};
  models.forEach(m => (groups[m.owned_by] = groups[m.owned_by] || []).push(m));
  $('#sModels').textContent = models.length;
  $('#sProviders').textContent = Object.keys(groups).length;
  $('#modelGroups').innerHTML = Object.keys(groups).map(p =>
    '<div class="group"><h4>'+(PROV[p]||p)+'</h4><div class="chips">'+
    groups[p].map(m => '<span class="chip"><b>'+m.id+'</b></span>').join('')+'</div></div>').join('') || '<span class="hint">مدلی یافت نشد.</span>';
  $('#model').innerHTML = models.map(m => '<option value="'+m.id+'">'+(PROV[m.owned_by]||m.owned_by)+' — '+m.id+'</option>').join('');
  try{
    const h = await (await fetch('/health')).json();
    const ok = h.status === 'ok' || h.ok === true || h.accounts !== undefined;
    $('#sDot').className = 'dot' + (ok ? ' ok' : ''); $('#sHealth').textContent = ok ? 'آنلاین' : 'نامشخص';
    const healthy = (h.accounts_ok ?? h.healthy_accounts ?? h.accounts);
    $('#sAccounts').textContent = (typeof healthy === 'number') ? healthy : '—';
  }catch(e){ $('#sHealth').textContent = 'آفلاین'; }
  $('#key').value = localStorage.getItem('w2a_demo_key') || '';
  renderCode('curl');
}

$('#send').onclick = async () => {
  const key = $('#key').value.trim(), prompt = $('#prompt').value.trim(), model = $('#model').value;
  const out = $('#out'); out.className = 'out';
  if(!prompt){ out.textContent = 'اول یک پیام بنویس.'; return; }
  if(!key){ out.className = 'out err'; out.textContent = 'کلید API را وارد کن.'; return; }
  localStorage.setItem('w2a_demo_key', key);
  $('#send').disabled = true; out.textContent = '⏳ در حال دریافت پاسخ…'; $('#meta').textContent = '';
  const t0 = performance.now();
  try{
    const r = await fetch('/v1/chat/completions', {method:'POST', headers:{'Content-Type':'application/json','Authorization':'Bearer '+key},
      body: JSON.stringify({model, stream:false, messages:[{role:'user', content:prompt}]})});
    const j = await r.json();
    if(!r.ok) throw new Error((j.detail && j.detail.error && j.detail.error.message) || ('HTTP '+r.status));
    out.textContent = j.choices[0].message.content || '(پاسخ خالی)';
    $('#meta').textContent = 'مدل: ' + model + ' · ' + ((performance.now()-t0)/1000).toFixed(1) + ' ثانیه';
  }catch(e){ out.className = 'out err'; out.textContent = '❌ ' + (e.message || e); }
  $('#send').disabled = false;
};

const SNIP = {
  curl: () => 'curl '+base+'/chat/completions \\\n  -H "Authorization: Bearer <YOUR_KEY>" \\\n  -H "Content-Type: application/json" \\\n  -d \'{"model":"'+(models[0]?models[0].id:'deepseek-chat')+'","messages":[{"role":"user","content":"سلام"}]}\'',
  py: () => 'from openai import OpenAI\n\nclient = OpenAI(base_url="'+base+'", api_key="<YOUR_KEY>")\nr = client.chat.completions.create(\n    model="'+(models[0]?models[0].id:'deepseek-chat')+'",\n    messages=[{"role": "user", "content": "سلام"}],\n)\nprint(r.choices[0].message.content)',
  js: () => 'const r = await fetch("'+base+'/chat/completions", {\n  method: "POST",\n  headers: { "Authorization": "Bearer <YOUR_KEY>", "Content-Type": "application/json" },\n  body: JSON.stringify({ model: "'+(models[0]?models[0].id:'deepseek-chat')+'", messages: [{ role: "user", content: "سلام" }] }),\n});\nconsole.log((await r.json()).choices[0].message.content);'
};
function renderCode(t){
  $('#codeText').textContent = SNIP[t]();
  document.querySelectorAll('#tabs button').forEach(b => b.classList.toggle('on', b.dataset.t === t));
}
$('#tabs').onclick = e => { if(e.target.dataset.t) renderCode(e.target.dataset.t); };
$('#copy').onclick = async () => { await navigator.clipboard.writeText($('#codeText').textContent); $('#copy').textContent = 'کپی شد ✓'; setTimeout(()=>$('#copy').textContent='کپی',1500); };
init();
</script>
</body>
</html>
"""
