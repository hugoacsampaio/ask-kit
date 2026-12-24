/* The ask field and the answer, for React. The app sends the words to its own server, which does everything: this file only shows it. */
import { useEffect, useRef, useSyncExternalStore } from 'react';

// S is whatever the app's server calls its steps (for Undo, a choice or Try again). This file only hands them back.
export type AskPick<S> = { name: string; steps?: S };
export type Answer<S> = { say: string; sub?: string; fault?: boolean; picks?: AskPick<S>[]; undo?: S; again?: true | S };
export type AskBody<S> = { words: string } | { steps: S };

export const LABELS = { name: 'Ask', send: 'Send', close: 'Close', waiting: 'Waiting…', noAnswer: 'No answer came back', tryAgain: 'Try again', undo: 'Undo' };
// The class of each part. ask.css styles these names; an app with a design of its own passes its own names.
export const CLASSES = { headline: 'ask-headline', dot: 'ask-dot', sub: 'ask-sub', picks: 'ask-picks', bar: 'ask-bar', field: 'ask-field', go: 'ask-go', close: 'ask-close' };

export type AskOptions<S, A extends Answer<S>> = {
  send: (body: AskBody<S>) => Promise<A | null>; // null closes the field, for a person who is signed out
  // An answer or a choice that the app shows in a place of its own: return what opens it. The field closes first.
  take?: (x: Partial<A> | AskPick<S>) => (() => void) | null | undefined;
  onTap?: () => void; // such as a short vibration
  labels?: Partial<typeof LABELS>;
  classes?: Partial<typeof CLASSES>;
  maxLetters?: number;
};

// The answer goes by itself, so a screen that stays on never keeps it.
const DONE_MS = 8000, READ_MS = 20000, CHOICE_MS = 60000, SLOW_MS = 500;

// One field and one answer for the whole app: call it once, outside any component.
export function createAsk<S, A extends Answer<S> = Answer<S>>(o: AskOptions<S, A>) {
  const L = { ...LABELS, ...o.labels }, C = { ...CLASSES, ...o.classes };
  type Head = Partial<A> & { say: string };
  type State = { open: boolean; words: string; said: boolean; head: Head | null };
  const none: State = { open: false, words: '', said: false, head: null };
  let now = none, turn = 0, timer: ReturnType<typeof setTimeout> | undefined; // turn: only the newest ask may answer
  const subs = new Set<() => void>();
  const set = (x: Partial<State>) => { now = { ...now, ...x }; subs.forEach((f) => f()); };
  const useAsk = () => useSyncExternalStore((f) => { subs.add(f); return () => subs.delete(f); }, () => now);
  const openAsk = () => { turn++; clearTimeout(timer); set({ ...none, open: true }); };
  const closeAsk = () => { turn++; clearTimeout(timer); if (now !== none) { now = none; subs.forEach((f) => f()); } };
  const tap = () => o.onTap?.();
  const over = (open: () => void) => { closeAsk(); open(); };

  async function send(body: AskBody<S>) {
    const mine = ++turn; clearTimeout(timer);
    set({ said: true, head: null });
    timer = setTimeout(() => set({ head: { say: L.waiting } as Head }), SLOW_MS);
    const r: Head | null = await o.send(body).catch(() => ({ say: L.noAnswer, fault: true, again: true }) as Head);
    if (mine !== turn) return;
    clearTimeout(timer);
    if (!r) return closeAsk();
    const elsewhere = o.take?.(r);
    if (elsewhere) return over(elsewhere);
    set({ head: r.again === true && 'steps' in body ? { ...r, again: body.steps } : r });
    timer = setTimeout(closeAsk, r.picks || r.fault ? CHOICE_MS : r.undo ? DONE_MS : READ_MS);
  }
  const choose = (p: AskPick<S>) => { if (p.steps) return void send({ steps: p.steps }); const open = o.take?.(p); if (open) over(open); };

  function AskHead({ h }: { h: Head }) {
    const again: true | S | undefined = h.again, words = now.words;
    const picks: [string, () => void][] = [
      ...(h.picks || []).map((p): [string, () => void] => [p.name, () => choose(p)]),
      ...(again ? [[L.tryAgain, () => send(again === true ? { words } : { steps: again })] as [string, () => void]] : []),
      ...(h.undo ? [[L.undo, () => send({ steps: h.undo! })] as [string, () => void]] : []),
    ];
    return (
      <div role="status" data-fact="ask">
        <div className={C.headline}><b>{h.fault && <span className={C.dot} />}{h.say}</b>{h.sub && <span className={C.sub}>{h.sub}</span>}</div>
        {picks.length > 0 && <div className={C.picks}>{picks.map(([name, go]) => <button key={name} type="button" data-action={`ask:${name.toLowerCase()}`} onClick={() => { tap(); go(); }}>{name}</button>)}</div>}
      </div>
    );
  }
  // The field while someone asks. A phone's keyboard brings its own microphone.
  function AskBar({ onClose }: { onClose: () => void }) {
    const a = useAsk(), ref = useRef<HTMLInputElement>(null);
    useEffect(() => { ref.current?.focus(); }, []);
    const go = () => { const words = a.words.trim(); if (!words) return; ref.current!.blur(); tap(); send({ words }); }; // the phone's keyboard goes, so the answer shows
    return (
      <form className={C.bar} onSubmit={(e) => { e.preventDefault(); go(); }}>
        <label className={C.field}>
          <input ref={ref} aria-label={L.name} placeholder={L.name} enterKeyHint="send" autoComplete="off" maxLength={o.maxLetters ?? 500} data-action="ask:words" value={a.words}
            onChange={(e) => { turn++; clearTimeout(timer); set({ words: e.target.value, said: false, head: null }); }} />
          {!a.said && a.words.trim() && <button type="submit" className={C.go} data-action="ask:send">{L.send}</button>}
        </label>
        <button type="button" className={C.close} data-action="close:ask" onClick={() => { tap(); onClose(); }}>{L.close}</button>
      </form>
    );
  }
  return { useAsk, openAsk, closeAsk, AskHead, AskBar };
}
