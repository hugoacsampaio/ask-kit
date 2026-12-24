// One ask in, one answer out. The app's own free answer comes first; any other ask goes to the model, within the limits.
// What the app may show the model and what it may do stay in the app's own functions (see the README).
import { broken, callModel, check } from './model.mjs';

export { broken, callModel, MODEL } from './model.mjs';

// What a person reads when no answer of the app can be given. An app passes its own words in place of any of these.
export const MESSAGES = {
  empty: 'Send the words of the ask',
  noKey: { say: 'The assistant is not set up yet' },
  tooMany: { say: 'Too many asks at once', sub: 'Try again in a few minutes' },
  noAnswer: { say: 'No answer came back', sub: 'Nothing changed.' },
  key: { say: 'The key was not accepted' },
  money: { say: 'The credits are used up' },
  refused: { say: 'The assistant cannot help with that' },
};
// letters: the longest ask. asks in windowMs: how many asks one person may send to the model, so a stuck shortcut stops.
export const LIMITS = { letters: 500, asks: 60, windowMs: 5 * 60000 };

// service: 'claude', or 'openai' for OpenAI's chat format, which other services accept too. base: another address.
// body: more fields for every request to the model, as the service names them.
export function makeAsk({ key, service = 'claude', base, model, maxTokens, effort, body, timeoutMs, limits, messages } = {}) {
  check({ service, model, maxTokens, effort });
  const most = { ...LIMITS, ...limits }, words = { ...MESSAGES, ...messages };
  const lately = new Map(); // person -> when their last asks went to the model

  // who: a stable id of the person, for the limit. text: what they typed or dictated.
  // local(said) -> an answer, or null to ask the model       prompt(said) -> { rules, list, now, tools }
  // act({ tool, input, usage }) -> an answer                 passOn(error) -> true to throw it to the caller
  // note({ by: 'app' | 'model', stopped, answer, usage, error }): for the app's log
  return async function ask({ who, text, local, prompt, act, passOn = () => false, note = () => {} }) {
    const t0 = Date.now(), said = String(text ?? '').replace(/\s+/g, ' ').trim().slice(0, most.letters);
    if (!said) throw Object.assign(new Error(words.empty), { status: 400 });
    const own = await local?.(said);
    if (own) { note({ by: 'app', answer: own }); return own; }
    const stop = (stopped, why) => { const answer = { ...why, fault: true }; note({ by: 'app', stopped, answer }); return answer; };
    if (!key) return stop('no key', words.noKey);
    const asks = (lately.get(who) || []).filter((t) => t0 - t < most.windowMs);
    if (asks.length >= most.asks) return stop('too many', words.tooMany);
    lately.set(who, [...asks, t0]);
    try {
      const { rules, list, now, tools } = await prompt(said);
      const got = await callModel({ key, service, base, model, maxTokens, effort, body, ms: timeoutMs, rules, list, now, tools });
      if (!tools.some((t) => t.name === got.tool)) throw broken(service); //a tool that was not offered is never run
      const answer = await act(got);
      note({ by: 'model', answer, usage: got.usage });
      return answer;
    } catch (error) {
      if (passOn(error)) throw error;
      note({ by: 'model', error });
      return ['key', 'money', 'refused'].includes(error.why) ? { ...words[error.why], fault: true } : { ...words.noAnswer, fault: true, again: true };
    }
  };
}
