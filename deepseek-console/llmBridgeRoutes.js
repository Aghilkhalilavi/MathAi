'use strict';
// پروتکل‌های Anthropic و Gemini روی ۴۱۰۰ با llm-bridge: درخواست به فرمت OpenAI ترجمه می‌شود و از همان /v1/chat/completions می‌گذرد.
// llm-bridge پاسخِ غیرجریانی را ترجمه نمی‌کند (فقط درخواست و جریان)، پس آن بخش اینجا ساخته شده است.
const { Readable } = require('stream');
const { translateBetweenProviders, handleUniversalStreamRequest } = require('llm-bridge');

const GEMINI_PATH = /^\/v1beta\/models\/([^/:]+):(generateContent|streamGenerateContent)$/;
const STOP = { anthropic: { stop: 'end_turn', length: 'max_tokens', tool_calls: 'tool_use' }, google: { stop: 'STOP', length: 'MAX_TOKENS', tool_calls: 'STOP' } };
const parseArgs = text => { try { return JSON.parse(text || '{}'); } catch { return {}; } };

function toAnthropic(data) {
  const choice = data.choices?.[0] || {}, message = choice.message || {}, content = [];
  if (message.content) content.push({ type: 'text', text: message.content });
  for (const call of message.tool_calls || []) content.push({ type: 'tool_use', id: call.id, name: call.function?.name, input: parseArgs(call.function?.arguments) });
  return { id: data.id, type: 'message', role: 'assistant', model: data.model, content, stop_reason: STOP.anthropic[choice.finish_reason] || 'end_turn', stop_sequence: null, usage: { input_tokens: data.usage?.prompt_tokens || 0, output_tokens: data.usage?.completion_tokens || 0 } };
}
function toGoogle(data) {
  const choice = data.choices?.[0] || {}, message = choice.message || {}, parts = [];
  if (message.content) parts.push({ text: message.content });
  for (const call of message.tool_calls || []) parts.push({ functionCall: { name: call.function?.name, args: parseArgs(call.function?.arguments) } });
  return { candidates: [{ index: 0, content: { role: 'model', parts }, finishReason: STOP.google[choice.finish_reason] || 'STOP' }], usageMetadata: { promptTokenCount: data.usage?.prompt_tokens || 0, candidatesTokenCount: data.usage?.completion_tokens || 0, totalTokenCount: data.usage?.total_tokens || 0 }, modelVersion: data.model };
}
function errorBody(provider, status, message) {
  return provider === 'anthropic'
    ? { type: 'error', error: { type: status === 401 ? 'authentication_error' : status === 400 ? 'invalid_request_error' : 'api_error', message } }
    : { error: { code: status, message, status: status === 401 ? 'UNAUTHENTICATED' : status === 400 ? 'INVALID_ARGUMENT' : 'INTERNAL' } };
}

module.exports = ({ json, readBody, hasAccess, securityHeaders, port }) => async function handle(req, res, url) {
  const gemini = url.pathname.match(GEMINI_PATH), isList = req.method === 'GET' && url.pathname === '/v1beta/models';
  const isAnthropic = req.method === 'POST' && url.pathname === '/v1/messages';
  if (!isAnthropic && !isList && !(gemini && req.method === 'POST')) return false;
  const provider = isAnthropic ? 'anthropic' : 'google', local = 'http://127.0.0.1:' + port;
  const key = req.headers['x-api-key'] || req.headers['x-goog-api-key'] || url.searchParams.get('key') || String(req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  if (!hasAccess(req, String(key || '').trim())) { json(res, 401, errorBody(provider, 401, 'کلید دسترسی کنسول لازم است')); return true; }
  try {
    if (isList) {
      const list = await (await fetch(local + '/v1/models')).json();
      json(res, 200, { models: (list.data || []).map(x => ({ name: 'models/' + x.id, displayName: x.id, supportedGenerationMethods: ['generateContent', 'streamGenerateContent'] })) });
      return true;
    }
    const input = JSON.parse((await readBody(req)) || '{}');
    const stream = isAnthropic ? Boolean(input.stream) : gemini[2] === 'streamGenerateContent';
    const body = translateBetweenProviders(provider, 'openai', isAnthropic ? input : { ...input, model: decodeURIComponent(gemini[1]) });
    body.stream = stream;
    const upstream = await fetch(local + '/v1/chat/completions', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    if (!upstream.ok) {
      const failed = await upstream.json().catch(() => ({}));
      json(res, upstream.status, errorBody(provider, upstream.status, failed.error?.message || 'مدل پاسخ نداد'));
      return true;
    }
    if (!stream) { const data = await upstream.json(); json(res, 200, isAnthropic ? toAnthropic(data) : toGoogle(data)); return true; }
    res.writeHead(200, securityHeaders({ 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache' }));
    const out = handleUniversalStreamRequest(upstream.body, 'openai', provider);
    await new Promise((resolve, reject) => Readable.fromWeb(out).on('error', reject).on('end', resolve).pipe(res));
  } catch (error) {
    if (res.headersSent) res.end(); else json(res, 502, errorBody(provider, 502, error.message));
  }
  return true;
};
