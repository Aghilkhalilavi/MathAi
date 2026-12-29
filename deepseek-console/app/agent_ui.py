"""صفحه‌ی مستقلِ «افزونه» — دستیارِ عامل‌محورِ کدنویسی روی یک پروژه‌ی محلی، شبیهِ Claude Code/Codex،
با درختِ فایل، دیفِ خط‌به‌خطِ واقعی و های‌لایتِ کد، داخلِ داشبوردِ وب."""

AGENT_HTML = """<!DOCTYPE html>
<html lang="fa" dir="rtl">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>افزونه — دستیارِ کدنویسی | web2api</title>
<link rel="icon" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 100 100'%3E%3Ctext y='.9em' font-size='90'%3E%F0%9F%A7%A9%3C/text%3E%3C/svg%3E">
<script src="https://cdn.tailwindcss.com"></script>
<script defer src="https://cdn.jsdelivr.net/npm/alpinejs@3.x.x/dist/cdn.min.js"></script>
<link rel="stylesheet" href="https://cdn.jsdelivr.net/gh/highlightjs/cdn-release@11.9.0/build/styles/github.min.css">
<script src="https://cdn.jsdelivr.net/gh/highlightjs/cdn-release@11.9.0/build/highlight.min.js"></script>
<style>
  :root{
    --bg:#f7f8fa; --panel:#fff; --soft:#f0f2f5; --panel2:#f1f3f6;
    --line:#e4e7ec; --line2:#cfd5de;
    --text:#17191c; --muted:#747b86;
    --brand:#4d6bfe; --brand-dark:#3655e5;
    --ok:#168a50; --warn:#a46806; --bad:#d92d20;
  }
  *{box-sizing:border-box}
  html,body{height:100%}
  body{font-family:Tahoma,"Segoe UI",system-ui,sans-serif;background:var(--bg);color:var(--text);min-height:100vh;margin:0}
  ::-webkit-scrollbar{width:9px;height:9px}
  ::-webkit-scrollbar-thumb{background:#cfd4dc;border-radius:8px}
  ::-webkit-scrollbar-thumb:hover{background:#b8bec8}
  [x-cloak]{display:none!important}
  button{cursor:pointer;font:inherit}

  /* ── کارت و دکمه، هم‌زبان با داشبورد و صفحه‌ی چت ── */
  .card{background:var(--panel);border:1px solid var(--line);border-radius:16px;box-shadow:0 1px 3px #1420370a}
  .btn{background:var(--brand);color:#fff;border:0;border-radius:11px;padding:.55rem 1.1rem;font-weight:600;transition:background .15s ease, box-shadow .15s ease, transform .12s ease}
  .btn:hover{background:var(--brand-dark);box-shadow:0 7px 18px #4d6bfe2b;transform:translateY(-1px)}
  .btn:active{transform:translateY(0)}
  .btn:disabled{opacity:.5;cursor:default;transform:none;box-shadow:none}
  .btn-ghost{background:#fff;border:1px solid var(--line);color:#606875;border-radius:10px;padding:.45rem .9rem;transition:all .15s ease}
  .btn-ghost:hover{background:#f7f8fa;border-color:var(--line2);color:#303641}
  .btn-danger{background:#fff;border:1px solid #f0c7c4;color:var(--bad);border-radius:10px;padding:.45rem .9rem;transition:all .15s ease}
  .btn-danger:hover{background:#fff1f0;border-color:#e8aaa5}

  input,textarea,select{font:inherit;background:#fff;border:1px solid #d9dde4;border-radius:10px;padding:.6rem .85rem;color:var(--text);outline:0;transition:border-color .15s ease, box-shadow .15s ease}
  input::placeholder,textarea::placeholder{color:#9aa1ab}
  input:focus,textarea:focus,select:focus{border-color:#9dacff;box-shadow:0 0 0 3px #4d6bfe16}

  .navbar{position:sticky;top:0;z-index:40;background:rgba(255,255,255,.9);backdrop-filter:blur(10px);border-bottom:1px solid var(--line)}

  /* ── حباب پیام‌ها، هم‌سبک با صفحه‌ی چت اصلی ── */
  .bubble{border-radius:14px;padding:.65rem .95rem;max-width:92%;line-height:1.8;white-space:pre-wrap;overflow-wrap:anywhere}
  .bubble.user{background:#f1f3f6;border:1px solid #e2e5ea;border-radius:16px 4px 16px 16px;margin-inline-start:auto}
  .bubble.assistant{background:#fff;border:1px solid var(--line);border-radius:16px 16px 4px 16px}
  .bubble pre{background:#f7f8fa !important;padding:.6rem;border-radius:8px;overflow-x:auto;direction:ltr;text-align:left;font-size:.82em;border:1px solid var(--line)}
  .bubble code{direction:ltr;font-family:ui-monospace,SFMono-Regular,Menlo,monospace}

  .action-line{font-size:.78rem;color:var(--muted);padding-inline-start:.5rem;border-inline-start:2px solid var(--brand);margin:.2rem 0}

  /* ── دیف روشن و خوانا ── */
  .diff-ctx{color:#6b7280}
  .diff-add{background:#e7f7ec;color:#0f6b3d}
  .diff-del{background:#fdecec;color:#a1180f}
  .diff-box{background:#f7f8fa;border:1px solid var(--line);border-radius:10px;padding:.6rem 0;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:.8rem;direction:ltr;text-align:left;max-height:50vh;overflow:auto;color:#343a44}
  .diff-line{padding:0 .6rem;white-space:pre-wrap;word-break:break-all}

  /* ── ورود، همون کارت شیشه‌ای صفحه‌ی چت ── */
  .auth-backdrop{position:fixed;inset:0;background:#0f141f61;backdrop-filter:blur(4px);display:grid;place-items:center;z-index:100;padding:18px}
  .auth-card{background:#fff;border:0;border-radius:20px;padding:24px;width:min(92vw,420px);box-shadow:0 22px 60px #0a122533}

  /* ── درخت فایل، هم‌خوان با سایدبار روشن ── */
  .tree-row{display:flex;align-items:center;gap:.3rem;padding:.28rem .5rem;border-radius:8px;cursor:pointer;font-size:.82rem;white-space:nowrap;color:#444a53}
  .tree-row:hover{background:#e7eaf0}
  .tree-row.active{background:#fff;color:#16245f;box-shadow:0 1px 3px #14203714}

  .agent-layout{display:flex;height:calc(100vh - 57px)}
  .sidebar{width:260px;flex:none;background:#f1f3f6;border-left:1px solid var(--line);overflow-y:auto;overflow-x:hidden}
  .agent-main{flex:1;max-width:900px;margin:0 auto;min-width:0}

  @media(max-width:760px){
    .agent-layout{flex-direction:column;height:auto;overflow-y:auto}
    .sidebar{width:100%;max-height:180px;border-left:0;border-bottom:1px solid var(--line)}
    .agent-main{max-width:100%}
    input,textarea,select{min-width:0}
  }
</style>
</head>
<body x-data="agentApp()" x-init="init()">

<div class="auth-backdrop" x-show="!ownerKey" x-cloak>
  <form class="auth-card" @submit.prevent="doLogin()">
    <div class="mb-1 font-bold text-lg">ورود به افزونه</div>
    <p class="text-sm mb-3" style="color:var(--muted)">مقدار <code>API_KEY</code> فایل <code>.env</code> را وارد کنید؛ فقط در مرورگر همین دستگاه ذخیره می‌شود.</p>
    <input type="password" x-model="loginInput" autocomplete="current-password" placeholder="API_KEY مالک" class="w-full mb-3" style="direction:ltr">
    <div class="text-sm mb-3" style="color:var(--bad)" x-show="loginError" x-text="loginError"></div>
    <button type="submit" class="btn w-full" :disabled="loggingIn">ورود</button>
  </form>
</div>

<nav class="navbar" x-show="ownerKey" x-cloak>
  <div class="px-4 py-3 flex items-center justify-between flex-wrap gap-2">
    <a href="/admin" class="text-sm" style="color:var(--muted);text-decoration:none">← بازگشت به داشبورد</a>
    <div class="font-bold flex items-center gap-2">🧩 افزونه — دستیارِ کدنویسی <span class="text-xs" style="color:var(--ok)">● زنده</span></div>
    <div class="flex gap-2">
      <button class="btn-ghost text-sm" @click="newSession()">+ نشستِ جدید</button>
      <button class="btn-ghost text-sm" @click="logout()">خروج</button>
    </div>
  </div>
</nav>

<div class="agent-layout" x-show="ownerKey" x-cloak>

  <!-- سایدبار: درختِ فایل -->
  <aside class="sidebar p-2">
    <div class="px-2 py-1 text-xs" style="color:#9197a1">📁 فایل‌هایِ پروژه</div>
    <div x-show="!workspaceOk" class="px-2 py-3 text-xs" style="color:var(--muted)">اول مسیرِ پروژه رو پایین تنظیم کن.</div>
    <div id="treeRoot"></div>
  </aside>

  <!-- ستونِ اصلی -->
  <main class="agent-main overflow-y-auto px-4 py-4">

    <div class="card p-4 mb-4">
      <label class="text-sm block mb-2" style="color:var(--muted)">مسیرِ پروژه (روی همین کامپیوتر که سرور web2api رویش اجرا می‌شود):</label>
      <div class="flex gap-2 flex-wrap">
        <input type="text" x-model="workspace" @change="saveWorkspace()" placeholder="مثلاً D:\\web2api یا D:\\my-project" class="flex-1 min-w-[260px]">
        <span class="text-sm self-center" :style="workspaceOk ? 'color:var(--ok)' : 'color:var(--bad)'" x-text="workspaceOk ? '✓ آماده' : (workspace ? '✗ بررسی نشده' : '')"></span>
      </div>
      <p class="text-xs mt-2" style="color:var(--muted)">دستیار فقط به همین مسیر (و زیرپوشه‌هایش) دسترسیِ خواندن/نوشتن/اجرای دستور دارد.</p>
      <div class="flex items-center gap-2 mt-3">
        <label class="text-sm" style="color:var(--muted)">🧠 موتورِ هوش‌مصنوعیِ دستیار:</label>
        <select x-model="agentModel" @change="saveAgentModel()" class="text-sm">
          <template x-for="m in availableModels" :key="m.id">
            <option :value="m.id" x-text="m.description + ' ('+m.id+')'"></option>
          </template>
        </select>
      </div>
    </div>

    <div class="card p-4 mb-4">
      <div class="flex items-center justify-between flex-wrap gap-2 mb-2">
        <label class="text-sm" style="color:var(--muted)">🔴 پیش‌نمایشِ زنده (دموی پروژه — یک سرورِ در حالِ اجرا روی همین کامپیوتر):</label>
        <div class="flex gap-2">
          <button class="btn-ghost text-sm" @click="reloadPreview()" x-show="showPreview">🔄 رفرش</button>
          <button class="btn-ghost text-sm" @click="togglePreview()">
            <span x-text="showPreview ? 'بستن ✕' : 'باز کردنِ پیش‌نمایش'"></span>
          </button>
        </div>
      </div>
      <div class="flex gap-2 mb-2">
        <input type="text" x-model="previewUrl" @change="savePreviewUrl()" placeholder="مثلاً http://127.0.0.1:3000" class="flex-1 min-w-[220px]">
      </div>
      <div x-show="showPreview && previewStatus" x-cloak class="text-sm" style="color:#b42318;padding:.5rem 0" x-text="previewStatus"></div>
      <div x-show="showPreview" x-cloak style="border:1px solid var(--line);border-radius:10px;overflow:hidden;height:65vh;background:#fff">
        <iframe :src="previewSrc" style="width:100%;height:100%;border:0"></iframe>
      </div>
    </div>

    <div class="card p-4 mb-4" style="min-height:40vh">
      <div class="flex flex-col gap-2" id="log" @click="copyCode($event)">
        <template x-for="(m,i) in messages" :key="i">
          <div class="flex flex-col gap-1">
            <div class="bubble" :class="m.role" x-html="renderMd(m.text)"></div>
            <details x-show="m.role==='assistant' && m.actions && m.actions.length" x-cloak class="text-xs" style="color:var(--muted)">
              <summary style="cursor:pointer;user-select:none" x-text="'اقدامات (' + (m.actions ? m.actions.length : 0) + ')'"></summary>
              <div class="mt-1">
                <template x-for="(a,j) in (m.actions||[])" :key="j">
                  <div class="action-line" x-text="a"></div>
                </template>
              </div>
            </details>
          </div>
        </template>
        <div x-show="sending" class="text-sm" style="color:var(--muted)">⏳ در حال فکر کردن...</div>
      </div>
    </div>

    <template x-if="pending">
      <div class="card p-4 mb-4" style="border-color:#ead9a4;background:#fffaf0">
        <div class="font-bold mb-2" style="color:var(--warn)" x-show="pending.type==='RUN'">⚡ دستیار می‌خواهد این دستور را اجرا کند:</div>
        <div class="diff-box p-3" x-show="pending.type==='RUN'" x-text="pending.command"></div>

        <div class="font-bold mb-2" style="color:var(--warn)" x-show="pending.type==='WRITE_FILE'" x-text="(pending.existed ? '✍️ جایگزینیِ فایل: ' : '🆕 ساختِ فایلِ جدید: ') + pending.path"></div>
        <div class="diff-box mb-3" x-show="pending.type==='WRITE_FILE'" x-html="diffHtml(pending.old_content||'', pending.content||'')"></div>

        <div class="font-bold mb-2" style="color:var(--warn)" x-show="pending.type==='EDIT'" x-text="'✏️ ویرایشِ فایل: ' + pending.path"></div>
        <div class="diff-box mb-3" x-show="pending.type==='EDIT'" x-html="diffHtml(pending.old_content||'', pending.new_content||'')"></div>

        <div class="flex gap-2">
          <button class="btn" :disabled="sending" @click="confirmPending(true)">✅ اجازه بده</button>
          <button class="btn-danger" :disabled="sending" @click="confirmPending(false)">🚫 رد کن</button>
        </div>
      </div>
    </template>

    <div class="flex gap-2">
      <textarea x-model="input" rows="2" placeholder="از دستیار بخواه چه کاری انجام بده... (مثلاً: یک باگ رو پیدا کن، یه فایل بساز، این تابع رو توضیح بده)"
        class="flex-1" @keydown.enter="if(!$event.shiftKey && !$event.isComposing){ $event.preventDefault(); send(); }" :disabled="!!pending || sending"></textarea>
      <button class="btn self-end" @click="send()" :disabled="!!pending || sending || !input.trim()">ارسال</button>
      <button class="btn-danger self-end" x-show="sending" @click="stop()">⏹ توقف</button>
      <span x-show="sending" x-cloak class="self-end text-xs pb-2" style="color:var(--muted)" x-text="step ? ('⏳ ' + step + ' — ' + elapsed + ' ثانیه') : ('⏳ در حال کار… ' + elapsed + ' ثانیه')"></span>
    </div>

  </main>
</div>

<script>
function agentApp(){
  return {
    ownerKey: localStorage.getItem('w2a_owner_key') || '',
    loginInput: '', loginError: '', loggingIn: false,
    workspace: localStorage.getItem('w2a_agent_workspace') || '',
    workspaceOk: false,
    previewUrl: localStorage.getItem('w2a_agent_preview_url') || 'http://127.0.0.1:3000',
    previewSrc: '', showPreview: false, previewStatus: '',
    history: [], messages: [], actionLog: [], pending: null, input: '', sending: false,
    abortCtrl: null, elapsed: 0, timer: null, step: '', stepTimer: null, lastChanges: 0,
    dirCache: {}, expanded: {},
    agentModel: localStorage.getItem('w2a_agent_model') || 'deepseek-chat',
    availableModels: [{id:'deepseek-chat', description:'DeepSeek Chat'}],

    async init(){
      if(this.workspace){ this.workspaceOk = true; this.renderTree(); }
      this.loadChat();
      try{
        const r = await fetch('/v1/models');
        if(r.ok){
          const data = await r.json();
          if(data.data && data.data.length) this.availableModels = data.data;
        }
      } catch(e){}
    },

    saveAgentModel(){ localStorage.setItem('w2a_agent_model', this.agentModel); },

    savePreviewUrl(){ localStorage.setItem('w2a_agent_preview_url', this.previewUrl); if(this.showPreview) this.reloadPreview(); },
    async reloadPreview(){
      this.previewSrc = ''; this.previewStatus = '';
      if(this.previewUrl && !/^[a-z][a-z0-9+.-]*:[/][/]/i.test(this.previewUrl)){ this.previewUrl = 'http://' + this.previewUrl.trim(); }
      try{ await fetch(this.previewUrl, { mode:'no-cors', cache:'no-store' }); }
      catch(e){ this.previewStatus = '❌ سروری روی این آدرس در حال اجرا نیست. ابتدا پروژه را اجرا کن (مثلاً npm run dev یا python -m http.server 3000) و بعد رفرش بزن.'; return; }
      this.$nextTick(() => { this.previewSrc = this.previewUrl + (this.previewUrl.includes('?') ? '&' : '?') + '_r=' + Date.now(); });
    },
    togglePreview(){ this.showPreview = !this.showPreview; if(this.showPreview) this.reloadPreview(); },

    af(url, opts){
      opts = opts || {};
      opts.headers = Object.assign({'Content-Type':'application/json'}, opts.headers, this.ownerKey ? {'Authorization':'Bearer '+this.ownerKey} : {});
      return fetch(url, opts);
    },
    async doLogin(){
      this.loginError=''; this.loggingIn=true;
      try{
        const key = this.loginInput.trim();
        const r = await fetch('/admin/api/accounts', { headers: { 'Authorization':'Bearer '+key } });
        if(r.ok){ this.ownerKey=key; localStorage.setItem('w2a_owner_key', key); this.loginInput=''; this.init(); }
        else { this.loginError='کلید اشتباهه یا سرور API_KEY نداره.'; }
      } catch(e){ this.loginError='درخواست ناموفق: '+e; }
      finally{ this.loggingIn=false; }
    },
    logout(){ localStorage.removeItem('w2a_owner_key'); this.ownerKey=''; },

    saveWorkspace(){
      localStorage.setItem('w2a_agent_workspace', this.workspace);
      this.workspaceOk = !!this.workspace;
      this.dirCache = {}; this.expanded = {};
      this.loadChat();
      if(this.workspace) this.renderTree();
    },

    // ───────── درختِ فایل (سایدبار) ─────────
    async fetchDir(path){
      if(this.dirCache[path]) return this.dirCache[path];
      try{
        const r = await this.af('/admin/api/agent/files?workspace='+encodeURIComponent(this.workspace)+'&path='+encodeURIComponent(path));
        if(!r.ok) return [];
        const data = await r.json();
        this.dirCache[path] = data.entries || [];
        return this.dirCache[path];
      } catch(e){ return []; }
    },
    async toggleDir(path){
      this.expanded[path] = !this.expanded[path];
      if(this.expanded[path]) await this.fetchDir(path);
      await this.renderTree();
    },
    insertPath(path){
      this.input = (this.input ? this.input + ' ' : '') + path;
    },
    async renderTree(){
      const root = document.getElementById('treeRoot');
      if(!root) return;
      const entries = await this.fetchDir('');
      root.innerHTML = await this.buildTreeHtml(entries, '', 0);
      root.querySelectorAll('[data-dir]').forEach(el => {
        el.addEventListener('click', () => this.toggleDir(el.getAttribute('data-path')));
      });
      root.querySelectorAll('[data-file]').forEach(el => {
        el.addEventListener('click', () => this.insertPath(el.getAttribute('data-path')));
      });
    },
    async buildTreeHtml(entries, parentPath, depth){
      let html = '';
      for(const e of entries){
        const path = parentPath ? parentPath + '/' + e.name : e.name;
        const pad = 10 + depth * 14;
        if(e.is_dir){
          const isOpen = !!this.expanded[path];
          html += '<div class="tree-row" data-dir data-path="'+this.esc(path)+'" style="padding-right:'+pad+'px">'
            + (isOpen ? '📂' : '📁') + ' <span>'+this.esc(e.name)+'</span></div>';
          if(isOpen){
            const children = await this.fetchDir(path);
            html += '<div>' + await this.buildTreeHtml(children, path, depth+1) + '</div>';
          }
        } else {
          html += '<div class="tree-row" data-file data-path="'+this.esc(path)+'" style="padding-right:'+pad+'px">📄 <span>'+this.esc(e.name)+'</span></div>';
        }
      }
      return html;
    },

    esc(s){ return (s||'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;'); },
    renderMd(text){
      const parts = (text||'').split(/(```[\\s\\S]*?```)/g);
      const html = parts.map(p=>{
        const m = /^```(\\w*)\\n?([\\s\\S]*?)```$/.exec(p);
        if(m){
          const lang = m[1] || '';
          let codeHtml;
          try{
            codeHtml = (lang && window.hljs && hljs.getLanguage(lang))
              ? hljs.highlight(m[2], {language: lang}).value
              : this.esc(m[2]);
          } catch(e){ codeHtml = this.esc(m[2]); }
          return '<pre style="position:relative"><button type="button" class="copy-btn" style="position:absolute;top:6px;left:6px;font-size:.72rem;padding:.15rem .5rem;border:1px solid var(--line);background:#fff;border-radius:6px;color:var(--muted);cursor:pointer">📋 کپی</button><code class="hljs language-'+this.esc(lang)+'">'+codeHtml+'</code></pre>';
        }
        return '<p>'+this.esc(p)
          .replace(/`([^`]+)`/g,'<code>$1</code>')
          .replace(/\\*\\*([^*]+)\\*\\*/g,'<strong>$1</strong>')
          .replace(/\\n\\n+/g,'</p><p>')
          .replace(/\\n/g,'<br>')+'</p>';
      }).join('');
      return html;
    },

    // ───────── دیفِ خط‌به‌خطِ واقعی (LCS) با چند خطِ زمینه ─────────
    diffHtml(oldText, newText){
      const a = oldText.split('\\n'), b = newText.split('\\n');
      if(a.length > 2000 || b.length > 2000){
        // فایلِ خیلی بزرگ: دیفِ کامل گرون‌ است، به‌جاش فقط حذف/اضافه‌ی کلی رو نشون بده
        let out = '';
        for(const l of a) out += '<div class="diff-line diff-del">- '+this.esc(l)+'</div>';
        for(const l of b) out += '<div class="diff-line diff-add">+ '+this.esc(l)+'</div>';
        return out;
      }
      const n = a.length, m = b.length;
      const dp = Array.from({length:n+1}, () => new Int32Array(m+1));
      for(let i=n-1;i>=0;i--){
        for(let j=m-1;j>=0;j--){
          dp[i][j] = a[i]===b[j] ? dp[i+1][j+1]+1 : Math.max(dp[i+1][j], dp[i][j+1]);
        }
      }
      const ops = [];
      let i=0, j=0;
      while(i<n && j<m){
        if(a[i]===b[j]){ ops.push(['eq', a[i]]); i++; j++; }
        else if(dp[i+1][j] >= dp[i][j+1]){ ops.push(['del', a[i]]); i++; }
        else { ops.push(['add', b[j]]); j++; }
      }
      while(i<n){ ops.push(['del', a[i]]); i++; }
      while(j<m){ ops.push(['add', b[j]]); j++; }

      // فقط چند خطِ زمینه دورِ تغییرات رو نشون بده، نه کل فایل
      const CTX = 3;
      const keep = new Array(ops.length).fill(false);
      for(let k=0;k<ops.length;k++){
        if(ops[k][0] !== 'eq'){
          for(let d=-CTX; d<=CTX; d++){ const idx=k+d; if(idx>=0 && idx<ops.length) keep[idx]=true; }
        }
      }
      let html = '', lastShown = -1, skipped = false;
      for(let k=0;k<ops.length;k++){
        if(!keep[k]){ skipped = true; continue; }
        if(skipped){ html += '<div class="diff-line diff-ctx">⋯</div>'; skipped = false; }
        const [kind, line] = ops[k];
        const cls = kind==='eq' ? 'diff-ctx' : (kind==='add' ? 'diff-add' : 'diff-del');
        const prefix = kind==='eq' ? '  ' : (kind==='add' ? '+ ' : '- ');
        html += '<div class="diff-line '+cls+'">'+prefix+this.esc(line)+'</div>';
        lastShown = k;
      }
      return html || '<div class="diff-line diff-ctx">(بدونِ تغییر)</div>';
    },

    newSession(){
      if(this.abortCtrl){ try{ this.abortCtrl.abort(); }catch(e){} this.abortCtrl = null; }
      if(this.timer){ clearInterval(this.timer); this.timer = null; }
      this.sending = false; this.elapsed = 0;
      this.history=[]; this.messages=[]; this.actionLog=[]; this.pending=null; this.input='';
      this.saveChat();
    },

    chatKey(){ return 'w2a_agent_chat:' + (this.workspace||''); },
    saveChat(){ try{ localStorage.setItem(this.chatKey(), JSON.stringify({history:this.history, messages:this.messages, actionLog:this.actionLog.slice(-200), pending:this.pending})); }catch(e){} },
    loadChat(){ try{ const s = JSON.parse(localStorage.getItem(this.chatKey())||'null'); this.history=(s&&s.history)||[]; this.messages=(s&&s.messages)||[]; this.actionLog=(s&&s.actionLog)||[]; this.pending=(s&&s.pending)||null; }catch(e){} },

    handleResult(data){
      this.history = data.history || [];
      const actions = data.actions || [];
      for(const a of actions) this.actionLog.push(a);
      if(data.done){ this.messages.push({role:'assistant', text:data.reply||'', actions}); this.pending=null; }
      else { this.pending = data.pending; }
      this.workspaceOk = true;
      // اگه فایلی نوشته/ویرایش شد، درختِ کش‌شده ممکنه قدیمی باشه
      this.dirCache = {}; this.renderTree();
      this.saveChat();
    },

    async send(){
      const text = this.input.trim();
      if(!text || !this.workspace) return;
      this.messages.push({role:'user', text});
      this.saveChat();
      this.input=''; this.sending=true;
      const ctrl = this.abortCtrl = new AbortController();
      this.elapsed = 0; this.step = '';
      this.timer = setInterval(() => { this.elapsed++; }, 1000);
      this.stepTimer = setInterval(async () => {
        try{
          const p = await this.af('/admin/api/agent/progress?workspace='+encodeURIComponent(this.workspace));
          if(p && p.ok){ const j = await p.json().catch(()=>({})); if(j && typeof j.step === 'string') this.step = j.step; if(j && typeof j.changes === 'number'){ if(j.changes !== this.lastChanges && this.showPreview) this.reloadPreview(); this.lastChanges = j.changes; } }
        }catch(e){}
      }, 1000);
      try{
        const r = await this.af('/admin/api/agent/turn', { method:'POST', body: JSON.stringify({ workspace:this.workspace, history:this.history, message:text, model:this.agentModel }), signal: this.abortCtrl.signal });
        if(!r.ok){ const j = await r.json().catch(()=>({})); throw new Error((j.detail && j.detail.error && j.detail.error.message) || ('HTTP '+r.status)); }
        const data = await r.json();
        this.handleResult(data);
      } catch(e){
        if(this.abortCtrl !== ctrl) return;
        if(e && e.name === 'AbortError'){ this.messages.push({role:'assistant', text:'⏹ متوقف شد.'}); }
        else { this.messages.push({role:'assistant', text:'❌ '+(e.message||e)}); }
        this.saveChat();
      }
      this.sending=false;
      this.abortCtrl = null;
      if(this.timer){ clearInterval(this.timer); this.timer = null; }
      if(this.stepTimer){ clearInterval(this.stepTimer); this.stepTimer = null; }
      this.elapsed = 0; this.step = '';
    },

    stop(){
      if(this.abortCtrl) this.abortCtrl.abort();
    },

    copyCode(event){
      const btn = event.target.closest && event.target.closest('.copy-btn');
      if(!btn) return;
      const pre = btn.closest('pre');
      const codeEl = pre && pre.querySelector('code');
      const code = codeEl ? codeEl.textContent : '';
      if(!code) return;
      const done = () => {
        const old = btn.textContent;
        btn.textContent = '✓ کپی شد';
        setTimeout(() => { btn.textContent = old; }, 1000);
      };
      const legacy = () => {
        const ta = document.createElement('textarea');
        ta.value = code; document.body.appendChild(ta); ta.select();
        try{ if(document.execCommand('copy')) done(); }catch(e){}
        document.body.removeChild(ta);
      };
      if(navigator.clipboard && navigator.clipboard.writeText){
        navigator.clipboard.writeText(code).then(done).catch(legacy);
      } else { legacy(); }
    },

    async confirmPending(approved){
      const pendingType = this.pending && this.pending.type;
      const siteM = approved && this.pending && this.pending.path && /^sites[/]([A-Za-z0-9_-]+)[/]/.exec(String(this.pending.path).split(String.fromCharCode(92)).join('/'));
      if(siteM){ this.previewUrl = location.origin + '/sites/' + siteM[1] + '/'; try{ localStorage.setItem('w2a_agent_preview_url', this.previewUrl); }catch(e){} this.showPreview = true; }
      this.sending=true;
      this.elapsed = 0; this.step = '';
      this.timer = setInterval(() => { this.elapsed++; }, 1000);
      this.stepTimer = setInterval(async () => {
        try{
          const p = await this.af('/admin/api/agent/progress?workspace='+encodeURIComponent(this.workspace));
          if(p && p.ok){ const j = await p.json().catch(()=>({})); if(j && typeof j.step === 'string') this.step = j.step; if(j && typeof j.changes === 'number'){ if(j.changes !== this.lastChanges && this.showPreview) this.reloadPreview(); this.lastChanges = j.changes; } }
        }catch(e){}
      }, 1000);
      try{
        const r = await this.af('/admin/api/agent/confirm', { method:'POST', body: JSON.stringify({ workspace:this.workspace, history:this.history, pending:this.pending, approved, model:this.agentModel }) });
        if(!r.ok){ const j = await r.json().catch(()=>({})); throw new Error((j.detail && j.detail.error && j.detail.error.message) || ('HTTP '+r.status)); }
        const data = await r.json();
        this.handleResult(data);
        if(approved && (pendingType === 'EDIT' || pendingType === 'WRITE_FILE') && this.showPreview){
          setTimeout(() => this.reloadPreview(), 600);
        }
      } catch(e){ this.messages.push({role:'assistant', text:'❌ '+(e.message||e)}); this.pending=null; this.saveChat(); }
      this.sending=false;
      if(this.timer){ clearInterval(this.timer); this.timer = null; }
      if(this.stepTimer){ clearInterval(this.stepTimer); this.stepTimer = null; }
      this.elapsed = 0; this.step = '';
    },
  };
}
</script>
</body>
</html>
"""
