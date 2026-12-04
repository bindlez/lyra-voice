/**
 * The playground's switchable recogniser.
 *
 * A voice session takes one `RecognitionAdapter` for its lifetime, so the picker
 * swaps the engine *inside* a small delegating adapter instead of rebuilding the
 * session (and losing its history and microphone state).
 *
 * Switching while listening is deliberate: the old engine is aborted and the new
 * one starts immediately with the same options.
 */

import {
  createWebSpeechRecognition,
  createWhisperRecognition,
  type RecognitionAdapter,
  type RecognitionResult,
  type RecognitionStartOptions,
  type RecognitionStatus,
  type VoiceError,
} from "@lyra/voice";

export type EngineId = "whisper-tiny" | "whisper-base" | "browser";

export interface EngineOption {
  id: EngineId;
  label: string;
  /** Tooltip: what this engine costs and buys. */
  hint: string;
}

export const ENGINES: EngineOption[] = [
  { id: "whisper-tiny", label: "Tiny", hint: "Whisper tiny.en — about 40 MB, the quickest download." },
  { id: "whisper-base", label: "Base", hint: "Whisper base.en — about 90 MB, more accurate." },
  { id: "browser", label: "Browser", hint: "The browser's own recogniser — no download. Chrome, Edge and Safari." },
];

const STORAGE_KEY = "lyra-playground:engine";

const MODELS: Record<Exclude<EngineId, "browser">, string> = {
  "whisper-tiny": "onnx-community/whisper-tiny.en",
  "whisper-base": "onnx-community/whisper-base.en",
};

export interface EngineRecognition extends RecognitionAdapter {
  readonly engine: EngineId;
  setEngine(engine: EngineId): void;
  /** Rebuild the current engine — the retry path after a model failed to load. */
  reload(): void;
  onStatus(handler: (status: RecognitionStatus, message?: string) => void): () => void;
}

export function readStoredEngine(): EngineId {
  try {
    if (typeof localStorage === "undefined") return "whisper-base";
    const stored = localStorage.getItem(STORAGE_KEY);
    if (stored && ENGINES.some((option) => option.id === stored)) return stored as EngineId;
  } catch {
    // Private mode, or storage turned off. The default is fine.
  }
  return "whisper-base";
}

export function storeEngine(engine: EngineId): void {
  try {
    if (typeof localStorage !== "undefined") localStorage.setItem(STORAGE_KEY, engine);
  } catch {
    // Not worth surfacing: the picker still works for this visit.
  }
}

export function createEngineRecognition(initial: EngineId): EngineRecognition {
  const resultHandlers = new Set<(result: RecognitionResult) => void>();
  const errorHandlers = new Set<(error: VoiceError) => void>();
  const endHandlers = new Set<() => void>();
  const statusHandlers = new Set<(status: RecognitionStatus, message?: string) => void>();

  let engine = initial;
  let current: RecognitionAdapter | null = null;
  /** Guards against events from an engine that has already been swapped out. */
  let generation = 0;
  let active = false;
  let sensitivity = 0.55;
  let startOptions: RecognitionStartOptions = { continuous: true };

  const emitStatus = (status: RecognitionStatus, message?: string) => {
    for (const handler of [...statusHandlers]) handler(status, message);
  };

  const build = (id: EngineId): RecognitionAdapter => {
    generation += 1;
    const mine = generation;
    const adapter =
      id === "browser"
        ? createWebSpeechRecognition()
        : createWhisperRecognition({
            model: MODELS[id],
            onStatus: (status, message) => {
              if (mine === generation) emitStatus(status, message);
            },
          });

    adapter.onResult((result) => {
      if (mine === generation) {
        for (const handler of [...resultHandlers]) handler(result);
      }
    });
    adapter.onError((error) => {
      if (mine === generation) {
        for (const handler of [...errorHandlers]) handler(error);
      }
    });
    adapter.onEnd(() => {
      if (mine === generation) {
        for (const handler of [...endHandlers]) handler();
      }
    });

    // A model swapped in later still honours the current slider.
    adapter.setSensitivity?.(sensitivity);
    emitStatus(id === "browser" ? "ready" : "idle");
    return adapter;
  };

  current = build(initial);

  return {
    name: "playground-engines",
    get available() {
      return current?.available ?? false;
    },
    get engine() {
      return engine;
    },
    setEngine(next: EngineId) {
      if (next === engine) return;
      const wasActive = active;
      const previous = current;

      generation += 1; // late events from `previous` stop here
      engine = next;
      active = false;
      previous?.abort();
      previous?.dispose?.();
      current = build(next);

      if (wasActive) {
        active = true;
        current.start(startOptions);
      }
    },
    reload() {
      const wasActive = active;
      generation += 1; // the failed engine's late errors stop here
      active = false;
      current?.abort?.();
      current?.dispose?.();
      current = build(engine);
      if (wasActive) {
        active = true;
        current.start(startOptions);
      }
    },
    start(options) {
      startOptions = options;
      active = true;
      current?.start(options);
    },
    stop() {
      active = false;
      current?.stop();
    },
    abort() {
      active = false;
      current?.abort();
    },
    setSensitivity(value) {
      sensitivity = value;
      current?.setSensitivity?.(value);
    },
    dispose() {
      active = false;
      generation += 1;
      current?.dispose?.();
      current = null;
      resultHandlers.clear();
      errorHandlers.clear();
      endHandlers.clear();
      statusHandlers.clear();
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
    onStatus(handler) {
      statusHandlers.add(handler);
      return () => statusHandlers.delete(handler);
    },
  };
}
