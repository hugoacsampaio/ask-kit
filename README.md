# ask-kit

An "Ask" field for your own app. A person types or dictates what they want. A model picks one of the tools you offer. Your code checks it,
does it and says what happened.

Bring your own AI key. ask-kit speaks two forms:

- Claude's API.
- OpenAI's chat format (Chat Completions with tools). OpenAI uses it, and many other services and local servers accept it.

A service that accepts neither form will not work.

The kit knows nothing about your app. You pass in the key, the data, the tools, the permissions and the words.

## What you get

- `ask-kit/web`: a React field and answer view, with choices, Undo and Try again.
- `ask-kit/server`: the flow of one ask. Your own free answer comes first. Other asks go to the model, within the limits.
- One plain HTTPS call to the service, with one retry. No SDK.

## Install

```sh
npm install "git+https://github.com/hugoacsampaio/ask-kit.git#<commit or tag>"
```

It needs Node 22 or newer. The web part needs React 18 or newer and a bundler that compiles TSX from a package, such as Vite.

## One copy

Install ask-kit from GitHub at a fixed version: a commit or a tag. Never copy its files into an app. A fix goes into this repo first.
Each app then moves to the new version. This way the apps do not drift apart.

## Pick your service

The setup is the only part that changes. Your tools keep one shape: `{ name, description, input_schema }`.

Claude, the default:

```js
const ask = makeAsk({ key: process.env.ANTHROPIC_API_KEY });
```

OpenAI. You must name the model:

```js
const ask = makeAsk({
  service: 'openai',
  key: process.env.OPENAI_API_KEY,
  model: process.env.OPENAI_MODEL,
  body: { reasoning_effort: 'none', parallel_tool_calls: false }, // drop what your model does not take
});
```

Another service or a local server that accepts the same format. Give its address as its own documents show it, usually ending in `/v1`.
This one is Ollama on the same machine:

```js
const ask = makeAsk({
  service: 'openai',
  base: 'http://localhost:11434/v1',
  key: 'ollama', // Ollama ignores it, but ask-kit needs some text here
  model: process.env.OLLAMA_MODEL,
});
```

Things to know about the OpenAI form:

- Check that your model takes tools in this format. OpenAI's own guides, read on 2026-12-24, say that from GPT-5.4 it takes tools only with
  `reasoning_effort: 'none'`, and that GPT-6 Astra and GPT-6.1 Sol
  [do not take tools in it](https://developers.openai.com/api/docs/guides/migrate-to-responses). ask-kit does not speak OpenAI's Responses API.
- `rules` and `list` go in a `system` message. OpenAI's reference says `developer` messages replace `system` messages on its current
  reasoning models. It does not say that `system` is refused, and this was not tried.
- ask-kit sends only `model`, `messages` and `tools`. Everything else goes in `body`, under the names your service uses.
- No reply limit is sent. To set one, put your service's field in `body`, such as `max_completion_tokens` or `max_tokens`.
- A reply with two tool calls counts as no usable answer, and nothing runs. If your service takes `parallel_tool_calls: false`, send it.
- `maxTokens` and `effort` are for Claude. `makeAsk` throws if you pass them here.
- `usage` in your `note` log arrives as the service names it, such as `prompt_tokens`.

## Example: a reading list

Server:

```js
import { makeAsk } from 'ask-kit/server';

const ask = makeAsk({
  key: process.env.ANTHROPIC_API_KEY, // stays on the server; see "Pick your service"
  messages: { noAnswer: { say: 'No answer came back', sub: 'Your list did not change.' } },
});

const books = [{ title: 'The Long Walk', done: false, mayEdit: ['reader-1'] }];
const tools = [{
  name: 'finish',
  description: 'Mark one book as read',
  input_schema: { type: 'object', properties: { number: { type: 'integer' } }, required: ['number'], additionalProperties: false },
}];

// Your route for POST /api/ask. `user` comes from your own sign-in. `body` is { words } or { steps }.
export async function answer(user, body) {
  const mine = books.filter((b) => b.mayEdit.includes(user.id)); // permissions: the model sees only these
  const set = (book, done) => {
    if (!mine.includes(book)) throw Object.assign(new Error('Not allowed'), { status: 403 }); // and checks every change
    book.done = done;
  };
  if (body.steps) { // Undo
    for (const s of body.steps) set(books[s.book], s.done);
    return { say: 'Put back' };
  }
  return ask({
    who: user.id,
    text: body.words,
    local: (said) => (said === 'how many' ? { say: `Books on your list: ${mine.length}` } : null), // free, no model
    prompt: (said) => ({
      rules: 'You help with a reading list. Call exactly one tool.',
      list: mine.map((b, n) => `${n + 1}. ${b.title}`).join('\n'),
      now: `The ask: ${said}`,
      tools,
    }),
    act: ({ input }) => {
      const book = mine[input.number - 1];
      if (!book) return { say: 'I do not see that book', fault: true };
      const undo = [{ book: books.indexOf(book), done: book.done }];
      set(book, true);
      return { say: `${book.title} is read`, undo };
    },
  });
}
```

A model can send input that does not match your schema. Check it in `act`.

Page:

```tsx
import { createAsk } from 'ask-kit/web';
import 'ask-kit/styles.css';

type Steps = { book: number; done: boolean }[];

const { useAsk, openAsk, closeAsk, AskBar, AskHead } = createAsk<Steps>({
  send: (body) =>
    fetch('/api/ask', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
      .then((r) => { if (!r.ok) throw new Error('failed'); return r.json(); }),
});

export function Ask() {
  const a = useAsk();
  if (!a.open) return <button onClick={openAsk}>Ask</button>;
  return <>{a.head && <AskHead h={a.head} />}<AskBar onClose={closeAsk} /></>;
}
```

## An answer

| Field | Meaning |
|---|---|
| `say`, `sub` | The first line and an optional second one |
| `fault` | It did not work |
| `picks` | A question back: `[{ name, steps }]` |
| `undo` | Steps that put it back |
| `again` | Steps to try once more, or `true` to send the same words again |

Your server receives the steps again as `{ steps }`. Treat them as untrusted input and check them like any other request.

## The key and permissions

- The key is passed to `makeAsk` on the server. It is sent only to the service's address, and ask-kit never logs it or puts it in an error.
- The kit has no user accounts and no permission rules. Put in `list` only what this person may see. Check again in `act` and in your
  `steps` route, because a model can name anything.
- `rules`, `list`, `now` and `tools` leave your server and go to the service you picked. Leave private values out.

## Options

`makeAsk({ key, service, base, model, maxTokens, effort, body, timeoutMs, limits, messages })`

| Option | Meaning |
|---|---|
| `service` | `'claude'` (default) or `'openai'` |
| `base` | Another address. For Claude it stands before `/v1/messages`. For OpenAI's format it stands before `/chat/completions` |
| `model` | Required for `'openai'` |
| `maxTokens`, `effort` | Claude only |
| `body` | More fields for every request to the model |

`createAsk({ send, take, onTap, labels, classes, maxLetters })`

`take` lets your app show an answer in a page of its own, such as a form that is filled in and waits for Save.

## Limits

- Cost: each person may send 60 asks to the model in 5 minutes, and an ask is cut at 500 letters. Change them with `limits`. With Claude a
  reply is limited to 8,000 tokens (`maxTokens`). With the OpenAI format you set the limit in `body`. There is no limit in money: set one
  with your service.
- With Claude, the fixed part of the prompt is marked to be cached for an hour. With the OpenAI format, caching is up to the service.
- The count of asks is kept in memory, so it starts again with the server, and each server process keeps its own.
- The answer arrives whole. There is no streaming.
- There is no microphone code. Dictation comes from the device's own keyboard.
- One tool call per ask. It is not a chat, and it keeps no history.

## What was tested

`npm test` runs against a stand-in server on the same machine that answers in the published formats. The 0.2.0 work made no live call to
any service, so try your own service and model before you rely on it.

## Licence

MIT. See [LICENSE](LICENSE).
