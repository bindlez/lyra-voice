/**
 * Microphone loudness + speech detection, for the orb and anything that needs to
 * know whether someone is talking. It shares the one microphone stream with the
 * recogniser and never records anything.
 *
 * Levels are normalised 0..1 from RMS dBFS, with a slowly adapting noise floor so a
 * noisy room doesn't sit at "speaking" forever.
 */

import type { VADConfig } from "../types";
import { resumeOnGesture } from "./capture";
import { levelOf, voicedThreshold } from "./levels";
import { acquireMicrophone, type MicrophoneLease } from "./microphone";

export interface VADOptions extends Partial<VADConfig> {
  onLevel?: (level: number, speaking: boolean) => void;
  onSpeechStart?: () => void;
  onSpeechEnd?: () => void;
}

const DEFAULTS: VADConfig = {
  sensitivity: 0.55,
  minSpeechMs: 120,
  silenceMs: 650,
};

export class MicrophoneVAD {
  private config: VADConfig;
  private context: AudioContext | null = null;
  private lease: MicrophoneLease | null = null;
  /** Cleanup for the gesture listeners that resume a suspended context. */
  private unlock: (() => void) | null = null;
  private analyser: AnalyserNode | null = null;
  private generation = 0;
  private starting = false;
  private frame: number | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private data: Float32Array<ArrayBuffer> | null = null;

  private displayLevel = 0;
  private noiseFloor = 0.04;
  private speaking = false;
  private aboveSince = 0;
  private belowSince = 0;
  private running = false;

  constructor(private options: VADOptions = {}) {
    this.config = {
      sensitivity: options.sensitivity ?? DEFAULTS.sensitivity,
      minSpeechMs: options.minSpeechMs ?? DEFAULTS.minSpeechMs,
      silenceMs: options.silenceMs ?? DEFAULTS.silenceMs,
    };
  }

  get supported(): boolean {
    return (
      typeof navigator !== "undefined" &&
      typeof navigator.mediaDevices?.getUserMedia === "function" &&
      typeof AudioContext !== "undefined"
    );
  }

  get isRunning(): boolean {
    return this.running;
  }

  get level(): number {
    return this.displayLevel;
  }

  setSensitivity(sensitivity: number): void {
    this.config.sensitivity = Math.min(1, Math.max(0, sensitivity));
  }

  async start(): Promise<void> {
    if (this.running || this.starting) return;
    if (!this.supported) return;

    this.starting = true;
    const generation = ++this.generation;
    let lease: MicrophoneLease | null = null;
    let audio: AudioContext | null = null;

    try {
      // Create the context inside the gesture, before awaiting the microphone:
      // some browsers only let a context start from the gesture that made it.
      const context = new AudioContext();
      audio = context;
      lease = await acquireMicrophone();
      // `stop()` may have run while the permission prompt was open. Never
      // re-open the microphone after the user asked to stop.
      if (generation !== this.generation) {
        lease.release();
        void audio.close().catch(() => undefined);
        return;
      }

      this.unlock = resumeOnGesture(context);
      const source = context.createMediaStreamSource(lease.stream);
      const analyser = context.createAnalyser();
      analyser.fftSize = 1024;
      analyser.smoothingTimeConstant = 0.6;
      source.connect(analyser);

      this.lease = lease;
      this.context = context;
      this.analyser = analyser;
      this.data = new Float32Array(analyser.fftSize);
      this.running = true;
      this.tick();

      // `requestAnimationFrame` is throttled in hidden tabs; keep levels alive anyway.
      this.timer = setInterval(() => {
        if (!this.running) return;
        if (typeof document !== "undefined" && document.hidden) this.measure();
      }, 150);
    } catch (error) {
      this.detachUnlock();
      lease?.release();
      if (audio) void audio.close().catch(() => undefined);
      throw error;
    } finally {
      if (generation === this.generation) this.starting = false;
    }
  }

  private detachUnlock(): void {
    this.unlock?.();
    this.unlock = null;
  }

  stop(): void {
    this.generation += 1;
    this.starting = false;
    this.running = false;
    this.detachUnlock();
    if (this.frame !== null) {
      if (typeof cancelAnimationFrame === "function") cancelAnimationFrame(this.frame);
      this.frame = null;
    }
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    this.analyser?.disconnect();
    this.analyser = null;
    this.lease?.release();
    this.lease = null;
    void this.context?.close().catch(() => undefined);
    this.context = null;
    this.data = null;
    this.speaking = false;
    this.displayLevel = 0;
    // Let meters fall back to rest instead of freezing at the last value.
    this.options.onLevel?.(0, false);
  }

  private tick = (): void => {
    if (!this.running) return;
    this.measure();
    const schedule = typeof requestAnimationFrame === "function" ? requestAnimationFrame : null;
    if (schedule) this.frame = schedule(this.tick);
  };

  private measure(): void {
    const analyser = this.analyser;
    const data = this.data;
    if (!analyser || !data) return;

    analyser.getFloatTimeDomainData(data);
    const level = levelOf(data);

    // Smooth for display: fast attack, slower release reads as "responsive".
    const smoothing = level > this.displayLevel ? 0.55 : 0.16;
    this.displayLevel += (level - this.displayLevel) * smoothing;

    const now = Date.now();
    const threshold = voicedThreshold(this.noiseFloor, this.config.sensitivity);

    // Adapt always — slowly while speaking — so steady noise still closes the gate.
    const adapt = this.speaking ? 0.002 : 0.03;
    this.noiseFloor = this.noiseFloor * (1 - adapt) + level * adapt;

    if (!this.speaking) {
      if (level > threshold) {
        if (!this.aboveSince) this.aboveSince = now;
        if (now - this.aboveSince >= this.config.minSpeechMs) {
          this.speaking = true;
          this.belowSince = 0;
          this.options.onSpeechStart?.();
        }
      } else {
        this.aboveSince = 0;
      }
    } else if (level < threshold * 0.8) {
      if (!this.belowSince) this.belowSince = now;
      if (now - this.belowSince >= this.config.silenceMs) {
        this.speaking = false;
        this.aboveSince = 0;
        this.options.onSpeechEnd?.();
      }
    } else {
      this.belowSince = 0;
    }

    this.options.onLevel?.(this.displayLevel, this.speaking);
  }

}

export const createVAD = (options?: VADOptions) => new MicrophoneVAD(options);
