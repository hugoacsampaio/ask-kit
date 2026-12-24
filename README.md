# ask-kit

An "Ask" field for your own app. A person types or dictates what they want. Claude picks one of the tools you offer. Your code checks it,
does it and says what happened.

The kit knows nothing about your app. You pass in the key, the data, the tools, the permissions and the words.

## What you get

- `ask-kit/web`: a React field and answer view, with choices, Undo and Try again.
- `ask-kit/server`: the flow of one ask. Your own free answer comes first. Other asks go to Claude, within the limits.
- One plain HTTPS call to the Claude API, with the fixed part of the prompt cached and one retry.

## Install

```sh
npm install "git+https://github.com/hugoacsampaio/ask-kit.git#<commit>"
```

It needs Node 22 or newer. The web part needs React 18 or newer and a bundler that compiles TSX from a package, such as Vite.

## Example: a reading list

Server:

```js
import { makeAsk } from 'ask-kit/server';

const ask = makeAsk({
  key: process.env.ANTHROPIC_API_KEY, // stays on the server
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

- The key is passed to `makeAsk` on the server. It is sent only to the API address, and it is never logged or put in an error.
- The kit has no user accounts and no permission rules. Put in `list` only what this person may see. Check again in `act` and in your
  `steps` route, because a model can name anything.
- Text in `list` and `now` leaves your server and goes to the API. Leave private values out.

## Options

`makeAsk({ key, base, model, maxTokens, effort, timeoutMs, limits, messages })`

`createAsk({ send, take, onTap, labels, classes, maxLetters })`

`take` lets your app show an answer in a page of its own, such as a form that is filled in and waits for Save.

## Limits

- Cost: each person may send 60 asks to the model in 5 minutes, an ask is cut at 500 letters, and a reply at 8,000 tokens. Change them
  with `limits` and `maxTokens`. There is no limit in money: set one with your API provider.
- The count of asks is kept in memory, so it starts again with the server, and each server process keeps its own.
- The answer arrives whole. There is no streaming.
- There is no microphone code. Dictation comes from the device's own keyboard.
- One tool call per ask. It is not a chat, and it keeps no history.
- Claude is the only model service.

## Licence

MIT. See [LICENSE](LICENSE).
