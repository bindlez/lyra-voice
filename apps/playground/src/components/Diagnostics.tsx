import { useEffect, useState, type ReactNode } from "react";
import { useVoice } from "@lyra/voice/react";

/**
 * Setup and history do not need to occupy the rail all the time. They stay one
 * click away, and open themselves the moment the microphone or engine needs
 * attention.
 */
export function Diagnostics({ turns, children }: { turns: number; children: ReactNode }) {
  const voice = useVoice();
  const [open, setOpen] = useState(false);
  const attention = voice.state === "error" || voice.recognition.status === "error";

  useEffect(() => {
    if (attention) setOpen(true);
  }, [attention]);

  const tone = attention ? "error" : voice.listening ? "live" : "idle";
  const status = attention
    ? "Needs attention"
    : voice.listening
      ? voice.state === "speaking"
        ? "Speaking"
        : "Listening"
      : "Ready";

  return (
    <details
      className="diagnostics"
      data-tone={tone}
      open={open}
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary className="diagnostics__summary">
        <span className="diagnostics__dot" aria-hidden="true" />
        <span className="diagnostics__title">Microphone &amp; activity</span>
        <span className="diagnostics__status">{status}</span>
        <span className="diagnostics__meta">
          {turns ? `${turns} turn${turns === 1 ? "" : "s"}` : "no turns yet"}
        </span>
        <span className="diagnostics__chevron" aria-hidden="true">
          ⌄
        </span>
      </summary>
      <div className="diagnostics__body">{children}</div>
    </details>
  );
}
