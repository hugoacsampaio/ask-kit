// One request to Claude that must come back as one tool call. Nothing here knows about any app. The key is handed in; it is never
// logged and never part of an error.
// Written from Anthropic's pages, read on 2026-12-23: https://platform.claude.com/docs/en/api/messages and .../build-with-claude/prompt-caching
// A plain request with no SDK, so the package needs nothing installed for this one call.

export const MODEL = 'claude-sonnet-5-6'; // used when the app names no model
const VERSION = '2026-10-21';
const BASE = 'https://api.anthropic.com';

// why: 'key' (not accepted), 'money' (no credits left), 'busy', 'late', 'refused' (Claude declined), 'broken' (an answer nobody can use)
const fail = (why, detail = '') => Object.assign(new Error(`Claude: ${why}${detail ? ` (${detail})` : ''}`), { why });
export const broken = () => fail('broken');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

function reason(status, error = {}) {
  const text = String(error.message || '');
  if (status === 402 || error.type === 'billing_error' || /credit balance|spend limit|usage limit/i.test(text) || error.details?.error_code === 'enforced_spend_limit_reached') return 'money';
  if (status === 401 || status === 403) return 'key';
  return status === 429 || status >= 500 ? 'busy' : 'broken';
}

// rules and list change rarely, so they stand first and are cached for an hour; now changes with every ask and comes last.
// -> { tool, input, usage }
export async function callModel({ key, base, rules, list, now, tools, model = MODEL, maxTokens = 8000, effort = 'low', ms = 40000 }) {
  const body = JSON.stringify({
    model, max_tokens: maxTokens, output_config: { effort }, // its thinking counts in max_tokens
    tools, tool_choice: { type: 'auto', disable_parallel_tool_use: true },
    system: [{ type: 'text', text: rules }, { type: 'text', text: list, cache_control: { type: 'ephemeral', ttl: '1h' } }],
    messages: [{ role: 'user', content: now }],
  });
  const end = Date.now() + ms;
  for (let first = true; ; first = false) {
    let r, d;
    try {
      r = await fetch(`${base || BASE}/v1/messages`, { method: 'POST', headers: { 'x-api-key': key, 'anthropic-version': VERSION, 'content-type': 'application/json' }, body, signal: AbortSignal.timeout(Math.max(1000, end - Date.now())) });
      d = await r.json();
    } catch (e) {
      if (first && e.name !== 'TimeoutError' && end - Date.now() > 5000) { await wait(500); continue; }
      throw fail('late');
    }
    if (!r.ok) {
      const why = reason(r.status, d?.error);
      if (why === 'busy' && first && end - Date.now() > 8000) { await wait(Math.min(5, +r.headers.get('retry-after') || 1) * 1000); continue; }
      throw fail(why, `${r.status} ${String(d?.error?.type || '').slice(0, 40)}`);
    }
    if (d.stop_reason === 'refusal') throw fail('refused');
    // a call counts only when Claude ended on it: one cut off half way is thrown out
    const call = d.stop_reason === 'tool_use' && d.content?.find((b) => b.type === 'tool_use');
    if (call && call.input && typeof call.input === 'object') return { tool: call.name, input: call.input, usage: d.usage || {} };
    if (d.stop_reason === 'schema_enforcement_failed' && first && end - Date.now() > 8000) continue;
    throw fail('broken', String(d.stop_reason).slice(0, 40));
  }
}
