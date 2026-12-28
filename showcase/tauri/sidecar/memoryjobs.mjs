// The background memory passes (brain.mjs), as jobs that outlive a failure: each one's words are written to a file before
// the model is asked and taken out once it has answered, so a usage limit, no internet, a quit or a crash only delays
// what is learned. One at a time, so two never change the facts at once. A job left over runs again after the next one
// that works, and once at launch.
import { readJson, writeJson } from './store.mjs';
import { oneAtATime } from './brain.mjs';

const MAX_JOBS = 20, MAX_TRIES = 5, MAX_AGE = 7 * 24 * 3600_000, MAX_CHARS = 24_000;

/**
 * learn(job) → what was learned (an array), null when no model is set up (waits, not counted as a try), or it throws.
 * forgottenAt(): when a fact was last deleted; words said before that are never learned from.
 */
export function createMemoryJobs({ file, learn, forgottenAt = () => 0, log = () => {}, now = Date.now }) {
  const saved = readJson(file);
  let jobs = (Array.isArray(saved?.jobs) ? saved.jobs : []).filter((j) => typeof j?.turns === 'string' && typeof j.said === 'string' && Number.isFinite(j.at));
  let written = jobs.length > 0;
  const queue = oneAtATime(), queued = new Set();
  const stale = (j) => j.at <= forgottenAt() || now() - j.at > MAX_AGE || j.tries >= MAX_TRIES;
  const save = () => {
    jobs = jobs.filter((j) => !stale(j)).slice(-MAX_JOBS);
    if (!jobs.length && !written) return Promise.resolve();
    written = true;
    return writeJson(file, { version: 1, jobs });
  };
  const run = (job, again) => {
    queued.add(job);
    return queue(async () => {
      try {
        if (!jobs.includes(job) || stale(job)) return [];
        const t0 = now();
        try {
          const learned = await learn(job, { stale: () => stale(job) });
          if (learned === null) return [];
          jobs = jobs.filter((j) => j !== job);
          queued.delete(job);
          retry();
          return learned;
        } catch (e) {
          job.tries++;
          log('memory_failed', { why: job.why, session: job.session, ms: now() - t0, tries: job.tries, ...(again ? { again: true } : {}), error: String(e?.message ?? e).slice(0, 300) });
          return [];
        }
      } finally { queued.delete(job); await save(); }
    });
  };
  /** Runs the oldest job left over, if any; its success brings the next one. */
  function retry() {
    const next = jobs.find((j) => !queued.has(j) && !stale(j));
    if (next) run(next, true);
  }
  /** words: { turns, said }; at: when they were said (the start). → what was learned. later: only kept, for a quit. */
  function add({ turns, said, at = now(), why, session }, { later = false } = {}) {
    const job = { turns: turns.slice(-MAX_CHARS), said: said.slice(-MAX_CHARS), at, why, session, tries: 0 };
    jobs.push(job);
    save();
    return later ? Promise.resolve([]) : run(job, false);
  }
  /** After a deletion: the jobs with words from before it go, from the file too. */
  return { add, retry, prune: save, get waiting() { return jobs.length; } };
}
