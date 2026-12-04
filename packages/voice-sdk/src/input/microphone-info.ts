/**
 * Microphone diagnostics: is there a device, has the visitor allowed it, and is
 * audio actually flowing? This is what a "check your microphone" panel needs.
 *
 * The check opens the same shared microphone stream the session uses, measures
 * the actual level for a few seconds, and closes its lease again. Nothing is
 * recorded and no speech is sent anywhere.
 *
 * ```ts
 * const probe = await probeMicrophone();
 * const check = await checkMicrophone({ onLevel: (level) => draw(level) });
 * check.message; // "Heard you — peak 62%." or "…sending silence…"
 * ```
 */

import { resumeOnGesture } from "./capture";
import { acquireMicrophone } from "./microphone";
import { levelOf } from "./levels";

export type MicPermission = "unknown" | "prompt" | "granted" | "denied";

export interface MicDevice {
  id: string;
  label: string;
}

/** What can be known about the microphone without asking the user for it. */
export interface MicrophoneProbe {
  supported: boolean;
  permission: MicPermission;
  /** Input devices. Labels stay hidden until the permission is granted. */
  devices: MicDevice[];
}

export interface MicrophoneCheck {
  /** True when audio frames carried a signal (the microphone isn't muted). */
  ok: boolean;
  /** A sentence for the UI, e.g. "Heard you — peak 62%." */
  message: string;
  permission: MicPermission;
  device: string | null;
  sampleRate: number | null;
  /** Loudest and average normalised level (0..1) during the check. */
  peak: number;
  average: number;
  durationMs: number;
}

export interface MicrophoneCheckOptions {
  /** How long to listen. Default 3500 ms, clamped to 1000–15000 ms. */
  durationMs?: number;
  /** Called with each sampled level, for a live meter during the check. */
  onLevel?: (level: number) => void;
  /** `opening` while the permission prompt may be up, then `measuring`. */
  onPhase?: (phase: "opening" | "measuring") => void;
}

const DEFAULT_CHECK_MS = 3_500;
const SAMPLE_MS = 50;
/** A muted device delivers exact zeros; a quiet room still has a little noise. */
const SILENCE = 0.005;
const QUIET = 0.1;

function canRecord(): boolean {
  return (
    typeof navigator !== "undefined" &&
    typeof navigator.mediaDevices?.getUserMedia === "function" &&
    typeof AudioContext !== "undefined"
  );
}

function permissionName(state: PermissionState | string | undefined): MicPermission {
  switch (state) {
    case "granted":
      return "granted";
    case "denied":
      return "denied";
    case "prompt":
      return "prompt";
    default:
      return "unknown";
  }
}

/**
 * What the browser knows about the microphone permission. This never prompts;
 * `unknown` just means the browser won't say (Safari, some embedded views).
 */
export async function queryMicPermission(): Promise<MicPermission> {
  if (typeof navigator === "undefined") return "unknown";
  const permissions = navigator.permissions;
  if (!permissions?.query) return "unknown";
  try {
    const status = await permissions.query({ name: "microphone" as PermissionName });
    return permissionName(status.state);
  } catch {
    return "unknown";
  }
}

/** Input devices the browser will name. Labels appear once allowed. */
export async function listMicrophones(): Promise<MicDevice[]> {
  if (typeof navigator === "undefined") return [];
  if (typeof navigator.mediaDevices?.enumerateDevices !== "function") return [];
  try {
    const devices = await navigator.mediaDevices.enumerateDevices();
    return devices
      .filter((device) => device.kind === "audioinput")
      .map((device, index) => ({
        id: device.deviceId,
        label: device.label.trim() || `Microphone ${index + 1}`,
      }));
  } catch {
    return [];
  }
}

/** Ask the browser what it can tell us, without opening the microphone. */
export async function probeMicrophone(): Promise<MicrophoneProbe> {
  const supported = canRecord();
  if (!supported) return { supported: false, permission: "unknown", devices: [] };
  const permission = await queryMicPermission();
  // A list without permission has no useful labels, and asking for a label must
  // not trigger the permission prompt behind the user's back.
  const devices = permission === "granted" ? await listMicrophones() : [];
  return { supported: true, permission, devices };
}

/** Turn a capture failure into a permission state and something to fix. */
export function describeMicFailure(error: unknown): { permission: MicPermission; message: string } {
  const name = error instanceof Error ? error.name : "";
  switch (name) {
    case "NotAllowedError":
    case "SecurityError":
      return {
        permission: "denied",
        message:
          "Microphone access is blocked. Click the microphone (or lock) icon in the address bar, allow this site, then try again.",
      };
    case "NotFoundError":
    case "DevicesNotFoundError":
      return {
        permission: "unknown",
        message: "No microphone was found. Plug one in or pick another input, then try again.",
      };
    case "TimeoutError":
      return {
        permission: "prompt",
        message: "The permission prompt never answered. Allow the microphone, then try again.",
      };
    case "NotReadableError":
    case "TrackStartError":
      return {
        permission: "unknown",
        message: "The microphone is busy in another app. Close it there, then try again.",
      };
    default:
      return {
        permission: "unknown",
        message: "The microphone couldn't open. Check the input device and permission, then try again.",
      };
  }
}

/** A short label and a fix for each permission state. */
export function describeMicPermission(permission: MicPermission): { label: string; hint?: string } {
  switch (permission) {
    case "granted":
      return { label: "Allowed" };
    case "prompt":
      return {
        label: "Not asked yet",
        hint: "Press “Test mic” or the orb — your browser will ask for the microphone.",
      };
    case "denied":
      return {
        label: "Blocked",
        hint: "Click the microphone (or lock) icon in the address bar, allow this site, then reload.",
      };
    default:
      return {
        label: "Unknown",
        hint: "This browser won’t say. Press “Test mic” to find out.",
      };
  }
}

async function activeDeviceLabel(stream: MediaStream): Promise<string | null> {
  const track = stream.getAudioTracks()[0];
  if (!track) return null;
  const id = track.getSettings?.().deviceId;
  const devices = await listMicrophones();
  const match = id ? devices.find((device) => device.id === id) : undefined;
  if (match) return match.label;
  const label = track.label.trim();
  return label || null;
}

/**
 * Open the microphone, listen for a few seconds, and report what came in.
 *
 * The returned levels are normalised 0..1: a quiet room sits near 0.05, speech
 * around 0.3–0.7, and a muted or blocked device delivers exact silence.
 */
export async function checkMicrophone(
  options: MicrophoneCheckOptions = {},
): Promise<MicrophoneCheck> {
  const durationMs = Math.min(15_000, Math.max(1_000, options.durationMs ?? DEFAULT_CHECK_MS));
  const result: MicrophoneCheck = {
    ok: false,
    message: "",
    permission: await queryMicPermission(),
    device: null,
    sampleRate: null,
    peak: 0,
    average: 0,
    durationMs,
  };

  if (!canRecord()) {
    result.message = "This browser can't open a microphone. You can still type commands.";
    return result;
  }

  // A browser that already knows the permission is blocked may never settle a
  // `getUserMedia` request (there is no prompt to answer). Say what is wrong now
  // instead of leaving the button on "Waiting…" for the full acquire timeout.
  if (result.permission === "denied") {
    result.message = describeMicFailure(
      new DOMException("denied", "NotAllowedError"),
    ).message;
    return result;
  }

  options.onPhase?.("opening");

  // Create the audio context now, inside the click that started the check. A
  // context created after the permission prompt can be suspended by the browser's
  // autoplay policy, and then every measurement would be silence — the exact
  // false negative this check exists to rule out.
  let context: AudioContext | null = null;
  try {
    context = new AudioContext({ latencyHint: "interactive" });
    result.sampleRate = context.sampleRate;
    if (context.state === "suspended") void context.resume().catch(() => undefined);
  } catch {
    context = null;
  }

  let unlock: (() => void) | null = null;
  let lease;
  try {
    lease = await acquireMicrophone();
  } catch (error) {
    const failure = describeMicFailure(error);
    result.permission = failure.permission;
    result.message = failure.message;
    if (context) void context.close().catch(() => undefined);
    return result;
  }
  result.permission = "granted";

  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    if (!context) {
      result.message = "This browser couldn't start an audio meter. You can still type commands.";
      return result;
    }
    result.device = await activeDeviceLabel(lease.stream);
    const audio = context;
    unlock = resumeOnGesture(audio);
    const source = audio.createMediaStreamSource(lease.stream);
    const analyser = audio.createAnalyser();
    analyser.fftSize = 1024;
    analyser.smoothingTimeConstant = 0.4;
    source.connect(analyser);

    options.onPhase?.("measuring");
    const data = new Float32Array(analyser.fftSize);
    const end = Date.now() + durationMs;
    let total = 0;
    let samples = 0;

    await new Promise<void>((resolve) => {
      const tick = () => {
        if (Date.now() >= end) {
          resolve();
          return;
        }
        analyser.getFloatTimeDomainData(data);
        const level = levelOf(data);
        result.peak = Math.max(result.peak, level);
        total += level;
        samples += 1;
        options.onLevel?.(level);
        timer = setTimeout(tick, SAMPLE_MS);
      };
      tick();
    });
    result.average = samples ? total / samples : 0;
    source.disconnect();
  } catch (error) {
    const failure = describeMicFailure(error);
    result.permission = failure.permission === "unknown" ? result.permission : failure.permission;
    result.message = "The audio meter couldn't start. Check the input device and permission.";
    result.ok = false;
    return result;
  } finally {
    if (timer) clearTimeout(timer);
    unlock?.();
    lease.release();
    if (context) void context.close().catch(() => undefined);
  }

  result.ok = result.peak >= SILENCE;
  if (!result.ok) {
    result.message =
      "The microphone is open but sending silence. Check it isn't muted and that the right input is selected.";
  } else if (result.peak < QUIET) {
    result.message = `Only a very quiet signal came through (peak ${Math.round(result.peak * 100)}%). Check the input or speak up.`;
  } else {
    result.message = `Heard you — peak ${Math.round(result.peak * 100)}%.`;
  }
  return result;
}

