import type { PendingClarification } from "../lib/usePlayground";

/** One question, concrete choices, and an exit. Never a chat loop. */
export function ClarifyCard({
  clarification,
  onAnswer,
  onDismiss,
}: {
  clarification: PendingClarification;
  onAnswer(option: string): void;
  onDismiss(): void;
}) {
  return (
    <section className="panel clarify-card" aria-label="Clarify the build" aria-live="polite">
      <header className="panel__head">
        <h2 className="panel__title">One question</h2>
        <span className="panel__meta">clarify</span>
      </header>
      <div className="clarify-card__body">
        <p className="clarify-card__request">“{clarification.request}”</p>
        <p className="clarify-card__question">{clarification.question}</p>
        <div className="clarify-card__options">
          {clarification.options.map((option) => (
            <button
              key={option}
              type="button"
              className="clarify-card__option"
              onClick={() => onAnswer(option)}
            >
              {option}
            </button>
          ))}
        </div>
        <div className="clarify-card__foot">
          <button
            type="button"
            className="clarify-card__dismiss clarify-card__build"
            onClick={() => onAnswer("just build it")}
            title="Skip the question and build the request as heard"
          >
            Build as heard
          </button>
          <button type="button" className="clarify-card__dismiss" onClick={onDismiss}>
            Never mind
          </button>
        </div>
      </div>
    </section>
  );
}
