import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { createVoice, type VoiceSession } from "../core/session";
import type {
  CommandDefinition,
  DispatchOptions,
  ListeningMode,
  RecognitionStatus,
  TurnResult,
  VoiceConfig,
  VoiceError,
  VoiceEventMap,
  VoiceSettings,
  VoiceState,
} from "../types";

export interface VoiceContextValue {
  voice: VoiceSession;
  state: VoiceState;
  mode: ListeningMode;
  listening: boolean;
  error: VoiceError | null;
  /** Engine-level status, e.g. the local model loading. */
  recognition: { status: RecognitionStatus; message?: string };
  settings: VoiceSettings;
  commands: CommandDefinition[];
  voices: ReturnType<VoiceSession["voices"]>;
  wakeWords: string[];
  supported: boolean;
  start(): void;
  stop(): void;
  toggle(): void;
  press(): void;
  release(): void;
  cancel(): void;
  speak(text: string): Promise<void>;
  stopSpeaking(): void;
  dispatch(text: string, options?: DispatchOptions): Promise<TurnResult>;
  setSetting<K extends keyof VoiceSettings>(key: K, value: VoiceSettings[K]): void;
  updateSettings(patch: Partial<VoiceSettings>): void;
  resetSettings(): void;
  clearError(): void;
}

const VoiceContext = createContext<VoiceContextValue | null>(null);

/** Microphone loudness (0..1) and whether speech is being detected. */
export interface VoiceActivity {
  level: number;
  speaking: boolean;
}

const VoiceActivityContext = createContext<VoiceActivity>({ level: 0, speaking: false });

/**
 * Live microphone level *and* whether the voice-activity gate hears speech.
 * This lives in its own context so 15 updates a second don't re-render the rest
 * of the app. Use it in meters, orbs and microphone monitors only.
 */
export function useVoiceActivity(): VoiceActivity {
  return useContext(VoiceActivityContext);
}

/** Just the microphone loudness, for existing meters. */
export function useVoiceLevel(): number {
  return useContext(VoiceActivityContext).level;
}

function VoiceLevelBridge({ voice, children }: { voice: VoiceSession; children: ReactNode }) {
  const [activity, setActivity] = useState<VoiceActivity>({ level: 0, speaking: false });

  useEffect(
    () =>
      voice.on("level", (event) => {
        // React doesn't need 60 updates a second; CSS smooths the rest.
        setActivity((current) =>
          current.speaking === event.speaking && Math.abs(current.level - event.level) < 0.035
            ? current
            : { level: event.level, speaking: event.speaking },
        );
      }),
    [voice],
  );

  return <VoiceActivityContext.Provider value={activity}>{children}</VoiceActivityContext.Provider>;
}

export interface VoiceLiveValue {
  /** Live, not-yet-final text. */
  partial: string;
  /** The last finished utterance. */
  transcript: string;
  /** The assistant's latest reply, growing while it streams. */
  reply: string;
  /** True once the reply has finished streaming. */
  replyFinal: boolean;
}

const VoiceLiveContext = createContext<VoiceLiveValue | null>(null);

/**
 * Streaming text changes per token, so it lives in its own context: only the
 * transcript UI re-renders while the assistant writes.
 */
export function useVoiceLive(): VoiceLiveValue {
  const value = useContext(VoiceLiveContext);
  if (!value) throw new Error("[lyra] useVoiceLive() must be used inside <VoiceProvider>.");
  return value;
}

function VoiceLiveBridge({ voice, children }: { voice: VoiceSession; children: ReactNode }) {
  const [partial, setPartial] = useState("");
  const [transcript, setTranscript] = useState("");
  const [reply, setReply] = useState("");
  const [replyFinal, setReplyFinal] = useState(false);

  useEffect(() => {
    const offs = [
      voice.on("partial", (event) => setPartial(event.text)),
      voice.on("transcript", (event) => {
        setTranscript(event.text);
        setPartial("");
      }),
      voice.on("reply", (event) => {
        setReply(event.text);
        setReplyFinal(event.final);
      }),
    ];
    return () => {
      for (const off of offs) off();
    };
  }, [voice]);

  const value = useMemo(
    () => ({ partial, transcript, reply, replyFinal }),
    [partial, transcript, reply, replyFinal],
  );

  return <VoiceLiveContext.Provider value={value}>{children}</VoiceLiveContext.Provider>;
}

export interface VoiceProviderProps {
  /**
   * Session configuration, read once when the provider mounts. Keep it stable
   * (module scope or `useMemo`): changing its identity later does not rewire the
   * running session.
   */
  config: VoiceConfig;
  children: ReactNode;
  /** Open the microphone as soon as the provider mounts. */
  autoStart?: boolean;
}

function wakeWordsOf(config: VoiceConfig): string[] {
  if (!config.wakeWord) return [];
  return Array.isArray(config.wakeWord) ? config.wakeWord : [config.wakeWord];
}

export function VoiceProvider({ config, children, autoStart = false }: VoiceProviderProps) {
  const [voice] = useState(() => createVoice(config));
  const [state, setState] = useState<VoiceState>(() => voice.getState());
  const [mode, setMode] = useState<ListeningMode>(() => voice.getMode());
  const [listening, setListening] = useState(() => voice.listening);
  const [error, setError] = useState<VoiceError | null>(null);
  const [recognition, setRecognition] = useState(() => voice.recognitionStatus);
  const [settings, setSettings] = useState<VoiceSettings>(() => voice.settings);
  const [commands, setCommands] = useState<CommandDefinition[]>(() => voice.commands.all());

  useEffect(() => {
    const offs = [
      voice.on("state", (event) => {
        setState(event.state);
        setListening(voice.listening);
      }),
      voice.on("mode", (event) => setMode(event.mode)),
      voice.on("error", (event) => setError(event)),
      voice.on("recognition", (event) => setRecognition(event)),
      voice.on("settings", (event) => {
        setSettings(event.settings);
        setMode(event.settings.mode);
      }),
    ];
    const offCommands = voice.commands.subscribe(() => setCommands(voice.commands.all()));
    return () => {
      for (const off of offs) off();
      offCommands();
    };
  }, [voice]);

  const disposeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (disposeTimer.current) {
      clearTimeout(disposeTimer.current);
      disposeTimer.current = null;
    }
    if (autoStart) voice.start();
    return () => {
      // Unmounting must silence the assistant, not just close the mic.
      voice.cancel();
      voice.stop();
      // StrictMode remounts immediately; defer disposal so the session survives.
      disposeTimer.current = setTimeout(() => {
        disposeTimer.current = null;
        voice.dispose();
      }, 0);
    };
  }, [voice, autoStart]);

  const setSetting = useCallback(
    <K extends keyof VoiceSettings>(key: K, value: VoiceSettings[K]) => {
      voice.updateSettings({ [key]: value } as Partial<VoiceSettings>);
    },
    [voice],
  );

  const value: VoiceContextValue = {
    voice,
    state,
    mode,
    listening,
    error,
    recognition,
    settings,
    commands,
    voices: voice.voices(),
    wakeWords: wakeWordsOf(config),
    supported: voice.supported,
    start: () => voice.start(),
    stop: () => voice.stop(),
    toggle: () => voice.toggle(),
    press: () => voice.press(),
    release: () => voice.release(),
    cancel: () => voice.cancel(),
    speak: (text) => voice.speak(text),
    stopSpeaking: () => voice.stopSpeaking(),
    dispatch: (text, options) => voice.dispatch(text, options),
    setSetting,
    updateSettings: (patch) => voice.updateSettings(patch),
    resetSettings: () => voice.resetSettings(),
    clearError: () => setError(null),
  };

  return (
    <VoiceContext.Provider value={value}>
      <VoiceLevelBridge voice={voice}>
        <VoiceLiveBridge voice={voice}>{children}</VoiceLiveBridge>
      </VoiceLevelBridge>
    </VoiceContext.Provider>
  );
}

export function useVoice(): VoiceContextValue {
  const value = useContext(VoiceContext);
  if (!value) {
    throw new Error("[lyra] useVoice() must be used inside <VoiceProvider>.");
  }
  return value;
}

/**
 * Subscribe to one session event. The handler is kept fresh without
 * re-subscribing on every render.
 */
export function useVoiceEvent<K extends keyof VoiceEventMap>(
  event: K,
  handler: (payload: VoiceEventMap[K]) => void,
): void {
  const { voice } = useVoice();
  const reference = useRef(handler);

  useEffect(() => {
    reference.current = handler;
  }, [handler]);

  useEffect(() => voice.on(event, (payload) => reference.current(payload)), [voice, event]);
}

/**
 * Register commands for the lifetime of a component.
 * Memoize the array, or the commands will be re-registered on every render.
 */
export function useVoiceCommands(commands: CommandDefinition[]): void {
  const { voice } = useVoice();

  useEffect(() => {
    if (!commands.length) return;
    voice.commands.add(commands);
    return () => voice.commands.remove(commands.map((command) => command.id));
  }, [voice, commands]);
}
