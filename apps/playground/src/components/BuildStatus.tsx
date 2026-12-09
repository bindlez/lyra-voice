import { useEffect, useState } from "react";
import type { BuildState } from "@lyra/voice";
import { buildPhaseView, formatElapsed } from "../lib/buildPhase";

const HINTS: Record<string, string[]> = {
  run: ["check the arguments", "add a guard for empty input", "log the failing value"],
  check: ["handle the sample input", "return the expected value", "keep the same function name"],
};

/**
 * The build card stays after the work ends: the draft call to action, the
 * failure reason, and whether the file ran are all still readable.
 */
export function BuildStatus({
  state,
  fixHint,
  onCancel,
  onDismiss,
  onExplain,
  onFix,
}: {
  state: BuildState;
  fixHint?: string | null;
  onCancel(): void;
  onDismiss(): void;
  onExplain(): void;
  onFix(hint?: string): void;
}) {
  const [hint, setHint] = useState("");

  useEffect(() => {
    // A new build starts a new fix conversation; do not carry a stale hint.
    setHint("");
  }, [state.request, state.phase === "writing"]);

  if (state.phase === "idle") return null;
  const { active, label, action, canExplain } = buildPhaseView(state);
  const canFix = action === "fix";
  const suggestions = HINTS[state.failure ?? "run"] ?? [];
  const checks = state.checks;

  return (
    <section
      className="panel build-card"
      data-phase={state.phase}
      aria-label="Build status"
      aria-live="polite"
    >
      <header className="panel__head">
        <span className="build-card__dot" aria-hidden="true" />
        <h2 className="panel__title">Build</h2>
        <span className="panel__meta build-card__phase">{label}</span>
        {active && state.elapsedMs ? (
          <span className="panel__meta build-card__elapsed">{formatElapsed(state.elapsedMs)}</span>
        ) : null}
      </header>
      <div className="build-card__body">
        {state.followUp ? (
          <p className="build-card__followup" title={`Following up on “${state.followUp}”`}>
            <span aria-hidden="true">↳</span> Following up on “{state.followUp}”
          </p>
        ) : null}
        {state.target?.name ? (
          <p className="build-card__target" title="Scoped follow-up">
            <span aria-hidden="true">◎</span> Target: {state.target.name}
            {state.target.line ? ` · line ${state.target.line}` : ""}
          </p>
        ) : null}
        {fixHint ? (
          <p className="build-card__fix-hint" title="What the retry was asked to do">
            <span aria-hidden="true">↳</span> Fix hint: “{fixHint}”
          </p>
        ) : null}
        <p className="build-card__request" title={state.request}>
          “{state.request}”
        </p>
        <p className="build-card__message">{state.message}</p>
        {state.error ? (
          <code className="build-card__error" title={state.error}>
            {state.error}
          </code>
        ) : null}

        {active && state.preview ? (
          <pre className="build-card__preview" aria-label="Code preview">
            {state.preview}
          </pre>
        ) : null}

        {checks ? (
          <div className="build-card__checks" data-failed={checks.failed > 0 || undefined}>
            <p className="build-card__checks-title">
              Checks <span>{checks.passed}/{checks.total} passed</span>
            </p>
            <ul className="build-card__check-list">
              {checks.results.map((check) => (
                <li key={check.id} data-passed={check.passed || undefined}>
                  <span aria-hidden="true">{check.passed ? "✓" : "✗"}</span>
                  <span>{check.label}</span>
                  {!check.passed && check.expected !== undefined ? (
                    <span className="build-card__check-detail">
                      expected {check.expected}, got {check.actual ?? "nothing"}
                    </span>
                  ) : null}
                  {!check.passed && check.error ? (
                    <span className="build-card__check-detail">{check.error}</span>
                  ) : null}
                </li>
              ))}
            </ul>
          </div>
        ) : null}

        {canFix ? (
          <div className="build-card__hint">
            <label htmlFor="build-fix-hint">Optional hint</label>
            <div className="build-card__hint-row">
              <input
                id="build-fix-hint"
                value={hint}
                maxLength={120}
                placeholder="e.g. use a loop"
                onChange={(event) => setHint(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") onFix(hint.trim() || undefined);
                }}
              />
              <button
                type="button"
                className="build-card__fix build-card__fix--hint"
                onClick={() => onFix(hint.trim() || undefined)}
                title="Try one more fix, optionally with your hint"
              >
                {hint.trim() ? "Fix with hint" : "Fix it"}
              </button>
            </div>
            {suggestions.length ? (
              <div className="build-card__suggestions" aria-label="Hint suggestions">
                {suggestions.map((suggestion) => (
                  <button
                    key={suggestion}
                    type="button"
                    onClick={() => setHint(suggestion)}
                  >
                    {suggestion}
                  </button>
                ))}
              </div>
            ) : null}
          </div>
        ) : null}

        <div className="build-card__actions">
          {active ? (
            <button type="button" className="build-card__stop" onClick={onCancel}>
              Stop building
            </button>
          ) : (
            <>
              {canExplain ? (
                <button type="button" className="build-card__why" onClick={onExplain}>
                  Why?
                </button>
              ) : null}
              <button type="button" className="build-card__dismiss" onClick={onDismiss}>
                Dismiss
              </button>
            </>
          )}
        </div>
      </div>
    </section>
  );
}
