import { afterEach, describe, expect, it, vi } from "vitest";
import {
  checkMicrophone,
  describeMicFailure,
  describeMicPermission,
  probeMicrophone,
} from "../src/input/microphone-info";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

/** A fake microphone + audio graph, so the measurement itself is covered in CI. */
function fakeAudioBrowser(amplitude: number) {
  const track = {
    label: "Test mic",
    getSettings: () => ({ deviceId: "mic-1" }),
    stop: vi.fn(),
  };
  const stream = {
    getAudioTracks: () => [track],
    getTracks: () => [track],
  } as unknown as MediaStream;
  const getUserMedia = vi.fn(async () => stream);

  vi.stubGlobal("navigator", {
    permissions: { query: async () => ({ state: "granted" }) },
    mediaDevices: {
      getUserMedia,
      enumerateDevices: async () => [
        { kind: "audioinput", deviceId: "mic-1", label: "USB microphone" },
      ],
    },
  });

  class FakeAnalyser {
    fftSize = 1024;
    smoothingTimeConstant = 0.4;
    connect() {}
    disconnect() {}
    getFloatTimeDomainData(data: Float32Array) {
      data.fill(amplitude);
    }
  }

  class FakeContext {
    sampleRate = 48_000;
    state = "running";
    createMediaStreamSource() {
      return { connect() {}, disconnect() {} };
    }
    createAnalyser() {
      return new FakeAnalyser();
    }
    resume() {
      return Promise.resolve();
    }
    close() {
      return Promise.resolve();
    }
  }

  vi.stubGlobal("AudioContext", FakeContext);
  return { getUserMedia, track };
}

async function finishCheck(durationMs = 1_000) {
  let done = false;
  const pending = checkMicrophone({ durationMs }).then((result) => {
    done = true;
    return result;
  });
  for (let step = 0; step < 100 && !done; step += 1) {
    await vi.advanceTimersByTimeAsync(100);
  }
  if (!done) throw new Error("checkMicrophone never finished");
  return pending;
}

describe("microphone diagnostics", () => {
  it("turns a blocked permission into a fix the visitor can follow", () => {
    const failure = describeMicFailure(new DOMException("denied", "NotAllowedError"));
    expect(failure.permission).toBe("denied");
    expect(failure.message).toMatch(/address bar/i);
    expect(failure.message).toMatch(/allow this site/i);
  });

  it("names a missing input and a busy one", () => {
    expect(describeMicFailure(new DOMException("none", "NotFoundError")).message).toMatch(
      /no microphone/i,
    );
    expect(describeMicFailure(new DOMException("busy", "NotReadableError")).message).toMatch(
      /another app/i,
    );
  });

  it("explains a permission prompt that never answered", () => {
    const failure = describeMicFailure(new DOMException("late", "TimeoutError"));
    expect(failure.permission).toBe("prompt");
    expect(failure.message).toMatch(/try again/i);
  });

  it("falls back for errors it has never seen", () => {
    const failure = describeMicFailure(new Error("boom"));
    expect(failure.permission).toBe("unknown");
    expect(failure.message).toMatch(/couldn't open/i);
    expect(describeMicFailure(undefined).message).toMatch(/couldn't open/i);
  });

  it("labels every permission state, with a fix for the stuck ones", () => {
    for (const permission of ["granted", "prompt", "denied", "unknown"] as const) {
      expect(describeMicPermission(permission).label).toBeTruthy();
    }
    expect(describeMicPermission("granted").hint).toBeUndefined();
    expect(describeMicPermission("prompt").hint).toMatch(/browser will ask/i);
    expect(describeMicPermission("denied").hint).toMatch(/address bar/i);
    expect(describeMicPermission("unknown").hint).toMatch(/test mic/i);
  });

  it("reports no microphone support instead of throwing without a browser", async () => {
    const probe = await probeMicrophone();
    // The vitest environment has no microphone and no AudioContext.
    expect(probe.supported).toBe(false);
    expect(probe.permission).toBe("unknown");
    expect(probe.devices).toEqual([]);
  });

  it("fails fast when the browser already knows the permission is blocked", async () => {
    const getUserMedia = vi.fn(async () => {
      throw new Error("getUserMedia should not be called for a blocked origin");
    });
    vi.stubGlobal("navigator", {
      permissions: { query: async () => ({ state: "denied" }) },
      mediaDevices: { getUserMedia },
    });
    vi.stubGlobal("AudioContext", class {});

    const check = await checkMicrophone();

    expect(check.ok).toBe(false);
    expect(check.permission).toBe("denied");
    expect(check.message).toMatch(/blocked/i);
    expect(check.message).toMatch(/address bar/i);
    expect(getUserMedia).not.toHaveBeenCalled();
  });

  it("measures a live input and reports the peak and device", async () => {
    vi.useFakeTimers();
    const { getUserMedia, track } = fakeAudioBrowser(0.3);

    const check = await finishCheck();

    expect(getUserMedia).toHaveBeenCalledTimes(1);
    expect(check.ok).toBe(true);
    expect(check.peak).toBeGreaterThan(0.8);
    expect(check.average).toBeGreaterThan(0.8);
    expect(check.sampleRate).toBe(48_000);
    expect(check.device).toBe("USB microphone");
    expect(check.permission).toBe("granted");
    expect(check.message).toMatch(/heard you/i);
    expect(track.stop).toHaveBeenCalled();
  });

  it("calls exact silence what it is instead of listening", async () => {
    vi.useFakeTimers();
    fakeAudioBrowser(0);

    const check = await finishCheck();

    expect(check.ok).toBe(false);
    expect(check.peak).toBe(0);
    expect(check.message).toMatch(/sending silence/i);
  });
});
