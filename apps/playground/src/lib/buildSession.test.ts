import { describe, expect, it } from "vitest";
import {
  addBuildRecord,
  activeBuild,
  boundDraftHistory,
  clearWorkspace,
  createBuildRecord,
  EMPTY_WORKSPACE,
  pickActiveId,
  readWorkspace,
  reconcileWorkspace,
  removeBuildRecord,
  setWorkspaceDraft,
  setWorkspaceDraftHistory,
  setWorkspaceLastRun,
  WORKSPACE_RECORD_LIMIT,
  WORKSPACE_STORAGE_KEY,
  workspaceSnapshot,
  writeWorkspace,
  type WorkspaceState,
} from "./buildSession";
import { DRAFT_HISTORY_LIMIT, type DraftHistoryEntry } from "./draftHistory";

function storage(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  return {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => void data.set(key, value),
    removeItem: (key: string) => void data.delete(key),
    data,
  };
}

function record(request: string, code: string, at = 1) {
  return createBuildRecord({ request, code, name: "answer", runnable: true, at });
}

function historyEntry(id: number, status: DraftHistoryEntry["status"] = "kept"): DraftHistoryEntry {
  return {
    id,
    note: `review ${id}`,
    status,
    at: "12:00:00",
    before: "before",
    after: "after",
    added: 1,
    removed: 0,
  };
}

describe("build workspace", () => {
  it("adds a kept build and makes it active", () => {
    const first = record("answer", "function answer() {}", 1);
    let state: WorkspaceState = { ...EMPTY_WORKSPACE, code: first.code };
    state = addBuildRecord(state, first);

    expect(activeBuild(state)?.id).toBe(first.id);
    expect(state.records).toHaveLength(1);
  });

  it("replaces a record with the same id instead of duplicating it", () => {
    const first = record("answer", "function answer() { return 1; }", 1);
    let state = addBuildRecord(EMPTY_WORKSPACE, first);
    state = addBuildRecord(state, { ...first, checks: { total: 1, passed: 1, failed: 0, results: [] } });

    expect(state.records).toHaveLength(1);
    expect(state.records[0]!.checks?.passed).toBe(1);
  });

  it("keeps an explicit target and falls back to the latest record", () => {
    const first = record("first", "function first() {}", 1);
    const second = record("second", "function second() {}", 2);
    const state = addBuildRecord(addBuildRecord(EMPTY_WORKSPACE, first), second);

    expect(pickActiveId(state, { preferred: first.id })).toBe(first.id);
    expect(pickActiveId(state, { preferred: "missing" })).toBe(second.id);
    expect(pickActiveId({ ...state, activeId: null })).toBe(second.id);
  });

  it("removes a record and moves the active pointer", () => {
    const first = record("first", "function first() {}", 1);
    const second = record("second", "function second() {}", 2);
    let state = addBuildRecord(addBuildRecord(EMPTY_WORKSPACE, first), second);
    state = removeBuildRecord(state, second.id);

    expect(state.records).toHaveLength(1);
    expect(state.activeId).toBe(first.id);
  });

  it("round-trips the file, draft, bounded history and last run", () => {
    const fake = storage();
    const build = record("answer", "function answer() { return 42; }");
    const draft = {
      before: "const old = true;",
      selection: { start: 0, end: 4 },
      note: "Build: answer",
    };
    let state = addBuildRecord({ ...EMPTY_WORKSPACE, code: build.code }, build);
    state = setWorkspaceDraft(state, draft);
    state = setWorkspaceDraftHistory(
      state,
      Array.from({ length: DRAFT_HISTORY_LIMIT + 3 }, (_, index) => historyEntry(index + 1)),
    );
    state = setWorkspaceLastRun(state, {
      ok: false,
      error: "ReferenceError: nope",
      code: build.code,
      source: "build",
    });

    expect(writeWorkspace(state, fake)).toBe(true);
    const restored = readWorkspace(fake);

    expect(restored).not.toBeNull();
    expect(restored!.code).toBe(build.code);
    expect(restored!.draft).toEqual(draft);
    expect(restored!.draftHistory).toHaveLength(DRAFT_HISTORY_LIMIT);
    expect(restored!.lastRun).toEqual({
      ok: false,
      error: "ReferenceError: nope",
      code: build.code,
      source: "build",
    });
  });

  it("round-trips only valid, current-version workspaces", () => {
    const fake = storage();
    const build = record("answer", "function answer() { return 42; }");
    const state = addBuildRecord({ ...EMPTY_WORKSPACE, code: build.code }, build);

    expect(writeWorkspace(state, fake)).toBe(true);
    expect(readWorkspace(fake)).toEqual(state);

    fake.setItem(WORKSPACE_STORAGE_KEY, JSON.stringify({ ...state, version: 99 }));
    expect(readWorkspace(fake)).toBeNull();

    fake.setItem(WORKSPACE_STORAGE_KEY, "{not json");
    expect(readWorkspace(fake)).toBeNull();
  });

  it("drops corrupt records but keeps a usable file", () => {
    const parsed = reconcileWorkspace({
      version: 1,
      code: "function answer() {}",
      records: [{ id: "bad" }, null],
      activeId: "bad",
    });

    expect(parsed?.code).toBe("function answer() {}");
    expect(parsed?.records).toEqual([]);
    expect(parsed?.activeId).toBeNull();
    expect(parsed?.draft).toBeNull();
    expect(parsed?.draftHistory).toEqual([]);
    expect(parsed?.lastRun).toBeNull();
  });

  it("drops a corrupt draft, invalid history rows and a bad last run", () => {
    const parsed = reconcileWorkspace({
      version: 1,
      code: "const x = 1;",
      records: [],
      activeId: null,
      draft: { before: "x", note: "n", selection: { start: 5, end: 1 } },
      draftHistory: [
        historyEntry(1),
        { ...historyEntry(2), status: "banana" },
        { ...historyEntry(3), id: "three" },
      ],
      lastRun: { ok: "yes" },
    });

    expect(parsed?.draft).toBeNull();
    expect(parsed?.draftHistory.map((entry) => entry.id)).toEqual([1]);
    expect(parsed?.lastRun).toBeNull();
  });

  it("survives a storage adapter that throws", () => {
    const broken = {
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("quota");
      },
      removeItem: () => {
        throw new Error("blocked");
      },
    };

    expect(readWorkspace(broken)).toBeNull();
    expect(writeWorkspace({ ...EMPTY_WORKSPACE, code: "x" }, broken)).toBe(false);
    expect(() => clearWorkspace(broken)).not.toThrow();
  });

  it("bounds records and repairs a stale active id on write", () => {
    let state: WorkspaceState = { ...EMPTY_WORKSPACE, code: "x" };
    for (let index = 0; index < WORKSPACE_RECORD_LIMIT + 5; index += 1) {
      state = addBuildRecord(state, record(`request ${index}`, "function answer() {}", index + 1));
    }
    const snapshot = workspaceSnapshot(state);

    expect(snapshot.records).toHaveLength(WORKSPACE_RECORD_LIMIT);
    expect(snapshot.activeId).toBe(state.records[state.records.length - 1]!.id);
    expect(snapshot.records.at(-1)?.request).toBe(`request ${WORKSPACE_RECORD_LIMIT + 4}`);

    const stale = workspaceSnapshot({ ...state, activeId: "missing" });
    expect(stale.activeId).toBe(stale.records.at(-1)?.id);
  });

  it("validates drafts and history before storing them", () => {
    const state = { ...EMPTY_WORKSPACE, code: "x" };
    const invalidDraft = {
      before: "x",
      note: "n",
      selection: { start: -1, end: 0 },
    };
    const nextDraft = setWorkspaceDraft(state, invalidDraft);
    expect(nextDraft.draft).toBeNull();

    const bounded = boundDraftHistory([
      historyEntry(1),
      { ...historyEntry(2), status: "nope" as DraftHistoryEntry["status"] },
      historyEntry(3),
    ]);
    expect(bounded.map((entry) => entry.id)).toEqual([1, 3]);
  });
});
