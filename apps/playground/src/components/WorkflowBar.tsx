import { useState, type FormEvent } from "react";
import type { BuildState } from "@lyra/voice";
import type { DraftState } from "../lib/buildSessionStore";
import { buildPhaseView, formatElapsed } from "../lib/buildPhase";

interface Step {
  id: "request" | "review" | "run";
  label: string;
  state: "active" | "done" | "waiting" | "failed";
}

/**
 * One strip that answers “what now?”. It names the current step and owns the
 * single next action, while the review card stays the only place that keeps or
 * discards a draft.
 */
export function WorkflowBar({
  draft,
  build,
  running,
  onBuild,
  onOpenCommands,
  onRun,
  onReview,
  onStop,
  onFix,
  onWhy,
}: {
  draft: DraftState | null;
  build: BuildState;
  running: boolean;
  onBuild(request: string): void;
  onOpenCommands(): void;
  onRun(): void;
  onReview(): void;
  onStop(): void;
  onFix(): void;
  onWhy(): void;
}) {
  const [request, setRequest] = useState("");
  const drafting = Boolean(draft);
  const view = buildPhaseView(build, drafting, running);
  const { active: building, failed, action, canExplain } = view;
  const cancelled = build.phase === "cancelled" && !drafting;

  const phase = failed
    ? "failed"
    : building
      ? "building"
      : drafting
        ? "review"
        : cancelled
          ? "cancelled"
          : running
            ? "running"
            : "idle";

  const current: "request" | "review" | "run" =
    failed || building || drafting ? "review" : running ? "run" : "request";
  const steps: Step[] = [
    {
      id: "request",
      label: "Request",
      state: current === "request" ? "active" : "done",
    },
    {
      id: "review",
      label: "Review",
      state:
        current === "review"
          ? failed
            ? "failed"
            : "active"
          : current === "run"
            ? "done"
            : "waiting",
    },
    {
      id: "run",
      label: "Run",
      state: current === "run" ? "active" : "waiting",
    },
  ];

  // While the writer is working it narrates itself; every settled phase gets
  // the shared headline.
  const title = (building && build.message) || view.title;

  const detail = failed
    ? (build.error ?? "Nothing was kept. Describe the next change, or dismiss the build.")
    : building
      ? `“${build.request}”`
      : drafting
        ? `${draft!.note} — review the diff before you keep`
        : cancelled
          ? "Nothing was kept. Describe the next change, or run the file as it stands."
          : running
            ? "Output lands in the console below."
            : "Describe a change or a function. It lands in a reviewable draft first.";

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const value = request.trim();
    if (!value) return;
    setRequest("");
    onBuild(value);
  };

  return (
    <section className="workflow" data-phase={phase} aria-label="Coding workflow">
      <div className="workflow__flow">
        <span className="workflow__eyebrow">Workflow</span>
        <ol className="workflow__steps">
          {steps.map((step, index) => (
            <li
              key={step.id}
              data-state={step.state}
              aria-current={step.state === "active" || step.state === "failed" ? "step" : undefined}
            >
              <span className="workflow__num" aria-hidden="true">
                {step.state === "done" ? "✓" : index + 1}
              </span>
              {step.label}
            </li>
          ))}
        </ol>
        <div className="workflow__status" role="status" aria-live="polite">
          <strong>{title}</strong>
          <span title={detail}>{detail}</span>
        </div>
      </div>

      <div className="workflow__side">
        {building && build.elapsedMs ? (
          <span className="workflow__elapsed">{formatElapsed(build.elapsedMs)}</span>
        ) : null}

        {action === "stop" ? (
          <div className="workflow__actions">
            <button type="button" className="workflow__primary workflow__primary--stop" onClick={onStop}>
              Stop
            </button>
          </div>
        ) : action === "fix" ? (
          <div className="workflow__actions">
            <button type="button" className="workflow__primary workflow__primary--fix" onClick={onFix}>
              Try a fix
            </button>
            <button type="button" className="workflow__ghost" onClick={onWhy}>
              Explain
            </button>
          </div>
        ) : action === "review" ? (
          <div className="workflow__actions">
            <button
              type="button"
              className="workflow__primary workflow__primary--review"
              onClick={onReview}
            >
              Review changes
            </button>
          </div>
        ) : canExplain ? (
          // Nothing to retry from the state alone, but the reason is worth
          // hearing; the card at the end of the draft still offers its Dismiss.
          <div className="workflow__actions">
            <button type="button" className="workflow__ghost" onClick={onWhy}>
              Explain
            </button>
          </div>
        ) : (
          <form className="workflow__build" onSubmit={submit}>
            <input
              className="workflow__input"
              value={request}
              onChange={(event) => setRequest(event.target.value)}
              placeholder="Describe a change or a function…"
              aria-label="Describe a change or a function"
              autoComplete="off"
              spellCheck={false}
            />
            <button type="submit" className="workflow__primary" disabled={!request.trim()}>
              Build
            </button>
            <button type="button" className="workflow__ghost" onClick={onOpenCommands}>
              Commands
            </button>
            <button type="button" className="workflow__ghost" onClick={onRun} disabled={running}>
              {running ? "Running…" : "Run"}
            </button>
          </form>
        )}
      </div>
    </section>
  );
}
