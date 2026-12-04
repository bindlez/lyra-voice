import type { LineDiff } from "../lib/surgical";
import { DiffView } from "./DiffView";

export interface PatchReviewProps {
  note: string;
  diff: LineDiff;
  onKeep(): void;
  onDiscard(): void;
  onRead(): void;
}

/**
 * The one card that makes a live voice edit safe: exact changes, exact lines,
 * and two obvious exits. Kept in the editor's flow, not a modal.
 */
export function PatchReview({ note, diff, onKeep, onDiscard, onRead }: PatchReviewProps) {
  return (
    <section className="patch" aria-label="Voice draft review">
      <header className="patch__head">
        <div className="patch__identity">
          <span className="patch__mark" aria-hidden="true" />
          <div>
            <p className="patch__eyebrow">Voice draft</p>
            <h2 className="patch__note">{note}</h2>
          </div>
        </div>
        <div className="patch__counts" aria-label={`${diff.added} added, ${diff.removed} removed`}>
          <span className="patch__count patch__count--add">+{diff.added}</span>
          <span className="patch__count patch__count--remove">−{diff.removed}</span>
        </div>
      </header>

      <DiffView lines={diff.lines} />

      <footer className="patch__foot">
        <p className="patch__hint">
          Say “keep” · “discard” · “what changed”
        </p>
        <div className="patch__actions">
          <button type="button" className="patch__read" onClick={onRead}>
            Read diff
          </button>
          <button type="button" className="patch__discard" onClick={onDiscard}>
            Discard
          </button>
          <button type="button" className="patch__keep" onClick={onKeep}>
            Keep draft
          </button>
        </div>
      </footer>
    </section>
  );
}
