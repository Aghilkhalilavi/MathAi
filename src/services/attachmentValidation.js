// src/services/attachmentValidation.js
// ════════════════════════════════════════════════════════════════
// Generalizes imageValidation.js's "sniff the real bytes, don't trust
// the declared MIME prefix" approach to the three attachment kinds
// community/support Q&A accept: image, audio (voice), and PDF.
// ════════════════════════════════════════════════════════════════
import { sniffImageMime } from './imageValidation.js';

const DATA_URI_RE = /^data:([a-zA-Z0-9.+-]+\/[a-zA-Z0-9.+-]+);base64,(.+)$/;

export function sniffAudioMime(buffer) {
  if (buffer.length >= 4 && buffer.slice(0, 4).toString('ascii') === 'OggS') return 'audio/ogg';
  if (buffer.length >= 12 && buffer.slice(0, 4).toString('ascii') === 'RIFF' && buffer.slice(8, 12).toString('ascii') === 'WAVE') return 'audio/wav';
  // MP3: either an ID3 tag, or a raw frame sync (11 set bits: 0xFF Ex/Fx)
  if (buffer.length >= 3 && buffer.slice(0, 3).toString('ascii') === 'ID3') return 'audio/mpeg';
  if (buffer.length >= 2 && buffer[0] === 0xFF && (buffer[1] & 0xE0) === 0xE0) return 'audio/mpeg';
  // WebM/Matroska container (EBML header) — what browsers' MediaRecorder produces by default
  if (buffer.length >= 4 && buffer[0] === 0x1A && buffer[1] === 0x45 && buffer[2] === 0xDF && buffer[3] === 0xA3) return 'audio/webm';
  // MP4/M4A (ftyp box at offset 4)
  if (buffer.length >= 8 && buffer.slice(4, 8).toString('ascii') === 'ftyp') return 'audio/mp4';
  return null;
}

export function sniffPdfMime(buffer) {
  if (buffer.length >= 5 && buffer.slice(0, 5).toString('ascii') === '%PDF-') return 'application/pdf';
  return null;
}

const KIND_CONFIG = {
  image: { sniff: sniffImageMime, maxBytes: 2 * 1024 * 1024, label: 'تصویر معتبر (PNG/JPEG/GIF/WEBP)' },
  audio: { sniff: sniffAudioMime, maxBytes: 8 * 1024 * 1024, label: 'فایل صوتی معتبر (MP3/WAV/OGG/WEBM/M4A)' },
  pdf:   { sniff: sniffPdfMime,   maxBytes: 8 * 1024 * 1024, label: 'فایل PDF معتبر' },
};

// Validates any data:<mime>;base64,... attachment against the three kinds
// this app accepts. Returns { ok, error } or { ok: true, type: 'image'|'audio'|'pdf' }.
export function validateAttachmentDataUri(dataUri, { maxBytes } = {}) {
  if (typeof dataUri !== 'string' || !dataUri) return { ok: false, error: 'فایلی ارسال نشده' };
  const match = DATA_URI_RE.exec(dataUri);
  if (!match) return { ok: false, error: 'فرمت فایل نامعتبر است' };

  const declaredMime = match[1].toLowerCase();
  const kind = declaredMime.startsWith('image/') ? 'image'
             : declaredMime.startsWith('audio/') ? 'audio'
             : declaredMime === 'application/pdf' ? 'pdf'
             : null;
  if (!kind) return { ok: false, error: 'فقط تصویر، فایل صوتی، یا PDF مجاز است' };

  const cfg = KIND_CONFIG[kind];
  const cap = maxBytes || cfg.maxBytes;
  if (dataUri.length > cap) return { ok: false, error: `حجم فایل بیش از ${Math.round(cap / (1024 * 1024))}MB است` };

  let decoded;
  try { decoded = Buffer.from(match[2], 'base64'); } catch { decoded = null; }
  if (!decoded || !cfg.sniff(decoded)) return { ok: false, error: `محتوای فایل یک ${cfg.label} نیست` };

  return { ok: true, type: kind };
}

export default { sniffAudioMime, sniffPdfMime, validateAttachmentDataUri };
