import type { Walkthrough } from "../lib/walkthrough";

/** The review after the review: request, proof, change size and next move. */
export function WalkthroughCard({
  walkthrough,
  onRead,
  onDismiss,
}: {
  walkthrough: Walkthrough;
  onRead(): void;
  onDismiss(): void;
}) {
  return (
    <section className="panel walkthrough" aria-label="Build walkthrough">
      <header className="panel__head">
        <h2 className="panel__title">Walkthrough</h2>
        <span className="panel__meta">{walkthrough.title.replace(/^Walkthrough:\s*/, "")}</span>
      </header>
      <div className="walkthrough__body">
        <ol className="walkthrough__steps">
          {walkthrough.steps.map((step, index) => (
            <li key={index}>{step}</li>
          ))}
        </ol>
        <div className="walkthrough__actions">
          <button type="button" className="walkthrough__read" onClick={onRead}>
            Read it
          </button>
          <button type="button" className="walkthrough__dismiss" onClick={onDismiss}>
            Hide
          </button>
        </div>
      </div>
    </section>
  );
}
