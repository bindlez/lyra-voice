/**
 * SpeechSynthesis adapter.
 *
 * Two browser quirks are handled here:
 *  - Chrome stops speaking after ~15 seconds unless it is nudged.
 *  - `getVoices()` is empty until voices load, so voices are resolved at speak time.
 */

import type { SpeakOptions, SynthesisAdapter, VoiceInfo } from "../types";

export interface BrowserSynthesisOptions extends SpeakOptions {
  /** Substrings to prefer when choosing a voice, e.g. `["Samantha", "Google US English"]`. */
  preferVoices?: string[];
}

const MAX_UTTERANCE = 8000;

function getSynth(): SpeechSynthesis | null {
  if (typeof window === "undefined" || !("speechSynthesis" in window)) return null;
  return window.speechSynthesis;
}

function listVoices(): SpeechSynthesisVoice[] {
  const synth = getSynth();
  if (!synth) return [];
  try {
    return synth.getVoices();
  } catch {
    return [];
  }
}

function langMatches(voiceLang: string, wanted: string): boolean {
  const left = voiceLang.toLowerCase().replace("_", "-");
  const right = wanted.toLowerCase().replace("_", "-");
  return left === right || left.startsWith(`${right.split("-")[0]}-`);
}

function pickVoice(
  voices: SpeechSynthesisVoice[],
  voiceId: string | undefined,
  lang: string | undefined,
  prefer: string[],
): SpeechSynthesisVoice | null {
  if (voiceId) {
    const byId = voices.find((voice) => voice.voiceURI === voiceId || voice.name === voiceId);
    if (byId) return byId;
  }
  for (const needle of prefer) {
    const match = voices.find((voice) => voice.name.toLowerCase().includes(needle.toLowerCase()));
    if (match) return match;
  }
  if (lang) {
    const exact = voices.find((voice) => langMatches(voice.lang, lang) && voice.localService);
    if (exact) return exact;
    const any = voices.find((voice) => langMatches(voice.lang, lang));
    if (any) return any;
  }
  return voices.find((voice) => voice.default) ?? voices[0] ?? null;
}

export function createBrowserSynthesis(options: BrowserSynthesisOptions = {}): SynthesisAdapter {
  let resolveCurrent: (() => void) | null = null;
  let keepAlive: ReturnType<typeof setInterval> | null = null;

  const finish = () => {
    if (keepAlive) {
      clearInterval(keepAlive);
      keepAlive = null;
    }
    const resolve = resolveCurrent;
    resolveCurrent = null;
    resolve?.();
  };

  return {
    name: "browser-synthesis",
    get available() {
      return getSynth() !== null;
    },
    voices(): VoiceInfo[] {
      return listVoices().map((voice) => ({
        id: voice.voiceURI || voice.name,
        name: voice.name,
        lang: voice.lang,
        default: voice.default,
      }));
    },
    speak(text: string, speakOptions: SpeakOptions = {}) {
      const synth = getSynth();
      const clean = text.trim().slice(0, MAX_UTTERANCE);
      if (!synth || !clean) return Promise.resolve();

      // One utterance at a time: the session's speech queue normally guarantees
      // this, but direct calls to speak() should behave predictably too.
      if (synth.speaking) {
        finish();
        synth.cancel();
      }

      return new Promise<void>((resolve) => {
        resolveCurrent = resolve;

        const utterance = new SpeechSynthesisUtterance(clean);
        const rate = speakOptions.rate ?? options.rate;
        const pitch = speakOptions.pitch ?? options.pitch;
        const volume = speakOptions.volume ?? options.volume;
        if (typeof rate === "number") utterance.rate = Math.min(3, Math.max(0.5, rate));
        if (typeof pitch === "number") utterance.pitch = Math.min(2, Math.max(0, pitch));
        if (typeof volume === "number") utterance.volume = Math.min(1, Math.max(0, volume));

        const voice = pickVoice(
          listVoices(),
          speakOptions.voiceId ?? options.voiceId,
          speakOptions.lang ?? options.lang,
          options.preferVoices ?? [],
        );
        if (voice) utterance.voice = voice;
        utterance.lang = voice?.lang ?? speakOptions.lang ?? options.lang ?? "en-US";

        utterance.onend = () => finish();
        utterance.onerror = () => finish();

        synth.speak(utterance);

        // Chrome's long-utterance watchdog.
        keepAlive = setInterval(() => {
          if (!synth.speaking) {
            finish();
            return;
          }
          if (synth.paused) synth.resume();
        }, 5000);
      });
    },
    cancel() {
      getSynth()?.cancel();
      finish();
    },
    dispose() {
      finish();
      getSynth()?.cancel();
    },
  };
}

export const browserSynthesis = createBrowserSynthesis;
