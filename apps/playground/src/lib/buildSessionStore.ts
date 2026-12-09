import type { BuildState, CheckCase, CheckSummary } from "@lyra/voice";
import { functionName } from "./coder";
import {
  addBuildRecord,
  activeBuild,
  boundDraftHistory,
  clearWorkspace,
  EMPTY_WORKSPACE,
  readWorkspace,
  WORKSPACE_VERSION,
  writeWorkspace,
  type BuildRecord,
  type DraftBuild,
  type WorkspaceState,
} from "./buildSession";
import type { DraftHistoryEntry } from "./draftHistory";
import { functionBlock } from "./surgical";
import type { RunSnapshot } from "./runInsight";

export const IDLE_BUILD: BuildState = { phase: "idle", request: "", message: "" };

export interface DraftState {
  before: string;
  selection: { start: number; end: number };
  note: string;
  /** Survives refresh so Keep still commits the build the draft came from. */
  build?: DraftBuild;
}

export interface KeptDraft {
  before: string;
  after: string;
  selection: { start: number; end: number };
  historyId: number;
}

export interface BuildPrevious {
  request: string;
  code: string;
}

/** The build in flight, including the draft it opened and the prior block it revises. */
export interface ActiveBuild {
  request: string;
  before: string;
  code?: string;
  previous?: BuildPrevious;
  draft?: DraftState;
  checks?: CheckSummary;
  checkCases?: CheckCase[];
  runnable?: boolean;
}

/** The serializable half of an active build, stored beside its open review. */
export function snapshotDraftBuild(active: Readonly<ActiveBuild>): DraftBuild {
  return {
    request: active.request,
    ...(active.code ? { code: active.code } : {}),
    ...(active.previous ? { previous: active.previous } : {}),
    ...(active.checks ? { checks: active.checks } : {}),
    ...(active.checkCases?.length ? { checkCases: active.checkCases } : {}),
    ...(active.runnable !== undefined ? { runnable: active.runnable } : {}),
  };
}

/** One frozen record of a failed build; the only thing Fix it acts on. */
export interface FailedBuild {
  request: string;
  message: string;
  error?: string;
  failure?: NonNullable<BuildState["failure"]>;
  code?: string;
  previous?: BuildPrevious;
  draft: DraftState | null;
  /** The live text at the moment it failed, to detect a later manual edit. */
  text: string;
  checks?: CheckSummary;
}

export interface FixContext {
  previous?: BuildPrevious;
  lastRun?: RunSnapshot;
  fixHint?: string;
  target?: import("@lyra/voice").BuildContext["target"];
}

interface SessionState {
  code: string;
  records: BuildRecord[];
  activeId: string | null;
  draft: DraftState | null;
  draftHistory: DraftHistoryEntry[];
  lastRun: RunSnapshot | null;
  lastKeep: KeptDraft | null;
  build: BuildState;
  activeBuild: Readonly<ActiveBuild> | null;
  failure: FailedBuild | null;
  lastBuild: BuildPrevious | null;
  fixContext: FixContext | null;
  fixHint: string | null;
}

/** Every live field except the two folded into `workspace`, so the shape is
 * derived once instead of duplicated and silently drifting. */
export type BuildSessionSnapshot = Readonly<
  Omit<SessionState, "records" | "activeId">
> & {
  workspace: Readonly<WorkspaceState>;
};

type StorageLike = Pick<Storage, "getItem" | "setItem" | "removeItem">;

export interface BuildSessionOptions {
  starter?: string;
  storage?: StorageLike | null;
  /** Tests can shorten the debounce; production keeps the existing 250 ms. */
  persistDelay?: number;
}

/**
 * The single owner of live build/session state.
 *
 * The playground hook reads a snapshot from this store and calls its actions;
 * no React state or refs are needed for build, draft, failure, target or the
 * durable workspace. Persistence is debounced inside the store so the hook
 * cannot diverge from what was written.
 */
export class BuildSession {
  private state: SessionState;
  private snapshot: BuildSessionSnapshot;
  private listeners = new Set<() => void>();
  private persistTimer: ReturnType<typeof setTimeout> | null = null;
  private historySequence = 0;
  private active = true;
  private readonly storage: StorageLike | null | undefined;
  private readonly persistDelay: number;

  constructor(options: BuildSessionOptions = {}) {
    this.storage = options.storage;
    this.persistDelay = options.persistDelay ?? 250;
    const restored =
      options.storage === undefined ? readWorkspace() : readWorkspace(options.storage);
    const starter = options.starter ?? "";
    const initial = restored ?? { ...EMPTY_WORKSPACE, code: starter };
    const code = initial.code.trim() ? initial.code : starter;
    const draft = initial.draft ?? null;
    const records = initial.records;
    const activeId = initial.activeId;
    const draftHistory = initial.draftHistory;
    const lastRun = initial.lastRun;
    const saved = draft?.build;
    const activeBuildState: ActiveBuild | null = saved
      ? {
          request: saved.request,
          before: draft!.before,
          ...(saved.code ? { code: saved.code } : {}),
          ...(saved.previous ? { previous: saved.previous } : {}),
          ...(saved.checks ? { checks: saved.checks } : {}),
          ...(saved.checkCases?.length ? { checkCases: saved.checkCases } : {}),
          ...(saved.runnable !== undefined ? { runnable: saved.runnable } : {}),
          draft: draft!,
        }
      : null;
    const restoredRecord = activeBuild({
      ...EMPTY_WORKSPACE,
      code,
      records,
      activeId,
    });
    const restoredName =
      restoredRecord?.name ?? (restoredRecord ? functionName(restoredRecord.code) : null);
    const restoredBlock =
      restoredName && code.includes(restoredName)
        ? functionBlock(code, restoredName)
        : null;
    const lastBuild =
      restoredRecord && restoredBlock
        ? { request: restoredRecord.request, code: restoredBlock }
        : null;
    this.historySequence = draftHistory.reduce((max, entry) => Math.max(max, entry.id), 0);
    this.state = {
      code,
      records,
      activeId,
      draft,
      draftHistory,
      lastRun,
      lastKeep: null,
      build: IDLE_BUILD,
      activeBuild: activeBuildState,
      failure: null,
      lastBuild,
      fixContext: null,
      fixHint: null,
    };
    this.snapshot = this.makeSnapshot();
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getSnapshot = (): BuildSessionSnapshot => this.snapshot;

  get code(): string {
    return this.state.code;
  }

  get workspace(): Readonly<WorkspaceState> {
    return this.snapshot.workspace;
  }

  get draft(): Readonly<DraftState> | null {
    return this.state.draft;
  }

  get draftHistory(): DraftHistoryEntry[] {
    return this.state.draftHistory;
  }

  get lastRun(): RunSnapshot | null {
    return this.state.lastRun;
  }

  get lastKeep(): KeptDraft | null {
    return this.state.lastKeep;
  }

  get build(): BuildState {
    return this.state.build;
  }

  get activeBuild(): Readonly<ActiveBuild> | null {
    return this.state.activeBuild;
  }

  get failure(): FailedBuild | null {
    return this.state.failure;
  }

  get lastBuild(): BuildPrevious | null {
    return this.state.lastBuild;
  }

  get fixContext(): FixContext | null {
    return this.state.fixContext;
  }

  get fixHint(): string | null {
    return this.state.fixHint;
  }

  setCode = (next: string): void => {
    if (next === this.state.code) return;
    this.commit({ code: next });
  };

  setDraft = (next: DraftState | null): void => {
    if (next === this.state.draft) return;
    this.commit({ draft: next });
  };

  setBuild = (next: BuildState): void => {
    if (next === this.state.build) return;
    this.commit({ build: next });
  };

  setLastRun = (next: RunSnapshot | null): void => {
    if (next === this.state.lastRun) return;
    this.commit({ lastRun: next });
  };

  setLastKeep = (next: KeptDraft | null): void => {
    if (next === this.state.lastKeep) return;
    this.commit({ lastKeep: next });
  };

  setDraftHistory = (
    next: DraftHistoryEntry[] | ((previous: DraftHistoryEntry[]) => DraftHistoryEntry[]),
  ): void => {
    const value = typeof next === "function" ? next(this.state.draftHistory) : next;
    if (value === this.state.draftHistory) return;
    this.commit({ draftHistory: boundDraftHistory(value) });
  };

  setActiveBuild = (next: ActiveBuild | null): void => {
    if (next === this.state.activeBuild) return;
    this.commit({ activeBuild: next });
  };

  setFailure = (next: FailedBuild | null): void => {
    if (next === this.state.failure) return;
    this.commit({ failure: next });
  };

  setLastBuild = (next: BuildPrevious | null): void => {
    if (next === this.state.lastBuild) return;
    this.commit({ lastBuild: next });
  };

  setFixContext = (next: FixContext | null): void => {
    if (next === this.state.fixContext) return;
    this.commit({ fixContext: next });
  };

  setFixHint = (next: string | null): void => {
    if (next === this.state.fixHint) return;
    this.commit({ fixHint: next });
  };

  /** Apply a workspace-shaped mutation, preserving the live draft as canonical. */
  addRecord = (record: BuildRecord): void => {
    const next = addBuildRecord(this.workspaceState(), record);
    this.commit({ records: next.records, activeId: next.activeId });
  };

  setActiveId = (id: string | null): void => {
    const records = this.state.records;
    if (id !== null && !records.some((record) => record.id === id)) return;
    this.commit({ activeId: id ?? (records[records.length - 1]?.id ?? null) });
  };

  updateRecord = (id: string, patch: Partial<BuildRecord>): void => {
    const index = this.state.records.findIndex((record) => record.id === id);
    if (index < 0) return;
    const records = this.state.records.map((record, current) =>
      current === index ? { ...record, ...patch } : record,
    );
    this.commit({ records });
  };

  updateActiveBuild = (updater: (active: ActiveBuild) => void): void => {
    const active = this.state.activeBuild;
    if (!active) return;
    const next: ActiveBuild = { ...active };
    updater(next);
    this.commit({ activeBuild: next });
  };

  /** Clear the whole session and replace it with a fresh starter workspace. */
  resetWorkspace = (code: string): void => {
    if (!this.active) return;
    this.clearPersisted();
    this.state = {
      code,
      records: [],
      activeId: null,
      draft: null,
      draftHistory: [],
      lastRun: null,
      lastKeep: null,
      build: IDLE_BUILD,
      activeBuild: null,
      failure: null,
      lastBuild: null,
      fixContext: null,
      fixHint: null,
    };
    this.snapshot = this.makeSnapshot();
    this.schedulePersistence();
    for (const listener of this.listeners) listener();
  };

  nextHistoryId(): number {
    this.historySequence += 1;
    return this.historySequence;
  }

  /** Write immediately; used by tests and before a deliberate reset. */
  flushPersistence(): boolean {
    if (!this.active) return false;
    this.cancelPersistence();
    return writeWorkspace(this.workspaceState(), this.storage);
  }

  /** Clear durable data without touching the in-memory state. */
  clearPersisted(): void {
    if (!this.active) return;
    this.cancelPersistence();
    clearWorkspace(this.storage);
  }

  dispose(): void {
    this.active = false;
    this.cancelPersistence();
  }

  /** Re-enable persistence after a deliberate dispose (React StrictMode remounts). */
  resume(): void {
    this.active = true;
  }

  private commit(partial: Partial<SessionState>): void {
    this.state = { ...this.state, ...partial };
    this.snapshot = this.makeSnapshot();
    if (!this.active) return;
    this.schedulePersistence();
    for (const listener of this.listeners) listener();
  }

  private workspaceState(): WorkspaceState {
    return {
      version: WORKSPACE_VERSION,
      code: this.state.code,
      records: this.state.records,
      activeId: this.state.activeId,
      draft: this.state.draft,
      draftHistory: this.state.draftHistory,
      lastRun: this.state.lastRun,
    };
  }

  private makeSnapshot(): BuildSessionSnapshot {
    return {
      code: this.state.code,
      workspace: this.workspaceState(),
      draft: this.state.draft,
      draftHistory: this.state.draftHistory,
      lastRun: this.state.lastRun,
      lastKeep: this.state.lastKeep,
      build: this.state.build,
      activeBuild: this.state.activeBuild,
      failure: this.state.failure,
      lastBuild: this.state.lastBuild,
      fixContext: this.state.fixContext,
      fixHint: this.state.fixHint,
    };
  }

  private schedulePersistence(): void {
    if (!this.active || this.storage === null) return;
    this.cancelPersistence();
    this.persistTimer = setTimeout(() => {
      this.persistTimer = null;
      writeWorkspace(this.workspaceState(), this.storage);
    }, this.persistDelay);
  }

  private cancelPersistence(): void {
    if (this.persistTimer !== null) {
      clearTimeout(this.persistTimer);
      this.persistTimer = null;
    }
  }
}
