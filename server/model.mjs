// One request to a model that must come back as one tool call. Nothing here knows about any app. The key is handed in; it is never
// logged and never part of an error.
// Two forms: Claude's API, and OpenAI's Chat Completions, which other services accept too.
// Claude's form is written from Anthropic's pages, read on 2026-12-23: https://platform.claude.com/docs/en/api/messages and .../build-with-claude/prompt-caching
// OpenAI's form is written from these pages, read on 2026-12-24:
//   https://developers.openai.com/api/reference/resources/chat/subresources/completions/methods/create
//   https://developers.openai.com/api/docs/guides/error-codes
//   https://docs.ollama.com/api/openai-compatibility and https://console.groq.com/docs/openai (what two other services accept)
// Plain requests with no SDK, so the package needs nothing installed.

export const MODEL = 'claude-sonnet-5-6'; // Claude's model when the app names none. The OpenAI form has no default.
const VERSION = '2026-10-21';
const BASE = { claude: 'https://api.anthropic.com', openai: 'https://api.openai.com/v1' };
const NAME = { claude: 'Claude', openai: 'Model' }; // how an error message starts

// why: 'key' (not accepted), 'money' (no credits left), 'busy', 'late', 'refused' (the model declined), 'broken' (an answer nobody can use)
const fail = (service, why, detail = '') => Object.assign(new Error(`${NAME[service]}: ${why}${detail ? ` (${detail})` : ''}`), { why });
export const broken = (service = 'claude') => fail(service, 'broken');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// Throws on a setup that can never work, so the app finds out when it starts.
export function check({ service = 'claude', model, maxTokens, effort }) {
  if (service !== 'claude' && service !== 'openai') throw new Error(`ask-kit: unknown service '${service}'. Use 'claude' or 'openai'.`);
  if (service !== 'openai') return;
  if (!model) throw new Error("ask-kit: service 'openai' needs a model");
  // services name these fields differently, and some reject them
  if (maxTokens !== undefined || effort !== undefined) throw new Error("ask-kit: maxTokens and effort are for service 'claude'. For 'openai', put your service's own fields in body.");
}

// rules and list change rarely, so they stand first; now changes with every ask and comes last.
// body: more fields for the request, as the service names them.
// -> { tool, input, usage }
export async function callModel(options) {
  check(options);
  return options.service === 'openai' ? callOpenAI(options) : callClaude(options);
}

function claudeReason(status, error = {}) {
  const text = String(error.message || '');
  if (status === 402 || error.type === 'billing_error' || /credit balance|spend limit|usage limit/i.test(text) || error.details?.error_code === 'enforced_spend_limit_reached') return 'money';
  if (status === 401 || status === 403) return 'key';
  return status === 429 || status >= 500 ? 'busy' : 'broken';
}

// Claude caches rules and list for an hour.
async function callClaude({ key, base, rules, list, now, tools, model = MODEL, maxTokens = 8000, effort = 'low', ms = 40000, body: more }) {
  const body = JSON.stringify({
    model, max_tokens: maxTokens, output_config: { effort }, // its thinking counts in max_tokens
    tools, tool_choice: { type: 'auto', disable_parallel_tool_use: true },
    system: [{ type: 'text', text: rules }, { type: 'text', text: list, cache_control: { type: 'ephemeral', ttl: '1h' } }],
    messages: [{ role: 'user', content: now }],
    ...more,
  });
  const end = Date.now() + ms;
  for (let first = true; ; first = false) {
    let r, d;
    try {
      r = await fetch(`${base || BASE.claude}/v1/messages`, { method: 'POST', headers: { 'x-api-key': key, 'anthropic-version': VERSION, 'content-type': 'application/json' }, body, signal: AbortSignal.timeout(Math.max(1000, end - Date.now())) });
      d = await r.json();
    } catch (e) {
      if (first && e.name !== 'TimeoutError' && end - Date.now() > 5000) { await wait(500); continue; }
      throw fail('claude', 'late');
    }
    if (!r.ok) {
      const why = claudeReason(r.status, d?.error);
      if (why === 'busy' && first && end - Date.now() > 8000) { await wait(Math.min(5, +r.headers.get('retry-after') || 1) * 1000); continue; }
      throw fail('claude', why, `${r.status} ${String(d?.error?.type || '').slice(0, 40)}`);
    }
    if (d.stop_reason === 'refusal') throw fail('claude', 'refused');
    // a call counts only when Claude ended on it: one cut off half way is thrown out
    const call = d.stop_reason === 'tool_use' && d.content?.find((b) => b.type === 'tool_use');
    if (call && call.input && typeof call.input === 'object') return { tool: call.name, input: call.input, usage: d.usage || {} };
    if (d.stop_reason === 'schema_enforcement_failed' && first && end - Date.now() > 8000) continue;
    throw fail('claude', 'broken', String(d.stop_reason).slice(0, 40));
  }
}

// A 429 with one of these as its code or type is about money, and waiting does not help.
const NO_MONEY = new Set(['insufficient_quota', 'credit_balance_exhausted', 'organization_spend_limit_exceeded', 'project_spend_limit_exceeded', 'api_key_spend_limit_exceeded', 'organization_usage_limit_exceeded']);

function openAIReason(status, error) {
  if (status === 401 || status === 403) return 'key';
  if (status === 402 || (status === 429 && (NO_MONEY.has(error.code) || NO_MONEY.has(error.type)))) return 'money';
  return status === 429 || status >= 500 ? 'busy' : 'broken';
}

// How many seconds the service asks us to wait; 1 when it does not say.
function retryAfter(headers) {
  const ms = headers.get('retry-after-ms'), after = headers.get('retry-after');
  const s = ms ? +ms / 1000 : !after ? 1 : Number.isNaN(+after) ? (Date.parse(after) - Date.now()) / 1000 : +after; // seconds or a date
  return Number.isFinite(s) ? Math.max(0, s) : 1;
}

const isObject = (x) => Boolean(x) && typeof x === 'object' && !Array.isArray(x);
const parse = (text) => { try { return JSON.parse(text); } catch { return undefined; } };

// Only model, messages and tools are sent: each other field is refused or ignored by some service. An app adds its own in body.
// base ends where the service's own documents say, usually in /v1.
async function callOpenAI({ key, base, rules, list, now, tools, model, ms = 40000, body: more }) {
  const url = `${(base || BASE.openai).replace(/\/+$/, '')}/chat/completions`;
  const body = JSON.stringify({
    model,
    // rules and list go in one system message, to keep the request as plain as it can be
    messages: [{ role: 'system', content: `${rules}\n\n${list}` }, { role: 'user', content: now }],
    tools: tools.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.input_schema } })),
    ...more,
  });
  const end = Date.now() + ms;
  for (let first = true; ; first = false) {
    let r, text;
    try {
      r = await fetch(url, { method: 'POST', headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' }, body, signal: AbortSignal.timeout(Math.max(1000, end - Date.now())) });
      text = await r.text();
    } catch (e) {
      if (first && e.name !== 'TimeoutError' && end - Date.now() > 5000) { await wait(500); continue; }
      throw fail('openai', 'late');
    }
    const d = parse(text); // an error page need not be JSON
    if (!r.ok) {
      const error = d?.error || {}, why = openAIReason(r.status, error), after = retryAfter(r.headers);
      // one retry, and only when the wait asked for is short
      if (why === 'busy' && first && after <= 5 && r.headers.get('x-should-retry') !== 'false' && end - Date.now() > 8000) { await wait(after * 1000); continue; }
      throw fail('openai', why, `${r.status} ${String(error.code || error.type || '').slice(0, 40)}`.trim());
    }
    const choice = d?.choices?.[0], message = choice?.message, ended = choice?.finish_reason;
    if (message?.refusal || ended === 'content_filter') throw fail('openai', 'refused');
    // exactly one call, and the model ended on it. 'stop' counts too, for a service that ends a call that way. 'length' means it was cut off.
    const calls = message?.tool_calls;
    if ((ended !== 'tool_calls' && ended !== 'stop') || calls?.length !== 1) throw fail('openai', 'broken', `${String(ended).slice(0, 40)}, ${calls?.length || 0} calls`);
    const call = calls[0]?.function,input = typeof call?.arguments === 'string' ? parse(call.arguments) : undefined;
    if (!call?.name || !isObject(input)) throw fail('openai', 'broken', 'arguments');
    return { tool: call.name, input, usage: d.usage || {} };
  }
}
