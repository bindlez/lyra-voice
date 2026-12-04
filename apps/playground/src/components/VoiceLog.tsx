import type { LogEntry, LogKind } from "../lib/usePlayground";

const KIND_LABEL: Record<LogKind, string> = {
  command: "Command",
  dictation: "Dictation",
  assistant: "Assistant",
  ignored: "No match",
  wake: "Wake word",
};

export function VoiceLog({ entries, onClear }: { entries: LogEntry[]; onClear: () => void }) {
  return (
    <section className="panel" aria-label="Voice activity">
      <header className="panel__head">
        <h2 className="panel__title">Voice activity</h2>
        <span className="panel__meta">
          {entries.length ? `${entries.length} turn${entries.length === 1 ? "" : "s"}` : "waiting"}
        </span>
        <button type="button" className="panel__action" onClick={onClear}>
          Clear
        </button>
      </header>
      <div className="log">
        {entries.length === 0 ? (
          <p className="log__empty">
            Every turn shows up here, with the command it matched. Try holding{" "}
            <kbd className="kbd">Right Ctrl</kbd> and saying “run the code”.
          </p>
        ) : (
          entries.map((entry) => (
            <article key={entry.id} className="log__item">
              <header className="log__head">
                <span className={`badge badge--${entry.kind}`}>{KIND_LABEL[entry.kind]}</span>
                {typeof entry.score === "number" ? (
                  <span className="log__score">{Math.round(entry.score * 100)}% match</span>
                ) : null}
                <time className="log__time">{entry.at}</time>
              </header>
              <p className="log__said">“{entry.transcript}”</p>
              {entry.detail ? <p className="log__detail">{entry.detail}</p> : null}
            </article>
          ))
        )}
      </div>
    </section>
  );
}
