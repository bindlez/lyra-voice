/**
 * Microphone capture for the Whisper adapter, plus the one piece of browser
 * gesturing both audio consumers need.
 */

import { acquireMicrophone, type MicrophoneLease } from "./microphone";
import { WHISPER_SAMPLE_RATE } from "./whisper-audio";

/**
 * Browsers only start a suspended AudioContext from a user gesture. Connect the
 * graph first, then resume on the next interaction; never await `resume()` before
 * wiring, or a context created without a gesture stays silent forever.
 *
 * Returns a cleanup for the listeners, or null when the context is already running.
 */
export function resumeOnGesture(context: AudioContext): (() => void) | null {
  if (context.state !== "suspended") return null;
  const resume = () => void context.resume().catch(() => undefined);
  resume();
  if (typeof window === "undefined") return null;
  window.addEventListener("pointerdown", resume);
  window.addEventListener("keydown", resume);
  return () => {
    window.removeEventListener("pointerdown", resume);
    window.removeEventListener("keydown", resume);
  };
}

/** Which capture implementation is actually running. */
export type CaptureBackend = "worklet" | "script";

const CAPTURE_PROCESSOR = "lyra-capture";
const CAPTURE_BLOCK = 4_096;
/** ScriptProcessor cannot be flushed, so keep its unposted tail short. */
const SCRIPT_BLOCK = 1_024;

/**
 * Runs on the audio thread. Copying into blocks here means a slow main thread
 * (model load, partial inference) queues audio instead of dropping it. The
 * `postMessage` happens only once per block, so a long task does not starve the
 * graph the way ScriptProcessor's main-thread callback does.
 */
export const CAPTURE_WORKLET_SOURCE = `
class LyraCapture extends AudioWorkletProcessor {
  constructor() {
    super();
    this.buffer = new Float32Array(${CAPTURE_BLOCK});
    this.offset = 0;
    this.port.onmessage = (event) => {
      if (!event.data || event.data.type !== "flush") return;
      if (this.offset > 0) {
        const block = this.buffer.slice(0, this.offset);
        this.port.postMessage(block, [block.buffer]);
        this.offset = 0;
      }
      this.port.postMessage({ type: "flushed" });
    };
  }
  process(inputs) {
    const channel = inputs[0] && inputs[0][0];
    if (!channel) return true;
    for (let index = 0; index < channel.length; index += 1) {
      this.buffer[this.offset] = channel[index];
      this.offset += 1;
      if (this.offset === this.buffer.length) {
        this.port.postMessage(this.buffer, [this.buffer.buffer]);
        this.buffer = new Float32Array(${CAPTURE_BLOCK});
        this.offset = 0;
      }
    }
    return true;
  }
}
registerProcessor("${CAPTURE_PROCESSOR}", LyraCapture);
`;

/** Microphone capture: float frames, nothing written anywhere. */
export class MicrophoneTap {
  private context: AudioContext | null = null;
  private source: MediaStreamAudioSourceNode | null = null;
  private processor: ScriptProcessorNode | null = null;
  private worklet: AudioWorkletNode | null = null;
  private sink: GainNode | null = null;
  private lease: MicrophoneLease | null = null;
  private unlock: (() => void) | null = null;
  private stopped = true;
  private backendValue: CaptureBackend | null = null;

  get sampleRate(): number {
    return this.context?.sampleRate ?? WHISPER_SAMPLE_RATE;
  }

  get suspended(): boolean {
    return this.context?.state === "suspended";
  }

  /** `worklet` buffers through main-thread stalls; `script` does not. */
  get backend(): CaptureBackend | null {
    return this.backendValue;
  }

  /** Resolves when the graph is actually rendering; a suspended context waits. */
  whenRunning(): Promise<void> {
    const context = this.context;
    if (!context || context.state === "running") return Promise.resolve();
    return new Promise((resolve) => {
      const onChange = () => {
        if (context.state !== "running") return;
        context.removeEventListener("statechange", onChange);
        resolve();
      };
      context.addEventListener("statechange", onChange);
    });
  }

  async start(onAudio: (chunk: Float32Array) => void): Promise<void> {
    this.stop();
    this.stopped = false;
    this.backendValue = null;

    // Create the context inside the gesture, before awaiting the microphone: some
    // browsers only let a context start from the gesture that created it.
    //
    // Ask for Whisper's own 16 kHz rate: the browser then does the resampling with
    // its own filter and delivers ~256 ms blocks instead of ~85 ms ones. Crossing
    // that chunk boundary per block measured 29.4% WER on LibriSpeech; 16 kHz with
    // the continuous resampler transcribed exactly (5.9%, same as one pass). The
    // worklet queue keeps those blocks safe even while live text runs.
    let context: AudioContext;
    try {
      context = new AudioContext({ latencyHint: "interactive", sampleRate: WHISPER_SAMPLE_RATE });
    } catch {
      // Some embedded browsers reject a custom rate; the stream resampler handles
      // whatever comes back, and the adapter only enables live partials when the
      // lossless worklet backend is running.
      context = new AudioContext({ latencyHint: "interactive" });
    }
    this.context = context;

    let lease: MicrophoneLease;
    try {
      lease = await acquireMicrophone();
    } catch (error) {
      this.stop();
      throw error;
    }
    if (this.stopped) {
      lease.release();
      this.stop();
      return;
    }
    this.lease = lease;

    try {
      const source = context.createMediaStreamSource(lease.stream);
      const sink = context.createGain();
      sink.gain.value = 0; // keep the graph alive without echoing the mic

      let worklet: AudioWorkletNode | null = null;
      if (typeof AudioWorkletNode === "function" && context.audioWorklet?.addModule) {
        let moduleUrl: string | null = null;
        try {
          moduleUrl = URL.createObjectURL(new Blob([CAPTURE_WORKLET_SOURCE], { type: "application/javascript" }));
          await context.audioWorklet.addModule(moduleUrl);
          worklet = new AudioWorkletNode(context, CAPTURE_PROCESSOR, {
            numberOfInputs: 1,
            numberOfOutputs: 1,
            outputChannelCount: [1],
          });
          worklet.port.onmessage = (event: MessageEvent<unknown>) => {
            if (!this.stopped && event.data instanceof Float32Array) onAudio(event.data);
          };
          source.connect(worklet);
          worklet.connect(sink);
        } catch {
          // A strict CSP can block a blob worklet; ScriptProcessor still works.
          worklet?.disconnect();
          worklet = null;
        } finally {
          if (moduleUrl) URL.revokeObjectURL(moduleUrl);
        }
      }

      if (!worklet) {
        const processor = context.createScriptProcessor(SCRIPT_BLOCK, 1, 1);
        processor.onaudioprocess = (event) => {
          if (this.stopped) return;
          onAudio(new Float32Array(event.inputBuffer.getChannelData(0)));
        };
        source.connect(processor);
        processor.connect(sink);
        this.processor = processor;
      }

      sink.connect(context.destination);

      this.source = source;
      this.worklet = worklet;
      this.sink = sink;
      this.backendValue = worklet ? "worklet" : "script";
    } catch (error) {
      this.stop();
      throw error;
    }

    this.unlock = resumeOnGesture(context);
  }

  /**
   * Ask the worklet for its unposted samples, then resolve. ScriptProcessor has
   * no such buffer to ask for; its 1024-frame tail is at most 64 ms at 16 kHz.
   */
  async flush(): Promise<void> {
    const worklet = this.worklet;
    if (!worklet || this.stopped) return;
    await new Promise<void>((resolve) => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        worklet.port.removeEventListener("message", onMessage);
        resolve();
      };
      const onMessage = (event: MessageEvent<unknown>) => {
        const data = event.data as { type?: unknown } | null;
        if (data && data.type === "flushed") done();
      };
      const timer = setTimeout(done, 100);
      worklet.port.addEventListener("message", onMessage);
      worklet.port.postMessage({ type: "flush" });
    });
  }

  stop(): void {
    this.stopped = true;
    this.unlock?.();
    this.unlock = null;
    if (this.processor) this.processor.onaudioprocess = null;
    if (this.worklet) this.worklet.port.onmessage = null;
    const context = this.context;
    this.source?.disconnect();
    this.processor?.disconnect();
    this.worklet?.disconnect();
    this.sink?.disconnect();
    this.lease?.release();
    this.lease = null;
    this.source = null;
    this.processor = null;
    this.worklet = null;
    this.sink = null;
    this.backendValue = null;
    this.context = null;
    if (context) void context.close().catch(() => undefined);
  }
}
