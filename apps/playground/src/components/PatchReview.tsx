import { useEffect, useMemo, useState } from "react";
import type { LineDiff, ReviewHunk } from "../lib/surgical";
import {
  applyReviewHunks,
  partialReviewIssue,
  reviewAddedLines,
  type ReviewSelection,
} from "../lib/surgical";
import { DiffView } from "./DiffView";

export interface PatchReviewProps {
  id?: string;
  note: string;
  diff: LineDiff;
  hunks?: ReviewHunk[];
  /** The pre-draft file, for checking a selected subset before Keep. */
  before?: string;
  onKeep(selection?: ReviewSelection | "all"): void;
  /** Keep the draft but remove added sample logs, even inside a mixed hunk. */
  onKeepWithoutLog?(selection?: ReviewSelection): void;
  /** Report the current hunk/line choice so a spoken keep uses it too. */
  onSelectionChange?(selection?: ReviewSelection): void;
  onDiscard(): void;
  onRead(): void;
}

function hunkCounts(hunk: ReviewHunk): string {
  const added = hunk.lines.filter((line) => line.kind === "add").length;
  const removed = hunk.lines.filter((line) => line.kind === "remove").length;
  return `+${added} −${removed}`;
}

/**
 * The one card that makes a live voice edit safe: exact changes, exact lines,
 * and two obvious exits. More than one hunk can be accepted independently.
 */
export function PatchReview({
  id,
  note,
  diff,
  hunks = [],
  before,
  onKeep,
  onKeepWithoutLog,
  onSelectionChange,
  onDiscard,
  onRead,
}: PatchReviewProps) {
  const [excluded, setExcluded] = useState<Set<string>>(new Set());
  const [excludedLines, setExcludedLines] = useState<Set<string>>(new Set());

  useEffect(() => {
    setExcluded(new Set());
    setExcludedLines(new Set());
  }, [diff]);

  const selected = useMemo(
    () => hunks.filter((hunk) => !excluded.has(hunk.id)),
    [hunks, excluded],
  );
  const selectedIds = useMemo(() => selected.map((hunk) => hunk.id), [selected]);
  const selectedLineExclusions = useMemo(
    () =>
      selected.flatMap((hunk) =>
        reviewAddedLines(hunk)
          .filter(({ key }) => excludedLines.has(key))
          .map(({ key }) => key),
      ),
    [excludedLines, selected],
  );
  const partial = selected.length !== hunks.length || selectedLineExclusions.length > 0;
  const includedLines = (hunk: ReviewHunk) =>
    reviewAddedLines(hunk).filter(({ key }) => !excludedLines.has(key));
  const selectedAdded = selected.reduce(
    (total, hunk) => total + includedLines(hunk).length,
    0,
  );
  const totalAdded = hunks.reduce((total, hunk) => total + reviewAddedLines(hunk).length, 0);
  const contributes = (hunk: ReviewHunk) => {
    const added = reviewAddedLines(hunk);
    return !added.length || includedLines(hunk).length > 0;
  };
  const none = selected.length === 0 || selected.every((hunk) => !contributes(hunk));
  const keepsRemoved = selected.some((hunk) => {
    const added = reviewAddedLines(hunk).length;
    const kept = includedLines(hunk).length;
    return hunk.beforeCount > 0 && added > 0 && kept > 0 && kept < added;
  });
  // Hunk selection is only honest if the assembled subset parses. Without the
  // pre-draft file the caller has not opted into validation yet; never claim it
  // passed in that case.
  const invalid = useMemo(() => {
    if (before === undefined || !partial) return null;
    return partialReviewIssue(
      applyReviewHunks(before, hunks, selectedIds, selectedLineExclusions),
    );
  }, [before, hunks, partial, selectedIds, selectedLineExclusions]);
  const hasAddedLog = selected.some((hunk) =>
    includedLines(hunk).some(
      ({ line }) => /^\s*console\.log\s*\(/.test(line.text),
    ),
  );
  const selectionPayload = useMemo<ReviewSelection | undefined>(
    () =>
      partial ? { hunks: selectedIds, excludedLines: selectedLineExclusions } : undefined,
    [partial, selectedIds, selectedLineExclusions],
  );

  useEffect(() => {
    onSelectionChange?.(selectionPayload);
  }, [onSelectionChange, selectionPayload]);

  return (
    <section id={id} className="patch" aria-label="Voice draft review">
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

      {hunks.length > 1 || hunks.some((hunk) => reviewAddedLines(hunk).length) ? (
        <details className="patch__hunks" open data-invalid={invalid ? "true" : undefined}>
          <summary>
            Choose lines to keep{" "}
            <span>
              {selected.length}/{hunks.length} changes
              {totalAdded ? ` · ${selectedAdded}/${totalAdded} added lines` : ""}
            </span>
          </summary>
          <ul>
            {hunks.map((hunk) => {
              const included = !excluded.has(hunk.id);
              const added = reviewAddedLines(hunk);
              const selectedLines = includedLines(hunk).length;
              const hunkOn = included && (added.length === 0 || selectedLines > 0);
              const allAddedSelected = added.length === 0 || selectedLines === added.length;
              const addedByIndex = new Map(added.map((line) => [line.index, line]));
              return (
                <li key={hunk.id} className="patch__hunk" data-excluded={!hunkOn || undefined}>
                  <label className="patch__hunk-toggle">
                    <input
                      type="checkbox"
                      checked={included && allAddedSelected}
                      ref={(node) => {
                        if (node) {
                          node.indeterminate =
                            included && added.length > 0 && selectedLines > 0 && selectedLines < added.length;
                        }
                      }}
                      aria-label={`Include ${hunkCounts(hunk)}`}
                      onChange={() => {
                        const turningOff = included && (added.length === 0 || selectedLines === added.length);
                        if (turningOff) {
                          setExcluded((previous) => new Set(previous).add(hunk.id));
                        } else {
                          setExcluded((previous) => {
                            const next = new Set(previous);
                            next.delete(hunk.id);
                            return next;
                          });
                          setExcludedLines((previous) => {
                            const next = new Set(previous);
                            added.forEach((line) => next.delete(line.key));
                            return next;
                          });
                        }
                      }}
                    />
                    <span className="patch__hunk-count">{hunkCounts(hunk)}</span>
                  </label>
                  <div className="patch__hunk-lines">
                    {hunk.lines.map((line, index) => {
                      const addedLine = addedByIndex.get(index);
                      return addedLine ? (
                        <label key={addedLine.key} className="patch__diff-line">
                          <input
                            type="checkbox"
                            checked={included && !excludedLines.has(addedLine.key)}
                            disabled={!included}
                            aria-label={`Keep added line ${index + 1}: ${line.text || "blank"}`}
                            onChange={() =>
                              setExcludedLines((previous) => {
                                const next = new Set(previous);
                                if (next.has(addedLine.key)) next.delete(addedLine.key);
                                else next.add(addedLine.key);
                                return next;
                              })
                            }
                          />
                          <code data-kind={line.kind}>+{line.text || " "}</code>
                        </label>
                      ) : (
                        <code key={index} data-kind={line.kind}>
                          {line.kind === "remove" ? "−" : " "}
                          {line.text || " "}
                        </code>
                      );
                    })}
                  </div>
                </li>
              );
            })}
          </ul>
        </details>
      ) : null}

      {invalid ? (
        <p className="patch__hunk-warning" role="alert">
          This selection does not parse: {invalid}. Keep the full draft or adjust the selected changes.
        </p>
      ) : null}
      {none ? (
        <p className="patch__hunk-empty" role="status">
          No changes are selected. Check a hunk or an added line, or use Keep all.
        </p>
      ) : null}
      {keepsRemoved && !none ? (
        <p className="patch__hunk-note">
          Part of a replacement is selected, so its removed original lines stay too. Keep
          all added lines to apply the replacement fully.
        </p>
      ) : null}

      <footer className="patch__foot">
        <p className="patch__hint">
          Say “keep” · “discard” · “what changed”
          {totalAdded ? " · choose added lines above to keep part" : ""}
        </p>
        <div className="patch__actions">
          <button type="button" className="patch__read" onClick={onRead}>
            Read diff
          </button>
          <button type="button" className="patch__discard" onClick={onDiscard}>
            Discard
          </button>
          <button
            type="button"
            className="patch__keep"
            disabled={none || Boolean(invalid)}
            onClick={() => onKeep(selectionPayload)}
            title={
              invalid
                ? "The selected changes do not parse; keep all or adjust the selection"
                : partial
                  ? "Keep only the selected changes"
                  : "Keep every change"
            }
          >
            {partial
              ? totalAdded
                ? `Keep selected (${selectedAdded}/${totalAdded} lines)`
                : `Keep selected (${selected.length}/${hunks.length})`
              : "Keep draft"}
          </button>
          {partial ? (
            <button type="button" className="patch__keep-all" onClick={() => onKeep("all")}>
              Keep all
            </button>
          ) : null}
          {hasAddedLog && onKeepWithoutLog ? (
            <button
              type="button"
              className="patch__keep-logs"
              disabled={Boolean(invalid)}
              onClick={() => onKeepWithoutLog(selectionPayload)}
              title="Keep the draft without the added console.log lines"
            >
              Drop added logs
            </button>
          ) : null}
        </div>
      </footer>
    </section>
  );
}
