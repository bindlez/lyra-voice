import { describe, expect, it, vi } from "vitest";
import {
  addBuildRecord,
  createBuildRecord,
  EMPTY_WORKSPACE,
  readWorkspace,
  setWorkspaceDraft,
  setWorkspaceDraftHistory,
  setWorkspaceLastRun,
  writeWorkspace,
  type WorkspaceState,
} from "./buildSession";
import { BuildSession, IDLE_BUILD } from "./buildSessionStore";
import type { DraftHistoryEntry } from "./draftHistory";

function storage(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  return {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => void data.set(key, value),
    removeItem: (key: string) => void data.delete(key),
    data,
  };
}

function record(request: string, code: string) {
  return createBuildRecord({ request, code, name: "answer", runnable: true, at: 1 });
}

function history(id: number): DraftHistoryEntry {
  return {
    id,
    note: `review ${id}`,
    status: "kept",
    at: "12:00:00",
    before: "before",
    after: "after",
    added: 1,
    removed: 0,
  };
}

describe("BuildSession", () => {
  it("starts from the starter file and owns the live build state", () => {
    const build = record("answer", "function answer() { return 42; }");
    const session = new BuildSession({ starter: "starter", storage: null });

    expect(session.code).toBe("starter");
    expect(session.workspace.records).toEqual([]);
    expect(session.build).toEqual(IDLE_BUILD);
    expect(session.draft).toBeNull();

    session.setCode(build.code);
    session.setDraft({
      before: "starter",
      selection: { start: 0, end: 0 },
      note: "Build: answer",
    });
    session.setActiveBuild({ request: "answer", before: "starter", code: build.code });
    session.setLastBuild({ request: "answer", code: build.code });
    session.setBuild({ phase: "done", request: "answer", message: "done" });
    session.setFailure({
      request: "answer",
      message: "stopped",
      draft: null,
      text: "",
    });

    expect(session.code).toBe(build.code);
    expect(session.workspace.code).toBe(build.code);
    expect(session.draft?.note).toBe("Build: answer");
    expect(session.activeBuild?.code).toBe(build.code);
    expect(session.lastBuild?.request).toBe("answer");
    expect(session.build.phase).toBe("done");
    expect(session.failure?.message).toBe("stopped");
  });

  it("hydrates a durable draft with its build, target, trail and last run", () => {
    const build = record("answer", "function answer() { return 42; }");
    const other = createBuildRecord({
      request: "other",
      code: "function other() { return 1; }",
      name: "other",
      runnable: true,
      at: 2,
    });
    let workspace: WorkspaceState = {
      ...EMPTY_WORKSPACE,
      code: build.code,
    };
    workspace = addBuildRecord(workspace, build);
    workspace = addBuildRecord(workspace, other);
    workspace = { ...workspace, activeId: build.id };
    workspace = setWorkspaceDraft(workspace, {
      before: "const old = true;",
      selection: { start: 0, end: 4 },
      note: "Build: answer",
      build: {
        request: "answer",
        code: build.code,
        previous: { request: "old", code: "function old() { return 0; }" },
        runnable: true,
        checks: { total: 1, passed: 1, failed: 0, results: [] },
      },
    });
    workspace = setWorkspaceDraftHistory(workspace, [history(4)]);
    workspace = setWorkspaceLastRun(workspace, {
      ok: false,
      error: "ReferenceError: nope",
      code: build.code,
      source: "build",
    });
    const fake = storage();
    writeWorkspace(workspace, fake);

    const session = new BuildSession({ starter: "starter", storage: fake });
    expect(session.code).toBe(build.code);
    expect(session.workspace.activeId).toBe(build.id);
    expect(session.draft?.before).toBe("const old = true;");
    expect(session.activeBuild).toMatchObject({
      request: "answer",
      before: "const old = true;",
      code: build.code,
      runnable: true,
      previous: { request: "old", code: "function old() { return 0; }" },
    });
    expect(session.lastBuild?.code).toContain("function answer()");
    expect(session.draftHistory.map((entry) => entry.id)).toEqual([4]);
    expect(session.lastRun?.error).toBe("ReferenceError: nope");
    expect(session.nextHistoryId()).toBe(5);
  });

  it("persists workspace and draft mutations through one debounced owner", () => {
    const fake = storage();
    const session = new BuildSession({ starter: "starter", storage: fake });
    const build = record("answer", "function answer() { return 42; }");

    session.setCode(build.code);
    session.addRecord(build);
    session.setDraft({
      before: "starter",
      selection: { start: 0, end: 0 },
      note: "Build: answer",
      build: { request: "answer", code: build.code },
    });
    session.setDraftHistory([history(1)]);
    session.setLastRun({ ok: true, code: build.code, source: "build" });

    expect(session.flushPersistence()).toBe(true);
    const restored = readWorkspace(fake);
    expect(restored?.code).toBe(build.code);
    expect(restored?.records).toHaveLength(1);
    expect(restored?.draft?.note).toBe("Build: answer");
    expect(restored?.draftHistory.map((entry) => entry.id)).toEqual([1]);
    expect(restored?.lastRun?.ok).toBe(true);
  });

  it("clears durable data without resetting the in-memory workspace", () => {
    const fake = storage();
    const session = new BuildSession({ starter: "starter", storage: fake });
    session.setCode("const kept = true;");
    session.flushPersistence();
    expect(readWorkspace(fake)?.code).toBe("const kept = true;");

    session.clearPersisted();
    expect(readWorkspace(fake)).toBeNull();
    expect(session.code).toBe("const kept = true;");
  });

  it("notifies subscribers until they unsubscribe", () => {
    const session = new BuildSession({ storage: null });
    let calls = 0;
    const unsubscribe = session.subscribe(() => {
      calls += 1;
    });

    session.setDraft({
      before: "",
      selection: { start: 0, end: 0 },
      note: "review",
    });
    expect(calls).toBe(1);
    unsubscribe();
    session.setDraft(null);
    expect(calls).toBe(1);
    session.dispose();
  });

  it("owns active-build, record and target mutations through narrow actions", () => {
    const session = new BuildSession({ storage: null });
    const build = record("answer", "function answer() { return 42; }");
    session.setActiveBuild({ request: "answer", before: "" });

    session.updateActiveBuild((active) => {
      active.code = build.code;
      active.runnable = false;
    });
    session.addRecord(build);
    session.setActiveId(build.id);
    session.updateRecord(build.id, { runnable: false });

    expect(session.activeBuild).toMatchObject({ code: build.code, runnable: false });
    expect(session.workspace.activeId).toBe(build.id);
    expect(session.workspace.records[0]?.runnable).toBe(false);
  });

  it("debounces rapid writes, keeps the latest value and cancels on dispose", () => {
    vi.useFakeTimers();
    try {
      const fake = storage();
      const session = new BuildSession({ starter: "starter", storage: fake, persistDelay: 100 });
      session.setCode("const first = true;");
      session.setCode("const second = true;");
      vi.advanceTimersByTime(99);
      expect(readWorkspace(fake)).toBeNull();
      vi.advanceTimersByTime(1);
      expect(readWorkspace(fake)?.code).toBe("const second = true;");

      session.setCode("const lost = true;");
      session.dispose();
      session.setCode("const afterDispose = true;");
      expect(session.flushPersistence()).toBe(false);
      vi.advanceTimersByTime(100);
      expect(readWorkspace(fake)?.code).toBe("const second = true;");

      session.resume();
      session.setCode("const resumed = true;");
      vi.advanceTimersByTime(100);
      expect(readWorkspace(fake)?.code).toBe("const resumed = true;");
    } finally {
      vi.useRealTimers();
    }
  });

  it("resets the whole session to a fresh starter workspace", () => {
    const session = new BuildSession({ starter: "starter", storage: null });
    const build = record("answer", "function answer() { return 42; }");
    session.addRecord(build);
    session.setDraft({ before: "x", selection: { start: 0, end: 1 }, note: "draft" });
    session.setBuild({ phase: "failed", request: "answer", message: "nope" });

    session.resetWorkspace("fresh");

    expect(session.code).toBe("fresh");
    expect(session.workspace.records).toEqual([]);
    expect(session.workspace.activeId).toBeNull();
    expect(session.draft).toBeNull();
    expect(session.build).toEqual(IDLE_BUILD);
  });
});
