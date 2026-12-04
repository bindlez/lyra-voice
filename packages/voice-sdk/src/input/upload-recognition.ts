/**
 * Push-to-talk recognition for server-side models (Whisper, AssemblyAI, Deepgram...).
 *
 * Records while the button is held, then hands the audio to your `transcribe`
 * function. That function usually posts to your own backend so the API key never
 * reaches the browser:
 *
 * ```ts
 * const recognition = createUploadRecognition({
 *   transcribe: async (audio) => {
 *     const body = new FormData();
 *     body.append("file", audio, "speech.webm");
 *     const response = await fetch("/api/transcribe", { method: "POST", body });
 *     return (await response.json()).text;
 *   },
 * });
 * ```
 */

import type { RecognitionAdapter, RecognitionResult, VoiceError } from "../types";

export interface UploadRecognitionOptions {
  transcribe: (audio: Blob, context: { lang?: string; signal: AbortSignal }) => Promise<string>;
  lang?: string;
  /** Preferred recording MIME type. Defaults to the browser's best. */
  mimeType?: string;
  /** Stop automatically after this long. Default 60s. */
  maxMs?: number;
}

function supportsRecording(): boolean {
  return (
    typeof navigator !== "undefined" &&
    typeof navigator.mediaDevices?.getUserMedia === "function" &&
    typeof MediaRecorder !== "undefined"
  );
}

function pickMime(type?: string): string | undefined {
  if (type && typeof MediaRecorder !== "undefined" && MediaRecorder.isTypeSupported(type)) return type;
  const candidates = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/ogg;codecs=opus"];
  if (typeof MediaRecorder === "undefined") return undefined;
  return candidates.find((candidate) => MediaRecorder.isTypeSupported(candidate));
}

export function createUploadRecognition(options: UploadRecognitionOptions): RecognitionAdapter {
  const resultHandlers = new Set<(result: RecognitionResult) => void>();
  const errorHandlers = new Set<(error: VoiceError) => void>();
  const endHandlers = new Set<() => void>();

  let stream: MediaStream | null = null;
  let recorder: MediaRecorder | null = null;
  let chunks: Blob[] = [];
  let active = false;
  let abortController: AbortController | null = null;
  let maxTimer: ReturnType<typeof setTimeout> | null = null;

  const emitResult = (result: RecognitionResult) => {
    for (const handler of [...resultHandlers]) handler(result);
  };
  const emitError = (error: VoiceError) => {
    for (const handler of [...errorHandlers]) handler(error);
  };
  const emitEnd = () => {
    for (const handler of [...endHandlers]) handler();
  };

  const cleanup = () => {
    if (maxTimer) {
      clearTimeout(maxTimer);
      maxTimer = null;
    }
    stream?.getTracks().forEach((track) => track.stop());
    stream = null;
    recorder = null;
    chunks = [];
  };

  const finish = async () => {
    const blob = new Blob(chunks, { type: recorder?.mimeType || "audio/webm" });
    cleanup();
    if (blob.size < 512) {
      emitError({ code: "no-speech", message: "That was too short to transcribe." });
      emitEnd();
      return;
    }
    abortController = new AbortController();
    try {
      const text = await options.transcribe(blob, { lang: options.lang, signal: abortController.signal });
      if (text.trim()) emitResult({ transcript: text.trim(), isFinal: true, confidence: 1 });
    } catch (error) {
      if (!abortController.signal.aborted) {
        emitError({ code: "provider", message: "Transcription failed.", cause: error });
      }
    } finally {
      abortController = null;
      emitEnd();
    }
  };

  return {
    name: "upload-recognition",
    get available() {
      return supportsRecording();
    },
    start() {
      if (!supportsRecording()) {
        emitError({
          code: "not-supported",
          message: "Recording isn't available in this browser. Speech input needs a browser with MediaRecorder.",
        });
        return;
      }
      active = true;
      navigator.mediaDevices
        .getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } })
        .then((mediaStream) => {
          if (!active) {
            mediaStream.getTracks().forEach((track) => track.stop());
            return;
          }
          stream = mediaStream;
          chunks = [];
          const mimeType = pickMime(options.mimeType);
          const mediaRecorder = new MediaRecorder(mediaStream, mimeType ? { mimeType } : undefined);
          recorder = mediaRecorder;
          mediaRecorder.ondataavailable = (event) => {
            if (event.data && event.data.size > 0) chunks.push(event.data);
          };
          mediaRecorder.start();
          maxTimer = setTimeout(() => {
            if (active) this.stop();
          }, options.maxMs ?? 60_000);
        })
        .catch((error: unknown) => {
          active = false;
          const denied = error instanceof DOMException && error.name === "NotAllowedError";
          emitError({
            code: denied ? "permission-denied" : "microphone",
            message: denied
              ? "Microphone access was blocked. Allow it in your browser settings and try again."
              : "Could not open the microphone.",
            cause: error,
          });
          emitEnd();
        });
    },
    stop() {
      if (!active) return;
      active = false;
      const current = recorder;
      if (current && current.state !== "inactive") {
        current.onstop = () => void finish();
        current.stop();
      } else {
        void finish();
      }
    },
    abort() {
      active = false;
      abortController?.abort();
      if (recorder && recorder.state !== "inactive") recorder.stop();
      cleanup();
      emitEnd();
    },
    dispose() {
      active = false;
      abortController?.abort();
      cleanup();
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
