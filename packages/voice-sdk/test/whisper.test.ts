import { afterEach, describe, expect, it, vi } from "vitest";
import { CAPTURE_WORKLET_SOURCE } from "../src/input/capture";
import { voicedThreshold } from "../src/input/levels";
import { createWhisperRecognition } from "../src/input/whisper";
import {
  StreamResampler,
  UtteranceSegmenter,
  cleanWhisperText,
  resampleTo16k,
} from "../src/input/whisper-audio";

describe("whisper audio helpers", () => {
  it("resamples 48 kHz audio down to 16 kHz", () => {
    const input = new Float32Array(48).fill(0.5);
    const output = resampleTo16k(input, 48_000);
    expect(output).toHaveLength(16);
    expect(Array.from(output).every((value) => Math.abs(value - 0.5) < 1e-6)).toBe(true);
  });

  it("leaves 16 kHz audio untouched", () => {
    const input = new Float32Array(32).fill(0.25);
    expect(resampleTo16k(input, 16_000)).toBe(input);
  });

  it("keeps a single 8 kHz sample instead of returning an empty clip", () => {
    const output = resampleTo16k(new Float32Array([0.4]), 8_000);
    expect(output).toHaveLength(1);
    expect(output[0]).toBeCloseTo(0.4, 5);
  });

  it("interpolates between samples instead of dropping them", () => {
    const input = new Float32Array([0, 1, 0, 1, 0, 1]);
    const output = resampleTo16k(input, 24_000);
    expect(output).toHaveLength(4);
    expect(output[1]).toBeCloseTo(0.5, 5);
  });

  it("keeps a live stream continuous across chunk boundaries", () => {
    const rate = 48_000;
    const signal = new Float32Array(rate);
    for (let index = 0; index < signal.length; index += 1) {
      signal[index] = Math.sin((2 * Math.PI * 440 * index) / rate);
    }

    const whole = resampleTo16k(signal, rate);
    const resampler = new StreamResampler(rate);
    const chunks: Float32Array[] = [];
    for (let offset = 0; offset < signal.length; offset += 4_096) {
      chunks.push(resampler.push(signal.subarray(offset, offset + 4_096)));
    }
    const streamed = new Float32Array(chunks.reduce((sum, chunk) => sum + chunk.length, 0));
    let offset = 0;
    for (const chunk of chunks) {
      streamed.set(chunk, offset);
      offset += chunk.length;
    }

    expect(Math.abs(streamed.length - whole.length)).toBeLessThanOrEqual(1);
    for (let index = 0; index < Math.min(streamed.length, whole.length); index += 1) {
      expect(streamed[index]).toBeCloseTo(whole[index]!, 5);
    }
  });

  it("leaves a 16 kHz stream untouched and carries a constant seamlessly", () => {
    const original = new Float32Array([0.1, 0.2, 0.3]);
    expect(new StreamResampler(16_000).push(original)).toBe(original);

    const constant = new Float32Array(4_096).fill(0.5);
    const resampler = new StreamResampler(48_000);
    const output = [
      ...resampler.push(constant),
      ...resampler.push(constant),
      ...resampler.push(constant),
    ];
    expect(output.length).toBeGreaterThan(4_000);
    expect(output.every((value) => Math.abs(value - 0.5) < 1e-6)).toBe(true);
  });

  it("strips Whisper's control tokens and extra spaces", () => {
    expect(cleanWhisperText("<|startoftranscript|>  hello   world. <|endoftext|>")).toBe("hello world.");
    expect(cleanWhisperText("   ")).toBe("");
  });
});

describe("capture worklet processor", () => {
  it("posts complete blocks and flushes the tail", () => {
    interface WorkletProcessorLike {
      process(inputs: Float32Array[][]): boolean;
      port: {
        onmessage: ((event: { data: unknown }) => void) | null;
        postMessage(data: unknown): void;
      };
    }

    const posted: unknown[] = [];
    let Processor!: new () => WorkletProcessorLike;
    const base = class {
      port = {
        onmessage: null as ((event: { data: unknown }) => void) | null,
        postMessage: (data: unknown) => posted.push(data),
      };
    };
    const register = (_name: string, ctor: new () => WorkletProcessorLike) => {
      Processor = ctor;
    };
    new Function("AudioWorkletProcessor", "registerProcessor", CAPTURE_WORKLET_SOURCE)(base, register);

    const processor = new Processor();
    processor.process([[new Float32Array(4_096).fill(0.25)]]);
    expect(posted).toHaveLength(1);
    expect(posted[0]).toBeInstanceOf(Float32Array);
    expect((posted[0] as Float32Array)).toHaveLength(4_096);

    processor.process([[new Float32Array(100).fill(0.5)]]);
    expect(posted).toHaveLength(1);
    processor.port.onmessage?.({ data: { type: "flush" } });
    expect(posted).toHaveLength(3);
    expect(posted[1]).toBeInstanceOf(Float32Array);
    expect((posted[1] as Float32Array)).toHaveLength(100);
    expect(posted[2]).toEqual({ type: "flushed" });
  });
});

describe("speech gate", () => {
  it("opens on quiet speech instead of waiting for a loud room", () => {
    const quietRoom = 0.02;
    const softSpeech = 0.18;
    expect(voicedThreshold(quietRoom, 0.55)).toBeLessThan(softSpeech);
    expect(voicedThreshold(quietRoom, 0.55)).toBeGreaterThan(quietRoom);
  });

  it("rises with a noisy room so a fan doesn't hold it open", () => {
    expect(voicedThreshold(0.4, 0.55)).toBeGreaterThan(0.4);
  });

  it("keeps a floor whatever the sensitivity", () => {
    expect(voicedThreshold(0, 1)).toBeGreaterThan(0.05);
    expect(voicedThreshold(0, 1)).toBeLessThan(0.15);
    expect(voicedThreshold(0, 0)).toBeGreaterThan(voicedThreshold(0, 1));
  });
});

describe("utterance segmentation", () => {
  const chunk = (ms = 100) => new Float32Array((16_000 / 1000) * ms);

  it("keeps only a short pre-roll while nobody is talking", () => {
    const segmenter = new UtteranceSegmenter(16_000, { prerollMs: 400 });
    for (let index = 0; index < 8; index += 1) expect(segmenter.push(chunk(), index * 100, false)).toBeNull();
    expect(segmenter.pendingMs).toBe(400);
  });

  it("emits partials while talking and a final after silence", () => {
    const segmenter = new UtteranceSegmenter(16_000, {
      silenceMs: 500,
      partialMs: 300,
      maxUtteranceMs: 5_000,
      prerollMs: 200,
    });

    expect(segmenter.push(chunk(200), 0, true)).toBeNull();

    const partial = segmenter.push(chunk(200), 320, true);
    expect(partial?.partial).toHaveLength(6_400);
    expect(partial?.final).toBeUndefined();

    expect(segmenter.push(chunk(200), 500, false)).toBeNull();

    const final = segmenter.push(chunk(200), 900, false);
    expect(final?.final).toHaveLength(12_800);
    expect(segmenter.pendingMs).toBe(0);
  });

  it("closes a long utterance at the hard cap", () => {
    const segmenter = new UtteranceSegmenter(16_000, {
      silenceMs: 60_000,
      partialMs: 60_000,
      maxUtteranceMs: 500,
    });

    let output: ReturnType<UtteranceSegmenter["push"]> = null;
    for (let at = 0; at <= 500; at += 100) output = segmenter.push(chunk(), at, true);
    expect(output?.final).toHaveLength(6 * 1_600);
  });

  it("flushes buffered speech, and ignores a press with no speech", () => {
    const segmenter = new UtteranceSegmenter(16_000);
    expect(segmenter.flush()).toBeNull();

    segmenter.push(chunk(), 0, true);
    segmenter.push(chunk(), 100, true);
    expect(segmenter.flush()).toHaveLength(3_200);
    expect(segmenter.pendingMs).toBe(0);
  });
});

interface FakeProcessor {
  onaudioprocess:
    | ((event: { inputBuffer: { getChannelData(channel: number): Float32Array } }) => void)
    | null;
}

interface FakeWorkletNode {
  tail: Float32Array | null;
  port: {
    onmessage: ((event: MessageEvent<unknown>) => void) | null;
    postMessage(data: unknown): void;
    addEventListener(type: string, listener: (event: MessageEvent<unknown>) => void): void;
    removeEventListener(type: string, listener: (event: MessageEvent<unknown>) => void): void;
  };
  connect(): void;
  disconnect(): void;
}

type FakeBrowser = FakeProcessor[] & { worklets: FakeWorkletNode[] };

function fakeRecordingBrowser(options: {
  rejectFirst?: Error;
  sampleRate?: number;
  suspended?: boolean;
  worklet?: boolean;
} = {}): FakeBrowser {
  const processors: FakeProcessor[] = [];
  const worklets: FakeWorkletNode[] = [];
  const stream = {
    getTracks: () => [{ stop: vi.fn() }],
  } as unknown as MediaStream;

  class FakeContext {
    state = options.suspended ? "suspended" : "running";
    sampleRate = options.sampleRate ?? 48_000;
    destination = {};
    audioWorklet = options.worklet ? { addModule: async () => undefined } : undefined;
    resume = async () => {
      this.state = "running";
    };
    addEventListener() {}
    removeEventListener() {}
    close() {
      return Promise.resolve();
    }
    createMediaStreamSource() {
      return { connect: () => undefined, disconnect: () => undefined };
    }
    createScriptProcessor() {
      const processor: FakeProcessor = {
        onaudioprocess: null,
        connect: () => undefined,
        disconnect: () => undefined,
      } as FakeProcessor;
      processors.push(processor);
      return processor;
    }
    createGain() {
      return { gain: { value: 0 }, connect: () => undefined, disconnect: () => undefined };
    }
  }

  if (options.worklet) {
    class FakeAudioWorkletNode {
      tail: Float32Array | null = null;
      port: FakeWorkletNode["port"];

      constructor() {
        const listeners = new Set<(event: MessageEvent<unknown>) => void>();
        this.port = {
          onmessage: null,
          postMessage: (data) => {
            if (!data || typeof data !== "object" || (data as { type?: unknown }).type !== "flush") return;
            if (this.tail) {
              const tail = this.tail;
              this.tail = null;
              this.port.onmessage?.({ data: tail } as MessageEvent<unknown>);
            }
            for (const listener of [...listeners]) {
              listener({ data: { type: "flushed" } } as MessageEvent<unknown>);
            }
          },
          addEventListener: (type, listener) => {
            if (type === "message") listeners.add(listener);
          },
          removeEventListener: (type, listener) => {
            if (type === "message") listeners.delete(listener);
          },
        };
        worklets.push(this);
      }

      connect() {}
      disconnect() {}
    }
    vi.stubGlobal("AudioWorkletNode", FakeAudioWorkletNode);
  }

  const getUserMedia = options.rejectFirst
    ? vi.fn().mockRejectedValueOnce(options.rejectFirst).mockResolvedValue(stream)
    : async () => stream;
  vi.stubGlobal("navigator", { mediaDevices: { getUserMedia } });
  vi.stubGlobal("AudioContext", FakeContext);
  const browser = processors as FakeBrowser;
  browser.worklets = worklets;
  return browser;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("whisper capture watchdog", () => {
  it("reports a microphone that opens but never delivers audio", async () => {
    vi.useFakeTimers();
    fakeRecordingBrowser();
    const adapter = createWhisperRecognition({ load: async () => async () => ({ text: "" }) });
    const errors: string[] = [];
    adapter.onError((error) => errors.push(error.message));

    adapter.start();
    await vi.advanceTimersByTimeAsync(3_100);

    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain("isn't sending any audio");
    adapter.dispose();
  });

  interface ClipOptions {
    model?: string;
    language?: string;
    onCall?: (options: Record<string, unknown> | undefined) => void;
  }

  /** Feed ~1 s of a constant clip, then silence, and collect final transcripts. */
  async function transcribeClip(amplitude: number, options: ClipOptions = {}): Promise<string[]> {
    const processors = fakeRecordingBrowser();
    const adapter = createWhisperRecognition({
      model: options.model,
      language: options.language,
      load: async () => async (_audio, callOptions) => {
        options.onCall?.(callOptions);
        return { text: "run the code" };
      },
    });
    const finals: string[] = [];
    adapter.onResult((result) => {
      if (result.isFinal) finals.push(result.transcript);
    });

    adapter.start();
    await vi.advanceTimersByTimeAsync(50);
    const processor = processors[0];
    if (!processor) throw new Error("The microphone tap never started");

    const feed = async (value: number) => {
      processor.onaudioprocess?.({
        inputBuffer: { getChannelData: () => new Float32Array(4_096).fill(value) },
      });
      await vi.advanceTimersByTimeAsync(85);
    };

    for (let index = 0; index < 12; index += 1) await feed(amplitude);
    for (let index = 0; index < 12; index += 1) await feed(0);
    await vi.advanceTimersByTimeAsync(20);

    adapter.dispose();
    return finals;
  }

  it("turns a loud synthetic clip into a final transcript", async () => {
    vi.useFakeTimers();
    expect(await transcribeClip(0.2)).toContain("run the code");
  });

  it("opens on a quiet clip the old threshold would have missed", async () => {
    vi.useFakeTimers();
    // ~0.15 on the level scale: above today's floor + margin (~0.106), below the
    // old ~0.215 gate that kept quiet speakers unheard.
    expect(await transcribeClip(0.0042)).toContain("run the code");
  });

  it("does not tell an English-only model to translate", async () => {
    vi.useFakeTimers();
    let sent: Record<string, unknown> | undefined;
    const finals = await transcribeClip(0.2, {
      model: "onnx-community/whisper-tiny.en",
      onCall: (options) => {
        sent = options;
      },
    });

    expect(finals).toContain("run the code");
    expect(sent).toEqual({ return_timestamps: false });
  });

  it("asks a multilingual model to transcribe in the chosen language", async () => {
    vi.useFakeTimers();
    let sent: Record<string, unknown> | undefined;
    const finals = await transcribeClip(0.2, {
      model: "onnx-community/whisper-base",
      language: "french",
      onCall: (options) => {
        sent = options;
      },
    });

    expect(finals).toContain("run the code");
    expect(sent).toEqual({ task: "transcribe", language: "french", return_timestamps: false });
  });

  it("refuses a non-English language on an English-only model", () => {
    const adapter = createWhisperRecognition({
      model: "onnx-community/whisper-base.en",
      language: "french",
    });
    const errors: Array<{ code: string; message: string }> = [];
    adapter.onError((error) => errors.push({ code: error.code, message: error.message }));

    adapter.start();

    expect(errors).toHaveLength(1);
    expect(errors[0]!.code).toBe("language");
    expect(errors[0]!.message).toContain("multilingual");
    adapter.dispose();
  });

  it("keeps a blocked mic from masquerading as an engine failure", async () => {
    vi.useFakeTimers();
    const denied = Object.assign(new Error("blocked"), { name: "NotAllowedError" });
    fakeRecordingBrowser({ rejectFirst: denied });
    const statuses: string[] = [];
    const errors: string[] = [];
    const adapter = createWhisperRecognition({
      load: async () => async () => ({ text: "" }),
      onStatus: (status) => statuses.push(status),
    });
    adapter.onError((error) => errors.push(error.code));

    adapter.start();
    await vi.advanceTimersByTimeAsync(20);

    expect(errors).toEqual(["permission-denied"]);
    expect(statuses).not.toContain("error");
    expect(adapter.status).toBe("idle");

    // Granting the permission and trying again recovers without a reload.
    adapter.start();
    await vi.advanceTimersByTimeAsync(20);

    expect(errors).toHaveLength(1);
    expect(adapter.status).toBe("listening");
    adapter.dispose();
  });

  it("warms the model when the audio context starts suspended", async () => {
    vi.useFakeTimers();
    fakeRecordingBrowser({ suspended: true });
    let loads = 0;
    const adapter = createWhisperRecognition({
      load: async () => {
        loads += 1;
        return async () => ({ text: "" });
      },
    });

    adapter.start();
    await vi.advanceTimersByTimeAsync(50);

    expect(loads).toBe(1);
    expect(adapter.status).toBe("listening");
    adapter.dispose();
  });

  it("captures through the worklet and flushes its tail on stop", async () => {
    vi.useFakeTimers();
    const browser = fakeRecordingBrowser({ worklet: true, sampleRate: 16_000 });
    const received: Float32Array[] = [];
    const finals: string[] = [];
    const adapter = createWhisperRecognition({
      load: async () => async (audio: Float32Array) => {
        received.push(audio.slice());
        return { text: "queued" };
      },
    });
    adapter.onResult((result) => {
      if (result.isFinal) finals.push(result.transcript);
    });

    adapter.start();
    await vi.advanceTimersByTimeAsync(50);
    expect(browser).toHaveLength(0); // no ScriptProcessor fallback
    const node = browser.worklets[0];
    if (!node) throw new Error("The worklet never started");

    // Deliver a burst only after 12 blocks have accumulated, as a stalled main
    // thread would. The audio clock, not wall time, must still close the turn.
    for (let index = 0; index < 12; index += 1) {
      node.port.onmessage?.({ data: new Float32Array(4_096).fill(0.2) } as MessageEvent<unknown>);
    }
    for (let index = 0; index < 5; index += 1) {
      node.port.onmessage?.({ data: new Float32Array(4_096) } as MessageEvent<unknown>);
    }
    await vi.advanceTimersByTimeAsync(100);

    expect(finals).toContain("queued");
    const beforeStop = received.length;
    node.tail = new Float32Array(8_192).fill(0.2);
    adapter.stop();
    await vi.advanceTimersByTimeAsync(100);

    expect(received.length).toBeGreaterThan(beforeStop);
    // The tail is 8192 samples; the final also holds the short pre-roll after the
    // previous auto-final, so the flushed audio is at least that long.
    expect(received.some((audio) => audio.length >= 8_192)).toBe(true);
    adapter.dispose();
  });

  it("opens on a short 200 ms command at 16 kHz", async () => {
    vi.useFakeTimers();
    const processors = fakeRecordingBrowser({ sampleRate: 16_000 });
    const adapter = createWhisperRecognition({ load: async () => async () => ({ text: "stop" }) });
    const finals: string[] = [];
    adapter.onResult((result) => {
      if (result.isFinal) finals.push(result.transcript);
    });

    adapter.start();
    await vi.advanceTimersByTimeAsync(50);
    const processor = processors[0];
    if (!processor) throw new Error("The microphone tap never started");

    const burst = new Float32Array(4_096);
    burst.fill(0.3, 0, 3_200); // 200 ms of speech in one 256 ms frame
    processor.onaudioprocess?.({ inputBuffer: { getChannelData: () => burst } });
    for (let index = 0; index < 5; index += 1) {
      await vi.advanceTimersByTimeAsync(256);
      processor.onaudioprocess?.({ inputBuffer: { getChannelData: () => new Float32Array(4_096) } });
    }
    await vi.advanceTimersByTimeAsync(100);

    expect(finals).toContain("stop");
    adapter.dispose();
  });

  it("hands the final pipeline 16 kHz audio resampled from 48 kHz", async () => {
    vi.useFakeTimers();
    const processors = fakeRecordingBrowser();
    const received: Float32Array[] = [];
    const adapter = createWhisperRecognition({
      load: async () => async (audio: Float32Array) => {
        received.push(audio.slice());
        return { text: "hello" };
      },
    });
    const finals: string[] = [];
    adapter.onResult((result) => {
      if (result.isFinal) finals.push(result.transcript);
    });

    adapter.start();
    await vi.advanceTimersByTimeAsync(50);
    const processor = processors[0];
    if (!processor) throw new Error("The microphone tap never started");

    const feed = async (value: number) => {
      processor.onaudioprocess?.({
        inputBuffer: { getChannelData: () => new Float32Array(4_096).fill(value) },
      });
      await vi.advanceTimersByTimeAsync(85);
    };
    for (let index = 0; index < 12; index += 1) await feed(0.2);
    for (let index = 0; index < 14; index += 1) await feed(0);
    await vi.advanceTimersByTimeAsync(50);

    expect(finals).toContain("hello");
    const finalAudio = received[received.length - 1]!;
    // The utterance closes after ~900 ms of silence, so it holds 20–26 chunks.
    // At 48 kHz that would be 80k–106k samples; at 16 kHz it is 27k–35k.
    expect(finalAudio.length).toBeGreaterThan((20 * 4_096) / 3);
    expect(finalAudio.length).toBeLessThan((26 * 4_096) / 3);
    adapter.dispose();
  });

  it("stays quiet once audio frames arrive", async () => {
    vi.useFakeTimers();
    const processors = fakeRecordingBrowser();
    const adapter = createWhisperRecognition({ load: async () => async () => ({ text: "" }) });
    const errors: string[] = [];
    adapter.onError((error) => errors.push(error.message));

    adapter.start();
    await vi.advanceTimersByTimeAsync(100);
    processors[0]?.onaudioprocess?.({
      inputBuffer: { getChannelData: () => new Float32Array(4_096) },
    });
    await vi.advanceTimersByTimeAsync(3_100);

    expect(errors).toEqual([]);
    adapter.dispose();
  });
});

describe("whisper adapter", () => {
  it("loads once and reports readiness", async () => {
    let loads = 0;
    const adapter = createWhisperRecognition({
      load: async () => {
        loads += 1;
        return async () => ({ text: " hello " });
      },
    });

    await adapter.preload();
    await adapter.preload();

    expect(loads).toBe(1);
    expect(adapter.status).toBe("ready");
  });

  it("reports browsers that cannot record instead of failing silently", () => {
    // The test environment has no microphone or AudioContext.
    const errors: string[] = [];
    const adapter = createWhisperRecognition();
    adapter.onError((error) => errors.push(error.code));

    adapter.start();

    expect(errors).toEqual(["not-supported"]);
  });

  it("does not retry a failed load on every later start", async () => {
    let loads = 0;
    const errors: string[] = [];
    const adapter = createWhisperRecognition({
      load: async () => {
        loads += 1;
        throw new Error("offline");
      },
    });
    adapter.onError((error) => errors.push(error.code));

    await adapter.preload();
    // Each press explains the failure again, but neither re-downloads.
    adapter.start();
    adapter.start();

    expect(loads).toBe(1);
    expect(errors).toEqual(["provider", "provider"]);
    expect(adapter.status).toBe("error");
  });
});
