/**
 * Public types for `@lyra/voice`.
 *
 * The SDK is deliberately split into small adapters — recognition in, synthesis out,
 * a matcher in the middle — so any piece can be swapped without touching the rest.
 */

import type { WhisperOptions } from "./input/whisper";

/** The lifecycle of a voice session. */
export type VoiceState = "idle" | "listening" | "processing" | "speaking" | "error";

/**
 * Engine-level progress for speech input — a local model downloading, say.
 * This is finer-grained than `VoiceState`, which describes the conversation.
 */
export type RecognitionStatus = "idle" | "loading" | "ready" | "listening" | "transcribing" | "error";

/**
 * How the microphone is driven.
 *
 * - `hold` — press to talk, release to send (walkie-talkie).
 * - `hands-free` — tap once, talk whenever you like, silence ends each turn.
 * - `wake` — always listening for the wake phrase, then one command.
 */
export type ListeningMode = "hold" | "hands-free" | "wake";

/** What happens to speech that isn't a command. */
export type FallbackMode = "auto" | "assistant" | "dictate" | "none";

export type VoiceErrorCode =
  | "not-supported"
  | "permission-denied"
  | "no-speech"
  | "network"
  | "aborted"
  | "recognition"
  | "synthesis"
  | "microphone"
  | "provider"
  | "language"
  | "unknown";

export interface VoiceError {
  code: VoiceErrorCode;
  message: string;
  /** The underlying exception, if any. Never shown to end users by the SDK. */
  cause?: unknown;
}

/* ------------------------------------------------------------------ *
 * Recognition (speech in)
 * ------------------------------------------------------------------ */

export interface RecognitionResult {
  transcript: string;
  isFinal: boolean;
  /** 0..1. Browsers usually only provide this for final results. */
  confidence: number;
}

export interface RecognitionStartOptions {
  /** Ask the adapter to keep producing results until `stop()`. */
  continuous: boolean;
  lang?: string;
}

/**
 * Pluggable speech-to-text. The bundled adapter uses the browser's Web Speech API;
 * `createUploadRecognition` covers server-side models such as Whisper.
 */
export interface RecognitionAdapter {
  readonly name: string;
  /** Whether the adapter can run in the current environment. */
  readonly available: boolean;
  /**
   * Open recognition. Return a promise when opening is asynchronous (a permission
   * prompt, an audio graph); the session only publishes `listening` once it
   * resolves, so a user never speaks into a microphone that is not running yet.
   */
  start(options: RecognitionStartOptions): void | Promise<void>;
  /** Stop and flush the final result. */
  stop(): void;
  /** Stop and throw away anything pending. */
  abort(): void;
  dispose?(): void;
  onResult(handler: (result: RecognitionResult) => void): () => void;
  onError(handler: (error: VoiceError) => void): () => void;
  onEnd(handler: () => void): () => void;
  /**
   * Optional: report engine progress (a model loading, a failure) so the voice
   * panel can show it. The session forwards it as its `recognition` event.
   */
  onStatus?(handler: (status: RecognitionStatus, message?: string) => void): () => void;
  /** Optional: follow the app's sensitivity setting live, for engines that support it. */
  setSensitivity?(value: number): void;
}

/* ------------------------------------------------------------------ *
 * Synthesis (speech out)
 * ------------------------------------------------------------------ */

export interface VoiceInfo {
  id: string;
  name: string;
  lang: string;
  default?: boolean;
}

export interface SpeakOptions {
  rate?: number;
  pitch?: number;
  volume?: number;
  voiceId?: string;
  lang?: string;
}

/** Pluggable text-to-speech. */
export interface SynthesisAdapter {
  readonly name: string;
  readonly available: boolean;
  /** Resolves when the utterance has finished (or was cancelled). */
  speak(text: string, options?: SpeakOptions): Promise<void>;
  /** Stop immediately and resolve any pending `speak` promise. */
  cancel(): void;
  voices(): VoiceInfo[];
  dispose?(): void;
}

/* ------------------------------------------------------------------ *
 * Commands
 * ------------------------------------------------------------------ */

export interface VoiceSettings {
  mode: ListeningMode;
  lang: string;
  rate: number;
  pitch: number;
  volume: number;
  voiceId: string;
  speakReplies: boolean;
  bargeIn: boolean;
  /** 0..1 — higher picks up quieter speech. */
  sensitivity: number;
  /** When true, unmatched speech is formatted and emitted as dictation. */
  dictationMode: boolean;
}

export interface CommandContext {
  transcript: string;
  state: VoiceState;
  mode: ListeningMode;
  settings: VoiceSettings;
  /** Arbitrary app context from `config.data`. */
  data: Record<string, unknown>;
}

export interface VoiceCommandMatch {
  id: string;
  phrase: string;
  slots: Record<string, string>;
  score: number;
}

export interface DispatchOptions {
  /**
   * Speech gets dictation cleanup (spoken punctuation and numbers). Typed text
   * is kept literal, so `const api = 1;` stays code instead of becoming `API`.
   */
  source?: "voice" | "typed";
  /**
   * Resolve commands only. Unmatched text is ignored instead of becoming
   * dictation or an assistant turn — for UIs that must never edit by accident.
   */
  commandsOnly?: boolean;
}

/** The slice of the voice client handed to commands. */
export interface VoiceFacade {
  speak(text: string): Promise<void>;
  stopSpeaking(): void;
  dispatch(text: string, options?: DispatchOptions): Promise<TurnResult>;
  start(): void;
  stop(): void;
  cancel(): void;
  getState(): VoiceState;
  getMode(): ListeningMode;
  readonly settings: VoiceSettings;
  updateSettings(patch: Partial<VoiceSettings>): void;
}

export interface CommandRunArgs {
  slots: Record<string, string>;
  transcript: string;
  /** The phrase template that matched, e.g. `go to line {line:number}`. */
  phrase: string;
  score: number;
  command: CommandDefinition;
  voice: VoiceFacade;
}

export interface CommandDefinition {
  id: string;
  /**
   * Phrase templates. Everything in `{}` is a slot:
   * `"go to line {line:number}"`, `"insert {text:rest}"`, `"load {name:word}"`.
   * Bare `{name}` means "the rest of the sentence".
   */
  phrases: string[];
  label?: string;
  description?: string;
  group?: string;
  /** An example someone can actually say — used by the built-in hint list. */
  example?: string;
  /** Higher wins when two commands score closely. */
  priority?: number;
  /** Hide or disable the command based on app state. */
  when?: (context: CommandContext) => boolean;
  run: (args: CommandRunArgs) => void | Promise<void>;
  /** Optional spoken confirmation after the command runs. */
  reply?: string | ((args: CommandRunArgs) => string | void);
}

export interface CommandAlternative {
  id: string;
  score: number;
  phrase: string;
}

export interface CommandHint {
  id: string;
  label: string;
  description?: string;
  group: string;
  example: string;
  phrases: string[];
}

export type TurnKind = "command" | "dictation" | "assistant" | "wake" | "ignored";

export interface TurnResult {
  kind: TurnKind;
  transcript: string;
  /** Command id, formatted dictation, or assistant reply — depending on `kind`. */
  text?: string;
  commandId?: string;
  slots?: Record<string, string>;
  score?: number;
  reason?: string;
}

/* ------------------------------------------------------------------ *
 * Assistant
 * ------------------------------------------------------------------ */

export interface ChatTurn {
  role: "user" | "assistant";
  text: string;
}

export interface AssistantContext {
  transcript: string;
  history: ChatTurn[];
  data: Record<string, unknown>;
  voice: VoiceFacade;
  signal: AbortSignal;
}

/**
 * Anything that can answer a turn: a string, or an async iterable of text chunks
 * (tokens, words, sentences) which are spoken as they stream in.
 */
export type AssistantHandler = (
  context: AssistantContext,
) => string | AsyncIterable<string> | Promise<string | AsyncIterable<string>>;

/* ------------------------------------------------------------------ *
 * Dictation
 * ------------------------------------------------------------------ */

export interface DictationRule {
  from: string;
  to: string;
  /** Match only when this is a standalone phrase. Defaults to true. */
  wholeWord?: boolean;
}

export interface DictationConfig {
  /** Turn "comma", "new line" into punctuation. Default true. */
  punctuation?: boolean;
  /** Code-friendly symbols, spacing and identifier casing. Default false. */
  code?: boolean;
  /** Capitalize sentence starts. Default `!code`. */
  capitalize?: boolean;
  /** Strip "um", "uh", "erm". Default false. */
  removeFillers?: boolean;
  /** Vocabulary and corrections, e.g. `"type script" -> "TypeScript"`. */
  dictionary?: Record<string, string> | DictationRule[];
  /** Extra symbol phrases merged over the defaults. */
  symbols?: Record<string, string>;
}

/* ------------------------------------------------------------------ *
 * Voice activity detection
 * ------------------------------------------------------------------ */

export interface VADConfig {
  /** 0..1, higher is more sensitive. */
  sensitivity: number;
  minSpeechMs: number;
  silenceMs: number;
}

/* ------------------------------------------------------------------ *
 * Events
 * ------------------------------------------------------------------ */

export interface VoiceEventMap {
  state: { state: VoiceState; previous: VoiceState };
  mode: { mode: ListeningMode };
  /** Microphone loudness for meters and orbs. ~30-60 events/sec. */
  level: { level: number; speaking: boolean };
  /** Live, not-yet-final text. Empty string when the user stops. */
  partial: { text: string };
  /** A final utterance, before routing. */
  transcript: { text: string; confidence: number };
  command: {
    id: string;
    phrase: string;
    transcript: string;
    slots: Record<string, string>;
    score: number;
    alternatives: CommandAlternative[];
  };
  dictation: { text: string; raw: string; source: "voice" | "typed" };
  /** Assistant output. `final` marks the end of the reply. */
  reply: { text: string; final: boolean };
  turn: { result: TurnResult };
  /** Speech-engine progress and problems, e.g. an on-device model loading. */
  recognition: { status: RecognitionStatus; message?: string };
  settings: { settings: VoiceSettings };
  wake: { phrase: string; transcript: string };
  error: VoiceError;
}

export type VoiceEventHandlers = {
  [K in keyof VoiceEventMap]?: (payload: VoiceEventMap[K]) => void;
};

/* ------------------------------------------------------------------ *
 * Config
 * ------------------------------------------------------------------ */

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem?(key: string): void;
}

export interface VoiceConfig {
  /** Defaults to on-device Whisper. `false` disables voice input (dispatch still works). */
  recognition?: RecognitionAdapter | false | null;
  /**
   * Options for the default on-device Whisper recogniser: model, device, language,
   * `onStatus`, timing. Set `false` to use the browser's Web Speech API instead.
   * Ignored when `recognition` is provided.
   */
  whisper?: WhisperOptions | false;
  /** Defaults to the browser speech synthesis adapter. `false` mutes the SDK. */
  synthesis?: SynthesisAdapter | false | null;
  /** Voice activity detection for level meters and wake gating. Default true. */
  vad?: boolean | Partial<VADConfig>;
  commands?: CommandDefinition[];
  assistant?: AssistantHandler;
  /** Formatting for dictation. `true` enables code-friendly formatting. */
  dictation?: DictationConfig | boolean;
  /** Phrase(s) that arm a `wake` session, e.g. `"hey lyra"`. */
  wakeWord?: string | string[];
  fallback?: FallbackMode;
  mode?: ListeningMode;
  lang?: string;
  speakReplies?: boolean;
  bargeIn?: boolean;
  /**
   * Phrases that may interrupt the assistant even if they echo its own speech.
   * Defaults to stop, stop talking, cancel, quiet, be quiet and never mind.
   */
  interruptPhrases?: string[];
  /** Silence after a final result before the turn is sent. Default 420ms. */
  autoSubmitMs?: number;
  /** Minimum matcher confidence, 0..1. Default 0.72. */
  commandThreshold?: number;
  /** Turns of assistant memory to keep. Default 12. */
  historyLimit?: number;
  /** Initial user settings (persisted values win). */
  settings?: Partial<VoiceSettings>;
  /** Where to persist settings. Defaults to localStorage. `false` disables. */
  storage?: StorageLike | false | null;
  /** Extra context passed to commands and the assistant. */
  data?: () => Record<string, unknown>;
  on?: VoiceEventHandlers;
}
