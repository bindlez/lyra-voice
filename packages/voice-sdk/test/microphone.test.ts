import { afterEach, describe, expect, it, vi } from "vitest";
import { acquireMicrophone, setMicrophoneDevice } from "../src/input/microphone";

afterEach(() => {
  vi.unstubAllGlobals();
  setMicrophoneDevice("");
});

describe("shared microphone", () => {
  it("opens one stream for concurrent users and closes it after the last release", async () => {
    const track = { stop: vi.fn() };
    const stream = { getTracks: () => [track] } as unknown as MediaStream;
    const getUserMedia = vi.fn(async () => stream);
    vi.stubGlobal("navigator", { mediaDevices: { getUserMedia } });

    const [first, second] = await Promise.all([acquireMicrophone(), acquireMicrophone()]);
    expect(getUserMedia).toHaveBeenCalledTimes(1);
    expect(first.stream).toBe(stream);
    expect(second.stream).toBe(stream);

    first.release();
    expect(track.stop).not.toHaveBeenCalled();

    second.release();
    expect(track.stop).toHaveBeenCalledTimes(1);

    // A later press opens the device again rather than reusing a stopped stream.
    const third = await acquireMicrophone();
    expect(getUserMedia).toHaveBeenCalledTimes(2);
    third.release();
  });

  it("fails fast when the browser already says the permission is blocked", async () => {
    const getUserMedia = vi.fn();
    vi.stubGlobal("navigator", {
      permissions: { query: async () => ({ state: "denied" }) },
      mediaDevices: { getUserMedia },
    });

    await expect(acquireMicrophone()).rejects.toMatchObject({ name: "NotAllowedError" });
    expect(getUserMedia).not.toHaveBeenCalled();
  });

  it("asks for the chosen input and falls back when it is gone", async () => {
    const track = { stop: vi.fn() };
    const stream = { getTracks: () => [track] } as unknown as MediaStream;
    const getUserMedia = vi
      .fn()
      .mockRejectedValueOnce(
        Object.assign(new Error("device went away"), { name: "OverconstrainedError" }),
      )
      .mockResolvedValueOnce(stream);
    vi.stubGlobal("navigator", { mediaDevices: { getUserMedia } });
    setMicrophoneDevice("usb-1");

    const lease = await acquireMicrophone();

    expect(getUserMedia).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        audio: expect.objectContaining({ deviceId: { exact: "usb-1" } }),
      }),
    );
    expect(getUserMedia).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ audio: expect.objectContaining({ channelCount: 1 }) }),
    );
    expect(lease.stream).toBe(stream);
    lease.release();
  });

  it("reports a missing microphone instead of throwing a browser error", async () => {
    vi.stubGlobal("navigator", {});
    await expect(acquireMicrophone()).rejects.toThrow("not available");
  });

  it("retries after a failed request instead of caching the failure", async () => {
    const stream = { getTracks: () => [{ stop: vi.fn() }] } as unknown as MediaStream;
    const getUserMedia = vi
      .fn()
      .mockRejectedValueOnce(new Error("blocked"))
      .mockResolvedValueOnce(stream);
    vi.stubGlobal("navigator", { mediaDevices: { getUserMedia } });

    await expect(acquireMicrophone()).rejects.toThrow("blocked");
    const lease = await acquireMicrophone();

    expect(getUserMedia).toHaveBeenCalledTimes(2);
    expect(lease.stream).toBe(stream);
    lease.release();
  });

  it("fails a prompt that never answers, and stops a stream that arrives late", async () => {
    vi.useFakeTimers();
    try {
      const track = { stop: vi.fn() };
      const stream = { getTracks: () => [track] } as unknown as MediaStream;
      let resolveStream: ((value: MediaStream) => void) | undefined;
      const getUserMedia = vi.fn(
        () =>
          new Promise<MediaStream>((resolve) => {
            resolveStream = resolve;
          }),
      );
      vi.stubGlobal("navigator", { mediaDevices: { getUserMedia } });

      const rejected = expect(acquireMicrophone()).rejects.toThrow("didn't open");
      await vi.advanceTimersByTimeAsync(30_000);
      await rejected;

      resolveStream?.(stream);
      await Promise.resolve();
      await Promise.resolve();
      expect(track.stop).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });
});
