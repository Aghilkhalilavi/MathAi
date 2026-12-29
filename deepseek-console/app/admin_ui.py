"""داشبورد مدیریت فارسی برای web2api (فقط DeepSeek، چندکاربره): HTML + Tailwind (CDN) + Alpine.js (CDN)."""

ADMIN_HTML = """<!DOCTYPE html>
<html lang="fa" dir="rtl">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>داشبورد web2api</title>
<link rel="icon" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 100 100'%3E%3Ctext y='.9em' font-size='90'%3E%E2%9A%99%EF%B8%8F%3C/text%3E%3C/svg%3E">
<script src="https://cdn.tailwindcss.com"></script>
<script defer src="https://cdn.jsdelivr.net/npm/alpinejs@3.x.x/dist/cdn.min.js"></script>
<style>
  :root{
    --bg:#0a0c11; --panel:#12151c; --panel2:#171b24; --border:#232834; --border2:#2c3341;
    --text:#e7e9ee; --muted:#8b93a3; --accent:#4f8cff; --accent2:#7c5cff;
    --ok:#3ddc84; --warn:#e8b339; --bad:#ff5c5c;
  }
  *{box-sizing:border-box}
  body{font-family:'Vazirmatn',Tahoma,system-ui,sans-serif;background:
    radial-gradient(1200px 500px at 20% -10%, rgba(79,140,255,.08), transparent),
    radial-gradient(1000px 500px at 100% 0%, rgba(124,92,255,.06), transparent),
    var(--bg);
    color:var(--text);min-height:100vh}
  ::-webkit-scrollbar{width:9px;height:9px} ::-webkit-scrollbar-thumb{background:#2a2f3a;border-radius:8px}
  ::-webkit-scrollbar-thumb:hover{background:#394054}
  [x-cloak]{display:none!important}

  .card{background:var(--panel);border:1px solid var(--border);border-radius:16px;transition:border-color .18s ease, transform .18s ease}
  .card.hoverable:hover{border-color:var(--border2)}
  .chip{font-size:.72rem;padding:.2rem .65rem;border-radius:999px;border:1px solid var(--border);background:var(--panel2);display:inline-flex;align-items:center;gap:.3rem}
  .status-ok{color:var(--ok)}.status-cooldown{color:var(--warn)}.status-invalid{color:var(--bad)}.status-unknown{color:var(--muted)}
  .dot{width:.5rem;height:.5rem;border-radius:999px;display:inline-block}
  .dot-ok{background:var(--ok);box-shadow:0 0 8px rgba(61,220,132,.7)}
  .dot-bad{background:var(--bad);box-shadow:0 0 8px rgba(255,92,92,.6)}

  .btn{background:linear-gradient(135deg,var(--accent),#3f7cf0);color:#fff;border-radius:10px;padding:.55rem 1.1rem;font-weight:600;
    box-shadow:0 1px 0 rgba(255,255,255,.08) inset, 0 4px 14px -6px rgba(79,140,255,.6);transition:transform .12s ease, box-shadow .12s ease, opacity .12s ease}
  .btn:hover{transform:translateY(-1px);box-shadow:0 1px 0 rgba(255,255,255,.1) inset, 0 8px 20px -8px rgba(79,140,255,.7)}
  .btn:active{transform:translateY(0)}
  .btn:disabled{opacity:.55;cursor:default;transform:none;box-shadow:none}
  .btn-ghost{background:transparent;border:1px solid var(--border);color:var(--muted);border-radius:10px;padding:.4rem .85rem;transition:all .15s ease}
  .btn-ghost:hover{color:var(--text);border-color:var(--border2);background:var(--panel2)}
  .btn-danger{background:transparent;border:1px solid var(--border);color:var(--bad);border-radius:8px;padding:.3rem .65rem;font-size:.78rem;transition:all .15s ease}
  .btn-danger:hover{background:rgba(255,92,92,.1);border-color:rgba(255,92,92,.4)}

  input,select,textarea{background:var(--panel2);border:1px solid var(--border);border-radius:10px;padding:.6rem .85rem;color:var(--text);transition:border-color .15s ease, box-shadow .15s ease}
  input:focus,select:focus,textarea:focus{outline:none;border-color:var(--accent);box-shadow:0 0 0 3px rgba(79,140,255,.15)}
  input::placeholder{color:#5a6172}

  table{width:100%;font-size:.86rem;border-collapse:collapse}
  th{color:var(--muted);text-align:right;font-weight:500;font-size:.72rem;text-transform:uppercase;letter-spacing:.03em;padding:.55rem .5rem}
  td{padding:.65rem .5rem;border-top:1px solid #1a1f29;vertical-align:middle}
  tbody tr{transition:background .12s ease}
  tbody tr:hover{background:rgba(255,255,255,.015)}

  .tab-btn{padding:.5rem 1.1rem;border-radius:10px;color:var(--muted);border:1px solid var(--border);font-size:.86rem;transition:all .15s ease;background:transparent}
  .tab-btn:hover{color:var(--text)}
  .tab-btn.active{background:var(--panel2);color:var(--text);border-color:var(--accent)}

  .navbar{position:sticky;top:0;z-index:40;backdrop-filter:blur(10px);background:rgba(10,12,17,.85);border-bottom:1px solid var(--border)}
  .navlink{color:var(--muted);font-size:.82rem;padding:.4rem .7rem;border-radius:8px;white-space:nowrap;transition:all .15s ease}
  .navlink:hover{color:var(--text);background:var(--panel2)}
  .navlink.active{color:var(--text);background:var(--panel2)}
  .table-wrap{overflow-x:auto;border-radius:10px}
  .status-cell{display:inline-flex;align-items:center;gap:.4rem}
  section.card > h2{margin-bottom:.35rem}

  .toast{background:var(--panel);border:1px solid var(--border2);border-radius:12px;padding:.7rem 1rem;box-shadow:0 10px 30px -8px rgba(0,0,0,.5);min-width:220px}
  .toast.ok{border-color:rgba(61,220,132,.4)}
  .toast.err{border-color:rgba(255,92,92,.4)}

  .pulse{animation:pulse 1.6s ease-in-out infinite}
  @keyframes pulse{0%,100%{opacity:1}50%{opacity:.45}}
  .spin{animation:spin 1s linear infinite}
  @keyframes spin{to{transform:rotate(360deg)}}

  .bubble{border-radius:14px;padding:.6rem .9rem;max-width:88%;line-height:1.65}
  .bubble.user{background:linear-gradient(135deg,rgba(79,140,255,.18),rgba(79,140,255,.08));border:1px solid rgba(79,140,255,.25);margin-inline-start:auto}
  .bubble.assistant{background:var(--panel2);border:1px solid var(--border)}

  .section-title{display:flex;align-items:center;gap:.5rem}
  .kbd{font-family:ui-monospace,monospace;font-size:.72rem;background:var(--panel2);border:1px solid var(--border);border-radius:6px;padding:.05rem .4rem}

  /* همان زبان بصری صفحهٔ اصلی چت */
  :root{
    --bg:#f7f8fa;--panel:#fff;--panel2:#f0f2f5;--border:#e4e7ec;--border2:#cfd5de;
    --text:#17191c;--muted:#747b86;--accent:#4d6bfe;--accent2:#3655e5;
    --ok:#168a50;--warn:#a46806;--bad:#d92d20;
  }
  html{scroll-behavior:smooth;background:var(--bg)}
  body{font-family:Tahoma,"Segoe UI",system-ui,sans-serif;background:var(--bg);color:var(--text);min-height:100vh;margin:0;padding-left:280px}
  ::-webkit-scrollbar-thumb{background:#cfd4dc}::-webkit-scrollbar-thumb:hover{background:#b8bec8}
  .navbar{position:fixed;inset:0 auto 0 0;width:280px;background:#f1f3f6;border:0;border-right:1px solid var(--border);backdrop-filter:none;z-index:40}
  .navbar>div{height:100%;width:100%;padding:18px 14px!important;margin:0!important;display:flex!important;flex-direction:column;align-items:stretch!important;flex-wrap:nowrap!important;gap:0!important}
  .admin-brand{display:flex;align-items:center;gap:10px;padding:2px 6px 18px;color:var(--text);text-decoration:none}
  .admin-brand-mark{width:34px;height:34px;border-radius:11px;background:linear-gradient(145deg,#5e7cff,#3655e5);display:grid;place-items:center;color:#fff;font-weight:900;box-shadow:0 8px 18px #4d6bfe24}
  .admin-brand small{display:block;color:var(--muted);font-size:11px;font-weight:400;margin-top:2px}
  .admin-nav-title{font-size:11px;color:#9197a1;padding:10px 8px 8px}
  .admin-nav{display:flex!important;flex-direction:column;align-items:stretch!important;gap:4px!important;overflow:auto}
  .navlink{color:#5f6772;font-size:13px;padding:10px 12px;border-radius:10px;text-decoration:none}
  .navlink:hover,.navlink.active{color:#16245f;background:#fff;box-shadow:0 1px 3px #14203714}
  .admin-nav-separator{height:1px;background:var(--border);margin:10px 6px}
  .admin-sidebar-foot{margin-top:auto;border-top:1px solid var(--border);padding-top:12px;display:grid;gap:6px}
  .admin-sidebar-foot .btn-ghost{width:100%;justify-content:center}
  .admin-content{max-width:1120px;margin:0 auto;padding:28px 24px 42px}
  .card{background:#fff;border:1px solid var(--border);border-radius:16px;box-shadow:0 1px 3px #1420370a}
  .card.hoverable:hover{border-color:#cbd2dc;box-shadow:0 5px 18px #1420370b;transform:translateY(-1px)}
  .chip{background:#f1f3f6;border-color:var(--border);color:#626a76}
  .btn{border:0;background:var(--accent);color:#fff;border-radius:11px;box-shadow:none}
  .btn:hover{background:#405de8;box-shadow:0 7px 18px #4d6bfe2b}
  .btn-ghost{background:#fff;border-color:var(--border);color:#606875}
  .btn-ghost:hover{background:#f7f8fa;border-color:#cfd5de;color:#303641}
  .btn-danger{background:#fff;border-color:#f0c7c4;color:var(--bad)}
  .btn-danger:hover{background:#fff1f0;border-color:#e8aaa5}
  input,select,textarea{background:#fff;border-color:#d9dde4;color:var(--text)}
  input::placeholder{color:#9aa1ab}
  input:focus,select:focus,textarea:focus{border-color:#9dacff;box-shadow:0 0 0 3px #4d6bfe16}
  td{border-top-color:#edf0f3}tbody tr:hover{background:#fafbfc}
  .tab-btn{background:#fff;border-color:var(--border);color:#606875}
  .tab-btn.active{background:#eef1ff;color:#334fcf;border-color:#aeb9ff}
  .bubble.user{background:#f1f3f6;border-color:#e2e5ea}.bubble.assistant{background:#fff;border-color:var(--border)}
  .toast{background:#20242b;color:#fff;border:0;box-shadow:0 10px 30px #10151f2b}
  .kbd{background:#eef1ff;border-color:#dce1ff;color:#405ce0!important}
  .text-gray-400{color:#747b86!important}.text-gray-500{color:#8b929d!important}.text-blue-400{color:#405ce0!important}
  .text-yellow-300{color:#8a5900!important}.text-green-400{color:#168a50!important}
  .border-yellow-700\\/50{border-color:#ead9a4!important}.bg-yellow-900\\/10{background:#fffaf0!important}
  .bg-\\[\\#171b24\\]{background:#f7f8fa!important}.bg-\\[\\#0b0d12\\]{background:#f0f2f5!important}
  pre{color:#343a44}
  .auth-backdrop{position:fixed;inset:0;background:#0f141f61;backdrop-filter:blur(4px);display:grid;place-items:center;z-index:80;padding:18px}
  .auth-card{width:min(420px,100%);background:#fff;border-radius:20px;padding:24px;box-shadow:0 22px 60px #0a122533}
  .auth-card h2{margin:0 0 7px;font-size:20px}.auth-card p{color:var(--muted);line-height:1.7;font-size:13px}.auth-card input{width:100%;direction:ltr}.auth-error{color:var(--bad)!important;margin:8px 0 0}
  .auth-actions{display:flex;gap:8px;margin-top:14px}.auth-actions .btn{flex:1}
  .table-limit{max-height:360px;overflow:auto;border:1px solid var(--border);border-radius:12px}
  .table-limit th{position:sticky;top:0;background:#f7f8fa;z-index:1;border-bottom:1px solid var(--border)}
  .card{margin-bottom:20px!important}
  .admin-content>.card:last-child{margin-bottom:0!important}
  .section-title{font-size:15px;margin-bottom:10px!important}
  .section-title+p{margin-bottom:14px!important}
  .table-wrap{max-width:100%}
  @media(max-width:760px){.admin-content{padding:16px 12px 28px}.table-limit{max-height:300px}}
  @media(max-width:760px){body{padding-left:0}.navbar{position:relative;width:100%;height:auto;border-right:0;border-bottom:1px solid var(--border)}.navbar>div{padding:12px!important}.admin-brand{padding-bottom:10px}.admin-nav{display:grid!important;grid-template-columns:repeat(2,minmax(0,1fr));max-height:none}.admin-nav-title,.admin-nav-separator{display:none}.admin-sidebar-foot{margin-top:10px}.admin-content{padding:20px 12px}.navlink{text-align:center}}
</style>
</head>
<body x-data="dashboard()" x-init="init()" class="min-h-screen" :class="{'overflow-hidden':false}">

<!-- ورود مالک؛ ظاهر آن با پنجرهٔ کلید صفحهٔ چت یکسان است -->
<div class="auth-backdrop" x-show="!ownerKey" x-cloak>
  <form class="auth-card" @submit.prevent="doLogin()">
    <h2>کلید مدیریت</h2>
    <p>مقدار <code>API_KEY</code> فایل <code>.env</code> را وارد کنید؛ این کلید با userToken حساب DeepSeek متفاوت است و فقط در مرورگر همین دستگاه ذخیره می‌شود.</p>
    <input type="password" x-model="loginInput" autocomplete="current-password" placeholder="API_KEY مالک (فقط حروف و اعداد لاتین)">
    <p class="auth-error" x-show="loginError" x-text="loginError"></p>
    <div class="auth-actions"><button class="btn" type="submit" :disabled="loggingIn" x-text="loggingIn ? 'در حال بررسی…' : 'ورود به مدیریت'"></button></div>
  </form>
</div>

<!-- Navbar -->
<nav class="navbar">
  <div class="max-w-6xl mx-auto px-4 py-3 flex items-center flex-wrap gap-x-1 gap-y-2">
    <a href="/" class="admin-brand">
      <span class="admin-brand-mark">D</span>
      <span><b>DeepSeek Chat</b><small>مدیریت دستیار محلی</small></span>
      <span class="dot" :class="health ? 'dot-ok' : 'dot-bad pulse'" :title="health ? 'آنلاین' : 'آفلاین'"></span>
    </a>
    <div class="admin-nav-title">مدیریت</div>
    <div class="admin-nav">
      <a href="#accounts" class="navlink">🔑 حساب‌ها</a>
      <a href="#keys" class="navlink">🔐 کلیدهای اتصال</a>
      <a href="#test" class="navlink">🧪 تست زنده</a>
      <a href="#notebooklm" class="navlink">📓 NotebookLM</a>
      <a href="#conversations" class="navlink">💬 مکالمات</a>
      <a href="#logs" class="navlink">📜 لاگ‌ها</a>
      <a href="#usage" class="navlink">📖 نحوه استفاده</a>
      <span class="admin-nav-separator"></span>
      <div class="admin-nav-title">برنامه‌ها</div>
      <a href="/chat" class="navlink">💬 چت</a>
      <a href="/math" class="navlink">🧮 ریاضی‌یار</a>
      <a href="/agent" class="navlink">🧩 افزونه</a>
    </div>
    <div class="admin-sidebar-foot">
      <a href="/chat" class="navlink">← بازگشت به چت</a>
      <button class="btn-ghost text-xs shrink-0 flex items-center gap-1.5" @click="loadAll(true)" :disabled="refreshing"><span :class="refreshing && 'spin'">🔄</span><span>به‌روزرسانی</span></button>
      <button class="navlink text-right" @click="logout()">خروج از مدیریت</button>
    </div>
  </div>
</nav>

<!-- Toasts -->
<div class="fixed top-4 left-4 z-50 flex flex-col gap-2" style="max-width:320px">
  <template x-for="t in toasts" :key="t.id">
    <div class="toast" :class="t.kind" x-show="true" x-transition:enter="transition ease-out duration-200" x-transition:enter-start="opacity-0 -translate-y-2" x-transition:enter-end="opacity-100 translate-y-0" x-transition:leave="transition ease-in duration-150" x-transition:leave-start="opacity-100" x-transition:leave-end="opacity-0">
      <p class="text-sm" x-text="t.text"></p>
    </div>
  </template>
</div>

<main class="admin-content">

  <div class="mb-6">
    <h1 class="text-2xl font-bold flex items-center gap-2">داشبورد web2api</h1>
    <p class="text-sm text-gray-400 mt-1">دروازه‌ی محلی و سازگار با OpenAI برای DeepSeek، با پشتیبانی چندکاربره &middot; endpoint: <span class="kbd text-blue-400">POST /v1/chat/completions</span></p>
  </div>

  <div class="card p-4 mb-6 border-yellow-700/50 bg-yellow-900/10">
    <p class="text-sm text-yellow-300">⚠️ این پروژه فقط برای اهداف آموزشی و پژوهشی است. استفاده از آن ممکن است ناقض شرایط خدمات سرویس‌های هدف باشد و منجر به مسدود شدن حساب کاربری شود. مسئولیت هرگونه استفاده نادرست بر عهده‌ی کاربر است.</p>
  </div>

  <div class="grid grid-cols-2 md:grid-cols-5 gap-3 mb-8">
    <div class="card hoverable p-4"><div class="text-xs text-gray-400">وضعیت سرور</div><div class="text-xl font-bold mt-1 flex items-center gap-2" :class="health ? 'status-ok' : 'status-invalid'"><span class="dot" :class="health ? 'dot-ok' : 'dot-bad'"></span><span x-text="health ? 'آنلاین' : 'آفلاین'"></span></div></div>
    <div class="card hoverable p-4"><div class="text-xs text-gray-400">حساب‌های DeepSeek</div><div class="text-xl font-bold mt-1" x-text="accounts.length"></div></div>
    <div class="card hoverable p-4"><div class="text-xs text-gray-400">حساب‌های سالم</div><div class="text-xl font-bold mt-1 status-ok" x-text="accounts.filter(a=>a.status==='ok').length"></div></div>
    <div class="card hoverable p-4"><div class="text-xs text-gray-400">کاربران</div><div class="text-xl font-bold mt-1" x-text="users.length"></div></div>
    <div class="card hoverable p-4"><div class="text-xs text-gray-400">مکالمات</div><div class="text-xl font-bold mt-1" x-text="conversations.length"></div></div>
  </div>

  <!-- حساب‌ها (DeepSeek / Gemini / Grok) -->
  <div id="accounts" class="card p-5 mb-6 scroll-mt-20">
    <h2 class="font-bold mb-1 section-title">🔑 حساب‌ها <span class="chip">استخر توکن با چرخش خودکار</span></h2>
    <p class="text-xs text-gray-400 mb-3">چند حساب اضافه کن تا سرور خودش بین سالم‌ترین‌ها بچرخد و در صورت خطا یا محدودیت، بقیه را امتحان کند.</p>
    <div class="row flex flex-wrap gap-2 mb-1">
      <select x-model="accProvider" class="w-48">
        <option value="deepseek-web">DeepSeek (userToken)</option>
        <option value="gemini-web">Gemini (کوکیِ مرورگر)</option>
        <option value="grok-web">Grok (توکنِ SSO)</option>
      </select>
      <input id="token" x-model="accToken" class="flex-1 min-w-[min(280px,100%)]" placeholder="توکن / کوکی حساب">
      <input x-model="accName" class="w-40" placeholder="نام (اختیاری)">
      <button class="btn flex items-center gap-1.5" @click="addAccount()" :disabled="addingAccount">
        <span x-show="addingAccount" class="spin">⏳</span><span x-text="addingAccount ? 'در حال بررسی...' : 'افزودن حساب'"></span>
      </button>
    </div>
    <div class="table-wrap mt-3">
    <table>
      <thead><tr><th>ارائه‌دهنده</th><th>نام</th><th>وضعیت</th><th>توکن</th><th>خطاها</th><th>آخرین خطا</th><th></th></tr></thead>
      <tbody>
        <tr x-show="accounts.length===0"><td colspan="7" class="text-gray-500 text-center py-6">هنوز حسابی اضافه نشده است.</td></tr>
        <template x-for="a in accounts" :key="a.id">
          <tr x-transition>
            <td class="text-xs" x-text="a.provider"></td>
            <td x-text="a.name"></td>
            <td><span class="status-cell" :class="'status-'+a.status"><span class="dot" :class="a.status==='ok' ? 'dot-ok' : 'dot-bad'"></span><span x-text="a.status"></span></span></td>
            <td><code x-text="a.secret_preview"></code></td>
            <td x-text="a.failure_count"></td>
            <td class="text-gray-400 text-xs" x-text="a.last_error"></td>
            <td class="whitespace-nowrap"><button class="btn-ghost text-xs" style="padding:.3rem .65rem" @click="recheckAccount(a)" :disabled="rechecking[a.id]"><span x-text="rechecking[a.id] ? '⏳' : '🔄 بازبینی'"></span></button> <button class="btn-danger" @click="delAccount(a.id)">حذف</button></td>
          </tr>
        </template>
      </tbody>
    </table>
    </div>
  </div>

  <!-- کلید محرمانه‌ی اتصال از پروژه‌های دیگر -->
  <div id="keys" class="card p-5 mb-6 scroll-mt-20">
    <h2 class="font-bold mb-1 section-title">🔐 کلید محرمانه <span class="chip">اتصال از پروژه‌های دیگر</span></h2>
    <p class="text-xs text-gray-400 mb-3">برای هر پروژه یا هر نفری که می‌خواهد از این دروازه استفاده کند، یک کلید محرمانه‌ی جدا بساز. همه از یک آدرس (<code>base_url</code>) و همان استخر حساب‌های DeepSeek بالا استفاده می‌کنند، ولی مصرف هرکدام جدا شمارش می‌شود.</p>
    <div class="flex flex-wrap gap-2 mb-2">
      <input x-model="newUserName" class="flex-1 min-w-[200px]" @keydown.enter="addUser()" placeholder="این کلید برای چیه؟ (مثلاً «Math Solver AI» یا «پروژه Y»)">
      <button class="btn" @click="addUser()">ساخت کلید جدید</button>
    </div>
    <div class="card p-3 !bg-[#171b24] mb-3" x-show="newUserKey" x-cloak x-transition:enter="transition ease-out duration-250" x-transition:enter-start="opacity-0 -translate-y-1" x-transition:enter-end="opacity-100 translate-y-0">
      <p class="text-sm text-green-400 mb-2">✅ کلید ساخته شد — فقط همین یک‌بار کامل نمایش داده می‌شود؛ این را داخل پروژه‌ی دیگر بگذار:</p>
      <pre class="text-xs bg-[#0b0d12] rounded-lg p-3 overflow-x-auto" x-text="'DEEPSEEK_GATEWAY_BASE_URL=' + gatewayUrl + '\\nDEEPSEEK_GATEWAY_API_KEY=' + newUserKey"></pre>
      <button class="btn-ghost text-xs mt-2 flex items-center gap-1" @click="copyText('DEEPSEEK_GATEWAY_BASE_URL=' + gatewayUrl + '\\nDEEPSEEK_GATEWAY_API_KEY=' + newUserKey, $event)">
        <span x-text="copied ? '✅ کپی شد' : '📋 کپی'"></span>
      </button>
    </div>
    <div class="table-wrap">
    <table>
      <thead><tr><th>نام</th><th>کلید API</th><th title="همه‌ی درخواست‌های این کلید در یک چت ثابت DeepSeek">یک چت واحد</th><th>تعداد چت</th><th>تعداد درخواست</th><th>آخرین استفاده</th><th></th></tr></thead>
      <tbody>
        <tr x-show="users.length===0"><td colspan="7" class="text-gray-500 text-center py-6">هنوز کلیدی ساخته نشده — بدون کلید، سرور برای همه (فقط لوکال) باز است.</td></tr>
        <template x-for="u in users" :key="u.id">
          <tr x-transition>
            <td x-text="u.name"></td>
            <td><code class="text-xs" x-text="u.api_key.slice(0,14)+'…'"></code></td>
            <td><input type="checkbox" :checked="u.single_chat" @change="setSingleChat(u, $event.target.checked)" style="width:auto;padding:0"></td>
            <td><span class="chip" x-text="u.chat_count"></span></td>
            <td x-text="u.request_count"></td>
            <td class="text-xs text-gray-400" x-text="u.last_used_at ? new Date(u.last_used_at*1000).toLocaleString('fa-IR') : '—'"></td>
            <td><button class="btn-danger" @click="delUser(u.id)">حذف</button></td>
          </tr>
        </template>
      </tbody>
    </table>
    </div>
  </div>

  <!-- تست زنده: چت / کد -->
  <div id="test" class="card p-5 mb-6 scroll-mt-20">
    <h2 class="font-bold mb-3 section-title">🧪 تست زنده</h2>
    <div class="tabs flex gap-2 mb-3">
      <button class="tab-btn" :class="testTab==='chat' && 'active'" @click="testTab='chat'">💬 چت</button>
      <button class="tab-btn" :class="testTab==='code' && 'active'" @click="testTab='code'">💻 کد</button>
    </div>
    <div class="flex flex-wrap gap-2 mb-3 items-center">
      <select x-model="chatModel" class="min-w-[220px]">
        <template x-for="m in allModels" :key="m.id">
          <option :value="m.id" x-text="m.description || m.id"></option>
        </template>
      </select>
      <label class="text-sm text-gray-400 flex items-center gap-1"><input type="checkbox" x-model="chatStream" class="w-auto"> استریم</label>
      <span class="text-xs text-gray-500" x-show="testTab==='code'">پاسخ‌ها کوتاه و کدمحور خواهند بود (بدون توضیح اضافه)</span>
      <button class="btn-ghost text-xs mr-auto" @click="chatLog=[]" x-show="chatLog.length">پاک کردن</button>
    </div>
    <div class="bg-[#171b24] border border-[var(--border)] rounded-xl p-3 min-h-[150px] max-h-[400px] overflow-y-auto text-sm leading-6 mb-3 flex flex-col gap-2" :dir="testTab==='code' ? 'ltr' : 'rtl'" x-ref="chatBox">
      <span class="text-gray-500" x-show="chatLog.length===0" x-text="testTab==='code' ? 'یک سوال کدنویسی بپرس...' : 'یک پیام بفرست تا دروازه رو تست کنی...'"></span>
      <template x-for="(m,i) in chatLog" :key="i">
        <div class="bubble" :class="[m.role==='user' ? 'user' : 'assistant', testTab==='code' && 'font-mono']" :style="testTab==='code' ? 'text-align:left;white-space:pre-wrap' : 'white-space:pre-wrap'" x-text="m.text"></div>
      </template>
      <div x-show="sending" class="text-gray-500 text-xs flex items-center gap-1"><span class="spin">⏳</span> در حال دریافت پاسخ...</div>
    </div>
    <div class="flex gap-2">
      <input class="flex-1" x-model="chatInput" @keydown.enter="sendChat()" :placeholder="testTab==='code' ? 'مثلاً: یک تابع پایتون برای مرتب‌سازی سریع بنویس' : 'پیام‌تو بنویس و Enter بزن'">
      <button class="btn" :disabled="sending" @click="sendChat()" x-text="sending ? 'در حال ارسال...' : 'ارسال'"></button>
    </div>
  </div>

  <!-- مکالمات -->
  <!-- NotebookLM -->
  <div id="notebooklm" class="card p-5 mb-6 scroll-mt-20">
    <h2 class="font-bold mb-1 section-title">📓 NotebookLM <span class="chip">منبع‌محور، با ارجاع</span></h2>
    <p class="text-xs text-gray-400 mb-3">نیازمند لاگینِ گوگل (<code>notebooklm login</code>) و پروکسی روشن. یک notebook بساز، لینک منبع اضافه کن و از روی همان منابع سؤال بپرس.</p>
    <div class="row flex flex-wrap gap-2 mb-3">
      <input x-model="nbTitle" class="flex-1 min-w-[200px]" placeholder="عنوان notebook جدید" @keydown.enter="nbCreate()">
      <button class="btn" @click="nbCreate()" :disabled="nbBusy || !nbTitle.trim()">ساخت</button>
      <button class="btn-ghost" @click="nbLoad()" :disabled="nbBusy">🔄 فهرست</button>
    </div>
    <div class="text-sm mb-3" style="color:var(--bad)" x-show="nbError" x-text="nbError"></div>
    <div class="flex flex-wrap gap-2 mb-3" x-show="nbList.length">
      <template x-for="n in nbList" :key="n.id">
        <button class="tab-btn" :class="nbSel===n.id && 'active'" @click="nbSel=n.id" x-text="n.title || n.id.slice(0,8)"></button>
      </template>
    </div>
    <p class="text-xs text-gray-500 mb-3" x-show="!nbList.length && !nbBusy">هنوز notebookی نیست؛ «فهرست» را بزن یا یکی بساز.</p>
    <div x-show="nbSel" x-cloak>
      <div class="row flex flex-wrap gap-2 mb-3">
        <input x-model="nbUrl" class="flex-1 min-w-[200px]" placeholder="https://… لینک منبع (وب‌سایت، یوتیوب، …)" dir="ltr" @keydown.enter="nbAddSource()">
        <button class="btn-ghost" @click="nbAddSource()" :disabled="nbBusy || !nbUrl.trim()">+ افزودن منبع</button>
      </div>
      <div class="row flex flex-wrap gap-2 mb-3">
        <input x-model="nbQuestion" class="flex-1 min-w-[200px]" placeholder="سؤالت را از منابع بپرس…" @keydown.enter="nbAsk()">
        <button class="btn" @click="nbAsk()" :disabled="nbBusy || !nbQuestion.trim()">
          <span x-show="nbBusy" class="spin">⏳</span><span x-text="nbBusy ? 'در حال کار…' : 'بپرس'"></span>
        </button>
      </div>
      <div class="flex flex-col gap-2">
        <template x-for="(m,i) in nbChat" :key="i">
          <div class="bubble" :class="m.role" style="white-space:pre-wrap" x-text="m.text"></div>
        </template>
      </div>
    </div>
  </div>

  <div id="conversations" class="card p-5 mb-6 scroll-mt-20">
    <h2 class="font-bold mb-3 section-title">💬 مکالمات</h2>
    <div class="table-wrap table-limit">
    <table>
      <thead><tr><th>شناسه</th><th>عنوان</th><th>کاربر</th><th>مدل</th><th></th></tr></thead>
      <tbody>
        <tr x-show="conversations.length===0"><td colspan="5" class="text-gray-500 text-center py-6">مکالمه‌ای ثبت نشده است.</td></tr>
        <template x-for="c in conversations.slice(0,50)" :key="c.id">
          <tr x-transition>
            <td><code x-text="c.id"></code></td>
            <td x-text="c.title"></td>
            <td class="text-xs" x-text="userName(c.user_id)"></td>
            <td x-text="c.model"></td>
            <td><button class="btn-danger" @click="delConv(c.id)">حذف</button></td>
          </tr>
        </template>
      </tbody>
    </table>
    </div>
    <p class="text-xs text-gray-500 mt-2" x-show="conversations.length>50">و <span x-text="conversations.length-50"></span> مکالمه‌ی دیگر...</p>
  </div>

  <!-- لاگ‌ها -->
  <div id="logs" class="card p-5 mb-6 scroll-mt-20">
    <h2 class="font-bold mb-3 section-title">📜 لاگ‌های زنده <span class="chip" x-text="logs.length + ' رکورد'"></span></h2>
    <div class="table-wrap table-limit">
    <table>
      <thead><tr><th>زمان</th><th>کاربر</th><th>مدل</th><th>وضعیت</th><th>تاخیر (ms)</th><th>پیام</th></tr></thead>
      <tbody>
        <tr x-show="logs.length===0"><td colspan="6" class="text-gray-500 text-center py-6">هنوز لاگی ثبت نشده است.</td></tr>
        <template x-for="l in logs" :key="l.id">
          <tr x-transition>
            <td class="text-xs text-gray-400" x-text="new Date(l.ts*1000).toLocaleTimeString('fa-IR')"></td>
            <td class="text-xs" x-text="userName(l.user_id)"></td>
            <td x-text="l.model"></td>
            <td><span class="status-cell" :class="l.status==='ok' ? 'status-ok' : 'status-invalid'"><span class="dot" :class="l.status==='ok' ? 'dot-ok' : 'dot-bad'"></span><span x-text="l.status"></span></span></td>
            <td x-text="l.latency_ms"></td>
            <td class="text-xs text-gray-400" x-text="l.message"></td>
          </tr>
        </template>
      </tbody>
    </table>
    </div>
  </div>

  <!-- نحوه استفاده -->
  <div id="usage" class="card p-5 mb-10 scroll-mt-20">
    <h2 class="font-bold mb-3 section-title">📖 نحوه استفاده</h2>
    <div class="flex gap-2 mb-3">
      <button class="tab-btn" :class="usageTab==='curl' && 'active'" @click="usageTab='curl'">curl</button>
      <button class="tab-btn" :class="usageTab==='py' && 'active'" @click="usageTab='py'">Python</button>
      <button class="tab-btn" :class="usageTab==='js' && 'active'" @click="usageTab='js'">JavaScript</button>
    </div>
    <div class="relative">
      <button class="btn-ghost text-xs absolute left-3 top-3" @click="copyText(usageSnippet(), $event)">📋</button>
      <pre class="bg-[#171b24] border border-[var(--border)] rounded-xl p-4 text-xs overflow-x-auto" x-show="usageTab==='curl'">curl http://localhost:8000/v1/chat/completions \\
  -H "Content-Type: application/json" \\
  -H "Authorization: Bearer YOUR_USER_API_KEY" \\
  -d '{"model":"deepseek-chat","messages":[{"role":"user","content":"سلام"}]}'</pre>
      <pre class="bg-[#171b24] border border-[var(--border)] rounded-xl p-4 text-xs overflow-x-auto" x-show="usageTab==='py'" x-cloak>from openai import OpenAI

client = OpenAI(base_url="http://localhost:8000/v1", api_key="YOUR_USER_API_KEY")
resp = client.chat.completions.create(
    model="deepseek-chat",  # یا "deepseek-reasoner", "deepseek-search"
    messages=[{"role": "user", "content": "سلام"}],
    extra_body={"mode": "code"},  # اختیاری: پاسخ کوتاه و کدمحور
)
print(resp.choices[0].message.content)</pre>
      <pre class="bg-[#171b24] border border-[var(--border)] rounded-xl p-4 text-xs overflow-x-auto" x-show="usageTab==='js'" x-cloak>const res = await fetch("http://localhost:8000/v1/chat/completions", {
  method: "POST",
  headers: { "Content-Type": "application/json", "Authorization": "Bearer YOUR_USER_API_KEY" },
  body: JSON.stringify({ model: "deepseek-chat", messages: [{ role: "user", content: "سلام" }] }),
});
console.log((await res.json()).choices[0].message.content);</pre>
    </div>
    <p class="text-xs text-gray-500 mt-2">اگر هیچ کاربری نساخته باشی و <code>API_KEY</code> را هم در <code>.env</code> تنظیم نکرده باشی، سرور بدون نیاز به هدر Authorization هم کار می‌کند (فقط برای استفاده‌ی شخصی روی همین سیستم مناسب است).</p>
  </div>

  <footer class="text-center text-xs text-gray-500 pb-6">web2api &middot; فقط روی سیستم شما اجرا می‌شود &middot; <a class="text-blue-400" href="/health" target="_blank">/health</a></footer>
</main>

<script>
function dashboard(){
  return {
    health:false, accounts:[], users:[], conversations:[], logs:[], allModels:[],
    accToken:'', accName:'', accProvider:'deepseek-web', addingAccount:false,
    newUserName:'', newUserKey:'', gatewayUrl: window.location.origin + '/v1', copied:false, rechecking:{},
    chatModel:'', chatStream:true, chatInput:'', chatLog:[], sending:false, testTab:'chat',
    usageTab:'curl', refreshing:false,
    nbList:[], nbSel:'', nbTitle:'', nbUrl:'', nbQuestion:'', nbChat:[], nbBusy:false, nbError:'',
    toasts:[], _toastSeq:0,
    ownerKey: localStorage.getItem('w2a_owner_key') || '', loginInput:'', loginError:'', loggingIn:false,

    // fetchِ محافظت‌شده — کلیدِ مالک رو خودکار به هر درخواستِ /admin و /admin/api اضافه می‌کنه
    af(url, opts){
      opts = opts || {};
      opts.headers = Object.assign({}, opts.headers, this.ownerKey ? {'Authorization': 'Bearer ' + this.ownerKey} : {});
      return fetch(url, opts);
    },
    normalizeOwnerKey(value){
      let key = String(value || '').trim();
      if(key.startsWith('{')){
        try{
          const parsed = JSON.parse(key);
          key = String(parsed.API_KEY || parsed.api_key || parsed.key || '').trim();
        }catch(e){}
      }
      key = key.replace(/^Bearer\\s+/i, '').trim();
      if((key.startsWith('"') && key.endsWith('"')) || (key.startsWith("'") && key.endsWith("'"))) key = key.slice(1,-1).trim();
      return key;
    },
    async doLogin(){
      this.loginError = '';
      const key = this.normalizeOwnerKey(this.loginInput);
      if(!key){ this.loginError = 'مقدار API_KEY فایل .env را وارد کنید.'; return; }
      if(/[^\\x00-\\xff]/.test(key)){
        this.loginError = 'کلید مدیریت باید فقط شامل نویسه‌های لاتین باشد؛ متن فارسی یا userToken توضیح‌دار وارد نکنید.';
        return;
      }
      this.loggingIn = true;
      try{
        const r = await fetch('/admin/api/accounts', { headers: { 'Authorization': 'Bearer ' + key } });
        if(r.ok){
          this.ownerKey = key;
          localStorage.setItem('w2a_owner_key', this.ownerKey);
          this.loginInput = '';
          await this.loadAll();
        } else {
          this.loginError = 'کلید مالک صحیح نیست؛ مقدار API_KEY فایل .env را وارد کنید، نه userToken حساب DeepSeek.';
        }
      } catch(e){
        this.loginError = 'ارتباط با سرور برقرار نشد. دوباره تلاش کنید.';
      } finally {
        this.loggingIn = false;
      }
    },
    logout(){
      localStorage.removeItem('w2a_owner_key');
      this.ownerKey = '';
    },

    toast(text, kind){
      const id = ++this._toastSeq;
      this.toasts.push({id, text, kind: kind || 'ok'});
      setTimeout(()=>{ this.toasts = this.toasts.filter(t=>t.id!==id); }, 4000);
    },
    copyText(text, ev){
      try{ navigator.clipboard.writeText(text); }catch(e){}
      this.copied = true;
      setTimeout(()=>{ this.copied = false; }, 1800);
    },
    usageSnippet(){
      if(this.usageTab==='py') return 'from openai import OpenAI\\n\\nclient = OpenAI(base_url="http://localhost:8000/v1", api_key="YOUR_USER_API_KEY")';
      if(this.usageTab==='js') return 'fetch("http://localhost:8000/v1/chat/completions", {method:"POST", headers:{"Authorization":"Bearer YOUR_USER_API_KEY"}})';
      return 'curl http://localhost:8000/v1/chat/completions -H "Authorization: Bearer YOUR_USER_API_KEY"';
    },

    async init(){
      await this.loadAll();
      setInterval(()=>this.loadAll(), 15000);
    },
    async loadAll(manual){
      if(manual) this.refreshing = true;
      try{ await fetch('/health').then(r=>r.json()); this.health = true; }catch(e){ this.health = false; }
      if(!this.ownerKey){ if(manual) this.refreshing = false; return; }
      try{
        const accRes = await this.af('/admin/api/accounts');
        if(accRes.status === 401){ this.logout(); return; }
        this.accounts = await accRes.json();
        this.users = await (await this.af('/admin/api/users')).json();
        this.conversations = await (await this.af('/admin/api/conversations')).json();
        this.logs = await (await this.af('/admin/logs?limit=50')).json();
        const models = await (await fetch('/v1/models')).json();
        this.allModels = models.data;
        if(!this.chatModel && this.allModels.length) this.chatModel = this.allModels[0].id;
      }catch(e){}
      if(manual) { this.refreshing = false; this.toast('به‌روزرسانی شد', 'ok'); }
    },
    userName(id){
      if(!id) return 'مالک سرور';
      const u = this.users.find(x=>x.id===id);
      return u ? u.name : id;
    },
    async addAccount(){
      if(!this.accToken.trim()) return;
      this.addingAccount = true;
      try{
        const r = await this.af('/admin/api/accounts', {
          method:'POST', headers:{'Content-Type':'application/json'},
          body: JSON.stringify({provider:this.accProvider, secret:this.accToken.trim(), name:this.accName.trim()})
        });
        const j = await r.json();
        if(j.status === 'ok') this.toast('حساب با موفقیت اضافه شد ✅', 'ok');
        else this.toast('وضعیت: ' + j.status + (j.last_error ? ' — ' + j.last_error : ''), 'err');
        this.accToken = ''; this.accName = '';
      } finally {
        this.addingAccount = false;
        this.loadAll();
      }
    },
    async recheckAccount(a){
      this.rechecking[a.id] = true;
      try{
        const r = await this.af('/admin/api/accounts/'+a.id+'/recheck', {method:'POST'});
        const j = await r.json().catch(()=>({}));
        if(r.ok && j.result === 'ok') this.toast('«'+a.name+'» سالم است ✅', 'ok');
        else if(r.ok && j.result === 'unreachable') this.toast('اتصال به سرویس ممکن نشد: ' + (j.last_error || ''), 'err');
        else this.toast('«'+a.name+'» نامعتبر است: ' + (j.last_error || ''), 'err');
      }catch(e){ this.toast('بازبینی ناموفق بود', 'err'); }
      this.rechecking[a.id] = false;
      this.loadAll();
    },
    async delAccount(id){ await this.af('/admin/api/accounts/'+id, {method:'DELETE'}); this.toast('حساب حذف شد', 'ok'); this.loadAll(); },

    async addUser(){
      if(!this.newUserName.trim()) { this.toast('یک نام برای کلید وارد کن', 'err'); return; }
      const r = await this.af('/admin/api/users', {
        method:'POST', headers:{'Content-Type':'application/json'},
        body: JSON.stringify({name:this.newUserName.trim()})
      });
      const j = await r.json();
      this.newUserKey = j.api_key;
      this.newUserName = '';
      this.toast('کلید جدید ساخته شد', 'ok');
      this.loadAll();
    },
    async setSingleChat(u, on){
      const r = await this.af('/admin/api/users/'+u.id, {method:'PATCH', headers:{'Content-Type':'application/json'}, body: JSON.stringify({single_chat: on})});
      if(r.ok){ u.single_chat = on; this.toast(on ? 'حالت «یک چت واحد» فعال شد' : 'حالت «یک چت واحد» خاموش شد', 'ok'); }
      else { this.toast('تغییر ذخیره نشد', 'err'); this.loadAll(); }
    },
    async delUser(id){ await this.af('/admin/api/users/'+id, {method:'DELETE'}); this.toast('کلید حذف شد', 'ok'); this.loadAll(); },

    async nbCall(url, opts){
      this.nbBusy = true; this.nbError = '';
      try{
        const r = await this.af(url, opts);
        const j = await r.json().catch(()=>({}));
        if(!r.ok) throw new Error((j.detail && j.detail.error && j.detail.error.message) || ('HTTP '+r.status));
        return j;
      } catch(e){ this.nbError = e.message || String(e); return null; }
      finally { this.nbBusy = false; }
    },
    async nbLoad(){
      const j = await this.nbCall('/admin/api/notebooklm/notebooks');
      if(j){ this.nbList = j; if(!this.nbSel && j.length) this.nbSel = j[0].id; }
    },
    async nbCreate(){
      const t = this.nbTitle.trim(); if(!t) return;
      const j = await this.nbCall('/admin/api/notebooklm/notebooks', {method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify({title:t})});
      if(j){ this.nbTitle=''; this.nbList.unshift(j); this.nbSel = j.id; this.nbChat = []; this.toast('notebook ساخته شد ✅','ok'); }
    },
    async nbAddSource(){
      const u = this.nbUrl.trim(); if(!u || !this.nbSel) return;
      const j = await this.nbCall('/admin/api/notebooklm/notebooks/'+this.nbSel+'/sources', {method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify({url:u})});
      if(j){ this.nbUrl=''; this.toast('منبع اضافه شد ✅','ok'); }
    },
    async nbAsk(){
      const q = this.nbQuestion.trim(); if(!q || !this.nbSel) return;
      this.nbChat.push({role:'user', text:q}); this.nbQuestion='';
      const j = await this.nbCall('/admin/api/notebooklm/notebooks/'+this.nbSel+'/ask', {method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify({question:q})});
      this.nbChat.push({role:'assistant', text: j ? j.answer : '❌ ' + this.nbError});
    },

    async delConv(id){ await this.af('/admin/api/conversations/'+id, {method:'DELETE'}); this.loadAll(); },

    async sendChat(){
      const text = this.chatInput.trim();
      if(!text || this.sending) return;
      this.sending = true;
      this.chatLog.push({role:'user', text});
      this.chatLog.push({role:'assistant', text:''});
      this.chatInput = '';
      this.$nextTick(()=>{ this.$refs.chatBox.scrollTop = this.$refs.chatBox.scrollHeight; });
      const lastIdx = this.chatLog.length - 1;
      try{
        if(this.chatStream){
          const res = await this.af('/admin/api/test-chat', {
            method:'POST', headers:{'Content-Type':'application/json'},
            body: JSON.stringify({model:this.chatModel, stream:true, mode:this.testTab, messages:[{role:'user', content:text}]})
          });
          if(!res.ok){ this.chatLog[lastIdx].text = 'خطا: HTTP ' + res.status; return; }
          const reader = res.body.getReader();
          const decoder = new TextDecoder();
          let buf = '';
          while(true){
            const {done, value} = await reader.read();
            if(done) break;
            buf += decoder.decode(value, {stream:true});
            const lines = buf.split('\\n');
            buf = lines.pop();
            for(const line of lines){
              const l = line.trim();
              if(!l.startsWith('data:')) continue;
              const payload = l.slice(5).trim();
              if(payload === '[DONE]') continue;
              try{
                const evt = JSON.parse(payload);
                const delta = (evt.choices && evt.choices[0] && evt.choices[0].delta) || {};
                if(delta.content) this.chatLog[lastIdx].text += delta.content;
                if(delta.reasoning_content) this.chatLog[lastIdx].text += delta.reasoning_content;
              }catch(e){}
            }
            this.$refs.chatBox.scrollTop = this.$refs.chatBox.scrollHeight;
          }
        } else {
          const res = await this.af('/admin/api/test-chat', {
            method:'POST', headers:{'Content-Type':'application/json'},
            body: JSON.stringify({model:this.chatModel, stream:false, mode:this.testTab, messages:[{role:'user', content:text}]})
          });
          const j = await res.json();
          this.chatLog[lastIdx].text = res.ok ? (j.choices?.[0]?.message?.content || '(خالی)') : ('خطا: ' + (j.error?.message || res.status));
        }
      } catch(e){
        this.chatLog[lastIdx].text = 'درخواست ناموفق: ' + e;
      } finally {
        this.sending = false;
        this.loadAll();
      }
    }
  }
}
</script>
</body>
</html>"""
