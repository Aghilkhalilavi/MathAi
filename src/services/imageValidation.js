// src/services/imageValidation.js
// ════════════════════════════════════════════════════════════════
// Shared "is this actually an image" check for any endpoint accepting
// a base64 data-URI upload (avatar, community question/answer images).
// The `data:image/...` prefix is just client-supplied text and proves
// nothing about the bytes that follow — this sniffs the real file
// signature so a renamed/fake payload can't slip through.
// ════════════════════════════════════════════════════════════════

const DATA_URI_RE = /^data:image\/[a-zA-Z0-9.+-]+;base64,(.+)$/;

export function sniffImageMime(buffer) {
  if (buffer.length >= 8 && buffer.slice(0, 8).equals(Buffer.from([0x89,0x50,0x4E,0x47,0x0D,0x0A,0x1A,0x0A]))) return 'image/png';
  if (buffer.length >= 3 && buffer[0] === 0xFF && buffer[1] === 0xD8 && buffer[2] === 0xFF) return 'image/jpeg';
  if (buffer.length >= 6 && (buffer.slice(0,6).toString('ascii') === 'GIF87a' || buffer.slice(0,6).toString('ascii') === 'GIF89a')) return 'image/gif';
  if (buffer.length >= 12 && buffer.slice(0,4).toString('ascii') === 'RIFF' && buffer.slice(8,12).toString('ascii') === 'WEBP') return 'image/webp';
  return null;
}

// Validates a `data:image/...;base64,...` string end-to-end: well-formed URI,
// size cap, and real image content. Returns { ok: true } or { ok: false, error }.
export function validateImageDataUri(dataUri, { maxBytes = 2 * 1024 * 1024, measureDecoded = false } = {}) {
  if (typeof dataUri !== 'string' || !dataUri) return { ok: false, error: 'تصویر ارسال نشده' };
  const match = DATA_URI_RE.exec(dataUri);
  if (!match) return { ok: false, error: 'فرمت تصویر نامعتبر است' };
  const maxEncodedLength = measureDecoded ? Math.ceil(maxBytes / 3) * 4 : maxBytes;
  if ((measureDecoded ? match[1].length : dataUri.length) > maxEncodedLength) return { ok: false, error: `حجم تصویر بیش از ${Math.round(maxBytes / (1024*1024))}MB است` };
  let decoded;
  try { decoded = Buffer.from(match[1], 'base64'); } catch { decoded = null; }
  if (measureDecoded && decoded?.length > maxBytes) return { ok: false, error: `حجم تصویر بیش از ${Math.round(maxBytes / (1024*1024))}MB است` };
  if (!decoded || !sniffImageMime(decoded)) return { ok: false, error: 'محتوای فایل یک تصویر معتبر (PNG/JPEG/GIF/WEBP) نیست' };
  return { ok: true };
}

export default { sniffImageMime, validateImageDataUri };
