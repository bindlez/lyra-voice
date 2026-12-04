import { afterEach, describe, expect, it, vi } from "vitest";
import { MicrophoneVAD } from "../src/input/vad";

afterEach(() => {
  vi.unstubAllGlobals();
});

function fakeBrowser(getUserMedia: () => Promise<MediaStream>): void {
  class FakeContext {
    state = "running";
    resume = async () => undefined;
    createMediaStreamSource() {
      return { connect: () => undefined };
    }
    createAnalyser() {
      return {
        fftSize: 1024,
        smoothingTimeConstant: 0.6,
        connect: () => undefined,
        disconnect: () => undefined,
        getFloatTimeDomainData: () => undefined,
      };
    }
    close() {
      return Promise.resolve();
    }
  }

  vi.stubGlobal("navigator", { mediaDevices: { getUserMedia } });
  vi.stubGlobal("AudioContext", FakeContext);
  vi.stubGlobal("requestAnimationFrame", () => 1);
  vi.stubGlobal("cancelAnimationFrame", () => undefined);
}

describe("MicrophoneVAD", () => {
  it("stops the microphone when stopped during the permission prompt", async () => {
    let resolveStream: ((stream: MediaStream) => void) | undefined;
    const track = { stop: vi.fn() };
    const stream = { getTracks: () => [track] } as unknown as MediaStream;
    fakeBrowser(
      () =>
        new Promise<MediaStream>((resolve) => {
          resolveStream = resolve;
        }),
    );

    const vad = new MicrophoneVAD();
    const starting = vad.start();
    vad.stop();
    // The shared microphone preflights the permission before asking for a stream;
    // let that settle so the pending request exists before it is answered.
    for (let tick = 0; tick < 10 && !resolveStream; tick += 1) await Promise.resolve();
    resolveStream!(stream);
    await starting;

    expect(track.stop).toHaveBeenCalledTimes(1);
    expect(vad.isRunning).toBe(false);
  });
});
