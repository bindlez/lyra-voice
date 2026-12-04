import { beforeEach, describe, expect, it, vi } from "vitest";
import type { RecognitionStatus, VoiceError } from "../src/types";

const { whisperFactory, adapterCalls } = vi.hoisted(() => ({
  whisperFactory: vi.fn(),
  adapterCalls: { starts: 0, sensitivity: [] as number[] },
}));

vi.mock("../src/input/whisper", () => ({
  DEFAULT_WHISPER_MODEL: "onnx-community/whisper-base.en",
  createWhisperRecognition: (options: unknown) => {
    whisperFactory(options);
    return {
      name: "whisper",
      available: true,
      start() {
        adapterCalls.starts += 1;
      },
      stop() {},
      abort() {},
      setSensitivity(value: number) {
        adapterCalls.sensitivity.push(value);
      },
      onResult() {
        return () => {};
      },
      onError() {
        return () => {};
      },
      onEnd() {
        return () => {};
      },
    };
  },
}));

import { createVoice } from "../src/core/session";

interface WhisperOptionsSpy {
  model?: string;
  language?: string;
  onStatus?: (status: RecognitionStatus, message?: string) => void;
}

function make(extra: Parameters<typeof createVoice>[0] = {}) {
  const voice = createVoice({ synthesis: false, vad: false, storage: false, ...extra });
  return voice;
}

function whisperOptions(): WhisperOptionsSpy {
  const call = whisperFactory.mock.calls.at(-1);
  if (!call) throw new Error("Whisper was never created");
  return call[0] as WhisperOptionsSpy;
}

beforeEach(() => {
  whisperFactory.mockClear();
  adapterCalls.starts = 0;
  adapterCalls.sensitivity.length = 0;
});

describe("default recognition", () => {
  it("uses on-device Whisper like the demo", () => {
    const voice = make();
    expect(whisperFactory).toHaveBeenCalledTimes(1);
    expect(whisperOptions().model).toBeUndefined();
    voice.dispose();
  });

  it("passes whisper options straight through", () => {
    make({ whisper: { model: "onnx-community/whisper-tiny.en", silenceMs: 700 } }).dispose();
    expect(whisperFactory).toHaveBeenCalledWith(
      expect.objectContaining({
        model: "onnx-community/whisper-tiny.en",
        silenceMs: 700,
      }),
    );
  });

  it("opts out of the model download with whisper: false", () => {
    const voice = make({ whisper: false });
    // The mocked Whisper would advertise itself as available; the Web Speech
    // adapter cannot be available in a Node test, so this proves the opt-out.
    expect(voice.supported).toBe(false);
    expect(whisperFactory).not.toHaveBeenCalled();
    voice.dispose();
  });

  it("lets an explicit adapter win over the default", () => {
    const recognition = {
      name: "custom",
      available: true,
      start() {},
      stop() {},
      abort() {},
      onResult() {
        return () => {};
      },
      onError() {
        return () => {};
      },
      onEnd() {
        return () => {};
      },
    };
    make({ recognition }).dispose();
    expect(whisperFactory).not.toHaveBeenCalled();
  });

  it("forwards the model's loading and error state to the session", () => {
    const voice = make();
    const seen: Array<{ status: RecognitionStatus; message?: string }> = [];
    voice.on("recognition", (event) => seen.push(event));

    expect(voice.recognitionStatus).toEqual({ status: "idle", message: undefined });

    voice.start();
    expect(adapterCalls.starts).toBe(1);

    whisperOptions().onStatus?.("loading", "Downloading the speech model…");
    expect(seen).toEqual([{ status: "loading", message: "Downloading the speech model…" }]);
    expect(voice.recognitionStatus).toEqual({
      status: "loading",
      message: "Downloading the speech model…",
    });

    whisperOptions().onStatus?.("error", "Whisper couldn't start.");
    expect(seen.at(-1)).toEqual({ status: "error", message: "Whisper couldn't start." });
    expect(voice.recognitionStatus.status).toBe("error");

    voice.dispose();
  });

  it("refuses to start a non-English language on the English-only default model", () => {
    const voice = make({ lang: "fr-FR" });
    const errors: VoiceError[] = [];
    voice.on("error", (event) => errors.push(event));

    voice.start();

    expect(adapterCalls.starts).toBe(0);
    expect(voice.listening).toBe(false);
    expect(errors).toHaveLength(1);
    expect(errors[0]!.code).toBe("language");
    expect(errors[0]!.message).toContain("only understands English");
    expect(errors[0]!.message).toContain('"fr-FR"');
    voice.dispose();
  });

  it("allows a non-English language with a multilingual model", () => {
    const voice = make({
      lang: "fr-FR",
      whisper: { model: "onnx-community/whisper-base", language: "french" },
    });
    voice.start();
    expect(adapterCalls.starts).toBe(1);
    voice.dispose();
  });

  it("accepts English variants", () => {
    const voice = make({ lang: "en-GB" });
    voice.start();
    expect(adapterCalls.starts).toBe(1);
    voice.dispose();
  });

  it("forwards status from an explicit adapter and unsubscribes on dispose", () => {
    const statusHandlers: Array<(status: RecognitionStatus, message?: string) => void> = [];
    const recognition = {
      name: "custom",
      available: true,
      start() {},
      stop() {},
      abort() {},
      onResult() {
        return () => {};
      },
      onError() {
        return () => {};
      },
      onEnd() {
        return () => {};
      },
      onStatus(handler: (status: RecognitionStatus, message?: string) => void) {
        statusHandlers.push(handler);
        return () => {
          statusHandlers.length = 0;
        };
      },
    };

    const voice = make({ recognition });
    const seen: Array<{ status: RecognitionStatus; message?: string }> = [];
    voice.on("recognition", (event) => seen.push(event));

    expect(statusHandlers).toHaveLength(1);
    statusHandlers[0]?.("loading", "Warming up…");
    expect(seen).toEqual([{ status: "loading", message: "Warming up…" }]);
    expect(voice.recognitionStatus).toEqual({ status: "loading", message: "Warming up…" });

    voice.dispose();
    expect(statusHandlers).toHaveLength(0);
  });

  it("applies the settings sensitivity to the default engine at startup and live", () => {
    const voice = make({ settings: { sensitivity: 0.8 } });
    expect(adapterCalls.sensitivity).toEqual([0.8]);

    voice.updateSettings({ sensitivity: 0.3 });
    expect(adapterCalls.sensitivity).toEqual([0.8, 0.3]);
    voice.dispose();
  });

  it("applies the settings sensitivity to an explicit adapter", () => {
    const values: number[] = [];
    const recognition = {
      name: "custom",
      available: true,
      start() {},
      stop() {},
      abort() {},
      onResult() {
        return () => {};
      },
      onError() {
        return () => {};
      },
      onEnd() {
        return () => {};
      },
      setSensitivity(value: number) {
        values.push(value);
      },
    };

    const voice = make({ recognition, settings: { sensitivity: 0.8 } });
    expect(values).toEqual([0.8]);
    voice.updateSettings({ sensitivity: 0.25 });
    expect(values).toEqual([0.8, 0.25]);
    voice.dispose();
  });
});
