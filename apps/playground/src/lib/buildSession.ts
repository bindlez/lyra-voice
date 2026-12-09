/**
 * The playground's build workspace.
 *
 * A build record is created when a draft is kept. Keeping a failed draft is
 * allowed: the record remembers that it did not run so a named follow-up can't
 * pretend otherwise. The whole workspace is durable across reloads through a
 * versioned localStorage entry; the in-memory state remains the source of truth.
 *
 * The snapshot is deliberately broader than the build records: the live file,
 * an open draft, the bounded review trail and the last run are what make a
 * refresh feel like the same session instead of a reset.
 */

import type { CheckCase, CheckSummary } from "@lyra/voice";
import {
  DRAFT_HISTORY_LIMIT,
  type DraftHistoryEntry,
  type DraftOutcome,
} from "./draftHistory";
import type { RunSnapshot } from "./runInsight";

export const WORKSPACE_VERSION = 1;
export const WORKSPACE_STORAGE_KEY = "lyra.playground.workspace.v1";
/** Keeps the toolbox useful without letting storage grow without a bound. */
export const WORKSPACE_RECORD_LIMIT = 50;

export interface BuildRecord {
  id: string;
  /** The request that produced the build. */
  request: string;
  /** The built function's name, when it is known. */
  name?: string;
  /** The complete file after this build was kept. */
  code: string;
  /** When the build was kept. */
  at: number;
  /** True only when the file actually ran without a failed check. */
  runnable: boolean;
  /** The checks this build ran, including their display values. */
  checks?: CheckSummary;
  /** The expressions, kept so “prove it” can run again later. */
  checkCases?: CheckCase[];
}

/**
 * The open draft, in the same shape the editor needs to restore Keep/Discard.
 * `before` is the snapshot the review compares against; the live file is the
 * separate `code` field.
 */
export interface DraftBuild {
  request: string;
  code?: string;
  previous?: { request: string; code: string };
  checks?: CheckSummary;
  checkCases?: CheckCase[];
  runnable?: boolean;
}

export interface WorkspaceDraft {
  before: string;
  selection: { start: number; end: number };
  note: string;
  /** Keep the in-flight build's identity, checks and target across a reload. */
  build?: DraftBuild;
}

export interface WorkspaceState {
  version: typeof WORKSPACE_VERSION;
  code: string;
  records: BuildRecord[];
  /** The record a scoped follow-up should revise by default. */
  activeId: string | null;
  /** An open review survives a reload, so Keep/Discard still works. */
  draft: WorkspaceDraft | null;
  /** Newest first, capped at DRAFT_HISTORY_LIMIT. */
  draftHistory: DraftHistoryEntry[];
  /** The last run is context for Why/Fix and assistant grounding. */
  lastRun: RunSnapshot | null;
}

export const EMPTY_WORKSPACE: WorkspaceState = {
  version: WORKSPACE_VERSION,
  code: "",
  records: [],
  activeId: null,
  draft: null,
  draftHistory: [],
  lastRun: null,
};

let sequence = 0;

export function createBuildRecord(input: {
  request: string;
  code: string;
  name?: string;
  runnable: boolean;
  checks?: CheckSummary;
  checkCases?: CheckCase[];
  at?: number;
}): BuildRecord {
  const at = input.at ?? Date.now();
  sequence += 1;
  return {
    id: `build-${at.toString(36)}-${sequence.toString(36)}`,
    request: input.request,
    ...(input.name ? { name: input.name } : {}),
    code: input.code,
    at,
    runnable: input.runnable,
    ...(input.checks ? { checks: input.checks } : {}),
    ...(input.checkCases?.length ? { checkCases: input.checkCases } : {}),
  };
}

/** Add or replace a record and make it the active build. */
export function addBuildRecord(state: WorkspaceState, record: BuildRecord): WorkspaceState {
  const index = state.records.findIndex((item) => item.id === record.id);
  const records =
    index === -1
      ? [...state.records, record]
      : state.records.map((item) => (item.id === record.id ? record : item));
  const bounded =
    records.length > WORKSPACE_RECORD_LIMIT
      ? records.slice(records.length - WORKSPACE_RECORD_LIMIT)
      : records;
  return { ...state, records: bounded, activeId: record.id };
}

export function activeBuild(state: WorkspaceState): BuildRecord | undefined {
  if (state.activeId) {
    const found = state.records.find((record) => record.id === state.activeId);
    if (found) return found;
  }
  return state.records[state.records.length - 1];
}

/**
 * The active build after a change.
 *
 * A named target wins; otherwise the current build wins while it has a draft,
 * and the latest kept build wins after that. A stale id is ignored rather than
 * pointing at a record that no longer exists.
 */
export function pickActiveId(
  state: Pick<WorkspaceState, "records" | "activeId">,
  options: { preferred?: string; draft?: boolean; currentRecordId?: string } = {},
): string | null {
  const exists = (id: string | null | undefined) =>
    Boolean(id && state.records.some((record) => record.id === id));
  if (exists(options.preferred)) return options.preferred!;
  if (exists(options.currentRecordId)) return options.currentRecordId!;
  if (exists(state.activeId)) return state.activeId!;
  const latest = state.records[state.records.length - 1];
  if (latest) return latest.id;
  // A draft with no kept build yet still has no record to point at.
  return null;
}

/** Replace the file while keeping the records and their active selection. */
export function setWorkspaceCode(state: WorkspaceState, code: string): WorkspaceState {
  return { ...state, code };
}

/** Store a draft after validating it; invalid data becomes no draft. */
export function setWorkspaceDraft(
  state: WorkspaceState,
  draft: WorkspaceDraft | null,
): WorkspaceState {
  return { ...state, draft: isDraft(draft) ? normalizeDraft(draft) : null };
}

/** Store a bounded review trail; invalid rows are dropped. */
export function setWorkspaceDraftHistory(
  state: WorkspaceState,
  draftHistory: readonly DraftHistoryEntry[],
): WorkspaceState {
  return { ...state, draftHistory: boundDraftHistory(draftHistory) };
}

/** Store the last run, or clear it with null. */
export function setWorkspaceLastRun(
  state: WorkspaceState,
  lastRun: RunSnapshot | null,
): WorkspaceState {
  return { ...state, lastRun: isRunSnapshot(lastRun) ? lastRun : null };
}

/** A bounded, validated snapshot for persistence or for a reload test. */
export function workspaceSnapshot(state: WorkspaceState): WorkspaceState {
  const records = state.records.filter(isRecord).slice(-WORKSPACE_RECORD_LIMIT);
  const activeId =
    state.activeId && records.some((record) => record.id === state.activeId)
      ? state.activeId
      : (records[records.length - 1]?.id ?? null);
  return {
    version: WORKSPACE_VERSION,
    code: state.code,
    records,
    activeId,
    draft: isDraft(state.draft) ? normalizeDraft(state.draft) : null,
    draftHistory: boundDraftHistory(state.draftHistory),
    lastRun: isRunSnapshot(state.lastRun) ? state.lastRun : null,
  };
}

/** Forget a record, e.g. after Start fresh. */
export function removeBuildRecord(state: WorkspaceState, id: string): WorkspaceState {
  const records = state.records.filter((record) => record.id !== id);
  return {
    ...state,
    records,
    activeId: state.activeId === id ? (records[records.length - 1]?.id ?? null) : state.activeId,
  };
}

function isCheckSummary(value: unknown): value is CheckSummary {
  if (!value || typeof value !== "object") return false;
  const summary = value as Partial<CheckSummary>;
  if (
    typeof summary.total !== "number" ||
    typeof summary.passed !== "number" ||
    typeof summary.failed !== "number" ||
    !Array.isArray(summary.results)
  ) {
    return false;
  }
  return summary.results.every((result) => {
    if (!result || typeof result !== "object") return false;
    const check = result as Partial<CheckSummary["results"][number]>;
    return (
      typeof check.id === "string" &&
      typeof check.label === "string" &&
      typeof check.passed === "boolean" &&
      (check.actual === undefined || typeof check.actual === "string") &&
      (check.expected === undefined || typeof check.expected === "string") &&
      (check.error === undefined || typeof check.error === "string")
    );
  });
}

function isCheckCase(value: unknown): value is CheckCase {
  if (!value || typeof value !== "object") return false;
  const check = value as Partial<CheckCase>;
  return (
    typeof check.id === "string" &&
    typeof check.label === "string" &&
    typeof check.expression === "string" &&
    (check.expected === undefined || typeof check.expected === "string")
  );
}

function isRecord(value: unknown): value is BuildRecord {
  if (!value || typeof value !== "object") return false;
  const record = value as Partial<BuildRecord>;
  return (
    typeof record.id === "string" &&
    typeof record.request === "string" &&
    typeof record.code === "string" &&
    typeof record.at === "number" &&
    typeof record.runnable === "boolean" &&
    (record.name === undefined || typeof record.name === "string") &&
    (record.checks === undefined || isCheckSummary(record.checks)) &&
    (record.checkCases === undefined ||
      (Array.isArray(record.checkCases) && record.checkCases.every(isCheckCase)))
  );
}

function isDraft(value: unknown): value is WorkspaceDraft {
  if (!value || typeof value !== "object") return false;
  const draft = value as Partial<WorkspaceDraft>;
  const selection = draft.selection as Partial<WorkspaceDraft["selection"]> | undefined;
  return (
    typeof draft.before === "string" &&
    typeof draft.note === "string" &&
    Boolean(selection) &&
    typeof selection!.start === "number" &&
    typeof selection!.end === "number" &&
    Number.isFinite(selection!.start) &&
    Number.isFinite(selection!.end) &&
    selection!.start >= 0 &&
    selection!.end >= selection!.start
  );
}

function isDraftBuild(value: unknown): value is DraftBuild {
  if (!value || typeof value !== "object") return false;
  const build = value as Partial<DraftBuild>;
  const previous = build.previous as Partial<DraftBuild["previous"]> | undefined;
  return (
    typeof build.request === "string" &&
    (build.code === undefined || typeof build.code === "string") &&
    (build.previous === undefined ||
      (Boolean(previous) &&
        typeof previous!.request === "string" &&
        typeof previous!.code === "string")) &&
    (build.checks === undefined || isCheckSummary(build.checks)) &&
    (build.checkCases === undefined ||
      (Array.isArray(build.checkCases) && build.checkCases.every(isCheckCase))) &&
    (build.runnable === undefined || typeof build.runnable === "boolean")
  );
}

function isDraftOutcome(value: unknown): value is DraftOutcome {
  return value === "kept" || value === "discarded" || value === "reverted";
}

function isHistoryEntry(value: unknown): value is DraftHistoryEntry {
  if (!value || typeof value !== "object") return false;
  const entry = value as Partial<DraftHistoryEntry>;
  return (
    typeof entry.id === "number" &&
    typeof entry.note === "string" &&
    isDraftOutcome(entry.status) &&
    typeof entry.at === "string" &&
    typeof entry.before === "string" &&
    typeof entry.after === "string" &&
    typeof entry.added === "number" &&
    typeof entry.removed === "number"
  );
}

function isRunSnapshot(value: unknown): value is RunSnapshot {
  if (!value || typeof value !== "object") return false;
  const run = value as Partial<RunSnapshot>;
  return (
    typeof run.ok === "boolean" &&
    (run.error === undefined || typeof run.error === "string") &&
    (run.code === undefined || typeof run.code === "string") &&
    (run.source === undefined || run.source === "build" || run.source === "manual")
  );
}

/** Newest first, capped, with any invalid rows ignored. */
export function boundDraftHistory(
  entries: readonly DraftHistoryEntry[],
): DraftHistoryEntry[] {
  if (!Array.isArray(entries)) return [];
  return entries.filter(isHistoryEntry).slice(0, DRAFT_HISTORY_LIMIT);
}

function normalizeDraft(draft: WorkspaceDraft): WorkspaceDraft {
  const build = isDraftBuild(draft.build) ? draft.build : null;
  return {
    before: draft.before,
    note: draft.note,
    selection: { start: draft.selection.start, end: draft.selection.end },
    ...(build
      ? {
          build: {
            request: build.request,
            ...(build.code !== undefined ? { code: build.code } : {}),
            ...(build.previous
              ? {
                  previous: {
                    request: build.previous.request,
                    code: build.previous.code,
                  },
                }
              : {}),
            ...(build.checks ? { checks: build.checks } : {}),
            ...(build.checkCases?.length
              ? { checkCases: build.checkCases }
              : {}),
            ...(build.runnable !== undefined ? { runnable: build.runnable } : {}),
          },
        }
      : {}),
  };
}

/**
 * Validate persisted data. Anything unknown or from another version is ignored
 * rather than guessed at, so a corrupt entry can never crash the editor.
 */
export function reconcileWorkspace(raw: unknown): WorkspaceState | null {
  if (!raw || typeof raw !== "object") return null;
  const candidate = raw as Partial<WorkspaceState>;
  if (candidate.version !== WORKSPACE_VERSION) return null;
  if (typeof candidate.code !== "string") return null;
  if (!Array.isArray(candidate.records)) return null;
  const records = candidate.records
    .filter(isRecord)
    .slice(-WORKSPACE_RECORD_LIMIT);
  const activeId =
    typeof candidate.activeId === "string" &&
    records.some((record) => record.id === candidate.activeId)
      ? candidate.activeId
      : (records[records.length - 1]?.id ?? null);
  return {
    version: WORKSPACE_VERSION,
    code: candidate.code,
    records,
    activeId,
    draft: isDraft(candidate.draft) ? normalizeDraft(candidate.draft) : null,
    draftHistory: Array.isArray(candidate.draftHistory)
      ? boundDraftHistory(candidate.draftHistory)
      : [],
    lastRun: isRunSnapshot(candidate.lastRun) ? candidate.lastRun : null,
  };
}

type StorageLike = Pick<Storage, "getItem" | "setItem" | "removeItem">;

function defaultStorage(): StorageLike | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

export function readWorkspace(storage: StorageLike | null = defaultStorage()): WorkspaceState | null {
  if (!storage) return null;
  try {
    const text = storage.getItem(WORKSPACE_STORAGE_KEY);
    if (!text) return null;
    return reconcileWorkspace(JSON.parse(text));
  } catch {
    return null;
  }
}

export function writeWorkspace(
  state: WorkspaceState,
  storage: StorageLike | null = defaultStorage(),
): boolean {
  if (!storage) return false;
  try {
    storage.setItem(WORKSPACE_STORAGE_KEY, JSON.stringify(workspaceSnapshot(state)));
    return true;
  } catch {
    // Quota exceeded or storage disabled: the session still works in memory.
    return false;
  }
}

export function clearWorkspace(storage: StorageLike | null = defaultStorage()): void {
  if (!storage) return;
  try {
    storage.removeItem(WORKSPACE_STORAGE_KEY);
  } catch {
    // Nothing to do; the caller resets memory too.
  }
}
