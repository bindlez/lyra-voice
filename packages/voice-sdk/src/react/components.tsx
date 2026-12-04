import {
  useMemo,
  useState,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import type { CommandDefinition, ListeningMode } from "../types";
import { useVoice, useVoiceLevel, useVoiceLive } from "./context";

function cx(...values: Array<string | false | null | undefined>): string {
  return values.filter(Boolean).join(" ");
}

const MODES: Array<{ id: ListeningMode; label: string }> = [
  { id: "hands-free", label: "Hands-free" },
  { id: "hold", label: "Hold" },
  { id: "wake", label: "Wake word" },
];

function statusFor(state: string, mode: ListeningMode, wakeWords: string[]): { label: string; hint: string } {
  switch (state) {
    case "listening":
      if (mode === "wake") {
        return {
          label: `Listening for “${wakeWords[0] ?? "the wake word"}”`,
          hint: "Say the phrase, then your command.",
        };
      }
      return { label: "Listening", hint: mode === "hold" ? "Hold the orb to talk." : "Speak naturally — pause when you're done." };
    case "processing":
      return { label: "Thinking", hint: "Working on that." };
    case "speaking":
      return { label: "Speaking", hint: "Say a command or “stop” to interrupt." };
    case "error":
      return { label: "Heads up", hint: "Something needs attention." };
    default:
      return { label: "Ready", hint: mode === "wake" ? "Start listening for the wake phrase." : "Tap the orb and say something." };
  }
}

export interface VoiceOrbProps {
  size?: "sm" | "md" | "lg";
  className?: string;
  /** Override the accessible name. */
  label?: string;
}

/**
 * The button everything hangs off. It is mode-aware: in `hold` mode it behaves like
 * a walkie-talkie (pointer down/up, space held), otherwise it toggles listening.
 */
export function VoiceOrb({ size = "md", className, label }: VoiceOrbProps) {
  const { state, mode, listening, toggle, press, release } = useVoice();
  const level = useVoiceLevel();
  const [holding, setHolding] = useState(false);
  const hold = mode === "hold";

  const stopHold = () => {
    setHolding(false);
    release();
  };

  const onPointerDown = (event: ReactPointerEvent<HTMLButtonElement>) => {
    event.preventDefault();
    event.currentTarget.setPointerCapture?.(event.pointerId);
    setHolding(true);
    press();
  };

  const accessibleLabel =
    label ?? (hold ? "Hold to talk" : listening ? "Stop listening" : "Start listening");

  return (
    <button
      type="button"
      className={cx("lv-orb", `lv-orb--${size}`, className)}
      data-state={state}
      data-holding={holding ? "true" : undefined}
      aria-label={accessibleLabel}
      aria-pressed={listening}
      style={{ "--lv-level": level.toFixed(3) } as CSSProperties}
      onClick={hold ? undefined : toggle}
      onPointerDown={hold ? onPointerDown : undefined}
      onPointerUp={hold ? stopHold : undefined}
      onPointerCancel={hold ? stopHold : undefined}
      onPointerLeave={
        hold
          ? (event) => {
              if (event.buttons) stopHold();
            }
          : undefined
      }
      onKeyDown={
        hold
          ? (event) => {
              if (event.code === "Space" && !event.repeat) {
                event.preventDefault();
                setHolding(true);
                press();
                return;
              }
              // Enter toggles, so keyboard users aren't forced to hold Space.
              if (event.key === "Enter") {
                event.preventDefault();
                if (listening) stopHold();
                else {
                  setHolding(true);
                  press();
                }
              }
            }
          : undefined
      }
      onKeyUp={
        hold
          ? (event) => {
              if (event.code === "Space") {
                event.preventDefault();
                stopHold();
              }
            }
          : undefined
      }
    >
      <span className="lv-orb__halo" aria-hidden="true" />
      <span className="lv-orb__ring lv-orb__ring--1" aria-hidden="true" />
      <span className="lv-orb__ring lv-orb__ring--2" aria-hidden="true" />
      <span className="lv-orb__core" aria-hidden="true">
        <span className="lv-orb__bars">
          {[0, 1, 2, 3, 4].map((index) => (
            <span key={index} className="lv-orb__bar" style={{ animationDelay: `${index * 90}ms` }} />
          ))}
        </span>
      </span>
    </button>
  );
}

export function useVoiceStatus(): { label: string; hint: string } {
  const { state, mode, wakeWords, recognition } = useVoice();
  if (recognition.status === "loading") {
    return { label: "Loading voice", hint: recognition.message ?? "Getting the speech model ready…" };
  }
  if (recognition.status === "transcribing") {
    return { label: "Transcribing", hint: "Turning your speech into text — one moment." };
  }
  if (recognition.status === "error" && recognition.message) {
    return { label: "Voice unavailable", hint: recognition.message };
  }
  return statusFor(state, mode, wakeWords);
}

export interface VoiceTranscriptProps {
  className?: string;
  /** What to show before anything has been said. */
  empty?: ReactNode;
  /** Label in front of the assistant's reply. */
  assistantName?: string;
}

/** Minimal inline markdown: `code` and **bold**. React escapes the rest. */
function inlineMarkdown(text: string): ReactNode[] {
  return text.split(/(`[^`]+`|\*\*[^*]+\*\*)/g).map((part, index) => {
    if (part.startsWith("`") && part.endsWith("`") && part.length > 2) {
      return <code key={index}>{part.slice(1, -1)}</code>;
    }
    if (part.startsWith("**") && part.endsWith("**") && part.length > 4) {
      return <strong key={index}>{part.slice(2, -2)}</strong>;
    }
    return part;
  });
}

export function VoiceTranscript({ className, empty, assistantName = "Assistant" }: VoiceTranscriptProps) {
  const { error, clearError, state, stopSpeaking, recognition } = useVoice();
  const { partial, transcript, reply, replyFinal } = useVoiceLive();

  if (error) {
    return (
      <div className={cx("lv-dock__live", className)} aria-live="polite">
        <div className="lv-error">
          <span>{error.message}</span>
          {/* The thin wrapper: what actually threw, so it can be reported. */}
          {error.cause instanceof Error && error.cause.message ? (
            <span className="lv-error__detail">{error.cause.message}</span>
          ) : null}
          <button type="button" onClick={clearError}>
            Dismiss
          </button>
        </div>
      </div>
    );
  }

  const hasContent = Boolean(partial || transcript || reply);
  const loading = recognition.status === "loading";
  const transcribing = recognition.status === "transcribing";
  const engineError = recognition.status === "error" ? recognition.message : undefined;

  return (
    <>
      <div className={cx("lv-dock__live", className)} aria-live="polite">
        {loading ? (
          <p className="lv-dock__loading" role="status">
            <span className="lv-dock__spinner" aria-hidden="true" />
            {recognition.message ?? "Loading the speech model…"}
          </p>
        ) : null}
        {transcribing && !loading ? (
          <p className="lv-dock__loading" role="status">
            <span className="lv-dock__spinner" aria-hidden="true" />
            Transcribing…
          </p>
        ) : null}
        {engineError ? <div className="lv-error">{engineError}</div> : null}
        {hasContent ? (
          <>
            {partial ? (
              <p className="lv-dock__partial">
                {partial}
                <span className="lv-caret" aria-hidden="true" />
              </p>
            ) : null}
            {!partial && transcript ? (
              <p className="lv-dock__said">
                <strong>You</strong>
                {transcript}
              </p>
            ) : null}
            {reply ? (
              <p className="lv-dock__reply" aria-live="off">
                <strong>{assistantName}</strong>
                {inlineMarkdown(reply)}
              </p>
            ) : null}
          </>
        ) : loading || transcribing || engineError ? null : (
          <p className="lv-dock__empty">{empty ?? "Say something like “run the code”."}</p>
        )}
      </div>
      {state === "speaking" || state === "processing" ? (
        <button type="button" className="lv-dock__stop" onClick={stopSpeaking}>
          {state === "processing" ? "Stop thinking" : "Stop speaking"}
        </button>
      ) : null}
      {reply && replyFinal ? (
        <p className="lv-sr-only" role="status">
          {assistantName} said: {reply}
        </p>
      ) : null}
    </>
  );
}

function exampleFor(command: CommandDefinition): string {
  return command.example ?? command.phrases[0]!.replace(/\{([^}:?]+)(?::[^}]+)?\??\}/g, "…");
}

export interface CommandHintsProps {
  className?: string;
  /** Cap the number of chips per group. Default 20. */
  limitPerGroup?: number;
  title?: string;
}

/** A "what can I say" list generated from the live command registry. */
export function CommandHints({ className, limitPerGroup = 20, title = "Try saying" }: CommandHintsProps) {
  const { commands, dispatch } = useVoice();

  const groups = useMemo(() => {
    const byGroup = new Map<string, CommandDefinition[]>();
    for (const command of commands) {
      const group = command.group ?? "General";
      const list = byGroup.get(group) ?? [];
      list.push(command);
      byGroup.set(group, list);
    }
    return [...byGroup.entries()].sort(([left], [right]) => left.localeCompare(right));
  }, [commands]);

  if (!commands.length) return null;

  return (
    <div className={cx("lv-hints", className)}>
      <div className="lv-hints__head">
        <span>{title}</span>
        <span>{commands.length} commands</span>
      </div>
      <div className="lv-hints__groups">
        {groups.map(([group, list]) => (
          <div key={group} className="lv-hints__group">
            <span className="lv-hints__label">{group}</span>
            <div className="lv-chips">
              {list.slice(0, limitPerGroup).map((command) => {
                const example = exampleFor(command);
                const runnable = !example.includes("…");
                return (
                  <button
                    key={command.id}
                    type="button"
                    className="lv-chip"
                    title={
                      runnable
                        ? `Click to run: “${example}” — or just say it`
                        : `${command.description ?? command.label ?? command.phrases[0]} — say: ${command.phrases[0]}`
                    }
                    disabled={!runnable}
                    onClick={() => {
                      if (runnable) void dispatch(example);
                    }}
                  >
                    {example}
                  </button>
                );
              })}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

function Switch({
  label,
  checked,
  onChange,
}: {
  label: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <label className="lv-switch">
      <input type="checkbox" checked={checked} onChange={(event) => onChange(event.target.checked)} />
      {label}
    </label>
  );
}

export function VoiceSettingsPanel({ className }: { className?: string }) {
  const { settings, setSetting, voices, resetSettings, supported } = useVoice();

  return (
    <details className={cx("lv-settings", className)}>
      <summary>Customize</summary>
      <div className="lv-settings__body">
        <label className="lv-field">
          <span>Rate</span>
          <input
            type="range"
            min={0.6}
            max={1.8}
            step={0.05}
            value={settings.rate}
            onChange={(event) => setSetting("rate", Number(event.target.value))}
          />
          <em>{settings.rate.toFixed(2)}×</em>
        </label>
        <label className="lv-field">
          <span>Sensitivity</span>
          <input
            type="range"
            min={0}
            max={1}
            step={0.05}
            value={settings.sensitivity}
            onChange={(event) => setSetting("sensitivity", Number(event.target.value))}
          />
          <em>{Math.round(settings.sensitivity * 100)}%</em>
        </label>
        <div className="lv-field">
          <span>Voice</span>
          <select
            value={settings.voiceId}
            onChange={(event) => setSetting("voiceId", event.target.value)}
          >
            <option value="">System default</option>
            {voices.map((voice) => (
              <option key={voice.id} value={voice.id}>
                {voice.name} · {voice.lang}
              </option>
            ))}
          </select>
        </div>
        <div className="lv-switches">
          <Switch
            label="Speak replies"
            checked={settings.speakReplies}
            onChange={(checked) => setSetting("speakReplies", checked)}
          />
          <Switch
            label="Barge-in"
            checked={settings.bargeIn}
            onChange={(checked) => setSetting("bargeIn", checked)}
          />
          <Switch
            label="Dictation mode"
            checked={settings.dictationMode}
            onChange={(checked) => setSetting("dictationMode", checked)}
          />
        </div>
        <div className="lv-dock__foot">
          <span>{supported ? "Mic available" : "Voice input unavailable"}</span>
          <button type="button" className="lv-reset" onClick={resetSettings}>
            Reset
          </button>
        </div>
      </div>
    </details>
  );
}

export interface VoiceDockProps {
  title?: string;
  subtitle?: string;
  /** Show the generated "what can I say" chips. Default true. */
  hints?: boolean;
  /** Show the keyboard fallback input. Default true. */
  typedInput?: boolean;
  /** Placeholder for the keyboard input. */
  typedPlaceholder?: string;
  /** Show the settings disclosure. Default true. */
  settings?: boolean;
  /** Skip the transcript area. */
  compact?: boolean;
  className?: string;
  footer?: ReactNode;
  /** Called after a typed command is dispatched. */
  onDispatch?: (text: string) => void;
  assistantName?: string;
}

/**
 * The drop-in panel: orb, mode switch, live transcript, command hints, settings and
 * a typed fallback for browsers without speech recognition.
 */
export function VoiceDock({
  title,
  subtitle,
  hints = true,
  typedInput = true,
  typedPlaceholder,
  settings: showSettings = true,
  compact = false,
  className,
  footer,
  onDispatch,
  assistantName,
}: VoiceDockProps) {
  const { state, mode, listening, wakeWords, setSetting, dispatch, settings: voiceSettings } = useVoice();
  const status = useVoiceStatus();
  const [draft, setDraft] = useState("");
  const wakeAvailable = wakeWords.length > 0;

  return (
    <section
      className={cx("lv-dock", compact && "lv-dock--compact", className)}
      data-state={state}
      data-listening={listening ? "true" : "false"}
      aria-label="Voice assistant"
    >
      <header className="lv-dock__head">
        <VoiceOrb size="lg" />
        <div className="lv-dock__status">
          <p className="lv-dock__eyebrow">
            {listening ? "Mic on" : "Mic off"}
            {voiceSettings.dictationMode ? <span className="lv-dock__badge">Dictation</span> : null}
          </p>
          <h2 className="lv-dock__title">{title ?? status.label}</h2>
          <p className="lv-dock__hint">{subtitle ?? status.hint}</p>
        </div>
        <div className="lv-dock__modes" role="group" aria-label="Listening mode">
          {MODES.map((item) => (
            <button
              key={item.id}
              type="button"
              className="lv-dock__mode"
              aria-pressed={mode === item.id}
              disabled={item.id === "wake" && !wakeAvailable}
              title={
                item.id === "wake" && !wakeAvailable
                  ? "Add a wakeWord to the voice config to use this mode"
                  : item.id === "hold"
                    ? "Press and hold to talk"
                    : item.id === "wake"
                      ? "Always listening for the wake phrase"
                      : "Tap once, then talk freely"
              }
              onClick={() => setSetting("mode", item.id)}
            >
              {item.label}
            </button>
          ))}
        </div>
      </header>

      {compact ? null : <VoiceTranscript assistantName={assistantName} />}

      {typedInput ? (
        <form
          className="lv-type"
          onSubmit={(event) => {
            event.preventDefault();
            const text = draft.trim();
            if (!text) return;
            setDraft("");
            void dispatch(text, { source: "typed" });
            onDispatch?.(text);
          }}
        >
          <input
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            placeholder={
              mode === "wake"
                ? "Type a command (works without a mic)"
                : (typedPlaceholder ?? "Type a command instead…")
            }
            aria-label="Type a voice command"
            spellCheck={false}
          />
          <button type="submit" aria-label="Run command">
            ↵
          </button>
        </form>
      ) : null}

      {hints ? <CommandHints /> : null}
      {showSettings ? <VoiceSettingsPanel /> : null}
      {footer ?? (
        <div className="lv-dock__foot">
          <span>{mode === "hold" ? "Hold orb · Space" : "Esc cancels"}</span>
          <span>{listening ? "Live" : "Idle"}</span>
        </div>
      )}
    </section>
  );
}

export function MicButton({ className, label }: { className?: string; label?: string }) {
  const { state, listening, toggle, press, release, mode } = useVoice();
  const level = useVoiceLevel();
  const hold = mode === "hold";
  const [holding, setHolding] = useState(false);

  const stopHold = () => {
    setHolding(false);
    release();
  };

  return (
    <button
      type="button"
      className={cx("lv-mic", className)}
      data-listening={listening ? "true" : "false"}
      data-state={state}
      aria-pressed={listening}
      aria-label={label ?? (listening ? "Stop listening" : "Start listening")}
      style={{ "--lv-level": level.toFixed(3) } as CSSProperties}
      onClick={hold ? undefined : toggle}
      onPointerDown={
        hold
          ? (event) => {
              event.currentTarget.setPointerCapture?.(event.pointerId);
              setHolding(true);
              press();
            }
          : undefined
      }
      onPointerUp={hold ? stopHold : undefined}
      onPointerCancel={hold ? stopHold : undefined}
      onPointerLeave={hold ? (event) => event.buttons && stopHold() : undefined}
      onKeyDown={
        hold
          ? (event) => {
              if (event.key === "Enter" || (event.code === "Space" && !event.repeat)) {
                event.preventDefault();
                if (listening) stopHold();
                else {
                  setHolding(true);
                  press();
                }
              }
            }
          : undefined
      }
    >
      <span className="lv-mic__dot" aria-hidden="true" />
      {label ?? (holding ? "Listening…" : listening ? "Listening" : "Talk")}
    </button>
  );
}
