// The step trail: plan_steps names the parts of a request; a part marked "now" ticks off when the other tool calls of
// that turn succeed, or shows the first error (in plain words) when one fails. No extra round trips for progress.
// Classic settles it at the end of each model turn. In a Live call there are no such turns, so the call drives it
// (livecall.mjs): each group of tool calls settles it, and it goes when the request or the call is over.
/** send(e): the overlay's trail message. inCall(): whether a Live call is open. */
export function createTrail({ send, inCall = () => false }) {
  const open = new Set();
  let steps = [], errors = [];
  function show(final) {
    if (!steps.length) return;
    const ok = steps.filter((s) => s.state === 'ok').length, bad = steps.filter((s) => s.state === 'bad').length;
    const head = final ? (bad ? `${ok} DONE · ${bad} SKIPPED` : ok === steps.length ? 'ALL DONE' : `${ok} OF ${steps.length} DONE`) : 'YOUR REQUEST';
    send({ type: 'trail', steps: steps.map(({ text, state, why }) => ({ text, state, why })), head, final });
  }
  const forget = () => { steps = []; errors = []; open.clear(); };
  return {
    get on() { return steps.length > 0; },
    /** What plan_steps answers. */
    plan({ steps: named, now, skipped } = {}) {
      const texts = (named ?? []).slice(0, 8).map((t) => String(t).slice(0, 48));
      // The same parts sent again (Gemini does, with the next part's now): what's ticked stays ticked.
      const again = texts.length > 0 && texts.join('\n') === steps.map((s) => s.text).join('\n');
      if (texts.length && !again) { steps = texts.map((text) => ({ text, state: '' })); open.clear(); errors = []; }
      if (!steps.length) return 'There is no checklist up any more. To show one, send steps again.';
      // Live models name the parts and mark none: the calls that come with the names do the first one.
      const doing = texts.length && !again && !now?.length && !skipped?.length && inCall() ? [1] : now ?? [];
      for (const n of doing) { const s = steps[n - 1]; if (s) { s.state = 'now'; s.why = ''; open.add(n - 1); } }
      for (const { step, why } of skipped ?? []) { const s = steps[step - 1]; if (s) { s.state = 'bad'; s.why = String(why).slice(0, 90); open.delete(step - 1); } }
      show(false);
      return 'ok';
    },
    // A tool call of this turn failed: the first sentence of its error, without the asides meant for the model.
    error(text) {
      const first = String(text ?? '').replace(/\([^)]*\)/g, '').split(/(?<=[.!?])\s/)[0].replace(/\s+/g, ' ').trim();
      if (first) errors.push(first.slice(0, 90));
    },
    // The model's next turn began (or the request ended): settle the parts that were being done.
    settle() {
      if (open.size) {
        for (const i of open) { const s = steps[i]; if (s?.state === 'now') { s.state = errors.length ? 'bad' : 'ok'; s.why = errors[0] ?? ''; } }
        open.clear();
        show(false);
      }
      errors = [];
    },
    /** What was being done was cut off: it's neither done nor failed. */
    cut() {
      for (const i of open) if (steps[i]?.state === 'now') steps[i].state = '';
      if (open.size) show(false);
      open.clear(); errors = [];
    },
    end() { this.settle(); show(true); forget(); },
    /** The call opened or was hung up: whatever is up goes, with nothing more ticked. */
    gone() { open.forEach((i) => { if (steps[i]?.state === 'now') steps[i].state = ''; }); show(true); forget(); },
    /** For a Live model, with its tools' answers: which part is next, so it marks it. Null: nothing to mark. */
    note() {
      if (!steps.length || open.size) return null;
      const bad = steps.findIndex((s) => s.state === 'bad'), next = steps.findIndex((s) => !s.state);
      if (next < 0) return null;
      return `The checklist on their screen: part ${next + 1} ("${steps[next].text}") is next, once you have what it needs. In the same turn as the call that does it, also call plan_steps with now: [${next + 1}].${bad >= 0 ? ` Part ${bad + 1} shows as failed; trying it again, send now: [${bad + 1}].` : ''}`;
    },
  };
}
