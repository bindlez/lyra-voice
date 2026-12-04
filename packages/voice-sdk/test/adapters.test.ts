import { afterEach, describe, expect, it, vi } from "vitest";
import { createUploadRecognition } from "../src/input/upload-recognition";
import { createUrlSynthesis } from "../src/output/url-synthesis";

const tick = (ms = 10) => new Promise<void>((resolve) => setTimeout(resolve, ms));

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("createUploadRecognition", () => {
  it("records, transcribes and emits a final result", async () => {
    const track = { stop: vi.fn() };
    const stream = { getTracks: () => [track] } as unknown as MediaStream;

    class FakeRecorder {
      state = "inactive";
      mimeType = "audio/webm";
      ondataavailable: ((event: { data: Blob }) => void) | null = null;
      onstop: (() => void) | null = null;
      static isTypeSupported() {
        return true;
      }
      constructor() {
        recorder = this;
      }
      start() {
        this.state = "recording";
      }
      stop() {
        this.state = "inactive";
        this.ondataavailable?.({ data: new Blob([new Uint8Array(2048)], { type: "audio/webm" }) });
        this.onstop?.();
      }
    }
    let recorder: FakeRecorder | null = null;

    vi.stubGlobal("MediaRecorder", FakeRecorder);
    vi.stubGlobal("navigator", {
      mediaDevices: { getUserMedia: async () => stream },
    });

    const audio: Blob[] = [];
    const adapter = createUploadRecognition({
      transcribe: async (blob) => {
        audio.push(blob);
        return "  hello world  ";
      },
    });

    const results: string[] = [];
    let ended = 0;
    adapter.onResult((result) => results.push(result.transcript));
    adapter.onEnd(() => {
      ended += 1;
    });

    adapter.start();
    await tick();
    adapter.stop();
    await tick();

    expect(audio).toHaveLength(1);
    expect(audio[0]!.size).toBe(2048);
    expect(results).toEqual(["hello world"]);
    expect(track.stop).toHaveBeenCalled();
    expect(ended).toBe(1);
    expect(recorder).not.toBeNull();
  });

  it("reports a too-short recording instead of transcribing silence", async () => {
    const stream = { getTracks: () => [{ stop: vi.fn() }] } as unknown as MediaStream;

    class FakeRecorder {
      state = "inactive";
      mimeType = "audio/webm";
      ondataavailable: ((event: { data: Blob }) => void) | null = null;
      onstop: (() => void) | null = null;
      static isTypeSupported() {
        return true;
      }
      start() {
        this.state = "recording";
      }
      stop() {
        this.state = "inactive";
        this.ondataavailable?.({ data: new Blob(["x"], { type: "audio/webm" }) });
        this.onstop?.();
      }
    }

    vi.stubGlobal("MediaRecorder", FakeRecorder);
    vi.stubGlobal("navigator", { mediaDevices: { getUserMedia: async () => stream } });

    const transcribe = vi.fn();
    const adapter = createUploadRecognition({ transcribe });
    const errors: string[] = [];
    adapter.onError((error) => errors.push(error.code));

    adapter.start();
    await tick();
    adapter.stop();
    await tick();

    expect(errors).toEqual(["no-speech"]);
    expect(transcribe).not.toHaveBeenCalled();
  });
});

describe("createUrlSynthesis", () => {
  class FakeAudio {
    static instances: FakeAudio[] = [];
    onended: (() => void) | null = null;
    onerror: (() => void) | null = null;
    volume = 1;
    src: string;
    played = false;
    paused = false;

    constructor(src: string) {
      this.src = src;
      FakeAudio.instances.push(this);
    }
    play() {
      this.played = true;
      return Promise.resolve();
    }
    pause() {
      this.paused = true;
    }
    removeAttribute() {
      this.src = "";
    }
    load() {
      // no-op
    }
  }

  it("plays provider audio at the requested volume", async () => {
    FakeAudio.instances = [];
    vi.stubGlobal("Audio", FakeAudio);
    const synthesize = vi.fn(async () => "blob:https://example.test/1");
    const adapter = createUrlSynthesis({ synthesize });

    const speaking = adapter.speak("Hello there.", { volume: 0.4 });
    await tick();
    const audio = FakeAudio.instances[0]!;

    expect(synthesize).toHaveBeenCalledWith("Hello there.", expect.objectContaining({ voiceId: undefined }));
    expect(audio.src).toBe("blob:https://example.test/1");
    expect(audio.played).toBe(true);
    expect(audio.volume).toBe(0.4);

    audio.onended?.();
    await speaking;
  });

  it("stops playback when cancelled", async () => {
    FakeAudio.instances = [];
    vi.stubGlobal("Audio", FakeAudio);
    const adapter = createUrlSynthesis({ synthesize: async () => "blob:https://example.test/2" });

    const speaking = adapter.speak("A long answer.");
    await tick();
    adapter.cancel();
    await speaking;

    expect(FakeAudio.instances[0]!.paused).toBe(true);
  });
});
