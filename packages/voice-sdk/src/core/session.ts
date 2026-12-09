/**
 * The voice session: the thing that turns microphone events into turns.
 *
 * Responsibilities:
 *  - own the recognition adapter lifecycle (including browser restarts)
 *  - debounce finals into complete utterances
 *  - route an utterance to a command, the assistant, or dictation
 *  - stream assistant text into sentence-sized speech
 *  - handle barge-in, wake words and push-to-talk
 */

import { CommandRegistry } from "../commands/registry";
import { formatDictation } from "../dictation/format";
import { Emitter } from "../events";
import { MicrophoneVAD } from "../input/vad";
import { createWebSpeechRecognition } from "../input/web-speech";
import { DEFAULT_WHISPER_MODEL, createWhisperRecognition } from "../input/whisper";
import { createBrowserSynthesis } from "../output/browser-synthesis";
import { SentenceStream } from "../output/chunk";
import { toSpeakable } from "../output/speech-text";
import type {
  AssistantContext,
  ChatTurn,
  CommandContext,
  DictationConfig,
  DispatchOptions,
  ListeningMode,
  RecognitionAdapter,
  RecognitionResult,
  RecognitionStatus,
  SynthesisAdapter,
  TurnResult,
  VoiceCommandMatch,
  VoiceConfig,
  VoiceError,
  VoiceEventHandlers,
  VoiceEventMap,
  VoiceFacade,
  VoiceSettings,
  VoiceState,
} from "../types";
import { createSettingsStore, type SettingsStore } from "./settings";
import { SpeechQueue } from "./speech-queue";
import { createWakeDetector, type WakeDetector } from "./wake";

const WAKE_ARM_TIMEOUT_MS = 12_000;
const RESTART_DELAY_MS = 320;

function lastWords(text: string, count: number): string[] {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s']/gu, " ")
    .split(/\s+/)
    .filter(Boolean)
    .slice(-count);
}

function resolveVAD(
  config: VoiceConfig["vad"],
  handlers: { onLevel: (level: number, speaking: boolean) => void },
): MicrophoneVAD | null {
  if (config === false || typeof window === "undefined") return null;
  const options = typeof config === "object" ? config : {};
  const vad = new MicrophoneVAD({
    sensitivity: options.sensitivity,
    minSpeechMs: options.minSpeechMs,
    silenceMs: options.silenceMs,
    onLevel: (level, speaking) => handlers.onLevel(level, speaking),
  });
  return vad.supported ? vad : null;
}

const DEFAULT_INTERRUPT_PHRASES = [
  "stop",
  "stop talking",
  "cancel",
  "quiet",
  "be quiet",
  "never mind",
];

/** How long after speech ends a late echo final is still ignored. */
const ECHO_TAIL_MS = 4_000;
/** While a sentence is playing, keep the guard armed for its whole duration. */
const ECHO_SPEECH_MS = 60_000;
/** Window for dropping the same final result arriving twice. */
const DUPLICATE_FINAL_MS = 1_200;

function normalizePhrase(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export class VoiceSession implements VoiceFacade {
  readonly commands: CommandRegistry;
  private readonly config: VoiceConfig;
  private readonly emitter = new Emitter<VoiceEventMap>();
  private readonly recognition: RecognitionAdapter | null;
  private readonly synthesis: SynthesisAdapter | null;
  private readonly vad: MicrophoneVAD | null;
  private readonly wake: WakeDetector | null;
  private readonly settingsStore: SettingsStore;
  private readonly queue: SpeechQueue;
  private readonly facade: VoiceFacade;
  private readonly unsubscribe: Array<() => void> = [];
  private readonly turnControllers = new Set<AbortController>();
  private readonly interruptPhrases: string[];
  /** Whether the built-in Whisper adapter is in use, and whether it is English-only. */
  private readonly whisperEnglishOnly: boolean;

  private recognitionState: RecognitionStatus = "idle";
  private recognitionMessage: string | undefined;

  private state: VoiceState = "idle";
  private micOn = false;
  /** Every start gets a generation; a late promise from an old one must not win. */
  private startAttempt = 0;
  private wakeArmed = false;
  private turnActive = false;
  private buffer = "";
  private partialText = "";
  private history: ChatTurn[] = [];
  /** Every word the assistant has said recently, not just the current sentence. */
  private spokenWords: string[] = [];
  /** Echoes can reach the recogniser just after speech ends; keep the guard armed. */
  private spokenUntil = 0;
  private lastFinalText = "";
  private lastFinalAt = 0;
  private lastConfidence = 0.9;
  private disposed = false;

  private commitTimer: ReturnType<typeof setTimeout> | null = null;
  private restartTimer: ReturnType<typeof setTimeout> | null = null;
  private releaseTimer: ReturnType<typeof setTimeout> | null = null;
  private wakeTimer: ReturnType<typeof setTimeout> | null = null;
  private releasePending = false;

  constructor(config: VoiceConfig = {}) {
    this.config = config;

    this.settingsStore = createSettingsStore({
      defaults: {
        mode: config.mode ?? "hands-free",
        lang: config.lang ?? "en-US",
        speakReplies: config.speakReplies ?? true,
        bargeIn: config.bargeIn ?? true,
        sensitivity: typeof config.vad === "object" ? config.vad.sensitivity : undefined,
        ...config.settings,
      },
      storage: config.storage === false || config.storage === null ? null : config.storage,
    });

    this.commands = new CommandRegistry(config.commands ?? []);
    // Whisper is the default: the demo's experience out of the box. `whisper: false`
    // opts back into the browser's recogniser, and an explicit adapter always wins.
    const whisperOptions = config.whisper === false ? null : (config.whisper ?? {});
    this.whisperEnglishOnly = Boolean(
      !config.recognition &&
        whisperOptions &&
        !whisperOptions.language &&
        /\.en$/i.test(whisperOptions.model ?? DEFAULT_WHISPER_MODEL),
    );
    this.recognition =
      config.recognition === false || config.recognition === null
        ? null
        : (config.recognition ??
          (whisperOptions
            ? createWhisperRecognition({
                ...whisperOptions,
                onStatus: (status, message) => {
                  this.setRecognitionStatus(status, message);
                  whisperOptions.onStatus?.(status, message);
                },
              })
            : createWebSpeechRecognition({ lang: this.settings.lang })));
    // A custom adapter (the playground's engine picker, say) can report model
    // progress too; the voice panel reads every engine through this one channel.
    const adapterStatus = this.recognition?.onStatus?.((status, message) => {
      this.setRecognitionStatus(status, message);
    });
    if (adapterStatus) this.unsubscribe.push(adapterStatus);
    // The settings slider tunes the default engine live, not only on restart.
    this.recognition?.setSensitivity?.(this.settings.sensitivity);
    this.synthesis =
      config.synthesis === false || config.synthesis === null
        ? null
        : (config.synthesis ?? createBrowserSynthesis());
    this.wake = createWakeDetector(config.wakeWord);
    this.interruptPhrases = (config.interruptPhrases ?? DEFAULT_INTERRUPT_PHRASES)
      .map(normalizePhrase)
      .filter(Boolean);
    this.vad = resolveVAD(config.vad, {
      onLevel: (level, speaking) => this.emitter.emit("level", { level, speaking }),
    });

    this.queue = new SpeechQueue(this.synthesis, {
      transform: (text) => toSpeakable(text),
      speakOptions: () => ({
        rate: this.settings.rate,
        pitch: this.settings.pitch,
        volume: this.settings.volume,
        voiceId: this.settings.voiceId || undefined,
        lang: this.settings.lang,
      }),
      enabled: () => this.settings.speakReplies,
      onUtterance: (text) => {
        // Append instead of replacing: a reply is spoken sentence by sentence,
        // and the mic can hear sentence one while sentence two is playing.
        this.spokenWords = [...this.spokenWords, ...lastWords(text, 60)].slice(-200);
        this.spokenUntil = Date.now() + ECHO_SPEECH_MS;
      },
      onStart: () => this.setState("speaking"),
      onIdle: () => {
        this.spokenUntil = Date.now() + ECHO_TAIL_MS;
        this.settle();
      },
    });

    const self = this;
    this.facade = {
      speak: (text) => this.speak(text),
      stopSpeaking: () => this.stopSpeaking(),
      dispatch: (text, options) => this.dispatch(text, options),
      start: () => this.start(),
      stop: () => this.stop(),
      cancel: () => this.cancel(),
      getState: () => this.state,
      getMode: () => this.settings.mode,
      get settings() {
        return self.settingsStore.all();
      },
      updateSettings: (patch) => this.updateSettings(patch),
    };

    this.bindRecognition();
    this.bindConfigHandlers(config.on);

    let previous = this.settingsStore.all();
    this.settingsStore.subscribe(() => {
      const next = this.settingsStore.all();
      if (next.mode !== previous.mode) this.emitter.emit("mode", { mode: next.mode });
      if (next.sensitivity !== previous.sensitivity) {
        this.vad?.setSensitivity(next.sensitivity);
        this.recognition?.setSensitivity?.(next.sensitivity);
      }
      // Muting replies silences the queue but lets the text keep streaming.
      if (next.speakReplies === false && previous.speakReplies) this.queue.clear();
      previous = next;
      this.emitter.emit("settings", { settings: next });
      // Hold mode is walkie-talkie: don't leave the mic open when switching into it.
      if (next.mode === "hold" && this.micOn) this.stop();
    });
    this.vad?.setSensitivity(this.settings.sensitivity);
  }

  /* ---------------------------------------------------------------- *
   * Public API
   * ---------------------------------------------------------------- */

  get supported(): boolean {
    return Boolean(this.recognition?.available);
  }

  get synthesisSupported(): boolean {
    return Boolean(this.synthesis?.available);
  }

  get settings(): VoiceSettings {
    return this.settingsStore.all();
  }

  get listening(): boolean {
    return this.micOn;
  }

  /**
   * Engine-level status: a model loading, a transcription running, a failure.
   * Also emitted as the `recognition` event.
   */
  get recognitionStatus(): { status: RecognitionStatus; message?: string } {
    return { status: this.recognitionState, message: this.recognitionMessage };
  }

  on<K extends keyof VoiceEventMap>(event: K, handler: (payload: VoiceEventMap[K]) => void): () => void {
    return this.emitter.on(event, handler);
  }

  once<K extends keyof VoiceEventMap>(event: K, handler: (payload: VoiceEventMap[K]) => void): () => void {
    return this.emitter.once(event, handler);
  }

  getState(): VoiceState {
    return this.state;
  }

  getMode(): ListeningMode {
    return this.settings.mode;
  }

  getHistory(): ChatTurn[] {
    return [...this.history];
  }

  /** Voices offered by the synthesis adapter (empty for URL-based providers). */
  voices() {
    return this.synthesis?.voices() ?? [];
  }

  resetSettings(): void {
    this.settingsStore.reset();
  }

  /** Open the microphone in the current mode. */
  start(mode?: ListeningMode): void {
    if (this.disposed) return;
    if (mode) this.setMode(mode);
    // Tapping the mic while the assistant talks should interrupt it.
    if (this.queue.busy) this.stopSpeaking();

    if (!this.recognition) {
      this.fail({ code: "not-supported", message: "Voice input is disabled in this configuration." });
      return;
    }
    if (!this.recognition.available) {
      this.fail({
        code: "not-supported",
        message: "Speech input isn't available in this browser. You can still type commands.",
      });
      return;
    }
    const language = this.languageProblem();
    if (language) {
      this.fail(language);
      return;
    }

    this.micOn = true;
    this.wakeArmed = false;
    this.openMicrophone();
  }

  /** Close the microphone. Pending speech is discarded. */
  stop(): void {
    this.startAttempt += 1;
    this.micOn = false;
    this.wakeArmed = false;
    this.buffer = "";
    this.partialText = "";
    this.releasePending = false;
    this.clearTimers();
    this.recognition?.abort();
    this.vad?.stop();
    this.emitter.emit("partial", { text: "" });
    this.settle();
  }

  toggle(): void {
    if (this.micOn) this.stop();
    else this.start();
  }

  /** Push-to-talk press. Also usable from `hold` mode's pointer handlers. */
  press(): void {
    if (this.disposed) return;
    if (this.state === "speaking" || this.queue.busy) this.stopSpeaking();
    if (this.micOn) return;
    if (!this.recognition?.available) {
      this.fail({
        code: "not-supported",
        message: "Speech input isn't available in this browser. You can still type commands.",
      });
      return;
    }
    const language = this.languageProblem();
    if (language) {
      this.fail(language);
      return;
    }
    this.releasePending = false;
    this.micOn = true;
    this.openMicrophone();
  }

  /** Push-to-talk release: flush the final result, then send the turn. */
  release(): void {
    if (!this.micOn) return;
    this.micOn = false;
    this.releasePending = true;
    this.recognition?.stop();
    this.clearTimer("release");
    // Safety net for adapters that never emit `end`.
    this.releaseTimer = setTimeout(() => this.finishRelease(), 6000);
  }

  /** Abort the current utterance and any speech. Listening continues if it was on. */
  cancel(): void {
    this.buffer = "";
    this.partialText = "";
    this.releasePending = false;
    this.clearTimers();
    this.emitter.emit("partial", { text: "" });
    this.stopSpeaking();
    this.recognition?.abort();
    if (this.micOn) {
      this.restartTimer = setTimeout(() => this.startRecognition(), RESTART_DELAY_MS);
      this.setState("listening");
    } else {
      this.setState("idle");
    }
  }

  setMode(mode: ListeningMode): void {
    if (this.settings.mode === mode) return;
    if (mode === "wake") this.wakeArmed = false;
    this.settingsStore.set("mode", mode);
  }

  updateSettings(patch: Partial<VoiceSettings>): void {
    this.settingsStore.update(patch);
  }

  /** Speak a standalone line. Resolves when speaking finishes. */
  async speak(text: string): Promise<void> {
    this.queue.say(text);
    await this.queue.whenIdle();
  }

  /**
   * Ask the assistant directly, bypassing commands and dictation. This is for an
   * explicit “what's next” action that must reach the model even in Edit mode.
   */
  async ask(text: string): Promise<TurnResult> {
    const raw = text.trim();
    if (!raw) return { kind: "ignored", transcript: "", reason: "empty" };

    this.emitter.emit("transcript", { text: raw, confidence: this.lastConfidence });
    if (this.state === "speaking" || this.queue.busy) this.stopSpeaking();
    const reply = await this.runAssistant(raw);
    const result: TurnResult = { kind: "assistant", transcript: raw, text: reply };
    this.emitter.emit("turn", { result });
    return result;
  }

  /**
   * Stop speaking and abort any assistant turn that is still generating. Without
   * the abort, a streaming model would simply queue the next sentence again.
   */
  stopSpeaking(): void {
    this.queue.clear();
    if (this.spokenWords.length) this.spokenUntil = Date.now() + ECHO_TAIL_MS;
    for (const controller of this.turnControllers) controller.abort();
    this.turnControllers.clear();
    this.settle();
  }

  /**
   * Resolve text to the command the session would run right now, including the
   * command's `when` gate. Pure: no events, no speech and no state changes, so a
   * UI can show whether a command is available before it runs it.
   */
  match(text: string): VoiceCommandMatch | null {
    const raw = text.trim();
    if (!raw) return null;
    const match = this.commands.match(
      raw,
      this.commandContext(raw),
      this.config.commandThreshold ?? 0.72,
    );
    return match
      ? { id: match.command.id, phrase: match.phrase, slots: match.slots, score: match.score }
      : null;
  }

  /**
   * Route text through the exact same pipeline as speech. Perfect for the
   * "type a command" fallback, tests, and keyboard shortcuts.
   */
  async dispatch(text: string, options: DispatchOptions = {}): Promise<TurnResult> {
    const raw = text.trim();
    if (!raw) return { kind: "ignored", transcript: "", reason: "empty" };

    this.emitter.emit("transcript", { text: raw, confidence: this.lastConfidence });
    if (this.state === "speaking" || this.queue.busy) this.stopSpeaking();

    const match = this.commands.match(raw, this.commandContext(raw), this.config.commandThreshold ?? 0.72);
    if (match) {
      this.emitter.emit("command", {
        id: match.command.id,
        phrase: match.phrase,
        transcript: raw,
        slots: match.slots,
        score: match.score,
        alternatives: match.alternatives,
      });
      const args = {
        slots: match.slots,
        transcript: raw,
        phrase: match.phrase,
        score: match.score,
        command: match.command,
        voice: this.facade,
      };
      try {
        await match.command.run(args);
        const reply = typeof match.command.reply === "function" ? match.command.reply(args) : match.command.reply;
        if (reply) this.queue.say(reply);
      } catch (error) {
        this.fail({
          code: "unknown",
          message: `The "${match.command.id}" command failed.`,
          cause: error,
        });
      }
      const result: TurnResult = {
        kind: "command",
        transcript: raw,
        text: raw,
        commandId: match.command.id,
        slots: match.slots,
        score: match.score,
      };
      this.emitter.emit("turn", { result });
      return result;
    }

    if (options.commandsOnly) {
      const result: TurnResult = {
        kind: "ignored",
        transcript: raw,
        reason: "no matching command",
      };
      this.emitter.emit("turn", { result });
      return result;
    }

    const fallback = this.fallbackMode();
    if (fallback === "assistant" && this.config.assistant) {
      const reply = await this.runAssistant(raw);
      const result: TurnResult = { kind: "assistant", transcript: raw, text: reply };
      this.emitter.emit("turn", { result });
      return result;
    }

    if (fallback === "none") {
      const result: TurnResult = { kind: "ignored", transcript: raw, reason: "no matching command" };
      this.emitter.emit("turn", { result });
      return result;
    }

    const typed = options.source === "typed";
    const dictated = typed ? raw : formatDictation(raw, this.dictationConfig());
    this.emitter.emit("dictation", { text: dictated, raw, source: typed ? "typed" : "voice" });
    const result: TurnResult = { kind: "dictation", transcript: raw, text: dictated };
    this.emitter.emit("turn", { result });
    return result;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.startAttempt += 1;
    this.micOn = false;
    for (const controller of this.turnControllers) controller.abort();
    this.turnControllers.clear();
    this.clearTimers();
    for (const off of this.unsubscribe) off();
    this.unsubscribe.length = 0;
    this.recognition?.dispose?.();
    this.synthesis?.dispose?.();
    this.vad?.stop();
    this.queue.clear();
    this.emitter.clear();
  }

  /* ---------------------------------------------------------------- *
   * Recognition plumbing
   * ---------------------------------------------------------------- */

  private bindRecognition(): void {
    if (!this.recognition) return;
    this.unsubscribe.push(
      this.recognition.onResult((result) => this.handleResult(result)),
      this.recognition.onError((error) => this.handleRecognitionError(error)),
      this.recognition.onEnd(() => this.handleRecognitionEnd()),
    );
  }

  private bindConfigHandlers(handlers: VoiceEventHandlers | undefined): void {
    if (!handlers) return;
    if (handlers.state) this.unsubscribe.push(this.emitter.on("state", handlers.state));
    if (handlers.mode) this.unsubscribe.push(this.emitter.on("mode", handlers.mode));
    if (handlers.level) this.unsubscribe.push(this.emitter.on("level", handlers.level));
    if (handlers.partial) this.unsubscribe.push(this.emitter.on("partial", handlers.partial));
    if (handlers.transcript) this.unsubscribe.push(this.emitter.on("transcript", handlers.transcript));
    if (handlers.command) this.unsubscribe.push(this.emitter.on("command", handlers.command));
    if (handlers.dictation) this.unsubscribe.push(this.emitter.on("dictation", handlers.dictation));
    if (handlers.reply) this.unsubscribe.push(this.emitter.on("reply", handlers.reply));
    if (handlers.turn) this.unsubscribe.push(this.emitter.on("turn", handlers.turn));
    if (handlers.recognition) this.unsubscribe.push(this.emitter.on("recognition", handlers.recognition));
    if (handlers.wake) this.unsubscribe.push(this.emitter.on("wake", handlers.wake));
    if (handlers.error) this.unsubscribe.push(this.emitter.on("error", handlers.error));
    if (handlers.settings) this.unsubscribe.push(this.emitter.on("settings", handlers.settings));
  }

  private startRecognition(): void {
    if (!this.recognition || !this.micOn || this.disposed) return;
    this.clearTimer("restart");
    const attempt = ++this.startAttempt;
    // Some adapters fail their start synchronously (a provider or language error)
    // and return void. Catch that error during this call so a later `listening`
    // transition cannot paint over it.
    let failed = false;
    const stopWatching = this.emitter.on("error", (error) => {
      if (error.code !== "no-speech" && error.code !== "aborted") failed = true;
    });
    let starting: void | Promise<void> = undefined;
    try {
      starting = this.recognition.start({ continuous: true, lang: this.settings.lang });
    } catch {
      failed = true;
    } finally {
      stopWatching();
    }
    if (failed) {
      this.micOn = false;
      this.wakeArmed = false;
      this.releasePending = false;
      this.buffer = "";
      this.partialText = "";
      this.vad?.stop();
      this.emitter.emit("partial", { text: "" });
      if (this.state !== "error") this.fail({ code: "unknown", message: "Speech recognition couldn't start." });
      return;
    }
    if (!starting) {
      // Older adapters open synchronously.
      if (this.micOn && attempt === this.startAttempt && this.state !== "error") {
        this.setState("listening");
      }
      return;
    }
    // Opening a permission prompt or an AudioContext is asynchronous. Keep the
    // session out of `listening` until the microphone is actually running, so
    // nobody speaks into a capture graph that doesn't exist yet and loses the
    // first words. The adapter's status line says "Opening the microphone…".
    void starting.then(
      () => {
        if (!this.disposed && this.micOn && attempt === this.startAttempt && this.state !== "error") {
          this.setState("listening");
        }
      },
      () => {
        // The adapter already emitted the reason. Close this attempt's mic so a
        // failed open cannot leave the orb claiming the microphone is on.
        if (this.disposed || attempt !== this.startAttempt) return;
        this.micOn = false;
        this.wakeArmed = false;
        this.releasePending = false;
        this.buffer = "";
        this.partialText = "";
        this.vad?.stop();
        this.emitter.emit("partial", { text: "" });
      },
    );
  }

  private openMicrophone(): void {
    this.buffer = "";
    this.partialText = "";
    this.lastFinalText = "";
    this.lastFinalAt = 0;
    // `startRecognition` moves to `listening` when capture is ready (synchronously
    // for adapters that do not return a promise). Until then the orb stays idle and
    // the recognition status explains that the microphone is opening.
    this.setState("idle");
    this.startVAD();
    this.startRecognition();
  }

  private handleResult(result: RecognitionResult): void {
    if (this.disposed) return;
    // Results can land after `stop()`. Never act on speech the user has ended.
    if (!this.micOn && !this.releasePending) return;
    const text = result.transcript.trim();
    if (!text) return;
    this.lastConfidence = result.confidence;

    // Identical finals are common when continuous recognition restarts. Run the
    // same command once, not twice.
    if (result.isFinal) {
      const normalized = normalizePhrase(text);
      if (
        normalized &&
        normalized === this.lastFinalText &&
        Date.now() - this.lastFinalAt < DUPLICATE_FINAL_MS
      ) {
        return;
      }
      this.lastFinalText = normalized;
      this.lastFinalAt = Date.now();
    }

    const interrupt = this.isInterruptPhrase(text);
    const speaking = this.state === "speaking" || this.queue.busy;
    // Match with the state the command will see after a barge-in.
    const command = this.commands.match(
      text,
      { ...this.commandContext(text), state: "listening" },
      this.config.commandThreshold,
    );
    // The assistant must never hear itself. Compare against the whole recent
    // reply, not just the sentence that happens to be playing (the echo loop).
    // While it speaks, echoed commands are dropped too; once it stops, a command
    // it just suggested ("say run the code") is a real request, not an echo.
    if (this.looksLikeEcho(text) && !interrupt && !(command && !speaking)) return;

    // 1. Barge-in. While it speaks, only a command or an interrupt phrase may
    // cut in; ambient speech and echoes must not start new turns.
    if (speaking) {
      if (!this.settings.bargeIn) return;
      if (!result.isFinal) return;
      if (!interrupt && !command) return;
      this.bargeIn();
      // A bare "stop" with no matching command just silences the assistant.
      if (interrupt && !command) return;
    }

    // 2. Wake word gating. The phrase can arrive in an interim and be repeated
    // in the final, so the detector runs on both while armed.
    if (this.settings.mode === "wake" && this.wake && this.handleWakeResult(text, result)) return;

    // 3. Normal turn accumulation.
    if (result.isFinal) {
      this.buffer = `${this.buffer} ${text}`.trim();
      this.partialText = "";
      this.emitter.emit("partial", { text: this.buffer });

      if (this.releasePending) {
        this.clearTimer("release");
        this.releaseTimer = setTimeout(() => this.finishRelease(), 220);
        return;
      }
      if (this.settings.mode === "hold") return;
      this.scheduleCommit();
    } else {
      this.partialText = text;
      this.emitter.emit("partial", { text: `${this.buffer} ${text}`.trim() });
    }
  }

  /**
   * Returns true when the result was consumed by wake-word handling.
   * Arm on an interim that contains the phrase, then strip the phrase from the
   * final that repeats it; a command may also arrive without the phrase once armed.
   */
  private handleWakeResult(text: string, result: RecognitionResult): boolean {
    const wake = this.wake;
    if (!wake) return false;
    const detected = wake.detect(text);

    if (!result.isFinal) {
      if (!this.wakeArmed) {
        if (!detected) {
          this.emitter.emit("partial", { text: "" });
          return true;
        }
        this.armWake();
        this.emitter.emit("wake", { phrase: detected.phrase, transcript: text });
      }
      this.partialText = detected ? detected.remainder : text;
      this.emitter.emit("partial", { text: `${this.buffer} ${this.partialText}`.trim() });
      return true;
    }

    if (detected) {
      if (!this.wakeArmed) {
        this.armWake();
        this.emitter.emit("wake", { phrase: detected.phrase, transcript: text });
      }
      if (!detected.remainder) {
        // Just the wake phrase — stay armed for the next thing said.
        this.partialText = "";
        this.emitter.emit("partial", { text: this.buffer });
        return true;
      }
      this.disarmWake();
      this.buffer = `${this.buffer} ${detected.remainder}`.trim();
      this.partialText = "";
      this.emitter.emit("partial", { text: this.buffer });
      this.scheduleCommit();
      return true;
    }

    if (!this.wakeArmed) return true;
    // Armed earlier (or by an interim) but the final dropped the phrase.
    this.disarmWake();
    this.buffer = `${this.buffer} ${text}`.trim();
    this.partialText = "";
    this.emitter.emit("partial", { text: this.buffer });
    this.scheduleCommit();
    return true;
  }

  private armWake(): void {
    this.wakeArmed = true;
    this.clearTimer("wake");
    this.wakeTimer = setTimeout(() => {
      this.wakeArmed = false;
    }, WAKE_ARM_TIMEOUT_MS);
  }

  private disarmWake(): void {
    this.wakeArmed = false;
    this.clearTimer("wake");
  }

  private handleRecognitionError(error: VoiceError): void {
    if (error.code === "no-speech" || error.code === "aborted") return;
    // A blocked or unsupported microphone is closed *before* the error state is
    // emitted: UI reacts to the state event and reads `listening` at that moment.
    // Emitting first left the orb and the status pill claiming the mic was on
    // after the session had already given up on it.
    if (error.code === "permission-denied" || error.code === "not-supported") {
      this.micOn = false;
      this.wakeArmed = false;
      this.releasePending = false;
      this.buffer = "";
      this.partialText = "";
      this.clearTimers();
      this.recognition?.abort();
      this.vad?.stop();
      this.emitter.emit("partial", { text: "" });
    }
    this.fail(error);
  }

  private handleRecognitionEnd(): void {
    if (this.disposed) return;
    if (this.releasePending) {
      this.finishRelease();
      return;
    }
    if (!this.micOn) return;
    // Browsers end recognition after silence; keep hands-free listening alive.
    this.clearTimer("restart");
    this.restartTimer = setTimeout(() => {
      if (this.micOn && !this.disposed) this.startRecognition();
    }, RESTART_DELAY_MS);
  }

  private scheduleCommit(): void {
    this.clearTimer("commit");
    this.commitTimer = setTimeout(() => {
      this.commitTimer = null;
      void this.commit();
    }, this.config.autoSubmitMs ?? 420);
  }

  private async commit(): Promise<void> {
    this.clearTimer("commit");
    if (this.turnActive || this.disposed) return;

    const text = `${this.buffer} ${this.partialText}`.trim();
    this.buffer = "";
    this.partialText = "";
    this.emitter.emit("partial", { text: "" });

    if (!text) {
      this.settle();
      return;
    }

    this.turnActive = true;
    this.setState("processing");
    try {
      await this.dispatch(text);
    } finally {
      this.turnActive = false;
    }
    this.settle();

    // Speech that arrived while the turn was running gets its own turn.
    if (this.buffer.trim() && !this.releasePending) this.scheduleCommit();
  }

  private finishRelease(): void {
    if (!this.releasePending) return;
    this.releasePending = false;
    this.clearTimer("release");
    this.vad?.stop();
    void this.commit();
  }

  private bargeIn(): void {
    this.stopSpeaking();
    this.turnActive = false;
    this.buffer = "";
    this.partialText = "";
    this.emitter.emit("partial", { text: "" });
    this.setState("listening");
  }

  private looksLikeEcho(text: string): boolean {
    if (!this.spokenWords.length) return false;
    if (Date.now() > this.spokenUntil) return false;
    const words = lastWords(text, 12);
    if (!words.length) return false;
    const spoken = new Set(this.spokenWords);
    let hits = 0;
    for (const word of words) if (spoken.has(word)) hits += 1;
    return hits / words.length >= 0.7;
  }

  /** True for configured stop words, including a phrase that starts with one. */
  private isInterruptPhrase(text: string): boolean {
    const normalized = normalizePhrase(text);
    if (!normalized) return false;
    return this.interruptPhrases.some(
      (phrase) => normalized === phrase || normalized.startsWith(`${phrase} `),
    );
  }

  /* ---------------------------------------------------------------- *
   * Turns
   * ---------------------------------------------------------------- */

  private async runAssistant(transcript: string): Promise<string> {
    const assistant = this.config.assistant;
    if (!assistant) return "";

    // One assistant turn at a time. A typed dispatch can race a voice turn, and
    // two generations would interleave their replies and speech.
    for (const previous of this.turnControllers) previous.abort();
    this.turnControllers.clear();

    const controller = new AbortController();
    this.turnControllers.add(controller);
    this.setState("processing");
    this.emitter.emit("reply", { text: "", final: false });

    let full = "";
    const stream = new SentenceStream();

    try {
      const context: AssistantContext = {
        transcript,
        history: [...this.history],
        data: this.config.data?.() ?? {},
        voice: this.facade,
        signal: controller.signal,
      };
      const produced = await assistant(context);

      if (typeof produced === "string") {
        if (!controller.signal.aborted && !this.disposed) {
          full = produced;
          this.emitter.emit("reply", { text: produced, final: false });
          this.queue.say(produced);
        }
      } else {
        for await (const chunk of produced) {
          if (controller.signal.aborted || this.disposed) break;
          full += chunk;
          this.emitter.emit("reply", { text: full, final: false });
          for (const sentence of stream.push(chunk)) this.queue.say(sentence);
        }
        if (!controller.signal.aborted) {
          for (const sentence of stream.flush()) this.queue.say(sentence);
        }
      }
    } catch (error) {
      if (!controller.signal.aborted) {
        this.fail({ code: "provider", message: "The assistant couldn't answer.", cause: error });
      }
    } finally {
      this.turnControllers.delete(controller);
    }

    if (!controller.signal.aborted) {
      this.emitter.emit("reply", { text: full, final: true });
    }

    if (full.trim() && !controller.signal.aborted) {
      this.history.push({ role: "user", text: transcript }, { role: "assistant", text: full });
      const limit = (this.config.historyLimit ?? 12) * 2;
      // `slice(-0)` would keep everything, so zero is handled explicitly.
      if (limit <= 0) this.history = [];
      else if (this.history.length > limit) this.history = this.history.slice(-limit);
    }
    return full;
  }

  /* ---------------------------------------------------------------- *
   * Helpers
   * ---------------------------------------------------------------- */

  private commandContext(transcript: string): CommandContext {
    return {
      transcript,
      state: this.state,
      mode: this.settings.mode,
      settings: this.settings,
      data: this.config.data?.() ?? {},
    };
  }

  private setRecognitionStatus(status: RecognitionStatus, message?: string): void {
    this.recognitionState = status;
    this.recognitionMessage = message;
    this.emitter.emit("recognition", { status, message });
  }

  /**
   * The default model is English-only. Saying so beats transcribing another
   * language into confident nonsense.
   */
  private languageProblem(): VoiceError | null {
    if (!this.whisperEnglishOnly) return null;
    if (/^en([-_]|$)/i.test(this.settings.lang)) return null;
    return {
      code: "language",
      message:
        `The default Whisper model only understands English, but the language is "${this.settings.lang}". ` +
        'Pass whisper: { model: "onnx-community/whisper-base", language: "french" } for a multilingual ' +
        'model, or whisper: false to use the browser\'s recogniser.',
    };
  }

  private dictationConfig(): DictationConfig {
    const config = this.config.dictation;
    if (config === true) return { punctuation: true, code: true };
    if (config === false || config === undefined) return { punctuation: true, code: false };
    return { punctuation: true, code: false, ...config };
  }

  private fallbackMode(): "assistant" | "dictate" | "none" {
    if (this.settings.dictationMode) return "dictate";
    if (this.config.fallback === "none") return "none";
    if (this.config.fallback === "dictate") return "dictate";
    if (this.config.fallback === "assistant") return this.config.assistant ? "assistant" : "none";
    return this.config.assistant ? "assistant" : "dictate";
  }

  private setState(next: VoiceState): void {
    if (this.state === next || this.disposed) return;
    const previous = this.state;
    this.state = next;
    this.emitter.emit("state", { state: next, previous });
  }

  private settle(): void {
    if (this.disposed || this.turnActive) return;
    if (this.queue.busy) {
      this.setState("speaking");
      return;
    }
    this.setState(this.micOn ? "listening" : "idle");
  }

  private fail(error: VoiceError): void {
    this.setState("error");
    this.emitter.emit("error", error);
  }

  private startVAD(): void {
    if (!this.vad || this.vad.isRunning) return;
    void this.vad.start().catch((error: unknown) => {
      // A blocked permission is reported by the recogniser itself; the meter
      // failing is a symptom, not a second problem to show.
      if (
        error instanceof Error &&
        (error.name === "NotAllowedError" || error.name === "SecurityError")
      ) {
        return;
      }
      this.emitter.emit("error", {
        code: "microphone",
        message: "The audio meter couldn't start. Voice input may still work.",
        cause: error,
      });
    });
  }

  private clearTimer(kind: "commit" | "restart" | "release" | "wake"): void {
    if (kind === "commit" && this.commitTimer) {
      clearTimeout(this.commitTimer);
      this.commitTimer = null;
    }
    if (kind === "restart" && this.restartTimer) {
      clearTimeout(this.restartTimer);
      this.restartTimer = null;
    }
    if (kind === "release" && this.releaseTimer) {
      clearTimeout(this.releaseTimer);
      this.releaseTimer = null;
    }
    if (kind === "wake" && this.wakeTimer) {
      clearTimeout(this.wakeTimer);
      this.wakeTimer = null;
    }
  }

  private clearTimers(): void {
    this.clearTimer("commit");
    this.clearTimer("restart");
    this.clearTimer("release");
    this.clearTimer("wake");
  }
}

/** Create a voice session. This is the only entry point most apps need. */
export function createVoice(config: VoiceConfig = {}): VoiceSession {
  return new VoiceSession(config);
}
