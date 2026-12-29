// src/services/studyService.js
// ساختِ «بسته‌ی مطالعه» از یک موضوع/راه‌حل — الهام از NotebookLM:
//   • فلش‌کارت (پرسش/پاسخ)  • پادکستِ دو‌نفره (متنِ گفتگو؛ پخش در مرورگر)
// از همان AI و کلیدهایِ سایت (ai._callQueued) استفاده می‌کند، نه سرویسِ جدا.

const MAX_SOURCE = 6000;

// کاراکترِ بک‌اسلشِ تکیِ LaTeX (\frac, \times, ...) داخلِ رشته‌هایِ JSON را
// بدونِ خرابکردنِ escapeهایِ معتبر (\n, \", \\ ...) دوبرابر می‌کند
function fixEscapes(s) {
  return s.replace(/\\u[0-9a-fA-F]{4}|\\["\\/]|\\[bfnrt](?![a-zA-Z])|\\/g, (m) => (m.length > 1 ? m : '\\\\'));
}

function parseJsonObject(text) {
  let t = String(text || '').trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```\s*$/i, '');
  const a = t.indexOf('{'), b = t.lastIndexOf('}');
  if (a < 0 || b <= a) return null;
  t = t.slice(a, b + 1);
  try { return JSON.parse(t); } catch {}
  try { return JSON.parse(fixEscapes(t)); } catch { return null; }
}

const cleanText = (s) => String(s ?? '').replace(/\s+\n/g, '\n').trim();

export class StudyService {
  constructor(ai) {
    this.ai = ai;
  }

  async _generate(system, user, validate, maxTokens) {
    for (let attempt = 0; attempt < 2; attempt++) {
      const r = await this.ai._callQueued(
        [{ role: 'system', content: system }, { role: 'user', content: user }],
        { temperature: attempt === 0 ? 0.4 : 0.15, maxTokens }
      );
      const obj = parseJsonObject(r?.content);
      const out = obj && validate(obj);
      if (out) return out;
    }
    throw new Error('پاسخِ AI قالبِ معتبر نداشت؛ دوباره امتحان کن.');
  }

  async flashcards({ topic, solution = '', count = 8 }) {
    const n = Math.min(Math.max(Number(count) || 8, 4), 12);
    const system =
      'You create study flashcards for a Persian-speaking math student. ' +
      'Write ALL text in Persian (فارسی). Keep LaTeX inside \\( \\) and never translate formulas. ' +
      'Each card tests ONE idea: a definition, a rule, a typical mistake, or one worked step. ' +
      'Base the cards ONLY on the given material; do not invent facts. ' +
      `Return ONLY JSON: {"cards":[{"front":"...","back":"..."}]} with exactly ${n} cards, no markdown fences.`;
    const user = `TOPIC / PROBLEM:\n${topic.slice(0, 1500)}\n\nSOLUTION / MATERIAL:\n${solution.slice(0, MAX_SOURCE) || '(none — use well-established standard knowledge of the topic)'}`;
    return this._generate(system, user, (o) => {
      const cards = (Array.isArray(o.cards) ? o.cards : [])
        .map((c) => ({ front: cleanText(c?.front), back: cleanText(c?.back) }))
        .filter((c) => c.front && c.back);
      return cards.length >= 3 ? { cards: cards.slice(0, 12) } : null;
    }, 2500);
  }

  async podcast({ topic, solution = '' }) {
    const system =
      'You write a short educational podcast script for a Persian-speaking math student: ' +
      'two hosts, "A" (explainer) and "B" (curious learner), friendly spoken Persian (فارسی), ' +
      'about 12-20 short lines, total ~2-3 minutes when read aloud. ' +
      'Structure: hook → core idea in plain words → one concrete example → common mistake → one-sentence recap. ' +
      'Because it is spoken aloud, DO NOT use LaTeX or symbols; say formulas in words (e.g. "x به توان ۲"). ' +
      'Base it ONLY on the given material; do not invent facts. ' +
      'Return ONLY JSON: {"title":"...","lines":[{"speaker":"A","text":"..."},{"speaker":"B","text":"..."}]} with no markdown fences.';
    const user = `TOPIC / PROBLEM:\n${topic.slice(0, 1500)}\n\nSOLUTION / MATERIAL:\n${solution.slice(0, MAX_SOURCE) || '(none — use well-established standard knowledge of the topic)'}`;
    return this._generate(system, user, (o) => {
      const lines = (Array.isArray(o.lines) ? o.lines : [])
        .map((l) => ({ speaker: String(l?.speaker).toUpperCase() === 'B' ? 'B' : 'A', text: cleanText(l?.text) }))
        .filter((l) => l.text);
      return lines.length >= 4 ? { title: cleanText(o.title) || 'پادکستِ ریاضی‌یار', lines: lines.slice(0, 30) } : null;
    }, 3500);
  }
}

export default StudyService;
