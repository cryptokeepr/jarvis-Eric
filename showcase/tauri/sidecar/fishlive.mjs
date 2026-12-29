// The Fish Audio side of a Live call: its realtime model hears, thinks and speaks in the look's own voice, and does things
// with the same prompt and tools as Gemini (livebrain.mjs makes the call; this is its line, in live.mjs's shape, over
// realtime.mjs). What's different from Gemini: it can't take in pictures, and one connection is the whole conversation.
import { createRealtime, RT_IN_RATE, RT_OUT_RATE } from './realtime.mjs';
import { liveErrorText } from './livecall.mjs';
import { val } from './live.mjs';

const FISH = {
  url: 'wss://api.fish.audio/v1/realtime?model=realtime-1-mini',
  headers: (key) => ({ Authorization: `Bearer ${key}` }),
  session: ({ instructions, tools, voice, lang }) => ({
    type: 'realtime', instructions, tools,
    audio: {
      // low: waits longer before it answers. With auto it answered in the middle of a sentence at every short pause.
      input: { format: { type: 'audio/pcm', rate: RT_IN_RATE }, turn_detection: { type: 'semantic_vad', eagerness: 'low' }, transcription: {} },
      output: { format: { type: 'audio/pcm', rate: RT_OUT_RATE }, voice },
    },
    fish: { language: lang || 'auto', thinking: true, audio_lead_ms: 200 },
  }),
};

// Tools that are only a picture: no use to a model that can't see one.
const PICTURES = new Set(['take_screenshot']);
const UNSEEN = "(This came with a picture. You can't see pictures in this call: don't guess what's in it, say so if it matters.)";
/** livebrain's declarations in the words this protocol uses. */
export const realtimeTools = (declared) => (declared ?? []).flatMap((d) => d.functionDeclarations ?? []).filter((d) => !PICTURES.has(d.name))
  .map(({ name, description, parametersJsonSchema: { $schema, ...parameters } }) => ({ type: 'function', name, description, parameters }));

// Left alone, it drifts into Levantine words when it speaks Arabic.
const DIALECT = 'Speak natural, simple Saudi Arabic, the way people in Riyadh talk: say أبغى، الحين، وش، كذا، زين. Never use Levantine or Egyptian words such as بدي، هلق، شو، هيك، منيح، عايز، دلوقتي.';
export const fishNotes = (lang) => `In this call you can't see: there is no take_screenshot, and no picture or circled area reaches you, whatever is said above. To know what's on screen or whether a step worked, use read_window, which gives you the text and the controls.
To do something, call the tool: saying it does nothing. Never say you did it, are doing it or can't do it unless a tool's result says so. If you didn't understand, or a name is unclear, ask in a few words, never guess. If you only heard a cough, a breath, "uh" or people talking to someone else, answer with one word at most. Say numbers as words.${/^ar\b/.test(lang ?? '') ? `\n${DIALECT}` : ''}`;

/**
 * livebrain's `line` for a Fish Audio call. key: null when none is saved, undefined when it couldn't be read. voice and
 * what livebrain passes (systemInstruction, tools, voiceLanguage): values or functions, read again on restart().
 * emit also gets {type:'speech', on}: they started or stopped talking.
 */
export function createFishLine({ emit, key, voice, systemInstruction, tools, voiceLanguage = '', provider = FISH, WebSocketImpl, whyRefused, connectMs, wordsMs, stillMs }) {
  let talking = false, unseen = false;
  const rt = createRealtime({
    WebSocketImpl, whyRefused, connectMs, wordsMs, stillMs, url: provider.url, headers: provider.headers(key),
    session: () => {
      const lang = val(voiceLanguage);
      return provider.session({ instructions: `${val(systemInstruction)}\n${fishNotes(lang)}`, tools: realtimeTools(val(tools)), voice: val(voice), lang });
    },
    emit: (e) => {
      if (e.type === 'session') {
        // It keeps quiet about a voice it can't use and speaks in its own.
        if (e.session.audio?.output?.voice !== val(voice)) emit({ type: 'refused', what: 'voice' });
        return;
      }
      if (e.type === 'speech') talking = e.on;
      emit(e);
    },
  });
  return {
    get state() { return rt.state; },
    async start() {
      if (!key) return emit({ type: 'error', reason: key === undefined ? 'store' : 'nokey', message: 'no Fish Audio key' });
      await rt.start();
    },
    stop() { talking = false; rt.stop(); },
    /** The settings as they are now, in the same conversation. Null while they are talking. */
    restart() {
      if (talking || rt.state === 'closed' || rt.state === 'connecting') return null;
      rt.update();
      return Promise.resolve();
    },
    pushAudio: (pcm) => rt.pushAudio(pcm),
    pushImage() { unseen = true; }, // only from a tool's result (sidekick keeps their own pictures out of the call)
    pushNote: (text) => rt.pushNote(text),
    respond(results) {
      if (unseen) { unseen = false; results = results.map((r) => ({ ...r, response: { ...r.response, note: UNSEEN } })); }
      rt.respond(results);
    },
    dropped: (id) => rt.dropped(id),
  };
}

const ERRORS = {
  nokey: 'A Live call with Fish Audio needs its key. Add one on the Speaking page in Settings, or switch to Classic.',
  store: "I couldn't read your Fish Audio key from the Keychain. Unlock it and try again, or switch to Classic.",
  key: "Fish Audio didn't accept the key. Check it on the Speaking page in Settings, or switch to Classic.",
  scope: "This Fish Audio key isn't allowed to make calls. Turn on realtime:write for it on fish.audio, or switch to Classic.",
  quota: 'Fish Audio is out of credit, or the key reached its spending limit. Top it up on fish.audio, or switch to Classic.',
  busy: 'Fish Audio is busy or unavailable right now. Try again in a minute, or switch to Classic.',
  network: "I couldn't reach Fish Audio. Check the internet, or switch to Classic.",
  dropped: 'The Live call lost its connection to Fish Audio. Check the internet, or switch to Classic.',
};
/** How livecall.mjs runs a call with it (the microphone's errors are Live's own). */
export const FISH_CALL = { cutIn: null, log: { provider: 'fish' }, errorText: (reason) => ERRORS[reason] ?? (reason?.startsWith('mic') ? liveErrorText(reason) : ERRORS.dropped) };
