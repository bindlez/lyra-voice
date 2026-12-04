import { describe, expect, it } from "vitest";
import {
  DRAFT_HISTORY_LIMIT,
  addDraftHistory,
  draftRestoreState,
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
