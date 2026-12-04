import { useRef, useState } from "react";
import { diffCode } from "../lib/surgical";
import {
  DRAFT_OUTCOME_LABEL,
  draftRestoreState,
  type DraftHistoryEntry,
} from "../lib/draftHistory";
import { DiffView } from "./DiffView";

export function DraftHistory({
  entries,
  currentCode,
  hasDraft,
  onRestore,
  onRead,
  onClear,
}: {
  entries: DraftHistoryEntry[];
  currentCode: string;
  hasDraft: boolean;
  onRestore(id: number): void;
  onRead(id: number): void;
  onClear(): void;
}) {
  const [openId, setOpenId] = useState<number | null>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const kept = entries.filter((entry) => entry.status === "kept").length;

  const clear = () => {
    onClear();
    setOpenId(null);
    // Clear disappears with the last row; keep keyboard users in the card.
    headingRef.current?.focus();
  };

  return (
    <section className="panel drafts" aria-label="Draft history">
      <header className="panel__head">
        <h2 ref={headingRef} id="drafts" className="panel__title" tabIndex={-1}>
          Drafts
        </h2>
        <span className="panel__meta" title="Draft history is kept for this session">
          {entries.length ? `${entries.length} recent · ${kept} kept · session` : "empty"}
        </span>
        {entries.length ? (
          <button
            type="button"
            className="panel__action"
            aria-label="Clear draft history"
            onClick={clear}
          >
            Clear
          </button>
        ) : null}
      </header>
      <div className="drafts__body">
        {entries.length === 0 ? (
          <p className="drafts__empty">
            No drafts yet this session. Speak or type an edit, then Keep or Discard — the
            review trail collects here, with the exact diff.
          </p>
        ) : (
          entries.map((entry) => {
            const open = openId === entry.id;
            const diff = open ? diffCode(entry.before, entry.after) : null;
            const diffId = `draft-diff-${entry.id}`;
            const restore = draftRestoreState(entry, currentCode, hasDraft);
            return (
              <article key={entry.id} className="drafts__item">
                <button
                  type="button"
                  className="drafts__row"
                  aria-expanded={open}
                  aria-controls={open ? diffId : undefined}
                  onClick={() => setOpenId(open ? null : entry.id)}
                >
                  <span className={`drafts__status drafts__status--${entry.status}`}>
                    {DRAFT_OUTCOME_LABEL[entry.status]}
                  </span>
                  <span className="drafts__note" title={entry.note}>
                    {entry.note}
                  </span>
                  <span className="drafts__count drafts__count--add">+{entry.added}</span>
                  <span className="drafts__count drafts__count--remove">−{entry.removed}</span>
                  <time className="drafts__time" dateTime={entry.at}>
                    {entry.at}
                  </time>
                  <span className="drafts__chevron" aria-hidden="true">
                    {open ? "⌄" : "›"}
                  </span>
                </button>
                {open && diff ? (
                  <div
                    id={diffId}
                    className="drafts__open"
                    role="region"
                    aria-label={`Changes from ${entry.note}`}
                  >
                    <DiffView lines={diff.lines} className="drafts__diff" />
                    <div className="drafts__actions">
                      <p className="drafts__hint">{restore.hint}</p>
                      <button
                        type="button"
                        className="drafts__read"
                        title="Read this diff aloud"
                        onClick={() => onRead(entry.id)}
                      >
                        Read diff
                      </button>
                      <button
                        type="button"
                        className="drafts__restore"
                        disabled={restore.blocked}
                        title={restore.blocked ? restore.hint : undefined}
                        onClick={() => onRestore(entry.id)}
                      >
                        Restore version
                      </button>
                    </div>
                  </div>
                ) : null}
              </article>
            );
          })
        )}
      </div>
    </section>
  );
}
