/**
 * The review trail behind the Drafts card. Snapshots are kept in memory so a
 * kept or discarded edit can be reopened later; the editor itself stays the
 * source of truth for the current file.
 */

import { parseNumberWords, parseOrdinal } from "@lyra/voice";

export type DraftOutcome = "kept" | "discarded" | "reverted";

export const DRAFT_OUTCOME_LABEL: Record<DraftOutcome, string> = {
  kept: "Kept",
  discarded: "Discarded",
  reverted: "Reverted",
};

export interface DraftHistoryEntry {
  id: number;
  note: string;
  status: DraftOutcome;
  at: string;
  before: string;
  after: string;
  added: number;
  removed: number;
}

export const DRAFT_HISTORY_LIMIT = 8;

/** Which archived draft a spoken “what changed” means. */
export type DraftSelector =
  | { kind: "outcome"; outcome: DraftOutcome }
  | { kind: "position"; position: number };

export type DraftSelection =
  | { kind: "found"; entry: DraftHistoryEntry; position: number }
  | { kind: "missing"; reason: "empty" | "outcome" | "position"; count: number };

/** What a spoken selector word turned out to be; `live` is the open draft. */
export type DraftWordSelection = DraftSelector | "live";

export interface DraftRestoreState {
  blocked: boolean;
  hint: string;
}

/** One rule for both the button state and the hook guard. */
export function draftRestoreState(
  entry: DraftHistoryEntry,
  currentCode: string,
  hasDraft: boolean,
): DraftRestoreState {
  if (hasDraft) {
    return {
      blocked: true,
      hint: "Finish or discard the current draft to restore this version.",
    };
  }
  if (entry.after === currentCode) {
    return { blocked: true, hint: "This version is already in the editor." };
  }
  return { blocked: false, hint: "Restore brings this version back as a new draft." };
}

/** Newest first, capped so the card stays a card rather than an archive. */
export function addDraftHistory(
  entries: readonly DraftHistoryEntry[],
  entry: DraftHistoryEntry,
): DraftHistoryEntry[] {
  return [entry, ...entries].slice(0, DRAFT_HISTORY_LIMIT);
}

/**
 * Pick the archived draft a selector names: the newest one with an outcome, or
 * the Nth newest overall. Position 1 is the top row of the Drafts card.
 */
export function selectDraftHistory(
  entries: readonly DraftHistoryEntry[],
  selector: DraftSelector,
): DraftSelection {
  if (!entries.length) return { kind: "missing", reason: "empty", count: 0 };
  const index =
    selector.kind === "outcome"
      ? entries.findIndex((entry) => entry.status === selector.outcome)
      : Number.isInteger(selector.position)
        ? selector.position - 1
        : -1;
  if (index < 0) {
    return {
      kind: "missing",
      reason: selector.kind === "outcome" ? "outcome" : "position",
      count: entries.length,
    };
  }
  if (index >= entries.length) {
    return { kind: "missing", reason: "position", count: entries.length };
  }
  return { kind: "found", entry: entries[index]!, position: index + 1 };
}

/**
 * The outcome a spoken word names. Recognisers hand back either the adjective or
 * the verb, and people describe an undone keep both ways, so both land here.
 */
export function draftOutcomeFromWord(word: string): DraftOutcome | null {
  const cleaned = word.trim().toLowerCase();
  if (cleaned === "kept" || cleaned === "keep") return "kept";
  if (cleaned === "discarded" || cleaned === "discard" || cleaned === "scrap" || cleaned === "scrapped") {
    return "discarded";
  }
  if (cleaned === "reverted" || cleaned === "revert" || cleaned === "undone") {
    return "reverted";
  }
  return null;
}

/**
 * One spoken word → the draft it means: an outcome, a position (1 is the newest
 * row), the live draft, or nothing recognisable. Recognisers hand back digits,
 * ordinals and number words for the same position, so all three land here.
 */
export function draftSelectorFromWord(word: string): DraftWordSelection | null {
  const cleaned = word.trim().toLowerCase();
  if (cleaned === "live" || cleaned === "current" || cleaned === "staged") return "live";
  if (cleaned === "last" || cleaned === "latest" || cleaned === "newest" || cleaned === "recent") {
    return { kind: "position", position: 1 };
  }
  const numeric = /^(\d+)(?:st|nd|rd|th)?$/.exec(cleaned);
  const position = numeric
    ? Number(numeric[1])
    : (parseOrdinal(cleaned) ?? parseNumberWords(cleaned));
  if (position !== null) return { kind: "position", position };
  const outcome = draftOutcomeFromWord(cleaned);
  return outcome ? { kind: "outcome", outcome } : null;
}

const DRAFT_POSITION_WORDS = [
  "Latest",
  "Second",
  "Third",
  "Fourth",
  "Fifth",
  "Sixth",
  "Seventh",
  "Eighth",
];

/** Spoken position of an archived review; 1 is the newest row. */
export function draftPositionWord(position: number): string {
  return DRAFT_POSITION_WORDS[position - 1] ?? `Number ${position}`;
}

/** The sentence for a selection that found nothing; `null` never reaches it. */
export function draftSelectionMessage(
  selector: DraftSelector,
  selection: Extract<DraftSelection, { kind: "missing" }>,
): string {
  if (selection.reason === "empty") return "There are no archived drafts yet.";
  if (selector.kind === "outcome") {
    return `There's no ${DRAFT_OUTCOME_LABEL[selector.outcome].toLowerCase()} draft in the history.`;
  }
  return selection.count === 1
    ? "There's only one draft in the history."
    : `There are only ${selection.count} drafts in the history.`;
}

/** Update one outcome (for Undo after a keep) without mutating the list. */
export function setDraftHistoryStatus(
  entries: readonly DraftHistoryEntry[],
  id: number,
  status: DraftOutcome,
): DraftHistoryEntry[] {
  let changed = false;
  const next = entries.map((entry) => {
    if (entry.id !== id || entry.status === status) return entry;
    changed = true;
    return { ...entry, status };
  });
  return changed ? next : (entries as DraftHistoryEntry[]);
}
