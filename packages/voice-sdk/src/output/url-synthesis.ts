/**
 * Synthesis for provider audio (ElevenLabs, OpenAI, Cartesia, your own TTS server).
 *
 * `synthesize` returns a Blob or an object URL. The adapter plays it through a
 * single reusable `<audio>` element so `cancel()` can stop it instantly.
 */

import type { SpeakOptions, SynthesisAdapter, VoiceInfo } from "../types";

export interface UrlSynthesisOptions {
  synthesize: (
    text: string,
    context: { voiceId?: string; lang?: string; signal: AbortSignal },
  ) => Promise<string | Blob>;
}

export function createUrlSynthesis(options: UrlSynthesisOptions): SynthesisAdapter {
  let audio: HTMLAudioElement | null = null;
  let objectUrl: string | null = null;
  let abortController: AbortController | null = null;
  let resolveCurrent: (() => void) | null = null;

  const finish = () => {
    const resolve = resolveCurrent;
    resolveCurrent = null;
    resolve?.();
  };

  const releaseAudio = () => {
    if (audio) {
      audio.onended = null;
      audio.onerror = null;
      audio.pause();
      audio.removeAttribute("src");
      audio.load();
      audio = null;
    }
    if (objectUrl) {
      URL.revokeObjectURL(objectUrl);
      objectUrl = null;
    }
  };

  return {
    name: "url-synthesis",
    get available() {
      return typeof Audio !== "undefined";
    },
    voices(): VoiceInfo[] {
      return [];
    },
    async speak(text: string, speakOptions: SpeakOptions = {}) {
      if (typeof Audio === "undefined") return;
      this.cancel();

      const controller = new AbortController();
      abortController = controller;

      try {
        const result = await options.synthesize(text, {
          voiceId: speakOptions.voiceId,
          lang: speakOptions.lang,
          signal: controller.signal,
        });
        if (controller.signal.aborted) {
          if (result instanceof Blob) URL.revokeObjectURL(URL.createObjectURL(result));
          return;
        }

        if (result instanceof Blob) objectUrl = URL.createObjectURL(result);
        const element = new Audio(result instanceof Blob ? objectUrl! : result);
        audio = element;
        element.volume = Math.min(1, Math.max(0, speakOptions.volume ?? 1));

        await new Promise<void>((resolve) => {
          resolveCurrent = resolve;
          element.onended = () => resolve();
          element.onerror = () => resolve();
          void element.play().catch(() => resolve());
        });
      } catch {
        // Providers fail; the session should carry on.
      } finally {
        if (abortController === controller) abortController = null;
        releaseAudio();
        finish();
      }
    },
    cancel() {
      abortController?.abort();
      abortController = null;
      if (audio) audio.pause();
      releaseAudio();
      finish();
    },
    dispose() {
      this.cancel();
    },
  };
}

export const urlSynthesis = createUrlSynthesis;
