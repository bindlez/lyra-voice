/**
 * Whisper speech recognition, running on the visitor's machine.
 *
 * The browser's Web Speech API needs Chrome, a network round-trip, and a lot of
 * patience. This adapter runs OpenAI's Whisper locally through Transformers.js
 * (WebGPU when the browser has it, WebAssembly otherwise): the model is downloaded
 * once, then every word stays on the device.
 *
 * ```ts
 * import { createVoice, createWhisperRecognition } from "@lyra/voice";
 *
 * const voice = createVoice({
 *   recognition: createWhisperRecognition({ model: "onnx-community/whisper-tiny.en" }),
 * });
 * ```
 *
 * If the model can't be loaded, the adapter emits a `provider` error and stops the
 * capture; the app decides what to do next (the playground's engine picker is one
 * answer). There is no hidden second recogniser.
 *
 * Notes:
 *  - Transformers.js comes from a pinned CDN build so the SDK stays dependency-free.
 *    Pass `load` to self-host it behind a CSP or bundle it yourself.
 *  - Audio is captured through an `AudioWorklet` that buffers on the audio
 *    thread, so a cold model load or a live partial cannot drop the microphone's
 *    blocks. A ScriptProcessor fallback covers pages whose CSP blocks the worklet
 *    module. Neither leaves the page.
 *  - Utterances are segmented by loudness: live text every `partialMs`, a final
 *    after `silenceMs` of quiet, and a hard cap at `maxUtteranceMs`.
 */

import type {
  RecognitionAdapter,
  RecognitionResult,
  RecognitionStatus,
  VoiceError,
} from "../types";
import { MicrophoneTap } from "./capture";
import { clampSensitivity, levelOf, voicedThreshold } from "./levels";
import { StreamResampler, UtteranceSegmenter, WHISPER_SAMPLE_RATE, cleanWhisperText } from "./whisper-audio";

/** Good accuracy on a laptop GPU, and still usable on plain WebAssembly. */
export const DEFAULT_WHISPER_MODEL = "onnx-community/whisper-base.en";

/** Pinned: a CDN release should never change under a shipped app. */
const TRANSFORMERS_VERSION = "3.7.6";
const TRANSFORMERS_CDN = `https://cdn.jsdelivr.net/npm/@huggingface/transformers@${TRANSFORMERS_VERSION}`;
const TRANSFORMERS_ASSETS = `${TRANSFORMERS_CDN}/dist/`;

/** Transcriptions below this much audio are almost always Whisper hallucinating. */
const MIN_AUDIO_SAMPLES = Math.round(WHISPER_SAMPLE_RATE * 0.3);

const LOAD_MESSAGE = "Loading the Whisper model…";

function downloadMessage(bytes: number): string {
  if (bytes < 1_000_000) return "Downloading the model — first run only…";
  return `Downloading the model — ${Math.round(bytes / 1_000_000)} MB so far (first run only)…`;
}
const FAILURE_MESSAGE = "Whisper couldn't load. Check your connection, or use another speech engine.";

export type WhisperStatus = RecognitionStatus;

export interface WhisperOutput {
  text?: string;
}

/** The shape of `pipeline("automatic-speech-recognition", ...)`. */
export type WhisperPipeline = (
  audio: Float32Array,
  options?: Record<string, unknown>,
) => Promise<WhisperOutput | WhisperOutput[]>;

export interface WhisperOptions {
  /** Hugging Face model id. Default `onnx-community/whisper-base.en`. */
  model?: string;
  /** `auto` prefers WebGPU and falls back to WebAssembly. Default `auto`. */
  device?: "auto" | "webgpu" | "wasm";
  /** Language for multilingual models, e.g. `"english"`. `.en` models ignore it. */
  language?: string;
  /** Custom loader — return a Whisper pipeline, e.g. from your own bundle. */
  load?: () => Promise<WhisperPipeline>;
  /** Live text interval while talking. Default 900 ms. */
  partialMs?: number;
  /** Quiet that closes an utterance. Default 900 ms. */
  silenceMs?: number;
  /** Hard cap on one utterance. Default 18 s. */
  maxUtteranceMs?: number;
  /** Loading progress, for a status line in your UI. */
  onStatus?: (status: WhisperStatus, message?: string) => void;
}

export interface WhisperRecognitionAdapter extends RecognitionAdapter {
  readonly name: "whisper";
  readonly status: WhisperStatus;
  /** Warm the model up before the first press. Safe to call repeatedly. */
  preload(): Promise<void>;
  /** 0..1 — higher picks up quieter speech. The session calls this on every change. */
  setSensitivity(sensitivity: number): void;
}

interface TransformersModule {
  pipeline?: (
    task: string,
    model: string,
    options?: Record<string, unknown>,
  ) => Promise<unknown>;
  env?: {
    backends?: {
      onnx?: {
        wasm?: { wasmPaths?: string | Record<string, string> };
      };
    };
  };
}

interface ProgressEventLike {
  status?: string;
  file?: string;
  loaded?: number;
}

function canRecord(): boolean {
  return (
    typeof navigator !== "undefined" &&
    typeof navigator.mediaDevices?.getUserMedia === "function" &&
    typeof AudioContext !== "undefined"
  );
}

async function pickDevice(preference: "auto" | "webgpu" | "wasm"): Promise<"webgpu" | "wasm"> {
  if (preference !== "auto") return preference;
  if (typeof navigator === "undefined") return "wasm";
  const gpu = (navigator as Navigator & { gpu?: { requestAdapter(): Promise<unknown | null> } }).gpu;
  if (!gpu) return "wasm";
  try {
    return (await gpu.requestAdapter()) ? "webgpu" : "wasm";
  } catch {
    return "wasm";
  }
}

async function loadFromCdn(
  model: string,
  preference: "auto" | "webgpu" | "wasm",
  onProgress: (event: ProgressEventLike) => void,
): Promise<WhisperPipeline> {
  const module = (await import(/* @vite-ignore */ TRANSFORMERS_CDN)) as TransformersModule;
  const pipeline = module.pipeline;
  if (typeof pipeline !== "function") {
    throw new Error("Transformers.js loaded, but it did not export pipeline().");
  }
  // The browser bundle asks for its runtime next to itself; the .wasm files ship
  // in dist/. Point at them explicitly rather than trusting the bundle path.
  if (module.env?.backends?.onnx?.wasm) {
    module.env.backends.onnx.wasm.wasmPaths = TRANSFORMERS_ASSETS;
  }

  const target = await pickDevice(preference);
  const build = (device: "webgpu" | "wasm") =>
    pipeline("automatic-speech-recognition", model, {
      device,
      // Quantised decoder weights on the WebGPU backend decode into repetition
      // (verified: an 11 s clip came back as one hallucinated phrase repeated).
      // The GPU path uses an fp32 encoder with a q4 decoder instead.
      dtype: device === "webgpu" ? { encoder_model: "fp32", decoder_model_merged: "q4" } : "q8",
      progress_callback: onProgress,
    });

  try {
    return (await build(target)) as WhisperPipeline;
  } catch (error) {
    // WebGPU is still uneven across drivers; a slow transcript beats no transcript.
    if (target !== "webgpu") throw error;
    return (await build("wasm")) as WhisperPipeline;
  }
}

function extractText(output: WhisperOutput | WhisperOutput[]): string {
  const items = Array.isArray(output) ? output : [output];
  return items.map((item) => (item && typeof item.text === "string" ? item.text : "")).join(" ");
}

/**
 * Decoding options for one model. English-only models reject `task` and
 * `language` outright ("Cannot specify `task` or `language` for an English-only
 * model"), which surfaced as a transcription error after the model had loaded
 * and heard the speaker.
 */
function transcriptionOptions(model: string, language?: string): Record<string, unknown> {
  const options: Record<string, unknown> = { return_timestamps: false };
  if (!model.endsWith(".en")) {
    options.task = "transcribe";
    if (language) options.language = language;
  }
  return options;
}

export interface WhisperClipOptions {
  /** Hugging Face model id. Default `onnx-community/whisper-base.en`. */
  model?: string;
  /** `auto` prefers WebGPU and falls back to WebAssembly. Default `auto`. */
  device?: "auto" | "webgpu" | "wasm";
  /** Language for multilingual models, e.g. `"english"`. `.en` models ignore it. */
  language?: string;
  /** Loading progress, for a status line in your UI. */
  onStatus?: (status: WhisperStatus, message?: string) => void;
  /** Custom loader — return a Whisper pipeline, e.g. from your own bundle. */
  load?: () => Promise<WhisperPipeline>;
}

/**
 * Transcribe one finished clip — an uploaded file, a recording, a test fixture —
 * with the same pinned Transformers.js build, model and text cleanup the live
 * adapter uses. `audio` must be mono float samples at 16 kHz; `resampleTo16k`
 * converts a clip decoded at the browser's own rate.
 *
 * ```ts
 * const text = await transcribeWhisperClip(samples, { model: "onnx-community/whisper-tiny.en" });
 * ```
 */
export async function transcribeWhisperClip(
  audio: Float32Array,
  options: WhisperClipOptions = {},
): Promise<string> {
  if (!audio.length) return "";
  const model = options.model ?? DEFAULT_WHISPER_MODEL;
  const load = options.load ?? (() => loadFromCdn(model, options.device ?? "auto", () => undefined));
  options.onStatus?.("loading", LOAD_MESSAGE);
  const pipeline = await load();
  options.onStatus?.("transcribing");
  const text = cleanWhisperText(
    extractText(await pipeline(audio, transcriptionOptions(model, options.language))),
  );
  options.onStatus?.("ready");
  return text;
}

export function createWhisperRecognition(options: WhisperOptions = {}): WhisperRecognitionAdapter {
  const model = options.model ?? DEFAULT_WHISPER_MODEL;
  let sensitivity = 0.55;
  const silenceMs = options.silenceMs ?? 900;
  const partialMs = options.partialMs ?? 900;
  const maxUtteranceMs = options.maxUtteranceMs ?? 18_000;

  const resultHandlers = new Set<(result: RecognitionResult) => void>();
  const errorHandlers = new Set<(error: VoiceError) => void>();
  const endHandlers = new Set<() => void>();

  let status: WhisperStatus = "idle";
  let disposed = false;
  let started = false;
  let pipeline: WhisperPipeline | null = null;
  let loading: Promise<WhisperPipeline> | null = null;
  let failure: Error | null = null;
  let tap: MicrophoneTap | null = null;
  let segmenter: UtteranceSegmenter | null = null;
  /** Carries the phase between microphone chunks; a new one per stream. */
  let resampler: StreamResampler | null = null;
  let noiseFloor = 0.02;
  let voicedFrames = 0;
  let sawAudio = false;
  /** Audio time, not wall time: queued worklet blocks must keep their spacing. */
  let receivedMs = 0;
  let silenceTimer: ReturnType<typeof setTimeout> | null = null;
  /** Bumped when an utterance ends or capture restarts, so stale text is dropped. */
  let token = 0;
  /** Bumped by every start/stop, so a slow getUserMedia from an old start can't act. */
  let lifecycle = 0;
  let chain: Promise<void> = Promise.resolve();
  let partialQueued = false;
  /** A push-to-talk release is collecting the worklet's final samples. */
  let closing = false;
  /** A final the segmenter emitted while those samples were arriving. */
  let closingFinal: Float32Array | null = null;

  const englishOnly = model.endsWith(".en");
  const language = options.language;
  const asrOptions = transcriptionOptions(model, language);

  // Byte counts across the model's files, so the first download can say how far
  // it has got. The total isn't known while files are still being discovered,
  // but the sum only grows, which is what a progress line should do.
  const downloaded = new Map<string, number>();

  const emitResult = (result: RecognitionResult) => {
    if (disposed) return;
    for (const handler of [...resultHandlers]) handler(result);
  };
  const emitError = (error: VoiceError) => {
    if (disposed) return;
    for (const handler of [...errorHandlers]) handler(error);
  };
  const emitEnd = () => {
    if (disposed) return;
    for (const handler of [...endHandlers]) handler();
  };

  const setStatus = (next: WhisperStatus, message?: string) => {
    // Once loading has failed, keep the reason visible instead of painting over it
    // with "listening" from a late callback.
    if (disposed || status === "error") return;
    status = next;
    options.onStatus?.(next, message);
  };

  const reportFailure = () => {
    emitError({ code: "provider", message: FAILURE_MESSAGE, cause: failure });
  };

  const clearSilenceTimer = () => {
    if (!silenceTimer) return;
    clearTimeout(silenceTimer);
    silenceTimer = null;
  };

  const stopCapture = () => {
    clearSilenceTimer();
    tap?.stop();
    tap = null;
    segmenter = null;
    resampler = null;
    voicedFrames = 0;
    receivedMs = 0;
  };

  const failLoad = (error: unknown) => {
    const wasStarted = started;
    failure = error instanceof Error ? error : new Error(String(error));
    started = false;
    lifecycle += 1;
    token += 1;
    stopCapture();
    setStatus("error", "Whisper couldn't load.");
    if (wasStarted) reportFailure();
  };

  const ensurePipeline = (): Promise<WhisperPipeline> => {
    if (pipeline) return Promise.resolve(pipeline);
    if (loading) return loading;
    // One failed download shouldn't be retried by every sentence that follows.
    if (failure) return Promise.reject(failure);

    if (status !== "loading") setStatus("loading", LOAD_MESSAGE);
    const loader =
      options.load ??
      (() =>
        loadFromCdn(model, options.device ?? "auto", (progress) => {
          // Several files download in sequence, and each reports its own 0–100%,
          // so a per-file percentage would jump around. Say it once instead.
          if (progress.status === "progress" && progress.file) {
            downloaded.set(progress.file, progress.loaded ?? 0);
          }
          if (progress.status === "progress") {
            let bytes = 0;
            for (const loaded of downloaded.values()) bytes += loaded;
            setStatus("loading", downloadMessage(bytes));
          }
        }));

    loading = Promise.resolve()
      .then(loader)
      .then((loaded) => {
        pipeline = loaded;
        loading = null;
        setStatus(started ? "listening" : "ready");
        return loaded;
      })
      .catch((error: unknown) => {
        loading = null;
        failLoad(error);
        throw error;
      });
    return loading;
  };

  const run = async (audio: Float32Array, isFinal: boolean, current: number): Promise<void> => {
    const transcriber = await ensurePipeline().catch(() => null);
    if (!transcriber || disposed || current !== token) return;
    if (isFinal) setStatus("transcribing");
    try {
      const text = cleanWhisperText(extractText(await transcriber(audio, asrOptions)));
      if (current !== token || disposed || !text) return;
      emitResult({ transcript: text, isFinal, confidence: isFinal ? 0.95 : 0.8 });
    } catch (error) {
      if (current === token && !disposed) {
        emitError({ code: "recognition", message: "Whisper couldn't transcribe that.", cause: error });
      }
    } finally {
      if (!disposed && current === token) setStatus(started ? "listening" : "ready");
    }
  };

  const transcribe = (audio: Float32Array, isFinal: boolean) => {
    if (audio.length < MIN_AUDIO_SAMPLES) return;
    if (!isFinal) {
      // On a CPU-backed model a partial can take longer than the interval that
      // produces the next one; queue at most one and let it go stale instead.
      if (partialQueued) return;
      partialQueued = true;
    }
    if (isFinal) token += 1;
    const current = token;
    chain = chain
      .then(() => run(audio, isFinal, current))
      .catch(() => undefined)
      .finally(() => {
        if (!isFinal) partialQueued = false;
      });
  };

  const handleAudio = (chunk: Float32Array, sampleRate: number) => {
    const active = segmenter;
    if (!active || disposed || (!started && !closing)) return;

    sawAudio = true;
    // One resampler for the whole stream: restarting it per chunk used to inject
    // a discontinuity every ~85 ms, which measured 29.4% WER instead of 5.9%.
    if (!resampler || resampler.sourceRate !== sampleRate) {
      resampler = new StreamResampler(sampleRate);
    }
    const audio = resampler.push(chunk);
    if (!audio.length) return;
    receivedMs += (audio.length / WHISPER_SAMPLE_RATE) * 1000;
    const level = levelOf(audio);
    const above = level > voicedThreshold(noiseFloor, sensitivity);
    voicedFrames = above ? voicedFrames + 1 : 0;
    // A click or a door slam must not open a turn. At 16 kHz a frame is ~256 ms,
    // so one frame is already too long for a click; at 48 kHz (~85 ms) two are.
    const frameMs = (audio.length / WHISPER_SAMPLE_RATE) * 1000;
    const voiced = voicedFrames >= (frameMs >= 150 ? 1 : 2);
    // Adapt always — slowly while voiced — so a fan or traffic that sits above
    // the gate eventually closes it instead of holding it open forever.
    const adapt = voiced ? 0.002 : 0.03;
    noiseFloor = noiseFloor * (1 - adapt) + level * adapt;

    const output = active.push(audio, receivedMs, voiced);
    if (!output) return;
    if (closing) {
      // A release is waiting for this last block. Keep the finished audio and
      // let the stop path transcribe it once, under its own token.
      if (output.final) closingFinal = output.final;
      return;
    }
    if (output.final) transcribe(output.final, true);
    else if (output.partial) transcribe(output.partial, false);
  };

  const finishStop = () => {
    if (!started) return;
    started = false;
    closing = false;
    lifecycle += 1;
    const pending = closingFinal ?? segmenter?.flush() ?? null;
    closingFinal = null;
    stopCapture();
    token += 1;
    const current = token;
    chain = chain
      .then(async () => {
        if (pending && pending.length >= MIN_AUDIO_SAMPLES) await run(pending, true, current);
        emitEnd();
      })
      .catch(() => undefined);
    setStatus(pipeline ? "ready" : "idle");
  };

  return {
    name: "whisper",
    get available() {
      return canRecord();
    },
    get status() {
      return status;
    },
    setSensitivity(value: number) {
      sensitivity = clampSensitivity(value);
    },
    preload() {
      return ensurePipeline().then(
        () => undefined,
        () => undefined,
      );
    },
    start() {
      if (disposed || started) return;
      if (englishOnly && language && language.toLowerCase() !== "english") {
        emitError({
          code: "language",
          message: `“${language}” needs a multilingual Whisper model, like onnx-community/whisper-base. This one only speaks English.`,
        });
        return;
      }
      if (failure) {
        reportFailure();
        return;
      }
      if (!canRecord()) {
        emitError({
          code: "not-supported",
          message: "This browser can't record audio, so Whisper can't run. You can still type commands.",
        });
        return;
      }

      started = true;
      // Whatever is still transcribing belongs to a previous utterance; a final
      // arriving after this point must not land in the new one.
      token += 1;
      const mine = ++lifecycle;

      // Do not claim to be listening before the capture graph exists, and do not
      // warm the model on the critical path: a cold model load can block the main
      // thread for seconds, and starting it first delayed the microphone so the
      // opening words of someone who pressed and spoke immediately were lost.
      setStatus("loading", "Opening the microphone…");

      const microphone = new MicrophoneTap();
      tap = microphone;
      sawAudio = false;
      receivedMs = 0;
      closing = false;
      closingFinal = null;
      const capture = microphone.start((chunk) => handleAudio(chunk, microphone.sampleRate));

      // Partial inference blocks the main thread, so it is only safe on the
      // AudioWorklet path: that queues frames on the audio thread. On the
      // ScriptProcessor fallback live text would risk dropping the same audio it
      // is transcribing. Partials stay off until `start` reports its backend.
      segmenter = new UtteranceSegmenter(WHISPER_SAMPLE_RATE, {
        silenceMs,
        partialMs: Number.MAX_SAFE_INTEGER,
        maxUtteranceMs,
      });
      resampler = null;

      void capture
        .then(() => {
          if (disposed || !started || mine !== lifecycle) return;
          segmenter?.setPartialInterval(
            microphone.backend === "worklet" ? partialMs : Number.MAX_SAFE_INTEGER,
          );
          // The capture graph is connected. Only now load the model if needed and
          // publish `listening`; until this point the status says "Opening the
          // microphone…", so the UI never advertises a microphone that isn't on.
          const watch = () => {
            if (disposed || !started || mine !== lifecycle) return;
            // A live stream that delivers no frames at all is broken (blocked device,
            // silent virtual input). Say so instead of listening to nothing forever.
            silenceTimer = setTimeout(() => {
              silenceTimer = null;
              if (disposed || !started || mine !== lifecycle || sawAudio) return;
              emitError({
                code: "microphone",
                message:
                  "The microphone isn't sending any audio. Check the input device and the browser's microphone permission.",
              });
            }, 3_000);
          };
          // A context can be suspended when recognition is started from code
          // rather than a gesture. Warm the model anyway; arm the watchdog only
          // after the graph actually renders, or it would call a paused mic dead.
          const arm = () => {
            void microphone.whenRunning().then(() => {
              if (disposed || !started || mine !== lifecycle) return;
              setStatus("listening");
              watch();
            });
          };
          if (pipeline) {
            if (microphone.suspended) {
              setStatus("listening", "Tap anywhere to start the microphone.");
            }
            arm();
          } else {
            // A cold model load can block the main thread; don't call a queued
            // (but perfectly live) stream dead just because the timer fired first.
            void ensurePipeline()
              .then(() => {
                if (disposed || !started || mine !== lifecycle) return;
                if (microphone.suspended) {
                  setStatus("listening", "Tap anywhere to start the microphone.");
                }
                arm();
              })
              .catch(() => undefined);
          }
        })
        .catch((error: unknown) => {
          // Stop, or a newer start, may have taken over while the permission prompt
          // was open. Only the current attempt may report and tear down.
          if (disposed || mine !== lifecycle) return;
          started = false;
          closing = false;
          closingFinal = null;
          stopCapture();
          const denied =
            error instanceof Error &&
            (error.name === "NotAllowedError" || error.name === "SecurityError");
          const timedOut = error instanceof Error && error.name === "TimeoutError";
          emitError(
            denied
              ? {
                  code: "permission-denied",
                  message: "Microphone access was blocked. Allow it in your browser settings and try again.",
                  cause: error,
                }
              : timedOut
                ? {
                    code: "microphone",
                    message:
                      "The microphone didn't open. Allow the permission prompt and try again.",
                    cause: error,
                  }
                : { code: "microphone", message: "Could not open the microphone.", cause: error },
          );
          // A capture failure says nothing about the model. Marking the engine
          // "error" used to send the UI to "Reload engine" for a blocked mic and
          // made a granted permission unrecoverable until reload. The error event
          // carries the microphone problem; the engine keeps its real state and
          // must leave "loading", or direct SDK users see a stuck spinner.
          setStatus(pipeline ? "ready" : "idle");
        });

      // The session waits for this before publishing `listening`. A suspended
      // context waits for the gesture that resumes it; a permission prompt waits
      // for the user's answer. The model warms in parallel either way. Direct
      // adapter users may not await start(), so mark a capture rejection handled;
      // the error event already carries the reason.
      const ready = capture.then(() => microphone.whenRunning());
      void ready.catch(() => undefined);
      return ready;
    },
    stop() {
      if (!started) return;
      const microphone = tap;
      if (microphone?.backend === "worklet") {
        closing = true;
        void microphone.flush().then(finishStop, finishStop);
        return;
      }
      finishStop();
    },
    abort() {
      started = false;
      closing = false;
      closingFinal = null;
      lifecycle += 1;
      token += 1;
      stopCapture();
      setStatus(pipeline ? "ready" : "idle");
    },
    dispose() {
      disposed = true;
      started = false;
      closing = false;
      closingFinal = null;
      lifecycle += 1;
      token += 1;
      stopCapture();
      resultHandlers.clear();
      errorHandlers.clear();
      endHandlers.clear();
    },
    onResult(handler) {
      resultHandlers.add(handler);
      return () => resultHandlers.delete(handler);
    },
    onError(handler) {
      errorHandlers.add(handler);
      return () => errorHandlers.delete(handler);
    },
    onEnd(handler) {
      endHandlers.add(handler);
      return () => endHandlers.delete(handler);
    },
  };
}
