import { describe, expect, it } from "vitest";
import {
  DRAFT_HISTORY_LIMIT,
  addDraftHistory,
  draftOutcomeFromWord,
  draftPositionWord,
  draftRestoreState,
  draftSelectionMessage,
  draftSelectorFromWord,
  selectDraftHistory,
  setDraftHistoryStatus,
  type DraftHistoryEntry,
} from "./draftHistory";

function entry(id: number, status: DraftHistoryEntry["status"] = "kept"): DraftHistoryEntry {
  return {
    id,
    note: `draft ${id}`,
    status,
    at: "12:00:00",
    before: "a",
    after: "b",
    added: 1,
    removed: 0,
  };
}

describe("addDraftHistory", () => {
  it("puts the newest outcome first", () => {
    const next = addDraftHistory([entry(1)], entry(2));
    expect(next.map((item) => item.id)).toEqual([2, 1]);
  });

  it("caps the trail so the card stays scannable", () => {
    let entries: DraftHistoryEntry[] = [];
    for (let id = 1; id <= DRAFT_HISTORY_LIMIT + 3; id += 1) {
      entries = addDraftHistory(entries, entry(id));
    }
    expect(entries).toHaveLength(DRAFT_HISTORY_LIMIT);
    expect(entries[0]?.id).toBe(DRAFT_HISTORY_LIMIT + 3);
    expect(entries.at(-1)?.id).toBe(4);
  });
});

describe("draftRestoreState", () => {
  it("allows a version that differs from the editor", () => {
    expect(draftRestoreState(entry(1), "a", false)).toEqual({
      blocked: false,
      hint: "Restore brings this version back as a new draft.",
    });
  });

  it("explains both ways restore can be unavailable", () => {
    expect(draftRestoreState(entry(1), "other", true)).toEqual({
      blocked: true,
      hint: "Finish or discard the current draft to restore this version.",
    });
    expect(draftRestoreState(entry(1), "b", false)).toEqual({
      blocked: true,
      hint: "This version is already in the editor.",
    });
  });
});

describe("selectDraftHistory", () => {
  const history = [entry(3, "discarded"), entry(2, "kept"), entry(1, "kept")];

  it("finds the newest review with an outcome", () => {
    const kept = selectDraftHistory(history, { kind: "outcome", outcome: "kept" });
    expect(kept).toMatchObject({ kind: "found", position: 2 });
    expect(kept.kind === "found" && kept.entry.id).toBe(2);

    const discarded = selectDraftHistory(history, { kind: "outcome", outcome: "discarded" });
    expect(discarded.kind === "found" && discarded.entry.id).toBe(3);
  });

  it("counts positions from the newest row, starting at one", () => {
    expect(selectDraftHistory(history, { kind: "position", position: 1 })).toMatchObject({
      kind: "found",
      position: 1,
    });
    const second = selectDraftHistory(history, { kind: "position", position: 2 });
    expect(second.kind === "found" && second.entry.id).toBe(2);
    const third = selectDraftHistory(history, { kind: "position", position: 3 });
    expect(third.kind === "found" && third.entry.id).toBe(1);
  });

  it("says why there is nothing to read", () => {
    expect(selectDraftHistory([], { kind: "position", position: 1 })).toEqual({
      kind: "missing",
      reason: "empty",
      count: 0,
    });
    expect(selectDraftHistory(history, { kind: "outcome", outcome: "reverted" })).toEqual({
      kind: "missing",
      reason: "outcome",
      count: 3,
    });
    for (const position of [0, -1, 4, 1.5]) {
      expect(selectDraftHistory(history, { kind: "position", position })).toEqual({
        kind: "missing",
        reason: "position",
        count: 3,
      });
    }
  });
});

describe("draftOutcomeFromWord", () => {
  it("accepts the adjective, the verb, and the way people describe an undone keep", () => {
    expect(draftOutcomeFromWord("kept")).toBe("kept");
    expect(draftOutcomeFromWord("Keep")).toBe("kept");
    expect(draftOutcomeFromWord("discarded")).toBe("discarded");
    expect(draftOutcomeFromWord("scrap")).toBe("discarded");
    expect(draftOutcomeFromWord("scrapped")).toBe("discarded");
    expect(draftOutcomeFromWord("reverted")).toBe("reverted");
    expect(draftOutcomeFromWord("undone")).toBe("reverted");
    expect(draftOutcomeFromWord("banana")).toBeNull();
  });
});

describe("draftSelectorFromWord", () => {
  it("reads the live draft from the words people use for it", () => {
    expect(draftSelectorFromWord("live")).toBe("live");
    expect(draftSelectorFromWord("Current")).toBe("live");
    expect(draftSelectorFromWord("staged")).toBe("live");
  });

  it("reads a position from ordinals, digits, number words and “last”", () => {
    expect(draftSelectorFromWord("last")).toEqual({ kind: "position", position: 1 });
    expect(draftSelectorFromWord("newest")).toEqual({ kind: "position", position: 1 });
    expect(draftSelectorFromWord("second")).toEqual({ kind: "position", position: 2 });
    expect(draftSelectorFromWord("2nd")).toEqual({ kind: "position", position: 2 });
    expect(draftSelectorFromWord("3")).toEqual({ kind: "position", position: 3 });
    expect(draftSelectorFromWord("two")).toEqual({ kind: "position", position: 2 });
    expect(draftSelectorFromWord("zero")).toEqual({ kind: "position", position: 0 });
    expect(draftSelectorFromWord("recent")).toEqual({ kind: "position", position: 1 });
  });

  it("reads an outcome, and nothing for a word that names neither", () => {
    expect(draftSelectorFromWord("kept")).toEqual({ kind: "outcome", outcome: "kept" });
    expect(draftSelectorFromWord("discard")).toEqual({ kind: "outcome", outcome: "discarded" });
    expect(draftSelectorFromWord("undone")).toEqual({ kind: "outcome", outcome: "reverted" });
    expect(draftSelectorFromWord("banana")).toBeNull();
  });
});

describe("draftSelectionMessage", () => {
  it("names the missing outcome or the draft count", () => {
    expect(
      draftSelectionMessage(
        { kind: "outcome", outcome: "reverted" },
        { kind: "missing", reason: "outcome", count: 2 },
      ),
    ).toBe("There's no reverted draft in the history.");
    expect(
      draftSelectionMessage(
        { kind: "position", position: 5 },
        { kind: "missing", reason: "position", count: 2 },
      ),
    ).toBe("There are only 2 drafts in the history.");
    expect(
      draftSelectionMessage(
        { kind: "position", position: 2 },
        { kind: "missing", reason: "position", count: 1 },
      ),
    ).toBe("There's only one draft in the history.");
    expect(
      draftSelectionMessage(
        { kind: "position", position: 1 },
        { kind: "missing", reason: "empty", count: 0 },
      ),
    ).toBe("There are no archived drafts yet.");
  });
});

describe("draftPositionWord", () => {
  it("names the first rows and falls back beyond the history cap", () => {
    expect(draftPositionWord(1)).toBe("Latest");
    expect(draftPositionWord(2)).toBe("Second");
    expect(draftPositionWord(8)).toBe("Eighth");
    expect(draftPositionWord(9)).toBe("Number 9");
  });
});

describe("setDraftHistoryStatus", () => {
  it("renames a kept draft as reverted without touching its snapshot", () => {
    const original = [entry(1), entry(2, "discarded")];
    const next = setDraftHistoryStatus(original, 1, "reverted");
    expect(next[0]?.status).toBe("reverted");
    expect(next[0]?.before).toBe("a");
    expect(next[1]).toBe(original[1]);
    expect(original[0]?.status).toBe("kept");
  });

  it("returns the same list when nothing changes", () => {
    const original = [entry(1, "reverted")];
    expect(setDraftHistoryStatus(original, 1, "reverted")).toBe(original);
    expect(setDraftHistoryStatus(original, 99, "kept")).toBe(original);
  });
});
