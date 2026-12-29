
// math-bg.js — انیمیشن پیش‌زمینه ریاضی برای همه صفحات ریاضی‌یار
// هر صفحه config خودش را از window.MATH_BG_CONFIG می‌خواند
(function () {
  'use strict';

  var DEFAULT = {
    syms: ['∫','∑','π','∇','∂','λ','∞','Σ','Δ','√','ℝ','ℂ','∀','∃','φ','θ'],
    colorLight: '#1a5c3a',
    colorDark:  '#52b788',
    density: 36,
    speed:   0.8,
    opacity: 0.28,
    waves:   true,
    grid:    true,
  };

  var cfg = Object.assign({}, DEFAULT, window.MATH_BG_CONFIG || {});

  var canvas, ctx, particles = [], t = 0, raf, running = false;

  function isDark() {
    return document.documentElement.getAttribute('data-bs-theme') === 'dark';
  }
  function fgColor() { return isDark() ? cfg.colorDark : cfg.colorLight; }

  function createCanvas() {
    canvas = document.createElement('canvas');
    canvas.id = 'mathBgCanvas';
    canvas.setAttribute('aria-hidden', 'true');
    canvas.style.cssText = 'position:fixed;inset:0;width:100%;height:100%;z-index:-1;pointer-events:none;';
    document.body.insertBefore(canvas, document.body.firstChild);
    ctx = canvas.getContext('2d');
  }

  function resize() {
    if (!canvas) return;
    canvas.width  = window.innerWidth;
    canvas.height = window.innerHeight;
    initParticles();
  }

  function initParticles() {
    particles = [];
    var w = canvas ? canvas.width  : window.innerWidth;
    var h = canvas ? canvas.height : window.innerHeight;
    for (var i = 0; i < cfg.density; i++) {
      particles.push({
        x:    Math.random() * w,
        y:    Math.random() * h,
        sym:  cfg.syms[Math.floor(Math.random() * cfg.syms.length)],
        size: 11 + Math.random() * 30,
        op:   0.04 + Math.random() * 0.11,
        vx:   (Math.random() - 0.5) * 0.28,
        vy:   (Math.random() - 0.5) * 0.18,
        rot:  (Math.random() - 0.5) * 0.5,
        rs:   (Math.random() - 0.5) * 0.0015,
        ph:   Math.random() * Math.PI * 2,
        fw:   Math.random() > 0.55 ? '700' : '400',
      });
    }
  }

  function draw() {
    raf = requestAnimationFrame(draw);
    var w = canvas.width, h = canvas.height;
    var fg = fgColor();

    ctx.clearRect(0, 0, w, h);

    if (cfg.grid) {
      var gs = 58;
      ctx.strokeStyle = fg; ctx.lineWidth = 0.35; ctx.globalAlpha = 0.09;
      for (var x = 0; x < w; x += gs) { ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, h); ctx.stroke(); }
      for (var y = 0; y < h; y += gs) { ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(w, y); ctx.stroke(); }
    }

    if (cfg.waves) {
      for (var wi = 0; wi < 3; wi++) {
        ctx.beginPath();
        ctx.strokeStyle = fg; ctx.lineWidth = 0.75; ctx.globalAlpha = 0.055;
        var amp  = 20 + wi * 14;
        var freq = 0.018 + wi * 0.007;
        var yb   = h * (0.2 + wi * 0.3);
        for (var dx = 0; dx < w; dx += 5) {
          var py = yb + amp * Math.sin(freq * dx + t * (0.25 + wi * 0.08) + wi * 2);
          if (dx === 0) ctx.moveTo(dx, py); else ctx.lineTo(dx, py);
        }
        ctx.stroke();
      }
    }

    // Parabolas
    for (var pi = 0; pi < 2; pi++) {
      var pcx = w * (0.22 + pi * 0.56), pcy = h * (0.45 + pi * 0.1), pa = 0.007 + pi * 0.004;
      ctx.beginPath(); ctx.strokeStyle = fg; ctx.lineWidth = 0.65; ctx.globalAlpha = 0.06;
      for (var ddx = -160; ddx <= 160; ddx += 6) {
        var px = pcx + ddx, py2 = pcy + pa * ddx * ddx - 22 + 6 * Math.sin(t * 0.35 + pi);
        if (ddx === -160) ctx.moveTo(px, py2); else ctx.lineTo(px, py2);
      }
      ctx.stroke();
    }

    // Circles (geometric constructions)
    for (var ci = 0; ci < 5; ci++) {
      var cr = 25 + ci * 20 + 3 * Math.sin(t * 0.4 + ci);
      ctx.beginPath();
      ctx.arc(w * 0.12 + ci * 28, h * 0.28 + ci * 18, cr, 0, Math.PI * 2);
      ctx.strokeStyle = fg; ctx.lineWidth = 0.55;
      ctx.setLineDash(ci % 2 ? [5, 4] : []);
      ctx.globalAlpha = 0.065; ctx.stroke(); ctx.setLineDash([]);
    }

    // Coordinate axis (right side)
    var ax = w * 0.82, ay = h * 0.5, al = 85;
    ctx.strokeStyle = fg; ctx.lineWidth = 0.9; ctx.globalAlpha = 0.09;
    ctx.beginPath(); ctx.moveTo(ax - al, ay); ctx.lineTo(ax + al, ay); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(ax, ay + al * 0.55); ctx.lineTo(ax, ay - al); ctx.stroke();

    // Floating symbols
    t += 0.01 * cfg.speed;
    ctx.globalAlpha = 1;
    for (var si = 0; si < particles.length; si++) {
      var p = particles[si];
      p.x += p.vx * cfg.speed;
      p.y += p.vy * cfg.speed + Math.sin(t + p.ph) * 0.12;
      p.rot += p.rs * cfg.speed;
      if (p.x < -50) p.x = w + 20;
      if (p.x > w + 50) p.x = -20;
      if (p.y < -50) p.y = h + 20;
      if (p.y > h + 50) p.y = -20;
      ctx.save();
      ctx.translate(p.x, p.y);
      ctx.rotate(p.rot);
      ctx.font = p.fw + ' ' + p.size + 'px Georgia,serif';
      ctx.fillStyle = fg;
      ctx.globalAlpha = Math.min(p.op * cfg.opacity * 3.5, 0.22);
      ctx.fillText(p.sym, 0, 0);
      ctx.restore();
    }

    ctx.globalAlpha = 1;
  }

  function start() {
    if (running) return;
    running = true;
    createCanvas();
    resize();
    draw();
    window.addEventListener('resize', resize);
  }

  // Restart on theme toggle
  var observer = new MutationObserver(function() { fgColor(); });
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-bs-theme'] });

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', start);
  } else {
    start();
  }
})();
