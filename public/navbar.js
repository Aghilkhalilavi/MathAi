// navbar.js — ریاضی‌یار Navbar v3 (Bootstrap 5.3 RTL)
(function(){
'use strict';

const NAV_HTML=`
<nav id="siteNavbar" class="navbar navbar-expand-lg sticky-top shadow-sm" dir="rtl">
  <div class="container-fluid px-4 gap-3">
    <a class="navbar-brand d-flex align-items-center gap-2 text-decoration-none" href="/">
      <span class="sigma-icon">∑</span>
      <span style="font-weight:900;font-size:1.1rem;color:var(--ink)">ریاضی‌یار</span>
    </a>
    <button class="navbar-toggler border-0 ms-2 me-auto" type="button"
      data-bs-toggle="collapse" data-bs-target="#navContent" aria-label="منو" aria-controls="navContent" aria-expanded="false">
      <i class="bi bi-list fs-4" style="color:var(--ink)"></i>
    </button>
    <div class="collapse navbar-collapse" id="navContent">
      <ul class="navbar-nav me-auto gap-1 py-2 py-lg-0">
        <li class="nav-item">
          <a class="nav-link fw-semibold px-3 py-2 rounded" href="/" style="font-size:.9rem">
            <i class="bi bi-house me-1"></i>خانه
          </a>
        </li>
        <li class="nav-item">
          <a class="nav-link fw-semibold px-3 py-2 rounded" href="/solve.html" style="font-size:.9rem">
            <i class="bi bi-calculator me-1"></i>حل مسئله
          </a>
        </li>
        <li class="nav-item">
          <a class="nav-link fw-semibold px-3 py-2 rounded" href="/community.html" style="font-size:.9rem">
            <i class="bi bi-chat-dots me-1"></i>پرسش و پاسخ
          </a>
        </li>
        <li class="nav-item">
          <a class="nav-link fw-semibold px-3 py-2 rounded" href="/support.html" style="font-size:.9rem">
            <i class="bi bi-headset me-1"></i>پشتیبانی
          </a>
        </li>
        <li class="nav-item">
          <a class="nav-link fw-semibold px-3 py-2 rounded" href="/study.html" style="font-size:.9rem">
            <i class="bi bi-journal-richtext me-1"></i>بسته مطالعه
          </a>
        </li>
        <li class="nav-item">
          <a class="nav-link fw-semibold px-3 py-2 rounded" href="/help.html" style="font-size:.9rem">
            <i class="bi bi-book me-1"></i>راهنما
          </a>
        </li>
        <li class="nav-item">
          <a class="nav-link fw-semibold px-3 py-2 rounded" href="/payment.html" style="font-size:.9rem">
            <i class="bi bi-lightning me-1"></i>اشتراک
          </a>
        </li>
      </ul>
      <!-- Guest buttons -->
      <div class="d-flex align-items-center gap-2 py-2 py-lg-0" id="navGuest">
        <a href="/login.html" class="btn btn-outline-secondary btn-sm px-3 fw-600">ورود</a>
        <a href="/register.html" class="btn btn-moss btn-sm px-3">✨ ثبت‌نام رایگان</a>
      </div>
      <!-- Logged-in user -->
      <div class="d-none align-items-center gap-2 py-2 py-lg-0" id="navUser">
        <span class="plan-chip" id="navPlanChip">رایگان</span>
        <div class="dropdown">
          <button class="btn btn-light btn-sm position-relative border rounded-circle d-flex align-items-center justify-content-center"
            type="button" data-bs-toggle="dropdown" style="width:38px;height:38px;padding:0" aria-label="اعلان‌ها" aria-controls="navNotifList" aria-expanded="false">
            <i class="bi bi-bell" style="font-size:1rem;color:var(--ink)"></i>
            <span class="badge rounded-pill bg-danger position-absolute" id="navNotifBadge"
              style="top:-2px;left:-2px;font-size:.6rem;display:none">0</span>
          </button>
          <ul class="dropdown-menu dropdown-menu-end shadow border-0 mt-1" id="navNotifList"
            style="width:min(340px, calc(100vw - 3rem));min-width:0;max-height:360px;overflow-y:auto;border-radius:var(--r-lg)!important">
            <li class="px-3 py-2 text-secondary small">اعلانی نیست</li>
          </ul>
        </div>
        <div class="dropdown">
          <button class="btn btn-light btn-sm d-flex align-items-center gap-2 border rounded-pill px-3"
            type="button" data-bs-toggle="dropdown" aria-controls="navAccountMenu" aria-expanded="false" style="font-size:.88rem;font-weight:600">
            <span class="rounded-circle d-flex align-items-center justify-content-center text-white fw-bold"
              id="navAvatar" style="width:28px;height:28px;font-size:.72rem;background:var(--moss);flex-shrink:0">A</span>
            <span id="navUserName">کاربر</span>
            <i class="bi bi-chevron-down" style="font-size:.7rem;opacity:.6"></i>
          </button>
          <ul id="navAccountMenu" class="dropdown-menu dropdown-menu-end shadow border-0 mt-1" style="min-width:200px;border-radius:var(--r-lg)!important">
            <li class="px-3 pt-2 pb-1">
              <div style="font-size:.78rem;color:var(--ink-3)" id="navUserEmail"></div>
            </li>
            <li><hr class="dropdown-divider my-1"></li>
            <li><a class="dropdown-item py-2" href="/dashboard.html"><i class="bi bi-speedometer2 me-2 text-muted"></i>داشبورد</a></li>
            <li><a class="dropdown-item py-2" href="/profile.html"><i class="bi bi-person-circle me-2 text-muted"></i>پروفایل</a></li>
            <li><a class="dropdown-item py-2 d-none" href="/admin.html" id="navAdminLink"><i class="bi bi-shield-check me-2" style="color:var(--moss)"></i>پنل ادمین</a></li>
            <li><hr class="dropdown-divider my-1"></li>
            <li>
              <button class="dropdown-item py-2" onclick="toggleNavTheme()">
                <i class="bi bi-moon-stars me-2 text-muted" id="navThemeIcon"></i>
                <span id="navThemeLabel">حالت شب</span>
              </button>
            </li>
            <li><button class="dropdown-item py-2 text-danger" onclick="navLogout()"><i class="bi bi-box-arrow-left me-2"></i>خروج</button></li>
          </ul>
        </div>
      </div>
    </div>
  </div>
</nav>`;

function setupMenus(nav){
  const toggle=nav.querySelector('.navbar-toggler');
  const collapse=nav.querySelector('#navContent');
  const dropdowns=[...nav.querySelectorAll('[data-bs-toggle="dropdown"]')];
  const bell=dropdowns[0];
  bell.addEventListener('shown.bs.dropdown',window.markNotifsRead);
  const fallback=!window.bootstrap?.Collapse || !window.bootstrap?.Dropdown;
  if(fallback)nav.classList.add('nav-local-menus');

  function show(button, panel, open){
    panel.classList.toggle('show',open);
    button.setAttribute('aria-expanded',String(open));
  }

  function closeDropdowns(except){
    for(const button of dropdowns){
      if(button===except)continue;
      show(button,document.getElementById(button.getAttribute('aria-controls')),false);
    }
  }

  if(fallback){
    toggle.addEventListener('click',()=>{
      const open=!collapse.classList.contains('show');
      show(toggle,collapse,open);
      if(!open)closeDropdowns();
    });
    for(const button of dropdowns){
      const menu=document.getElementById(button.getAttribute('aria-controls'));
      button.addEventListener('click',()=>{
        const open=!menu.classList.contains('show');
        closeDropdowns(button);
        show(button,menu,open);
        if(open && button===bell)window.markNotifsRead();
      });
    }
    document.addEventListener('click',event=>{
      if(!event.target.closest('#siteNavbar .dropdown'))closeDropdowns();
    });
  }

  nav.addEventListener('keydown',event=>{
    if(event.key!=='Escape' || event.defaultPrevented)return;
    const openDropdown=dropdowns.find(button=>button.getAttribute('aria-expanded')==='true');
    if(openDropdown){
      if(fallback)closeDropdowns();
      else window.bootstrap.Dropdown.getInstance(openDropdown)?.hide();
      openDropdown.focus();
    }else if(collapse.classList.contains('show') && toggle.getClientRects().length){
      if(fallback)show(toggle,collapse,false);
      else window.bootstrap.Collapse.getInstance(collapse)?.hide();
      toggle.focus();
    }else return;
    event.preventDefault();
    event.stopPropagation();
  });
}

function mount(){
  const root=document.getElementById('navbar-root');
  if(!root)return;
  root.outerHTML=NAV_HTML;
  const currentPath = location.pathname === '/index.html' ? '/' : location.pathname;
  document.querySelectorAll('#siteNavbar a.nav-link, #siteNavbar a.dropdown-item, #navGuest a').forEach(link => {
    if (link.pathname !== currentPath) return;
    link.setAttribute('aria-current', 'page');
    if (link.classList.contains('nav-link')) {
      link.classList.add('text-moss');
      link.style.color = 'var(--moss)';
    }
  });
  setupMenus(document.getElementById("siteNavbar"));
  applyTheme();
  loadUser();
  renderNotifBadge();
  renderNotifList();
}

// ── اعلانات — تاریخچهٔ سراسری (localStorage) با نام فرستنده و ساعت،
// در دراپ‌داون بالای صفحه (کنار آواتار کاربر) در همهٔ صفحات نمایش داده می‌شود.
// support.html/community.html هنگام تشخیص پیام/پاسخ جدید این را صدا می‌زنند.
const NOTIF_KEY='notifications', NOTIF_MAX=30;

function getNotifications(){
  try{ const list=JSON.parse(localStorage.getItem(NOTIF_KEY)||'[]'); return Array.isArray(list)?list.filter(item=>item && typeof item==='object'):[]; }catch{ return []; }
}
function saveNotifications(list){
  localStorage.setItem(NOTIF_KEY, JSON.stringify(list.slice(0,NOTIF_MAX)));
}
function escNotif(s){ return String(s||'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;'); }
function fmtNotifTime(iso){
  try{
    const d=new Date(iso);
    return d.toLocaleDateString('fa-IR')+' '+d.toLocaleTimeString('fa-IR',{hour:'2-digit',minute:'2-digit'});
  }catch{ return ''; }
}

window.pushNotification=function(text, sender){
  const list=getNotifications();
  list.unshift({ id:Date.now()+'-'+Math.random().toString(36).slice(2), text, sender:sender||'سیستم', time:new Date().toISOString(), read:false });
  saveNotifications(list);
  renderNotifBadge();
  renderNotifList();
};

window.markNotifsRead=function(){
  const list=getNotifications().map(n=>({...n,read:true}));
  saveNotifications(list);
  renderNotifList();
  setTimeout(renderNotifBadge,400); // بذار قبل از پاک‌شدن نشان، منو باز بشه دیده بشه
};

function renderNotifBadge(){
  const badge=document.getElementById('navNotifBadge');
  if(!badge)return;
  const unread=getNotifications().filter(n=>!n.read).length;
  if(unread>0){ badge.textContent=unread>9?'9+':String(unread); badge.style.display=''; }
  else badge.style.display='none';
}

function renderNotifList(){
  const list=document.getElementById('navNotifList');
  if(!list)return;
  const items=getNotifications();
  if(!items.length){ list.innerHTML='<li class="px-3 py-2 text-secondary small">اعلانی نیست</li>'; return; }
  list.innerHTML=items.map(n=>`
    <li class="px-3 py-2 border-bottom" style="font-size:.82rem${n.read?'':';background:var(--moss-bg)'}">
      <div class="fw-600">${escNotif(n.sender)}</div>
      <div class="text-secondary" style="font-size:.8rem">${escNotif(n.text)}</div>
      <div class="text-secondary" style="font-size:.7rem;margin-top:2px">${fmtNotifTime(n.time)}</div>
    </li>`).join('');
}

// اگر یک تب دیگر همان مرورگر اعلانی اضافه کند، این تب هم (بدون رفرش) به‌روز شود
window.addEventListener('storage',function(e){
  if(e.key==='theme')applyTheme();
  if(e.key===NOTIF_KEY){ renderNotifBadge(); renderNotifList(); }
});

async function loadUser(){
  const tk=localStorage.getItem('tk');
  if(!tk)return;
  try{
    const r=await fetch('/api/auth/me',{headers:{'Authorization':'Bearer '+tk}});
    if(!r.ok){if(r.status===401)localStorage.removeItem('tk');return;}
    const {ok,user,subscription}=await r.json();
    if(!ok||!user)return;
    const isAdmin=user.isAdmin||false;
    const plan=subscription?.plan||'free';
    const planNames={free:'رایگان',basic:'پایه',pro:'حرفه‌ای'};
    document.getElementById('navGuest')?.classList.add('d-none');
    const ud=document.getElementById('navUser');
    if(ud){ud.classList.remove('d-none');ud.classList.add('d-flex');}
    const ne=document.getElementById('navUserName');
    if(ne)ne.textContent=user.name||user.email?.split('@')[0]||'کاربر';
    const ee=document.getElementById('navUserEmail');
    if(ee)ee.textContent=user.email||'';
    const av=document.getElementById('navAvatar');
    if(av){
      if(user.avatar){av.innerHTML=`<img src="${user.avatar}" style="width:28px;height:28px;border-radius:50%;object-fit:cover">`;}
      else{av.textContent=(user.name||'A')[0].toUpperCase();}
    }
    const ch=document.getElementById('navPlanChip');
    if(ch){
      ch.textContent=isAdmin?'🛡️ ادمین':(planNames[plan]||'رایگان');
      ch.className='plan-chip'+(isAdmin?' admin':plan==='pro'?' pro':plan!=='free'?' paid':'');
    }
    if(isAdmin)document.getElementById('navAdminLink')?.classList.remove('d-none');
    window.__currentUser={...user,subscription};
  }catch{}
}

function applyTheme(){
  const dark=localStorage.getItem('theme')==='dark';
  document.documentElement.setAttribute('data-bs-theme',dark?'dark':'light');
  const ic=document.getElementById('navThemeIcon');
  const lb=document.getElementById('navThemeLabel');
  if(ic)ic.className=dark?'bi bi-sun me-2 text-muted':'bi bi-moon-stars me-2 text-muted';
  if(lb)lb.textContent=dark?'حالت روز':'حالت شب';
}
window.toggleNavTheme=function(){
  const dark=document.documentElement.getAttribute('data-bs-theme')!=='dark';
  localStorage.setItem('theme',dark?'dark':'light');
  document.documentElement.setAttribute('data-bs-theme',dark?'dark':'light');
  const ic=document.getElementById('navThemeIcon');
  const lb=document.getElementById('navThemeLabel');
  if(ic)ic.className=dark?'bi bi-sun me-2 text-muted':'bi bi-moon-stars me-2 text-muted';
  if(lb)lb.textContent=dark?'حالت روز':'حالت شب';
};
window.navLogout=function(){localStorage.removeItem('tk');location.href='/login.html';};
document.addEventListener('DOMContentLoaded',mount);
})();
