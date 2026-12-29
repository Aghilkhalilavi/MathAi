// src/services/plotlyService.js
// ════════════════════════════════════════════════════════════════
// Plotly.js Graph Generator for Math Visualizations
// Generates static PNG images from math expressions using plotly.js
// ════════════════════════════════════════════════════════════════

import { createRequire } from 'module';
import path from 'path';
import os from 'os';
import fs from 'fs';
import { fileURLToPath } from 'url';

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));

// Plotly.js is used client-side via CDN; for server-side we create HTML render pages
const RENDER_DIR = path.join(os.tmpdir(), 'riazi-yar-plotly-render');

let assetsReady = null;

function ensureDir() {
  if (assetsReady) return assetsReady;
  assetsReady = (async () => {
    fs.mkdirSync(RENDER_DIR, { recursive: true });
  })();
  return assetsReady;
}

// ── Math expression parser for plotly ─────────────────────────
// Converts simple math expressions to plotly data format
function parseMathExpression(expr) {
  if (!expr) return null;

  const normalized = expr
    // پیدا شد ۲۰۲۶-۰۹-۰۶ حینِ تستِ زنده: «xy» (رایج‌ترین نوشتارِ ضربِ ضمنیِ
    // دو متغیره در انتگرالِ چندگانه، مثلِ ∬xy dA) بدونِ این، یک شناسه‌ی
    // تعریف‌نشده‌ی واحد («xy») فهمیده می‌شد نه x*y — new Function آن را throw
    // نمی‌کرد (چون داخلِ try/catch در generateSurfaceGrid بود)، فقط هر نقطه
    // را null برمی‌گرداند و کلِ نمودار خالی می‌ماند، بدونِ هیچ خطایِ قابل‌دیدن.
    // باید قبل از بقیه‌ی تبدیل‌ها باشد، وگرنه با ۲**y عجین می‌شود
    .replace(/([xy])(?=[xy])/g, '$1*')
    .replace(/\^/g, '**')
    .replace(/√/g, 'Math.sqrt')
    .replace(/π/g, 'Math.PI')
    .replace(/e(?![xp])/g, 'Math.E');

  return normalized;
}

// ── Generate plot data points ──────────────────────────────────
function generatePoints(fnStr, xMin = -10, xMax = 10, steps = 200) {
  const fn = new Function('x', `return ${fnStr}`);
  const xValues = [];
  const yValues = [];
  
  const step = (xMax - xMin) / steps;
  for (let x = xMin; x <= xMax; x += step) {
    try {
      const y = fn(x);
      if (isFinite(y) && !isNaN(y)) {
        xValues.push(Math.round(x * 1000) / 1000);
        yValues.push(Math.round(y * 1000) / 1000);
      } else {
        xValues.push(x);
        yValues.push(null);
      }
    } catch {
      xValues.push(x);
      yValues.push(null);
    }
  }
  
  return { x: xValues, y: yValues };
}

// ── Build plotly HTML for graph rendering ──────────────────────
function buildPlotlyHtml({ traces, title, xLabel, yLabel, width = 800, height = 500, theme = 'light' }) {
  const isDark = theme === 'dark';
  const bgColor = isDark ? '#1a1a2e' : '#ffffff';
  const paperBg = isDark ? '#16213e' : '#ffffff';
  const gridColor = isDark ? '#2a2a4a' : '#e0e0e0';
  const textColor = isDark ? '#ffffff' : '#333333';

  // پیدا شد ۲۰۲۶-۰۹-۰۵: trace هایِ سه‌بعدی (surface، برایِ انتگرالِ چندگانه)
  // به layout.scene نیاز دارند نه xaxis/yaxis تخت — وگرنه Plotly یا اصلاً
  // رسم نمی‌کند یا محورها را اشتباه می‌گذارد
  const is3D = Array.isArray(traces) && traces.some(t => t && t.type === 'surface');
  const axisCommon2D = `
      xaxis: {
        title: ${JSON.stringify(xLabel || 'x')},
        gridcolor: '${gridColor}',
        zerolinecolor: '${isDark ? '#4a4a6a' : '#333'}',
        color: '${textColor}'
      },
      yaxis: {
        title: ${JSON.stringify(yLabel || 'y')},
        gridcolor: '${gridColor}',
        zerolinecolor: '${isDark ? '#4a4a6a' : '#333'}',
        color: '${textColor}'
      },`;
  const axisCommon3D = `
      scene: {
        xaxis: { title: ${JSON.stringify(xLabel || 'x')}, gridcolor: '${gridColor}', color: '${textColor}' },
        yaxis: { title: ${JSON.stringify(yLabel || 'y')}, gridcolor: '${gridColor}', color: '${textColor}' },
        zaxis: { title: 'z', gridcolor: '${gridColor}', color: '${textColor}' },
      },`;

  return `<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <script src="https://cdn.plot.ly/plotly-2.27.0.min.js"></script>
  <style>
    body { margin: 0; padding: 20px; background: ${bgColor}; font-family: 'Segoe UI', sans-serif; }
    #graph { width: ${width}px; height: ${height}px; }
  </style>
</head>
<body>
  <div id="graph"></div>
  <script>
    const traces = ${JSON.stringify(traces)};
    const layout = {
      title: { text: ${JSON.stringify(title || '')}, font: { size: 16, color: '${textColor}' } },
      ${is3D ? axisCommon3D : axisCommon2D}
      paper_bgcolor: '${paperBg}',
      plot_bgcolor: '${bgColor}',
      margin: { t: 50, r: 30, b: 50, l: 60 },
      showlegend: traces.length > 1,
      legend: { font: { color: '${textColor}' } }
    };
    const config = { responsive: true, displayModeBar: false, staticPlot: ${is3D ? 'false' : 'true'} };
    Plotly.newPlot('graph', traces, layout, config);
  </script>
</body>
</html>`;
}

// ── Create graph from expression string ────────────────────────
export function createGraphData(expression, options = {}) {
  const {
    xMin = -10, xMax = 10, steps = 200,
    title = '', xLabel = 'x', yLabel = 'y',
    color = '#1a5c3a', lineWidth = 2,
    fill = false, fillColor = 'rgba(26,92,58,0.1)',
    type = 'line', // line, scatter, bar
    points = null, // custom points {x:[], y:[]}
  } = options;

  let traceData;
  if (points) {
    traceData = points;
  } else {
    const fnStr = parseMathExpression(expression);
    if (!fnStr) return null;
    traceData = generatePoints(fnStr, xMin, xMax, steps);
  }

  const trace = {
    x: traceData.x,
    y: traceData.y,
    type: type === 'bar' ? 'bar' : type === 'scatter' ? 'scatter' : 'scatter',
    mode: type === 'scatter' ? 'markers' : 'lines',
    line: { color, width: lineWidth, shape: 'spline' },
    fill: fill ? 'tozeroy' : 'none',
    fillColor: fillColor,
    name: title || expression,
  };

  return trace;
}

// ── تولیدِ گریدِ دو‌متغیره برایِ انتگرالِ چندگانه — z=f(x,y) رویِ یک شبکه‌ی
// x×y؛ همون فرمتِ استانداردِ Plotly برایِ surface/contour (z یک آرایه‌ی
// دوبعدی است: z[j][i] متناظرِ x[i], y[j]) — پیدا شد ۲۰۲۶-۰۹-۰۵ (به‌درخواستِ
// کاربر): تا امروز فقط توابعِ تک‌متغیره (y=f(x)) پشتیبانی می‌شد، برایِ
// انتگرالِ دوگانه/سه‌گانه که سطحِ z=f(x,y) دارند اصلاً نموداری ساخته نمی‌شد
function generateSurfaceGrid(fnStr, xMin = -5, xMax = 5, yMin = -5, yMax = 5, steps = 40) {
  const fn = new Function('x', 'y', `return ${fnStr}`);
  const xValues = [], yValues = [], zValues = [];
  const xStep = (xMax - xMin) / steps, yStep = (yMax - yMin) / steps;

  for (let i = 0; i <= steps; i++) xValues.push(Math.round((xMin + i * xStep) * 1000) / 1000);
  for (let j = 0; j <= steps; j++) yValues.push(Math.round((yMin + j * yStep) * 1000) / 1000);

  for (let j = 0; j <= steps; j++) {
    const row = [];
    for (let i = 0; i <= steps; i++) {
      try {
        const z = fn(xValues[i], yValues[j]);
        row.push(isFinite(z) && !isNaN(z) ? Math.round(z * 1000) / 1000 : null);
      } catch {
        row.push(null);
      }
    }
    zValues.push(row);
  }
  return { x: xValues, y: yValues, z: zValues };
}

// ── ساختِ trace سه‌بعدی (سطح) برایِ انتگرالِ دوگانه — نمایشِ خودِ تابعِ زیرِ
// انتگرال z=f(x,y)، نه فقط مقدارِ عددیِ نهاییِ انتگرال (که یک عدد است و
// نموداری ندارد) — این دقیقاً همان چیزی است که در کتاب‌هایِ درسی برایِ
// دیدنِ «چه حجمی زیرِ این سطح محاسبه می‌شود» رسم می‌شود
export function createSurfaceData(expression, options = {}) {
  const {
    xMin = -5, xMax = 5, yMin = -5, yMax = 5, steps = 40,
    title = '', colorscale = 'Viridis',
  } = options;
  const fnStr = parseMathExpression(expression);
  if (!fnStr) return null;
  const grid = generateSurfaceGrid(fnStr, xMin, xMax, yMin, yMax, steps);
  return {
    x: grid.x, y: grid.y, z: grid.z,
    type: 'surface',
    colorscale,
    showscale: true,
    name: title || expression,
  };
}

// ── ساختِ trace دوبعدی (کانتور/نقشه‌ی حرارتی) از همان شبکه — دیدِ «از بالا»
// یِ همان سطح، برایِ همون سوالِ انتگرالِ دوگانه — دقیقاً همون داده، فقط نمایشِ
// دیگر (مسطح، با رنگ‌بندیِ ارتفاع به‌جایِ خودِ سطحِ سه‌بعدی)
export function createContourData(expression, options = {}) {
  const {
    xMin = -5, xMax = 5, yMin = -5, yMax = 5, steps = 60,
    title = '', colorscale = 'Viridis',
  } = options;
  const fnStr = parseMathExpression(expression);
  if (!fnStr) return null;
  const grid = generateSurfaceGrid(fnStr, xMin, xMax, yMin, yMax, steps);
  return {
    x: grid.x, y: grid.y, z: grid.z,
    type: 'contour',
    colorscale,
    contours: { coloring: 'heatmap' },
    name: title || expression,
  };
}

// ── Generate multiple traces for comparison ────────────────────
export function createComparisonGraph(expressions, options = {}) {
  const colors = ['#1a5c3a', '#dc2626', '#2563eb', '#d97706', '#7c3aed', '#059669'];
  const traces = expressions.map((expr, i) => {
    const fnStr = parseMathExpression(expr.expression || expr);
    if (!fnStr) return null;
    const data = generatePoints(fnStr, options.xMin || -10, options.xMax || 10, options.steps || 200);
    return {
      x: data.x,
      y: data.y,
      type: 'scatter',
      mode: 'lines',
      line: { color: colors[i % colors.length], width: 2, shape: 'spline' },
      name: expr.label || expr.expression || `f${i+1}(x)`,
    };
  }).filter(Boolean);

  return traces;
}

// ── Build HTML file for puppeteer rendering ────────────────────
export function buildGraphHtml({ traces, title, xLabel, yLabel, width = 800, height = 500 }) {
  return buildPlotlyHtml({ traces, title, xLabel, yLabel, width, height });
}

// ── Export for direct use in PDF service ───────────────────────
export default {
  createGraphData,
  createComparisonGraph,
  createSurfaceData,
  createContourData,
  buildGraphHtml,
  generatePoints,
  parseMathExpression,
};
