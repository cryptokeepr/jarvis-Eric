// What writes down Classic takes on a Mac (the Listening page's Hear with): Apple's recogniser, or Cohere Transcribe on
// this Mac, which hears Arabic and English mixed in one sentence. The model isn't in the app: it's downloaded once, only
// when someone who picked it presses Download, and until then (or if its file goes) Apple writes takes down.
import { existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { downloadModel, isReady, modelDir, sizeLabel, totalBytes } from './voicemodel.mjs';

// Cohere Transcribe 2.0 Nano, 8-bit GGUF (Apache-2.0), pinned to one commit and checked by SHA-256.
export const COHERE = {
  id: 'cohere-transcribe-2.0-nano-q8',
  base: 'https://huggingface.co/handy-computer/cohere-transcribe-2.0-nano-gguf/resolve/e964315c3683c5c767418452ccce0819f455ac11/',
  files: [{ name: 'cohere-transcribe-2.0-nano-Q8_0.gguf', size: 527797280, sha256: '2afb16bce03e75f2c25aefc3dbc0eaba8734a98a6ddb3bba50147d6b6fcbcd89' }],
};
const GONE = 'Its file is missing or damaged. Download it again.';
export const HEAR_ENGINES = ['apple', 'cohere'];
export const hearEngineOf = (config) => (HEAR_ENGINES.includes(config.hearEngine) ? config.hearEngine : 'apple');

// Why the last take wasn't Cohere's, in a line for the page.
const TROUBLE = {
  model: 'its file wouldn’t open',
  engine: 'its engine wouldn’t start',
  crashed: 'it stopped in the middle',
  slow: 'it took too long',
};

/** config is read as it is now. onChange(what): 'config' when what the voice helper should use changed, 'show' when only
 *  the page did. */
export function createHearing({ config, dir = modelDir(COHERE), model = COHERE, onChange = () => {}, log = () => {}, download = downloadModel }) {
  const s = { status: isReady(dir, model) ? 'ready' : 'missing', done: 0, total: totalBytes(model), error: '', trouble: '' };
  if (s.status === 'missing' && existsSync(path.join(dir, 'ready.json'))) s.error = GONE; // it was downloaded once
  let stopper = null, shownAt = 0;
  const picked = () => hearEngineOf(config()) === 'cohere';
  const api = {
    /** The model file the voice helper should use, or '' for Apple. */
    file: () => (picked() && s.status === 'ready' ? path.join(dir, model.files[0].name) : ''),
    /** For the panel. */
    state: () => ({ engine: hearEngineOf(config()), status: s.status, pct: s.total ? Math.floor((s.done / s.total) * 100) : 0, size: sizeLabel(model), error: s.error, trouble: s.trouble }),
    /** Downloads it, or carries on where a stopped download was. */
    async get() {
      if (s.status === 'ready' || s.status === 'downloading') return;
      const mine = stopper = new AbortController();
      Object.assign(s, { status: 'downloading', error: '', trouble: '' });
      log({ phase: 'start' });
      onChange('show');
      try {
        await download(dir, { model, signal: mine.signal, onProgress: ({ done, total }) => {
          Object.assign(s, { done, total });
          if (Date.now() - shownAt > 500) { shownAt = Date.now(); onChange('show'); }
        } });
        s.status = 'ready';
        log({ phase: 'ready' });
      } catch (e) {
        s.status = 'missing';
        s.error = e.code === 'aborted' ? '' : e.code === 'disk' ? `Not enough disk space (needs ${sizeLabel(model)}).`
          : e.code === 'checksum' ? 'The download was damaged. Try again.' : 'The download failed. Check your internet.';
        log({ phase: e.code === 'aborted' ? 'stopped' : 'error', code: e.code });
      }
      stopper = null;
      onChange(s.status === 'ready' ? 'config' : 'show');
    },
    stop: () => stopper?.abort(),
    /** Deletes Jarvis' own copy. Only while Apple is picked, so it's never pulled from under a take. */
    async remove() {
      if (picked() || s.status === 'downloading') return;
      await fs.rm(dir, { recursive: true, force: true });
      Object.assign(s, { status: 'missing', done: 0, error: '', trouble: '' });
      log({ phase: 'removed' });
      onChange('show');
    },
    /** How a take went, from the voice helper. True the first time something goes wrong, so it's said once, not per take. */
    took({ ok, reason }) {
      if (ok) { if (s.trouble) { s.trouble = ''; onChange('show'); } return false; }
      const first = !s.trouble;
      s.trouble = TROUBLE[reason] ?? TROUBLE.crashed;
      // Its file is gone or cut short: back to needing the download, and Apple meanwhile.
      if (reason === 'model' && s.status === 'ready' && !isReady(dir, model)) {
        Object.assign(s, { status: 'missing', trouble: '', error: GONE });
        onChange('config');
      } else onChange('show');
      return first;
    },
  };
  return api;
}
