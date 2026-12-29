// src/services/claudeClient.js
// ════════════════════════════════════════════════════════════════
// کلاینت سبک Claude (Anthropic Messages API) — بدون وابستگی npm جدید،
// فقط برای استفاده در خط‌لوله خودآموزی به‌عنوان منبع دوم/تأییدکننده Mistral.
// اگر ANTHROPIC_API_KEY تنظیم نشده باشد، isAvailable() false برمی‌گرداند
// و بقیه سیستم بدون آن به کار عادی ادامه می‌دهد.
// ════════════════════════════════════════════════════════════════

const ANTHROPIC_API_URL = 'https://api.anthropic.com/v1/messages';
const DEFAULT_MODEL = 'claude-sonnet-5';

export class ClaudeClient {
  constructor({ apiKey = process.env.ANTHROPIC_API_KEY, model = DEFAULT_MODEL } = {}) {
    this.apiKey = apiKey ? String(apiKey).trim() : null;
    this.model = model;
  }

  isAvailable() {
    return Boolean(this.apiKey);
  }

  async call(messages, { temperature = 0.2, maxTokens = 512 } = {}) {
    if (!this.isAvailable()) throw new Error('ANTHROPIC_API_KEY تنظیم نشده است');

    const system = messages.find(m => m.role === 'system')?.content;
    const userMessages = messages
      .filter(m => m.role !== 'system')
      .map(m => ({ role: m.role, content: m.content }));

    const res = await fetch(ANTHROPIC_API_URL, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-api-key': this.apiKey,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify({
        model: this.model,
        max_tokens: maxTokens,
        temperature,
        ...(system ? { system } : {}),
        messages: userMessages,
      }),
    });

    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(`Claude API error ${res.status}: ${text.slice(0, 300)}`);
    }

    const data = await res.json();
    const content = (data.content || []).map(b => b.text || '').join('');
    return {
      content,
      usage: {
        total_tokens: (data.usage?.input_tokens || 0) + (data.usage?.output_tokens || 0),
      },
    };
  }
}

export default ClaudeClient;
