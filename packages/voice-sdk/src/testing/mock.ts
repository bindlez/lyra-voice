/**
 * Test doubles for the adapters.
 *
 * Export surface: `@lyra/voice/testing` — small enough to ship, and the fastest way
 * to test an app's voice wiring without a microphone.
 */

import type { RecognitionAdapter, RecognitionResult, SynthesisAdapter, VoiceError, VoiceInfo } from "../types";

export interface MockRecognition extends RecognitionAdapter {
  /** Push a result through, exactly like a recogniser would. */
  emit(transcript: string, options?: { final?: boolean; confidence?: number }): void;
  fail(error: VoiceError): void;
  end(): void;
  readonly running: boolean;
  readonly startCount: number;
}

export function createMockRecognition(): MockRecognition {
  const resultHandlers = new Set<(result: RecognitionResult) => void>();
  const errorHandlers = new Set<(error: VoiceError) => void>();
  const endHandlers = new Set<() => void>();
  let running = false;
  let startCount = 0;

  return {
    name: "mock-recognition",
    available: true,
    get running() {
      return running;
    },
    get startCount() {
      return startCount;
    },
    start() {
      running = true;
      startCount += 1;
    },
    stop() {
      running = false;
      // Real recognisers emit a final result, then `end`, when stopped.
      for (const handler of [...endHandlers]) handler();
    },
    abort() {
      running = false;
    },
    emit(transcript, options = {}) {
      const result: RecognitionResult = {
        transcript,
        isFinal: options.final ?? true,
        confidence: options.confidence ?? 0.95,
      };
      for (const handler of [...resultHandlers]) handler(result);
    },
    fail(error) {
      for (const handler of [...errorHandlers]) handler(error);
    },
    end() {
      for (const handler of [...endHandlers]) handler();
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

export interface MockSynthesis extends SynthesisAdapter {
  /** Every utterance sent to the adapter, in order. */
  readonly spoken: string[];
  readonly speaking: boolean;
}

export function createMockSynthesis(options: { delayMs?: number } = {}): MockSynthesis {
  const spoken: string[] = [];
  let resolveCurrent: (() => void) | null = null;
  let speaking = false;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const finish = () => {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    speaking = false;
    const resolve = resolveCurrent;
    resolveCurrent = null;
    resolve?.();
  };

  return {
    name: "mock-synthesis",
    available: true,
    get spoken() {
      return spoken;
    },
    get speaking() {
      return speaking;
    },
    speak(text: string) {
      spoken.push(text);
      speaking = true;
      return new Promise<void>((resolve) => {
        resolveCurrent = resolve;
        if (options.delayMs) timer = setTimeout(finish, options.delayMs);
        else queueMicrotask(finish);
      });
    },
    cancel() {
      finish();
    },
    voices(): VoiceInfo[] {
      return [{ id: "mock", name: "Mock voice", lang: "en-US", default: true }];
    },
    dispose() {
      finish();
    },
  };
}
