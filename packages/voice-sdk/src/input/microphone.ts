/**
 * One microphone stream, shared by everything that needs it.
 *
 * The level meter and the recogniser used to call `getUserMedia` independently.
 * That asks for the device twice (a second permission prompt on some browsers) and,
 * on machines where the input can only be opened once, the second stream comes back
 * silent — the app looks like it is listening but never hears a word. A ref-counted
 * lease gives both consumers the same stream and closes it after the last one.
 */

export interface MicrophoneLease {
  readonly stream: MediaStream;
  /** Stop claiming the stream. The device closes when the last lease goes. */
  release(): void;
}

interface SharedMicrophone {
  stream: MediaStream | null;
  pending: Promise<MediaStream> | null;
  refs: number;
}

const AUDIO_CONSTRAINTS: MediaTrackConstraints = {
  channelCount: 1,
  echoCancellation: true,
  noiseSuppression: true,
  autoGainControl: true,
};

const CONSTRAINTS: MediaStreamConstraints = { audio: AUDIO_CONSTRAINTS };

/** The input every new microphone lease asks for. Empty means the system default. */
let inputDeviceId = "";

/**
 * Choose the input device for new microphone leases — the panel's device picker
 * calls this. It applies when the next stream opens; a stream that is already
 * open keeps its device until every lease is released, which is why switching
 * while listening means stopping and starting the session.
 */
export function setMicrophoneDevice(deviceId: string): void {
  inputDeviceId = deviceId.trim();
}

function constraintsFor(deviceId: string): MediaStreamConstraints {
  if (!deviceId) return CONSTRAINTS;
  return { audio: { ...AUDIO_CONSTRAINTS, deviceId: { exact: deviceId } } };
}

function isDeviceGone(error: unknown): boolean {
  return (
    error instanceof Error &&
    (error.name === "OverconstrainedError" || error.name === "NotFoundError")
  );
}

/** A permission prompt that never answers shouldn't leave the UI on "Listening". */
const ACQUIRE_TIMEOUT_MS = 30_000;

let shared: SharedMicrophone | null = null;

/** The browser's own error shape: callers map `name` to a permission failure. */
function permissionFailure(): Error {
  const message = "Microphone access is blocked for this site.";
  if (typeof DOMException === "function") return new DOMException(message, "NotAllowedError");
  const error = new Error(message);
  error.name = "NotAllowedError";
  return error;
}

/**
 * A denied origin can leave `getUserMedia` pending forever: the browser has no
 * prompt to show, but the request never settles either (seen in embedded
 * browsers and after "Block" is remembered). The Permissions API knows, so use it
 * to fail immediately instead of holding the UI on "Listening" for 30 seconds.
 */
async function blockedByPolicy(): Promise<boolean> {
  if (typeof navigator === "undefined" || typeof navigator.permissions?.query !== "function") {
    return false;
  }
  try {
    const status = await navigator.permissions.query({ name: "microphone" as PermissionName });
    return status.state === "denied";
  } catch {
    return false;
  }
}

function leaseOf(entry: SharedMicrophone): MicrophoneLease {
  const stream = entry.stream;
  if (!stream) throw new Error("The microphone stream is not ready.");
  let released = false;
  return {
    stream,
    release() {
      if (released) return;
      released = true;
      entry.refs = Math.max(0, entry.refs - 1);
      if (entry.refs > 0) return;
      for (const track of stream.getTracks()) track.stop();
      if (shared === entry) shared = null;
    },
  };
}

export async function acquireMicrophone(): Promise<MicrophoneLease> {
  if (typeof navigator === "undefined" || typeof navigator.mediaDevices?.getUserMedia !== "function") {
    return Promise.reject(new Error("Microphone capture is not available in this browser."));
  }
  if (await blockedByPolicy()) throw permissionFailure();
  if (!shared) shared = { stream: null, pending: null, refs: 0 };
  const entry = shared;
  entry.refs += 1;

  if (entry.stream) return Promise.resolve(leaseOf(entry));
  if (!entry.pending) {
    let request: Promise<MediaStream>;
    const preferred = inputDeviceId;
    try {
      request = navigator.mediaDevices.getUserMedia(constraintsFor(preferred));
    } catch (error) {
      // Some browsers throw synchronously for impossible constraints.
      entry.refs = Math.max(0, entry.refs - 1);
      if (entry.refs === 0 && shared === entry) shared = null;
      return Promise.reject(error);
    }
    if (preferred) {
      // A saved input can be unplugged between visits. A default microphone is
      // better than no microphone, and the next probe updates the picker.
      request = request.catch((error: unknown) => {
        if (!isDeviceGone(error)) throw error;
        if (inputDeviceId === preferred) inputDeviceId = "";
        return navigator.mediaDevices.getUserMedia(CONSTRAINTS);
      });
    }
    let abandoned = false;
    entry.pending = new Promise<MediaStream>((resolve, reject) => {
      const timer = setTimeout(() => {
        abandoned = true;
        const error = new Error(
          "The microphone didn't open. Allow the permission prompt and try again.",
        );
        error.name = "TimeoutError";
        // Let the next attempt start clean rather than joining an abandoned request.
        if (shared === entry) shared = null;
        reject(error);
      }, ACQUIRE_TIMEOUT_MS);
      request.then(
        (stream) => {
          clearTimeout(timer);
          // The prompt answered after the caller gave up; don't keep the device on.
          if (abandoned) {
            for (const track of stream.getTracks()) track.stop();
            return;
          }
          entry.stream = stream;
          entry.pending = null;
          resolve(stream);
        },
        (error: unknown) => {
          clearTimeout(timer);
          entry.pending = null;
          if (shared === entry) shared = null;
          reject(error);
        },
      );
    });
  }
  return entry.pending.then(() => leaseOf(entry));
}
