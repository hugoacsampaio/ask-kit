// Every request goes to a stand-in server on this machine that answers in the published formats. No service is called.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { after, before, beforeEach, test } from 'node:test';

import { broken, callModel, makeAsk, MODEL } from '../server/index.mjs';

let server, base, seen = [], replies = [];
before(async () => {
  server = createServer((req, res) => {
    let text = '';
    req.on('data', (c) => { text += c; });
    req.on('end', () => {
      seen.push({ url: req.url, headers: req.headers, body: JSON.parse(text) });
      const r = replies.length > 1 ? replies.shift() : replies[0];
      if (r.hang) return;
      res.writeHead(r.status || 200, r.headers);
      res.end(typeof r.body === 'string' ? r.body : JSON.stringify(r.body ?? {}));
    });
  });
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => { server.closeAllConnections(); server.close(); });
beforeEach(() => { seen = []; replies = []; });

const tools = [{ name: 'finish', description: 'Mark one book as read', input_schema: { type: 'object', properties: { number: { type: 'integer' } }, required: ['number'] } }];
const ask = { key: 'test-key', rules: 'Call one tool.', list: '1. A book', now: 'The ask: done', tools };
const openai = (more) => callModel({ ...ask, service: 'openai', base: `${base}/v1`, model: 'some-model', ...more });
const claude = (more) => callModel({ ...ask, base, ...more });

const toolCall = (args = '{"number":1}', name = 'finish') => ({ id: 'call_1', type: 'function', function: { name, arguments: args } });
const chat = (message, finish_reason = 'tool_calls') => ({ body: { choices: [{ index: 0, message: { role: 'assistant', content: null, ...message }, finish_reason }], usage: { prompt_tokens: 9, completion_tokens: 3 } } });
const good = chat({ tool_calls: [toolCall()] });
const claudeGood = { body: { stop_reason: 'tool_use', content: [{ type: 'tool_use', name: 'finish', input: { number: 1 } }], usage: { input_tokens: 9 } } };
const error = (status, fields = {}, headers = {}) => ({ status, headers, body: { error: { message: 'No.', ...fields } } });

async function fails(call, why, requests) {
  await assert.rejects(call, (e) => {
    assert.equal(e.why, why, e.message);
    assert.ok(!e.message.includes('test-key'));
    return true;
  });
  if (requests !== undefined) assert.equal(seen.length, requests, 'requests sent');
}

test('openai: the request holds only what is needed, and the answer comes back', async () => {
  replies = [good];
  assert.deepEqual(await openai(), { tool: 'finish', input: { number: 1 }, usage: { prompt_tokens: 9, completion_tokens: 3 } });
  assert.equal(seen[0].url, '/v1/chat/completions');
  assert.equal(seen[0].headers.authorization, 'Bearer test-key');
  assert.deepEqual(seen[0].body, {
    model: 'some-model',
    messages: [{ role: 'system', content: 'Call one tool.\n\n1. A book' }, { role: 'user', content: 'The ask: done' }],
    tools: [{ type: 'function', function: { name: 'finish', description: 'Mark one book as read', parameters: tools[0].input_schema } }],
  });
});

test('openai: extra body fields are sent, and a slash after base does no harm', async () => {
  replies = [good];
  await openai({ base: `${base}/v1/`, body: { reasoning_effort: 'none', parallel_tool_calls: false } });
  assert.equal(seen[0].url, '/v1/chat/completions');
  assert.equal(seen[0].body.reasoning_effort, 'none');
  assert.equal(seen[0].body.parallel_tool_calls, false);
});

test("openai: a call that ends on 'stop' counts", async () => {
  replies = [chat({ tool_calls: [toolCall()] }, 'stop')];
  assert.equal((await openai()).tool, 'finish');
});

for (const [name, reply, why] of [
  ['arguments that are not JSON', chat({ tool_calls: [toolCall('{"number":')] }), 'broken'],
  ['arguments that are a number', chat({ tool_calls: [toolCall('3')] }), 'broken'],
  ['arguments that are a list', chat({ tool_calls: [toolCall('[1]')] }), 'broken'],
  ['arguments that are null', chat({ tool_calls: [toolCall('null')] }), 'broken'],
  ['a tool call that is null', chat({ tool_calls: [null] }), 'broken'],
  ['two tool calls',chat({ tool_calls: [toolCall(), toolCall()] }), 'broken'],
  ['no tool call', chat({ content: 'Sure.' }, 'stop'), 'broken'],
  ['a reply cut off by length', chat({ tool_calls: [toolCall()] }, 'length'), 'broken'],
  ['a refusal', chat({ refusal: 'I cannot.' }, 'stop'), 'refused'],
  ['a content filter', chat({}, 'content_filter'), 'refused'],
  ['a body that is not JSON', { body: '<html>' }, 'broken'],
  ['401', error(401, { code: 'invalid_api_key' }), 'key'],
  ['403', error(403), 'key'],
  ['402', error(402), 'money'],
  ['429 out of quota, by type', error(429, { type: 'insufficient_quota' }), 'money'],
  ['429 out of credits, by code', error(429, { code: 'credit_balance_exhausted' }), 'money'],
  ['400', error(400, { type: 'invalid_request_error' }), 'broken'],
]) {
  test(`openai: ${name} is ${why}, with one request`, async () => {
    replies = [reply];
    await fails(openai(), why, 1);
  });
}

test('openai: a rate limit is tried once more after Retry-After', async () => {
  replies = [error(429, { code: 'rate_limit_exceeded' }, { 'retry-after': '1' }), good];
  const t0 = Date.now();
  assert.equal((await openai()).tool, 'finish');
  assert.ok(Date.now() - t0 >= 900);
  assert.equal(seen.length, 2);
});

test('openai: a rate limit that stays is busy', async () => {
  replies = [error(429, { code: 'rate_limit_exceeded' }, { 'retry-after': '0' })];
  await fails(openai(), 'busy', 2);
});

test('openai: a long Retry-After, in seconds or as a date, is not waited for', async () => {
  replies = [error(429, {}, { 'retry-after': '60' })];
  await fails(openai(), 'busy', 1);
  seen = [];
  replies = [error(503, {}, { 'retry-after': new Date(Date.now() + 60000).toUTCString() })];
  await fails(openai(), 'busy', 1);
});

test('openai: a 5xx is tried once more, unless the service says not to', async () => {
  replies = [{ status: 502, headers: { 'retry-after': '0' }, body: '<html>' }];
  await fails(openai(), 'busy', 2);
  seen = [];
  replies = [error(503, {}, { 'x-should-retry': 'false' })];
  await fails(openai(), 'busy', 1);
});

test('both: no answer in time is late', async () => {
  replies = [{ hang: true }];
  await fails(openai({ ms: 1000 }), 'late', 1);
  seen = [];
  await fails(claude({ ms: 1000 }), 'late', 1);
});

test('claude: the request is the same as in 0.1.0', async () => {
  replies = [claudeGood];
  assert.deepEqual(await claude(), { tool: 'finish', input: { number: 1 }, usage: { input_tokens: 9 } });
  assert.equal(seen[0].url, '/v1/messages');
  assert.equal(seen[0].headers['x-api-key'], 'test-key');
  assert.equal(seen[0].headers['anthropic-version'], '2026-10-21');
  assert.equal(seen[0].headers.authorization, undefined);
  assert.equal(JSON.stringify(seen[0].body), JSON.stringify({
    model: MODEL, max_tokens: 8000, output_config: { effort: 'low' },
    tools, tool_choice: { type: 'auto', disable_parallel_tool_use: true },
    system: [{ type: 'text', text: 'Call one tool.' }, { type: 'text', text: '1. A book', cache_control: { type: 'ephemeral', ttl: '1h' } }],
    messages: [{ role: 'user', content: 'The ask: done' }],
  }));
});

for (const [name, reply, why, requests] of [
  ['a refusal', { body: { stop_reason: 'refusal' } }, 'refused', 1],
  ['no tool call', { body: { stop_reason: 'end_turn', content: [] } }, 'broken', 1],
  ['an input that is not an object', { body: { stop_reason: 'tool_use', content: [{ type: 'tool_use', name: 'finish', input: 'one' }] } }, 'broken', 1],
  ['a reply cut off by length', { body: { stop_reason: 'max_tokens', content: claudeGood.body.content } }, 'broken', 1],
  ['401', error(401, { type: 'authentication_error' }), 'key', 1],
  ['403', error(403, { type: 'permission_error' }), 'key', 1],
  ['a billing error', error(400, { type: 'billing_error' }), 'money', 1],
  ['429', error(429, { type: 'rate_limit_error' }, { 'retry-after': '1' }), 'busy', 2],
  ['529', error(529, { type: 'overloaded_error' }, { 'retry-after': '1' }), 'busy', 2],
]) {
  test(`claude: ${name} is ${why}`, async () => {
    replies = [reply];
    await fails(claude(), why, requests);
  });
}

test('a setup that cannot work fails at makeAsk', () => {
  assert.throws(() => makeAsk({ service: 'openai' }), /needs a model/);
  assert.throws(() => makeAsk({ service: 'other' }), /'claude' or 'openai'/);
  assert.throws(() => makeAsk({ service: 'openai', model: 'm', maxTokens: 100 }), /body/);
  assert.throws(() => makeAsk({ service: 'openai', model: 'm', effort: 'low' }), /body/);
  makeAsk();
  makeAsk({ service: 'openai', model: 'm' });
});

test('errors name Claude only for Claude', () => {
  assert.equal(broken().message, 'Claude: broken');
  assert.equal(broken('openai').message, 'Model: broken');
});

test('makeAsk sends the ask to the chosen service, and runs only an offered tool', async () => {
  const run = makeAsk({ key: 'test-key', service: 'openai', base: `${base}/v1`, model: 'some-model', body: { max_tokens: 50 } });
  const one = () => run({ who: 'a', text: 'done', prompt: () => ask, act: ({ input }) => ({ say: `Book ${input.number}` }) });
  replies = [good];
  assert.deepEqual(await one(), { say: 'Book 1' });
  assert.equal(seen[0].body.max_tokens, 50);
  replies = [chat({ tool_calls: [toolCall('{}', 'delete_all')] })];
  assert.deepEqual(await one(), { say: 'No answer came back', sub: 'Nothing changed.', fault: true, again: true });
});
