// src/services/geometryService.js
// ════════════════════════════════════════════════════════════════
// رسمِ شکلِ هندسی برایِ مسائلِ مثلث — به‌درخواستِ صریحِ کاربر (۲۰۲۶-۰۹-۰۹):
// «فقط مثلث‌ها» به‌عنوانِ اولین قدم، نه هندسه‌ی عمومی. کاملاً fail-open:
// اگه نتونه سه‌تا مقدارِ مستقل (SSS/SAS/ASA) پیدا کنه، null برمی‌گردونه و
// PDF بدونِ شکل مثلِ همیشه ساخته می‌شه — هیچ‌وقت ادعایِ شکلِ غلط نمی‌کنه.
// ════════════════════════════════════════════════════════════════

// ── استخراجِ داده‌هایِ مثلث از متنِ راه‌حل/سوال ──────────────────────
// اول به‌دنبالِ طولِ ضلع‌ها می‌گرده (AB=5 یا \overline{AB}=5)، بعد زاویه‌ها
// (\angle A = 30 یا زاویه‌ی A برابر ۳۰ درجه). حداقل ۳ مقدارِ مستقل (SSS,
// SAS, ASA, AAS) لازمه تا مثلث به‌طورِ یکتا (تا شباهت) قابلِ‌رسم باشه.
function normalizeDigits(s) {
  return String(s || '').replace(/[۰-۹]/g, d => String(d.charCodeAt(0) - 0x06F0));
}

function extractSides(text) {
  const sides = {}; // e.g. { AB: 5, BC: 7 }
  // پیدا شد ۲۰۲۶-۰۹-۰۹: نسخه‌ی قبلی حروفِ کوچک/فارسی رو هم قبول می‌کرد و
  // بدونِ مرزِ کلمه بود — توی متنی مثلِ «\angle A = 60»، خودِ کلمه‌ی
  // «angle» رو («e A») به‌اشتباه به‌عنوانِ ضلعِ «EA=۶۰» می‌خوند و رأسِ قلابیِ
  // E رو اضافه می‌کرد (چهار رأس به‌جایِ سه‌تا → کلِ تشخیص خراب می‌شد). حالا
  // فقط حروفِ بزرگِ لاتین (قراردادِ استانداردِ نام‌گذاریِ رأس) و با مرزِ کلمه
  const re = /(?<![A-Za-z])(?:\\overline\{)?([A-Z])([A-Z])\}?\s*=\s*([\d.]+)(?![A-Za-z])/g;
  let m;
  while ((m = re.exec(normalizeDigits(text)))) {
    const [, p1, p2, val] = m;
    const key = (p1 + p2).toUpperCase();
    const num = parseFloat(val);
    if (Number.isFinite(num) && num > 0) sides[key] = num;
  }
  return sides;
}

function extractAngles(text) {
  const angles = {}; // e.g. { A: 30 }
  const norm = normalizeDigits(text);
  const patterns = [
    /(?<![A-Za-z])(?:\\angle|∠)\s*\{?([A-Z])\}?\s*=\s*([\d.]+)/g,
    // «زاویه‌ی» معمولاً با نیم‌فاصله (U+200C) نوشته می‌شه — پیدا شد ۲۰۲۶-۰۹-۰۹:
    // نسخه‌ی قبلی این کاراکتر رو نادیده می‌گرفت و match نمی‌شد
    /زاویه[‌\s]?[یِ]?\s*([A-Z])\s*(?:برابر(?:ِ| با)?|=)\s*([\d.]+)\s*(?:°|درجه)?/g,
  ];
  for (const re of patterns) {
    let m;
    while ((m = re.exec(norm))) {
      const num = parseFloat(m[2]);
      if (Number.isFinite(num) && num > 0 && num < 180) angles[m[1].toUpperCase()] = num;
    }
  }
  return angles;
}

// نامِ رأس‌ها رو از رویِ خودِ اسمِ شکل («مثلث ABC» / «triangle ABC») دربیار —
// پیدا شد ۲۰۲۶-۰۹-۰۹: وقتی یه رأس (مثلاً C) فقط تویِ اسمِ شکل میاد و هیچ‌جا
// تویِ یه ضلع/زاویه‌یِ مشخص ظاهر نمی‌شه، استنتاجِ رأس‌ها فقط از رویِ
// sides/angles ناقص می‌مونه (فقط ۲ رأس پیدا می‌شه، نه ۳) و کلِ تشخیص شکست می‌خوره
function extractVertexNames(text) {
  const m = String(text || '').match(/(?:مثلث|triangle)\s*([A-Z])\s*([A-Z])\s*([A-Z])/i);
  return m ? [m[1], m[2], m[3]].map(c => c.toUpperCase()) : null;
}

// ── حلِ مختصاتِ سه رأس از رویِ اضلاع/زاویه‌هایِ شناخته‌شده ──────────────
// همیشه سعی می‌کنیم به فرمِ SSS برسیم (اگه لازم بود، زاویه‌یِ ناشناخته رو
// از رویِ بقیه‌ی داده‌ها با قانونِ سینوس/کسینوس دربیاریم)، چون رسم از رویِ
// سه طول ساده‌ترین و پایدارترین حالته
function solveTriangle({ sides, angles, vertexNames }) {
  let verts;
  if (vertexNames && vertexNames.length === 3) {
    verts = vertexNames;
  } else {
    const labels = new Set();
    Object.keys(sides).forEach(k => k.split('').forEach(c => labels.add(c)));
    Object.keys(angles).forEach(k => labels.add(k));
    verts = [...labels].filter(l => /[A-Z]/.test(l));
  }
  if (verts.length !== 3) return null; // فقط دقیقاً سه رأسِ نام‌گذاری‌شده پشتیبانی می‌شه
  const [A, B, C] = verts;
  const key = (x, y) => [x, y].sort().join('');

  // اضلاعِ مقابلِ هر رأس: a=BC (مقابلِ A)، b=AC (مقابلِ B)، c=AB (مقابلِ C)
  let a = sides[key(B, C)] ?? null;
  let b = sides[key(A, C)] ?? null;
  let c = sides[key(A, B)] ?? null;
  const angA = angles[A] ?? null, angB = angles[B] ?? null, angC = angles[C] ?? null;

  const cnt = [a, b, c].filter(Boolean).length + [angA, angB, angC].filter(Boolean).length;
  if (cnt < 3) return null; // اطلاعاتِ کافی نداریم

  const toRad = d => (d * Math.PI) / 180;

  // اگه دو ضلع و زاویه‌ی بینشون معلومه (SAS)، ضلعِ سوم رو با قانونِ کسینوس دربیار
  if (a && b && !c && angC) c = Math.sqrt(a * a + b * b - 2 * a * b * Math.cos(toRad(angC)));
  if (a && c && !b && angB) b = Math.sqrt(a * a + c * c - 2 * a * c * Math.cos(toRad(angB)));
  if (b && c && !a && angA) a = Math.sqrt(b * b + c * c - 2 * b * c * Math.cos(toRad(angA)));

  // اگه یک ضلع و دو زاویه معلومه (ASA/AAS)، با قانونِ سینوس بقیه‌ی اضلاع رو دربیار
  if (!a || !b || !c) {
    const knownAngles = [angA, angB, angC].filter(Boolean);
    if (knownAngles.length >= 2 && (a || b || c)) {
      const thirdAngle = 180 - (angA || 0) - (angB || 0) - (angC || 0);
      const fA = angA || (verts[0] === A && thirdAngle) || null;
      // محاسبه‌ی زاویه‌یِ گم‌شده
      const A2 = angA ?? (180 - (angB || 0) - (angC || 0));
      const B2 = angB ?? (180 - (angA || 0) - (angC || 0));
      const C2 = angC ?? (180 - (angA || 0) - (angB || 0));
      const ratio = (side, ang) => side && ang ? side / Math.sin(toRad(ang)) : null;
      const k = ratio(a, A2) || ratio(b, B2) || ratio(c, C2);
      if (k) {
        if (!a) a = k * Math.sin(toRad(A2));
        if (!b) b = k * Math.sin(toRad(B2));
        if (!c) c = k * Math.sin(toRad(C2));
      }
    }
  }

  if (!a || !b || !c) return null;
  // نامعادله‌ی مثلث — اگه نقض بشه، داده‌ها ناسازگارن، رسم نکن (fail-open)
  if (a + b <= c || a + c <= b || b + c <= a) return null;

  // مختصات: B را در مبدأ، C را روی محورِ x بگذار، A را با قانونِ کسینوس پیدا کن
  const Bp = { x: 0, y: 0 };
  const Cp = { x: a, y: 0 };
  const cosB = (a * a + c * c - b * b) / (2 * a * c);
  const angleBrad = Math.acos(Math.max(-1, Math.min(1, cosB)));
  const Ap = { x: c * Math.cos(angleBrad), y: c * Math.sin(angleBrad) };

  const toDeg = r => (r * 180) / Math.PI;
  const angleAtA = toDeg(Math.acos(Math.max(-1, Math.min(1, (b * b + c * c - a * a) / (2 * b * c)))));
  const angleAtB = toDeg(angleBrad);
  const angleAtC = 180 - angleAtA - angleAtB;

  return {
    labels: { A, B, C },
    points: { [A]: Ap, [B]: Bp, [C]: Cp },
    sides: { [key(B, C)]: a, [key(A, C)]: b, [key(A, B)]: c },
    angles: { [A]: angleAtA, [B]: angleAtB, [C]: angleAtC },
  };
}

// ── ساختِ SVG از رویِ نتیجه‌ی solveTriangle ──────────────────────────
function buildTriangleSvg(tri, { width = 400, height = 360 } = {}) {
  const { labels, points } = tri;
  const pts = Object.values(points);
  const minX = Math.min(...pts.map(p => p.x)), maxX = Math.max(...pts.map(p => p.x));
  const minY = Math.min(...pts.map(p => p.y)), maxY = Math.max(...pts.map(p => p.y));
  const pad = 60;
  const spanX = Math.max(maxX - minX, 0.01), spanY = Math.max(maxY - minY, 0.01);
  const scale = Math.min((width - 2 * pad) / spanX, (height - 2 * pad) / spanY);

  // SVG یِ استاندارد y رو رو به پایین می‌شمره؛ برایِ نمایشِ طبیعی (بالا=مثبت) معکوس می‌کنیم
  const tx = p => pad + (p.x - minX) * scale;
  const ty = p => height - pad - (p.y - minY) * scale;

  const A = labels.A, B = labels.B, C = labels.C;
  const pA = points[A], pB = points[B], pC = points[C];
  const mid = (p1, p2) => ({ x: (p1.x + p2.x) / 2, y: (p1.y + p2.y) / 2 });
  const dist = (p1, p2) => Math.hypot(p1.x - p2.x, p1.y - p2.y).toFixed(2);

  const labelPos = (p, others) => {
    // برچسبِ رأس رو کمی به سمتِ بیرون از مرکزِ مثلث جابه‌جا کن تا رویِ خطوط نیفته
    const cx = (pA.x + pB.x + pC.x) / 3, cy = (pA.y + pB.y + pC.y) / 3;
    const dx = p.x - cx, dy = p.y - cy;
    const len = Math.hypot(dx, dy) || 1;
    return { x: tx(p) + (dx / len) * 22, y: ty(p) - (dy / len) * 22 };
  };

  const vLabelA = labelPos(pA), vLabelB = labelPos(pB), vLabelC = labelPos(pC);
  const midAB = mid(pA, pB), midBC = mid(pB, pC), midCA = mid(pC, pA);

  return `<svg viewBox="0 0 ${width} ${height}" xmlns="http://www.w3.org/2000/svg" style="max-width:100%">
    <polygon points="${tx(pA)},${ty(pA)} ${tx(pB)},${ty(pB)} ${tx(pC)},${ty(pC)}" fill="rgba(26,92,58,0.08)" stroke="#1a5c3a" stroke-width="2.5"/>
    <circle cx="${tx(pA)}" cy="${ty(pA)}" r="3.5" fill="#1a5c3a"/>
    <circle cx="${tx(pB)}" cy="${ty(pB)}" r="3.5" fill="#1a5c3a"/>
    <circle cx="${tx(pC)}" cy="${ty(pC)}" r="3.5" fill="#1a5c3a"/>
    <text x="${vLabelA.x}" y="${vLabelA.y}" font-size="16" font-weight="700" fill="#1a1a1a" text-anchor="middle">${A}</text>
    <text x="${vLabelB.x}" y="${vLabelB.y}" font-size="16" font-weight="700" fill="#1a1a1a" text-anchor="middle">${B}</text>
    <text x="${vLabelC.x}" y="${vLabelC.y}" font-size="16" font-weight="700" fill="#1a1a1a" text-anchor="middle">${C}</text>
    <text x="${tx(midAB)}" y="${ty(midAB) - 8}" font-size="13" fill="#dc2626" text-anchor="middle">${dist(pA, pB)}</text>
    <text x="${tx(midBC)}" y="${ty(midBC) + 18}" font-size="13" fill="#dc2626" text-anchor="middle">${dist(pB, pC)}</text>
    <text x="${tx(midCA)}" y="${ty(midCA)}" font-size="13" fill="#dc2626" text-anchor="middle" dx="-14">${dist(pC, pA)}</text>
  </svg>`;
}

// ── نقطه‌ی ورودی — از متنِ سوال/راه‌حل تلاش می‌کنه مثلث دربیاره و SVG بسازه.
// fail-open: هر نوع شکستی (اطلاعاتِ ناکافی/ناسازگار) null برمی‌گردونه
export function extractTriangleSvg(text) {
  if (!text || !/مثلث|triangle/i.test(text)) return null;
  try {
    const sides = extractSides(text);
    const angles = extractAngles(text);
    const vertexNames = extractVertexNames(text);
    const tri = solveTriangle({ sides, angles, vertexNames });
    if (!tri) return null;
    return buildTriangleSvg(tri);
  } catch {
    return null;
  }
}

export default { extractTriangleSvg };
