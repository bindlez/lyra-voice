/**
 * Web Speech API adapter (Chrome, Edge, Safari).
 *
 * The implementation is defensive: the browser stops recognition on its own after a
 * silence, so the session layer restarts it. `InvalidStateError` from calling
 * `start()` twice is swallowed rather than surfaced to the app.
 */

import type { RecognitionAdapter, RecognitionResult, RecognitionStartOptions, VoiceError } from "../types";

interface SpeechAlternativeLike {
  transcript: string;
  confidence: number;
}

interface SpeechResultLike {
  readonly isFinal: boolean;
  readonly length: number;
  [index: number]: SpeechAlternativeLike;
}

interface SpeechResultListLike {
  readonly length: number;
  [index: number]: SpeechResultLike;
}

interface SpeechEventLike {
  resultIndex: number;
  results: SpeechResultListLike;
}

interface SpeechErrorEventLike {
  error: string;
  message?: string;
}

interface SpeechRecognitionLike {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  maxAlternatives: number;
  start(): void;
  stop(): void;
  abort(): void;
  onresult: ((event: SpeechEventLike) => void) | null;
  onerror: ((event: SpeechErrorEventLike) => void) | null;
  onend: (() => void) | null;
  onstart: (() => void) | null;
}

type SpeechRecognitionConstructor = new () => SpeechRecognitionLike;

function getConstructor(): SpeechRecognitionConstructor | null {
  if (typeof window === "undefined") return null;
  const scope = window as unknown as {
    SpeechRecognition?: SpeechRecognitionConstructor;
    webkitSpeechRecognition?: SpeechRecognitionConstructor;
  };
  return scope.SpeechRecognition ?? scope.webkitSpeechRecognition ?? null;
}

function mapError(code: string): VoiceError {
  switch (code) {
    case "not-allowed":
    case "service-not-allowed":
      return {
        code: "permission-denied",
        message: "Microphone access was blocked. Allow it in your browser settings and try again.",
      };
    case "no-speech":
      return { code: "no-speech", message: "I didn't hear anything." };
    case "network":
      return { code: "network", message: "Speech recognition needs a network connection." };
    case "aborted":
      return { code: "aborted", message: "Listening was cancelled." };
    case "audio-capture":
      return { code: "microphone", message: "No microphone was found." };
    default:
      return { code: "recognition", message: `Speech recognition error: ${code}` };
  }
}

export interface WebSpeechOptions {
  lang?: string;
  /** Show words while they are being spoken. Default true. */
  interim?: boolean;
  maxAlternatives?: number;
}

export interface WebSpeechRecognitionAdapter extends RecognitionAdapter {
  readonly name: "web-speech";
}

export function createWebSpeechRecognition(options: WebSpeechOptions = {}): WebSpeechRecognitionAdapter {
  const resultHandlers = new Set<(result: RecognitionResult) => void>();
  const errorHandlers = new Set<(error: VoiceError) => void>();
  const endHandlers = new Set<() => void>();

  let recognition: SpeechRecognitionLike | null = null;

  const emitResult = (result: RecognitionResult) => {
    for (const handler of [...resultHandlers]) handler(result);
  };
  const emitError = (error: VoiceError) => {
    for (const handler of [...errorHandlers]) handler(error);
  };
  const emitEnd = () => {
    for (const handler of [...endHandlers]) handler();
  };

  const ensureRecognition = (): SpeechRecognitionLike | null => {
    const Constructor = getConstructor();
    if (!Constructor) return null;
    if (!recognition) recognition = new Constructor();
    return recognition;
  };

  return {
    name: "web-speech",
    get available() {
      return getConstructor() !== null;
    },
    start(startOptions: RecognitionStartOptions) {
      const speech = ensureRecognition();
      if (!speech) {
        emitError({
          code: "not-supported",
          message: "This browser doesn't support speech recognition. Try Chrome, Edge or Safari.",
        });
        return;
      }

      speech.lang = startOptions.lang ?? options.lang ?? "en-US";
      speech.continuous = startOptions.continuous;
      speech.interimResults = options.interim ?? true;
      speech.maxAlternatives = options.maxAlternatives ?? 1;

      speech.onresult = (event) => {
        for (let index = event.resultIndex; index < event.results.length; index += 1) {
          const result = event.results[index];
          const alternative = result?.[0];
          if (!alternative) continue;
          emitResult({
            transcript: alternative.transcript ?? "",
            isFinal: Boolean(result.isFinal),
            confidence: alternative.confidence || (result.isFinal ? 0.9 : 0.5),
          });
        }
      };

      speech.onerror = (event) => {
        const error = mapError(event.error);
        if (error.code !== "aborted") emitError(error);
      };

      speech.onend = () => {
        // Emit even after a voluntary stop: the session uses `end` to flush a
        // push-to-talk release, and only restarts when the mic should be live.
        emitEnd();
      };

      try {
        speech.start();
      } catch (error) {
        // Calling start() on an already-running recogniser is harmless.
        if (!(error instanceof DOMException) || error.name !== "InvalidStateError") {
          emitError({
            code: "recognition",
            message: "Could not start speech recognition.",
            cause: error,
          });
        }
      }
    },
    stop() {
      recognition?.stop();
    },
    abort() {
      recognition?.abort();
    },
    dispose() {
      if (!recognition) return;
      recognition.onresult = null;
      recognition.onerror = null;
      recognition.onend = null;
      try {
        recognition.abort();
      } catch {
        // Already stopped.
      }
      recognition = null;
    },
    onResult(handler) {
      resultHandlers.add(handler);
      return () => resultHandlers.delete(handler);
    },
    onError(handler) {
      errorHandlers.add(handler);
      return () => errorHandlers.delete(handler);
    },
    onEnd(handler) {
      endHandlers.add(handler);
      return () => endHandlers.delete(handler);
    },
  };
}

/** Alias with the friendlier name used in docs. */
export const webSpeechRecognition = createWebSpeechRecognition;
