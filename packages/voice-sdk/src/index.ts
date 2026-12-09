/**
 * Lyra — the voice layer for your app.
 *
 * ```ts
 * import { createVoice, webSpeechRecognition } from "@lyra/voice";
 *
 * const voice = createVoice({
 *   commands: [{ id: "run", phrases: ["run", "run the code"], run: () => run() }],
 * });
 * voice.start();
 * ```
 */

export type * from "./types";

export { createVoice, VoiceSession } from "./core/session";
export { createSettingsStore, DEFAULT_SETTINGS, type SettingsStore } from "./core/settings";
export { createWakeDetector, type WakeDetector, type WakeMatch } from "./core/wake";

export { CommandRegistry, defineCommands, type CommandMatch } from "./commands/registry";
export { compilePhrase, matchPhrase, normalizeText, similarity, type CompiledPhrase, type PhraseMatch } from "./commands/phrase";
export {
  createEditorCommands,
  createTextareaBridge,
  smartInsert,
  countLines,
  getLineText,
  lineNumberAt,
  offsetOfLine,
  type EditorCommandOptions,
  type EditorSelection,
  type EditorTarget,
  type TextEditorBridge,
} from "./commands/editor";

export { createVoiceCoder, firstCheckFailure, summarizeChecks } from "./coder/controller";
export type {
  BuildContext,
  BuildFailure,
  BuildPhase,
  BuildState,
  BuildTarget,
  CheckCase,
  CheckResult,
  CheckSummary,
  CodeWriteResult,
  CodeWriter,
  SynthesisResult,
  VoiceCoder,
  VoiceCoderOptions,
  VoiceCoderPorts,
  WriteProgress,
} from "./coder/types";

export { formatDictation } from "./dictation/format";
export { toSpeakable, humanizeCode, stripMarkdown, type SpeakableOptions } from "./output/speech-text";
export { SentenceStream, splitIntoChunks, splitLong } from "./output/chunk";
export { parseNumberWords, parseOrdinal } from "./numbers";

export {
  createWebSpeechRecognition,
  webSpeechRecognition,
  type WebSpeechOptions,
  type WebSpeechRecognitionAdapter,
} from "./input/web-speech";
export { createBrowserSynthesis, browserSynthesis, type BrowserSynthesisOptions } from "./output/browser-synthesis";
export { createUploadRecognition, type UploadRecognitionOptions } from "./input/upload-recognition";
export { resampleTo16k, cleanWhisperText } from "./input/whisper-audio";
export {
  createWhisperRecognition,
  transcribeWhisperClip,
  DEFAULT_WHISPER_MODEL,
  type WhisperClipOptions,
  type WhisperOptions,
  type WhisperPipeline,
  type WhisperRecognitionAdapter,
  type WhisperStatus,
} from "./input/whisper";
export { createUrlSynthesis, urlSynthesis, type UrlSynthesisOptions } from "./output/url-synthesis";
export { MicrophoneVAD, createVAD, type VADOptions } from "./input/vad";
export { setMicrophoneDevice } from "./input/microphone";
export {
  checkMicrophone,
  describeMicFailure,
  describeMicPermission,
  listMicrophones,
  probeMicrophone,
  queryMicPermission,
  type MicDevice,
  type MicPermission,
  type MicrophoneCheck,
  type MicrophoneCheckOptions,
  type MicrophoneProbe,
} from "./input/microphone-info";
