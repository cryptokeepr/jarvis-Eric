// Voice mode: how Jarvis talks. 'classic' is on-device speech-to-text, the text brain, then text-to-speech; 'live' is a
// call (speech to speech) with the provider in liveProvider: Gemini Live, or Fish Audio's realtime model (fishlive.mjs).
// Stored in config; read at startup, flipped from Settings.
export const VOICE_MODES = ['classic', 'live'];
export const DEFAULT_VOICE_MODE = 'classic';
export const DEFAULT_LIVE_MODEL = 'gemini-live-1';
// The default before it: a saved setting that only holds the old default moves on with it.
export const OLD_LIVE_MODEL = 'gemini-3.8-live';
// Takes over when the first one's limit is used up: on the free plan gemini-live-1 has 5 requests a minute and 20 a day,
// gemini-4-live no such count (ai.google.dev/gemini-api/docs/rate-limits, 2027-01-01).
export const FALLBACK_LIVE_MODEL = 'gemini-4-live';
// The ones the user picks between for Gemini's calls; whichever isn't picked takes over when the picked one is used up.
export const LIVE_MODELS = [{ id: 'gemini-live-1', name: 'Live 1' }, { id: 'gemini-4-live', name: 'Live 4' }];
export const otherLiveModel = (id) => (id === FALLBACK_LIVE_MODEL ? DEFAULT_LIVE_MODEL : FALLBACK_LIVE_MODEL);
export const LIVE_PROVIDERS = ['gemini', 'fish'];
export const DEFAULT_LIVE_PROVIDER = 'gemini';

// The active mode: anything but 'live' (a missing field, a hand-edit gone wrong) is Classic.
export const voiceModeOf = (config) => (config?.voiceMode === 'live' ? 'live' : DEFAULT_VOICE_MODE);
// Who a Live call is with: anything that isn't one of them is Gemini.
export const liveProviderOf = (config) => (LIVE_PROVIDERS.includes(config?.liveProvider) ? config.liveProvider : DEFAULT_LIVE_PROVIDER);

// Sets the mode; false (nothing changed) for a value that is not a mode.
export function setVoiceMode(config, mode) {
  if (!VOICE_MODES.includes(mode)) return false;
  config.voiceMode = mode;
  return true;
}

// The Gemini Live voice: the one in config, else the Gemini voice the current look speaks in (closest to Jarvis today).
export const liveVoiceOf = (config, lookVoice) => config?.liveVoice || lookVoice;

// Picks the Live voice (setup's reply step in Live); false (nothing changed) for a name not in the prebuilt list.
export function setLiveVoice(config, voice, voices) {
  if (!voices.some((v) => v.id === voice)) return false;
  config.liveVoice = voice;
  return true;
}

// A call hangs up after this many seconds of silence, as picked on the Speaking page: Gemini and Fish Audio both charge for
// an open one. No "never", for the same reason.
export const LIVE_IDLE_SECS = [30, 60, 120, 300];
export const DEFAULT_LIVE_IDLE = 60;
export const liveIdle = (secs) => (LIVE_IDLE_SECS.includes(secs) ? secs : DEFAULT_LIVE_IDLE);
