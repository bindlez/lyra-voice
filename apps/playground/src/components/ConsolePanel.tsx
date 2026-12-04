import { useEffect, useRef } from "react";
import type { OutputLine } from "../lib/runner";

export function ConsolePanel({
  lines,
  running,
  onClear,
}: {
  lines: OutputLine[];
  running: boolean;
  onClear: () => void;
}) {
  const bodyRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const body = bodyRef.current;
    if (body) body.scrollTop = body.scrollHeight;
  }, [lines]);

  return (
    <section className="panel" aria-label="Console">
      <header className="panel__head">
        <h2 className="panel__title">Console</h2>
        <span className="panel__meta">
          {running ? "running" : lines.length === 1 ? "1 line" : `${lines.length} lines`}
        </span>
        <button type="button" className="panel__action" onClick={onClear}>
          Clear
        </button>
      </header>
      <div className="console" ref={bodyRef} role="log">
        {lines.length === 0 ? (
          <p className="console__empty">No output yet. Say “run the code”.</p>
        ) : (
          lines.map((line, index) => (
            <p key={index} className={`console__line console__line--${line.kind}`}>
              {line.text}
            </p>
          ))
        )}
      </div>
    </section>
  );
}
