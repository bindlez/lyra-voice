/**
 * The review trail behind the Drafts card. Snapshots are kept in memory so a
 * kept or discarded edit can be reopened later; the editor itself stays the
 * source of truth for the current file.
 */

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
