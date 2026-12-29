'use strict';
// آزمایشگاهِ منشی صوتی: موتور شنوا (محلی، CPU) برای مقایسه با بقیهٔ موتورهای تبدیل صدا.
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');

const ROOT = process.env.SHENAVA_ROOT || 'D:\\shenava-asr-server';
const FFMPEG = process.env.VOICE_FFMPEG || 'D:\\call-to-text-shenava-SMARTBOT-v3.17.0\\runtime\\ffmpeg\\ffmpeg.exe';
const ADDR = '127.0.0.1:3100', BASE = 'http://' + ADDR;
const EXE = path.join(ROOT, 'target', 'release', 'shenava-asr-server.exe');
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function health() {
  try { const r = await fetch(BASE + '/health', { signal: AbortSignal.timeout(2000) }); return r.ok ? await r.json() : null; } catch { return null; }
}
async function ensureServer() {
  if (await health()) return;
  if (!fs.existsSync(EXE)) throw new Error('فایل اجرایی شنوا پیدا نشد');
  const child = spawn(EXE, ['--model', path.join(ROOT, 'models', 'model.onnx'), '--tokens', path.join(ROOT, 'models', 'tokens.txt'), '--mel', path.join(ROOT, 'assets', 'mel_filters.json'), '--backend', 'cpu', '--addr', ADDR], { cwd: ROOT, detached: true, stdio: 'ignore', windowsHide: true });
  child.unref();
  for (let i = 0; i < 120; i++) { await sleep(1000); if (await health()) return; }
  throw new Error('سرور شنوا بالا نیامد');
}
function toWav(audio, ext) {
  return new Promise((resolve, reject) => {
    if (!fs.existsSync(FFMPEG)) return reject(new Error('ffmpeg پیدا نشد'));
    const id = crypto.randomBytes(8).toString('hex'), input = path.join(os.tmpdir(), `voice-${id}.${ext}`), output = path.join(os.tmpdir(), `voice-${id}-out.wav`);
    fs.writeFileSync(input, audio);
    const done = fn => { fs.rmSync(input, { force: true }); fs.rmSync(output, { force: true }); fn(); };
    const p = spawn(FFMPEG, ['-y', '-loglevel', 'error', '-i', input, '-ar', '16000', '-ac', '1', '-c:a', 'pcm_s16le', output], { windowsHide: true });
    let err = ''; p.stderr.on('data', d => err += d);
    p.on('error', e => done(() => reject(e)));
    p.on('close', code => { if (code !== 0) return done(() => reject(new Error('تبدیل فایل صوتی ناموفق بود: ' + err.slice(0, 200)))); const wav = fs.readFileSync(output); done(() => resolve(wav)); });
  });
}
async function transcribe(audio, ext) {
  await ensureServer();
  const wav = await toWav(audio, ext), seconds = Math.max(0, wav.length - 44) / 32000;
  // مدل آفلاین حدود ۲۰ ثانیه می‌پذیرد و مدل جریانی روی این سیستم کامل دانلود نشده است.
  if (seconds > 20) throw new Error(`شنوا فعلاً حداکثر ۲۰ ثانیه می‌پذیرد؛ این فایل ${Math.round(seconds)} ثانیه است`);
  const form = new FormData();
  form.append('file', new Blob([wav], { type: 'audio/wav' }), 'speech.wav');
  const r = await fetch(BASE + '/transcribe', { method: 'POST', body: form, signal: AbortSignal.timeout(180000) });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.error || data.message || 'شنوا پاسخ نداد');
  return { transcript: data.text || '', elapsedSeconds: Number(data.elapsed_ms || 0) / 1000, duration: seconds, model: 'shenava-koochik' };
}

// صداهای آمادهٔ منشی (فقط خواندنی): کتابخانهٔ متن‌دار و کش F:\cache.
const CACHE_DIR = process.env.VOICE_CACHE_DIR || 'F:\\cache';
const SECRETARY_ROOT = process.env.SECRETARY_ROOT || 'C:\\HajianSecretary';
function secretaryLibrary() {
  try {
    const { version } = JSON.parse(fs.readFileSync(path.join(SECRETARY_ROOT, 'current.json'), 'utf8').replace(/^\uFEFF/, ''));
    return path.join(SECRETARY_ROOT, 'versions', version, 'app', 'data', 'voice-library');
  } catch {
    const versions = path.join(SECRETARY_ROOT, 'versions');
    return fs.existsSync(versions) ? path.join(versions, fs.readdirSync(versions).sort().pop(), 'app', 'data', 'voice-library') : '';
  }
}
function library() {
  const items = [], dir = secretaryLibrary();
  try {
    for (const e of JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8')).entries || []) {
      const file = String(e.file || '').replace(/\.pcm$/i, '.wav');
      if (fs.existsSync(path.join(dir, file))) items.push({ src: 'secretary', file, text: e.text || '', voice: e.voice || '', durationMs: e.durationMs || 0 });
    }
  } catch {}
  try {
    const index = JSON.parse(fs.readFileSync(path.join(CACHE_DIR, 'index.json'), 'utf8'));
    for (const r of index.tts || []) {
      const file = r.value?.audioRef + '.wav';
      if (fs.existsSync(path.join(CACHE_DIR, 'audio', file))) items.push({ src: 'cache', file, text: '', voice: r.value?.voice || '', durationMs: r.value?.durationMs || 0 });
    }
  } catch {}
  return items;
}
function libraryFile(src, file) {
  const dir = src === 'secretary' ? secretaryLibrary() : src === 'cache' ? path.join(CACHE_DIR, 'audio') : '';
  if (!dir || !/^[\w.-]+\.wav$/.test(file)) return null;
  const full = path.join(dir, file);
  return fs.existsSync(full) ? full : null;
}

module.exports = { health, transcribe, toWav, library, libraryFile };
