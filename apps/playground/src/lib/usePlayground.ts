import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type RefObject,
} from "react";
import {
  createVoiceCoder,
  firstCheckFailure,
  humanizeCode,
  lineNumberAt,
  summarizeChecks,
  type AssistantHandler,
  type BuildContext,
  type BuildState,
  type CheckCase,
  type CheckResult,
  type CodeWriter,
  type TextEditorBridge,
  type TurnKind,
  type TurnResult,
  type VoiceCoder,
  type VoiceConfig,
  type VoiceSession,
} from "@lyra/voice";
import {
  ENGINES,
  createEngineRecognition,
  readStoredEngine,
  storeEngine,
  type EngineId,
} from "./engines";
import { demoAssistant } from "./assistant";
import {
  createCodeWriter,
  functionName,
  functionNames,
  isCodeRequest,
  isFollowUpRequest,
  mergeWrittenCode,
  synthesizeBuild,
  tryCallCode,
} from "./coder";
import {
  GUIDE_QUESTION,
  createBrainAssistant,
  createSpeechRepairer,
  createSuperlightBrain,
  type BrainStatus,
} from "./brain";
import { createPlaygroundCommands, PLAYGROUND_DICTATION, type PlaygroundApi } from "./commands";
import {
  runChecksInSandbox,
  runInSandbox,
  runOutcome,
  type OutputLine,
  type SandboxRun,
} from "./runner";
import { explainRunError } from "./runInsight";
import {
  activeBuild,
  createBuildRecord,
  type BuildRecord,
} from "./buildSession";
import {
  BuildSession,
  IDLE_BUILD,
  snapshotDraftBuild,
  type DraftState,
} from "./buildSessionStore";
import { clarifyAnswer, clarifyRequest, type Clarification } from "./clarify";
import { scanCode } from "./safety";
import { resolveTarget } from "./targets";
import { buildWalkthrough, type Walkthrough } from "./walkthrough";
import { hintsFor, type Hint } from "./hints";
import { STARTER } from "./samples";
import {
  applyReviewHunks,
  describeDiff,
  diffCode,
  functionBlock,
  insertDictatedText,
  parseSurgicalInstruction,
  partialReviewIssue,
  removeAddedLines,
  reviewHunks,
  type ReviewSelection,
  type SurgicalPlan,
} from "./surgical";
import { shouldRepairDictation, type DictationSource } from "./repairGate";
import {
  DRAFT_OUTCOME_LABEL,
  addDraftHistory,
  draftPositionWord,
  draftRestoreState,
  draftSelectionMessage,
  selectDraftHistory,
  setDraftHistoryStatus,
  type DraftHistoryEntry,
  type DraftOutcome,
  type DraftSelector,
} from "./draftHistory";

export type LogKind = TurnKind | "wake";

export interface LogEntry {
  id: number;
  kind: LogKind;
  transcript: string;
  detail?: string;
  score?: number;
  at: string;
}

export interface PendingClarification extends Clarification {
  request: string;
}

export interface DraftNotice {
  text: string;
  tone: "kept" | "discarded" | "error" | "ai";
}

export interface Playground {
  code: string;
  draft: DraftState | null;
  draftHistory: DraftHistoryEntry[];
  /** True while the last keep can still be undone in one action. */
  canUndoKeep: boolean;
  notice: DraftNotice | null;
  output: OutputLine[];
  log: LogEntry[];
  running: boolean;
  engine: EngineId;
  engines: typeof ENGINES;
  selectEngine(engine: EngineId): void;
  brainStatus: BrainStatus;
  config: VoiceConfig;
  bridgeRef: RefObject<TextEditorBridge | null>;
  voiceRef: RefObject<VoiceSession | null>;
  setCode(next: string): void;
  discardDraft(): boolean;
  /** Undo the last keep as one action, if the file has not moved since. */
  revertKeptDraft(): "reverted" | "none" | "changed" | "draft";
  restoreDraftFromHistory(id: number): void;
  clearDraftHistory(): void;
  /** Read the live draft, or the newest review when nothing is staged. */
  describeDraft(): void;
  /** Read one archived review by outcome or position (1 is the newest row). */
  describeArchivedDraft(selector: DraftSelector): void;
  describeDraftHistory(id: number): void;
  onEditorReady(bridge: TextEditorBridge): void;
  run(): Promise<void>;
  clearOutput(): void;
  insertDictation(text: string, source?: DictationSource): Promise<void>;
  /** Write and run code for a spoken request, then stage it as a draft. */
  build(request: string, options?: { skipClarify?: boolean }): Promise<void>;
  /** Abort a build that is still writing or repairing. */
  cancelBuild(): void;
  /** Explain the last failure, from a build or a manual run. */
  explainFailure(): void;
  /** Discard a failed build's draft and try one more fix. */
  fixFailure(hint?: string): void;
  /**
   * Keep every hunk, only the hunk ids passed in, or the current review
   * selection when nothing is passed (so spoken keep can never ignore an
   * unchecked line). `"all"` is the explicit keep-everything escape hatch.
   */
  applyDraft(selection?: ReviewSelection | string[] | "all", afterOverride?: string): boolean;
  /** The review card reports its hunk/line selection here for spoken keeps. */
  setReviewSelection(selection?: ReviewSelection): void;
  /** Keep only the first changed hunk of the open review. */
  keepFirstChange(): boolean;
  /** Keep the open review but drop hunks that only add a console.log sample. */
  keepWithoutLog(selection?: ReviewSelection | string[]): boolean;
  /** Kept builds, newest last. */
  workspace: BuildRecord[];
  activeBuildId: string | null;
  /** Aim the next follow-up at a kept build. */
  selectBuild(id: string): void;
  /** Read the kept builds without opening the toolbox. */
  listBuilds(): void;
  /** Re-run a build's recorded checks, or the current build's checks. */
  proveBuild(id?: string): Promise<void>;
  /** Call a built function with typed arguments in the sandbox. */
  tryBuild(id: string | null, args: string): Promise<void>;
  /** Clear the durable workspace and start from the starter file. */
  startFresh(): void;
  clarification: PendingClarification | null;
  answerClarification(option: string): void;
  dismissClarification(): void;
  walkthrough: Walkthrough | null;
  describeBuild(): void;
  dismissWalkthrough(): void;
  /** The searchable command palette is open. */
  commandsOpen: boolean;
  openCommands(): void;
  closeCommands(): void;
  hints: Hint[];
  useHint(hint: Hint): void;
  /** Development/test seam: replace the writer used by the next build. */
  setBuildWriter(writer: CodeWriter | null): void;
  /** The persistent build status card's state. */
  buildState: BuildState;
  /** The hint that steered the current repair, if any. */
  fixHint: string | null;
  /** The last kept build request. */
  lastBuild: string | null;
  /** Hide a finished/failed build card. */
  dismissBuild(): void;
  guide(): void;
  addTurn(result: TurnResult): void;
  addWake(phrase: string): void;
  clearLog(): void;
  reloadEngine(): void;
}

function clockTime(): string {
  return new Date().toLocaleTimeString([], {
    hour12: false,
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

function shortSpeech(text: string): string {
  return text.length > 54 ? `${text.slice(0, 51).trimEnd()}…` : text;
}

interface CapturedRun {
  lines: OutputLine[];
  error?: string;
  checks?: CheckResult[];
}

function checkLine(check: CheckResult): OutputLine {
  const detail = check.error
    ? ` — ${check.error}`
    : check.expected !== undefined && !check.passed
      ? ` — expected ${check.expected}, got ${check.actual ?? "nothing"}`
      : "";
  return {
    kind: check.passed ? "info" : "error",
    text: `${check.passed ? "✓" : "✗"} ${check.label}${detail}`,
  };
}

/** Run the file once for the build loop, without touching the console state. */
async function runCaptured(source: string, checks: CheckCase[] = []): Promise<CapturedRun> {
  const lines: OutputLine[] = [];
  let runtimeError: string | undefined;
  const onLine = (line: OutputLine) => {
    if (line.kind === "error") runtimeError = line.text;
    if (line.kind !== "done" || line.text) lines.push(line);
  };
  try {
    const run: SandboxRun = checks.length
      ? await runChecksInSandbox(source, checks, onLine)
      : { status: await runInSandbox(source, onLine), checks: [] };
    const outcome = runOutcome(run.status);
    if (outcome.error) runtimeError = outcome.error;
    lines.push(outcome.line);
    for (const check of run.checks) lines.push(checkLine(check));
    return {
      lines,
      ...(runtimeError ? { error: runtimeError } : {}),
      ...(run.checks.length ? { checks: run.checks } : {}),
    };
  } catch (error) {
    const text = error instanceof Error ? error.message : String(error);
    return { lines: [...lines, { kind: "error", text }], error: text };
  }
}

function selectionParts(selection?: ReviewSelection | string[]) {
  if (Array.isArray(selection)) return { hunks: selection, excludedLines: [] as string[] };
  return { hunks: selection?.hunks, excludedLines: selection?.excludedLines ?? [] };
}

export function usePlayground(): Playground {
  const session = useMemo(() => new BuildSession({ starter: STARTER }), []);
  const snapshot = useSyncExternalStore(session.subscribe, session.getSnapshot);
  const { code, draft, draftHistory, lastKeep, build: buildState, fixHint } = snapshot;
  const workspace = snapshot.workspace;
  useEffect(() => {
    // React StrictMode tears the effect down and sets it up again on the same
    // store; resuming here keeps persistence alive after that double mount.
    session.resume();
    return () => session.dispose();
  }, [session]);
  const [clarification, setClarification] = useState<PendingClarification | null>(null);
  const clarificationRef = useRef<PendingClarification | null>(null);
  clarificationRef.current = clarification;
  const [walkthrough, setWalkthrough] = useState<Walkthrough | null>(null);
  const [commandsOpen, setCommandsOpen] = useState(false);
  const reviewSelectionRef = useRef<ReviewSelection | undefined>(undefined);
  const setReviewSelection = useCallback((selection?: ReviewSelection) => {
    reviewSelectionRef.current = selection;
  }, []);
  const [notice, setNoticeState] = useState<DraftNotice | null>(null);
  const [output, setOutput] = useState<OutputLine[]>([
    { kind: "info", text: "Ready. Say “run the code” or press Ctrl+Enter." },
  ]);
  const [log, setLog] = useState<LogEntry[]>([]);
  const [running, setRunning] = useState(false);
  const [engine, setEngine] = useState<EngineId>(readStoredEngine);
  const [brainStatus, setBrainStatus] = useState<BrainStatus>({ state: "idle" });

  // Built once, and only loaded on the first turn that needs it: no startup download.
  const brainEngine = useMemo(() => createSuperlightBrain({ onStatus: setBrainStatus }), []);
  const repairer = useMemo(() => createSpeechRepairer(brainEngine), [brainEngine]);
  const codeWriter = useMemo(() => createCodeWriter(brainEngine), [brainEngine]);
  // The model is the assistant. The scripted responder is only the failure fallback.
  const assistant = useMemo<AssistantHandler>(
    () =>
      createBrainAssistant({
        engine: brainEngine,
        fallback: demoAssistant,
        onError: (error) =>
          setBrainStatus({
            state: "error",
            message: error instanceof Error ? error.message : String(error),
          }),
        onReady: () => setBrainStatus({ state: "ready" }),
      }),
    [brainEngine],
  );

  // Built once: `setEngine()` on the adapter swaps the recogniser without tearing
  // down the session, so history and listening state survive a change.
  const recognition = useMemo(() => createEngineRecognition(engine), []);

  const bridgeRef = useRef<TextEditorBridge | null>(null);
  const voiceRef = useRef<VoiceSession | null>(null);
  const apiRef = useRef<PlaygroundApi | null>(null);
  const logId = useRef(0);
  const noticeTimer = useRef<number | null>(null);
  const repairTurn = useRef(0);
  const repairController = useRef<AbortController | null>(null);
  const coderRef = useRef<VoiceCoder | null>(null);
  const buildWriterRef = useRef<CodeWriter | null>(null);
  const coderDisposed = useRef(false);
  const setCode = session.setCode;
  const setDraft = session.setDraft;
  const setBuild = session.setBuild;
  const setDraftHistory = session.setDraftHistory;
  const setLastKeep = session.setLastKeep;
  const setFixHint = session.setFixHint;
  const recordRun = session.setLastRun;


  const clearNotice = useCallback(() => {
    if (noticeTimer.current !== null) {
      window.clearTimeout(noticeTimer.current);
      noticeTimer.current = null;
    }
    setNoticeState(null);
  }, []);

  const flash = useCallback((text: string, tone: DraftNotice["tone"]) => {
    if (noticeTimer.current !== null) window.clearTimeout(noticeTimer.current);
    setNoticeState({ text, tone });
    noticeTimer.current = window.setTimeout(() => {
      noticeTimer.current = null;
      setNoticeState(null);
    }, 3600);
  }, []);

  useEffect(() => () => {
    if (noticeTimer.current !== null) window.clearTimeout(noticeTimer.current);
    repairController.current?.abort();
  }, []);

  const recordDraft = useCallback(
    (note: string, before: string, after: string, status: "kept" | "discarded"): number => {
      const id = session.nextHistoryId();
      const diff = diffCode(before, after);
      setDraftHistory((previous) =>
        addDraftHistory(previous, {
          id,
          note,
          status,
          at: clockTime(),
          before,
          after,
          added: diff.added,
          removed: diff.removed,
        }),
      );
      return id;
    },
    [],
  );

  /**
   * Snapshot the file the first time a voiced mutation lands. The edit itself is
   * applied live; the snapshot is what makes Keep, Discard, and the diff possible.
   */
  const beginDraft = useCallback(
    (note = "Voice edit") => {
      if (session.draft) return;
      const bridge = bridgeRef.current;
      if (!bridge) return;
      clearNotice();
      const before = bridge.getText();
      setDraft({
        before,
        selection: bridge.getSelection(),
        note,
      });
      // Some commands are no-ops (outdent at column 0, move the first line up).
      // Don't leave an empty draft blinking at the person in that case.
      window.setTimeout(() => {
        const current = session.draft;
        const latest = bridgeRef.current?.getText() ?? session.code;
        if (current?.before === latest) setDraft(null);
      }, 60);
    },
    [clearNotice, setDraft],
  );

  const applyDraft = useCallback(
    (selection?: ReviewSelection | string[] | "all", afterOverride?: string) => {
    const current = session.draft;
    if (!current) return false;
    // A spoken keep or keep-and-run has no argument of its own; it must use the
    // same selection the review card is showing. An explicit all (or the
    // already-assembled afterOverride) bypasses it.
    const choice =
      selection === "all" || afterOverride !== undefined
        ? undefined
        : (selection ?? reviewSelectionRef.current);
    const { hunks: selectedHunks, excludedLines } = selectionParts(choice);
    const active = session.activeBuild;
    const bridge = bridgeRef.current;
    let after = afterOverride ?? bridge?.getText() ?? session.code;
    let partial = Boolean(afterOverride) || excludedLines.length > 0;
    if (selectedHunks) {
      const hunks = reviewHunks(current.before, after);
      if (!selectedHunks.length) {
        flash("No changes are selected. Choose a line or discard the draft.", "error");
        void voiceRef.current?.speak(
          "No changes are selected. Choose a line or discard the draft.",
        );
        return false;
      }
      partial = selectedHunks.length < hunks.length || excludedLines.length > 0;
      after = applyReviewHunks(current.before, hunks, selectedHunks, excludedLines);
      const issue = partialReviewIssue(after);
      if (issue) {
        flash(`That selection does not parse: ${issue}`, "error");
        void voiceRef.current?.speak(
          "That selection does not parse. Keep the full draft or adjust the selected changes.",
        );
        return false;
      }
      // “Keep nothing” must leave the draft and the file untouched. A selection
      // that assembles to the pre-draft text (all lines excluded, including a
      // trailing-newline-only difference) is a refusal, not a keep.
      if (after.trimEnd() === current.before.trimEnd()) {
        flash("No changes are selected. Choose a line or discard the draft.", "error");
        void voiceRef.current?.speak(
          "No changes are selected. Choose a line or discard the draft.",
        );
        return false;
      }
    } else if (after === current.before) {
      flash("There are no changes to keep.", "error");
      return false;
    }
    // Validation is complete; only now touch the live editor or the draft.
    coderRef.current?.cancel();
    if (bridge && bridge.getText() !== after) {
      bridge.replaceRange(0, bridge.getText().length, after);
      bridge.setSelection(after.length);
      bridge.focus?.();
    }
    setCode(after);
    reviewSelectionRef.current = undefined;
    setDraft(null);
    setBuild(IDLE_BUILD);
    session.setActiveBuild(null);
    const historyId = recordDraft(current.note, current.before, after, "kept");
    setLastKeep({
      before: current.before,
      after,
      selection: current.selection,
      historyId,
    });
    // Build memory is committed by Keep, not by “done”: a draft can still be
    // discarded or edited. If the kept draft no longer contains the built
    // block exactly, keep its edited declaration or clear memory rather than
    // silently following up on an older function still in the file.
    let keptMessage = "Draft kept";
    // A partial keep must not inherit an unrelated function left in the file.
    let keptName = partial
      ? null
      : active?.code
        ? functionName(active.code)
        : functionName(after);
    let checksApply = false;
    if (active?.draft === current) {
      const built = active.code?.trim();
      if (built && after.includes(built)) {
        session.setLastBuild({ request: active.request, code: active.code! });
        keptName = functionName(built) ?? keptName;
        checksApply = !partial;
      } else {
        // The person edited the built function. Keep the edited declaration (and
        // its sample) addressable rather than falling back to an older build or
        // letting “make it async” become literal dictation.
        const builtName = built ? functionName(built) : null;
        const beforeNames = new Set(functionNames(current.before));
        const names = functionNames(after);
        const newNames = names.filter((name) => !beforeNames.has(name));
        const editedName =
          !partial && builtName && names.includes(builtName)
            ? builtName
            : newNames.length === 1
              ? newNames[0]!
              : null;
        const block = editedName ? functionBlock(after, editedName) : null;
        if (block) {
          session.setLastBuild({ request: active.request, code: block });
          keptName = editedName;
          keptMessage = "Draft kept — follow-ups use the edited function";
        } else {
          session.setLastBuild(null);
          keptName = null;
          keptMessage = "Draft kept — follow-ups start fresh";
        }
      }
      if (partial) keptMessage = "Draft kept — only the selected changes";
      const failed = session.failure;
      if (failed && failed.draft === current && after !== failed.text) {
        session.setFailure(null);
      }
      // Keeping is what creates durable build memory. A failed draft is kept
      // too, but its record remembers that it did not run.
      const record = createBuildRecord({
        request: active.request,
        code: after,
        ...(keptName ? { name: keptName } : {}),
        // A partial or edited keep is not the artifact the checks ran against.
        runnable: checksApply && active.runnable === true,
        ...(checksApply && active.checks ? { checks: active.checks } : {}),
        ...(checksApply && active.checkCases?.length ? { checkCases: active.checkCases } : {}),
      });
      session.addRecord(record);
    }
    flash(keptMessage, "kept");
    return true;
  },
    [flash, recordDraft, setBuild, setCode, setDraft],
  );

  const keepFirstChange = useCallback(() => {
    const current = session.draft;
    if (!current) {
      flash("There's no draft to keep.", "error");
      return false;
    }
    const after = bridgeRef.current?.getText() ?? session.code;
    const hunks = reviewHunks(current.before, after);
    if (hunks.length < 2) {
      flash("There's only one change; keep the whole draft.", "error");
      return false;
    }
    return applyDraft([hunks[0]!.id]);
  }, [applyDraft, flash]);

  const keepWithoutLog = useCallback((selection?: ReviewSelection | string[]) => {
    const current = session.draft;
    if (!current) {
      flash("There's no draft to keep.", "error");
      return false;
    }
    const { hunks: selectedHunks, excludedLines } = selectionParts(
      selection ?? reviewSelectionRef.current,
    );
    let after = bridgeRef.current?.getText() ?? session.code;
    if (selectedHunks) {
      const hunks = reviewHunks(current.before, after);
      after = applyReviewHunks(current.before, hunks, selectedHunks, excludedLines);
      const issue = partialReviewIssue(after);
      if (issue) {
        flash(`That selection does not parse: ${issue}`, "error");
        return false;
      }
    }
    const stripped = removeAddedLines(
      current.before,
      after,
      (line) => /^\s*console\.log\s*\(/.test(line),
    );
    if (stripped === after) {
      flash("There's no separate sample log to drop.", "error");
      return false;
    }
    const issue = partialReviewIssue(stripped);
    if (issue) {
      flash(`Dropping the log does not parse: ${issue}`, "error");
      return false;
    }
    if (stripped.trim() === current.before.trim()) {
      flash("That log is the whole draft; discard it instead.", "error");
      return false;
    }
    return applyDraft("all", stripped);
  }, [applyDraft, flash]);

  const revertKeptDraft = useCallback((): "reverted" | "none" | "changed" | "draft" => {
    const kept = lastKeep;
    if (!kept) return "none";
    if (session.draft) {
      flash("Finish or discard the current draft first.", "error");
      return "draft";
    }
    const bridge = bridgeRef.current;
    const current = bridge?.getText() ?? session.code;
    if (current !== kept.after) {
      setLastKeep(null);
      flash("The file changed since that keep; undo is no longer available.", "error");
      return "changed";
    }
    if (bridge && current !== kept.before) {
      bridge.replaceRange(0, current.length, kept.before);
    }
    bridge?.setSelection(kept.selection.start, kept.selection.end);
    bridge?.focus?.();
    setCode(kept.before);
    setDraftHistory((previous) =>
      setDraftHistoryStatus(previous, kept.historyId, "reverted"),
    );
    setLastKeep(null);
    recordRun(null);
    flash("Kept draft undone", "discarded");
    return "reverted";
  }, [flash, lastKeep, recordRun, setCode]);

  const discardDraft = useCallback(() => {
    const current = session.draft;
    if (!current) return false;
    reviewSelectionRef.current = undefined;
    // Fix it captures the failure before calling this. Discarding the failed
    // build's own draft resolves it, but discarding an unrelated manual draft
    // must not erase a still-valid failure for code the person kept.
    const failure = session.failure;
    if (!failure || failure.draft === null || failure.draft === current) {
      session.setFailure(null);
    }
    coderRef.current?.cancel();
    setDraft(null);
    setBuild(IDLE_BUILD);
    session.setActiveBuild(null);
    const bridge = bridgeRef.current;
    const after = bridge?.getText() ?? session.code;
    if (after !== current.before) {
      recordDraft(current.note, current.before, after, "discarded");
    }
    if (bridge) {
      if (bridge.getText() !== current.before) {
        bridge.replaceRange(0, bridge.getText().length, current.before);
      }
      bridge.setSelection(current.selection.start, current.selection.end);
      bridge.focus?.();
    }
    setCode(current.before);
    flash("Draft discarded — file restored", "discarded");
    return true;
  }, [flash, recordDraft, setBuild, setCode, setDraft]);

  const restoreDraftFromHistory = useCallback(
    (id: number) => {
      const entry = draftHistory.find((item) => item.id === id);
      if (!entry) return;
      const bridge = bridgeRef.current;
      if (!bridge) {
        flash("The editor isn't ready.", "error");
        return;
      }
      const current = bridge.getText();
      const restore = draftRestoreState(entry, current, Boolean(session.draft));
      if (restore.blocked) {
        flash(restore.hint, "error");
        return;
      }
      beginDraft(entry.note);
      bridge.replaceRange(0, current.length, entry.after);
      bridge.setSelection(0, 0);
      bridge.focus?.();
      setCode(entry.after);
      recordRun(null);
    },
    [beginDraft, draftHistory, flash, recordRun, setCode],
  );

  const clearDraftHistory = useCallback(() => setDraftHistory([]), []);

  const speakDraftDiff = useCallback(
    (note: string, before: string, after: string, outcome?: DraftOutcome, position?: number) => {
      const diff = diffCode(before, after);
      const label = outcome ? DRAFT_OUTCOME_LABEL[outcome].toLowerCase() : "live";
      const lead = position
        ? `${draftPositionWord(position)} draft, ${label}.`
        : outcome
          ? `${DRAFT_OUTCOME_LABEL[outcome]} draft.`
          : "Live draft.";
      const follow = outcome ? "" : " Say keep, discard, or what changed.";
      void voiceRef.current?.speak(`${lead} ${note}. ${describeDiff(diff)}${follow}`);
    },
    [],
  );

  const describeDraftHistory = useCallback(
    (id: number) => {
      const entry = draftHistory.find((item) => item.id === id);
      if (!entry) return;
      speakDraftDiff(entry.note, entry.before, entry.after, entry.status);
    },
    [draftHistory, speakDraftDiff],
  );

  const describeArchivedDraft = useCallback(
    (selector: DraftSelector) => {
      // An explicit outcome or position always means the archive, even while a
      // live draft is open — that draft cannot be in the trail yet.
      const selection = selectDraftHistory(draftHistory, selector);
      if (selection.kind === "missing") {
        void voiceRef.current?.speak(draftSelectionMessage(selector, selection));
        return;
      }
      const { entry, position } = selection;
      speakDraftDiff(entry.note, entry.before, entry.after, entry.status, position);
    },
    [draftHistory, speakDraftDiff],
  );

  const describeDraft = useCallback(() => {
    const current = session.draft;
    if (!current) {
      // “What changed” after Keep/Discard still reaches the trail by voice.
      const latest = draftHistory[0];
      if (latest) {
        speakDraftDiff(latest.note, latest.before, latest.after, latest.status);
        return;
      }
      void voiceRef.current?.speak("There's no draft to review.");
      return;
    }
    const after = bridgeRef.current?.getText() ?? session.code;
    speakDraftDiff(current.note, current.before, after);
  }, [draftHistory, speakDraftDiff]);

  const run = useCallback(async () => {
    const source = bridgeRef.current?.getText() ?? session.code;
    if (!source.trim()) {
      setOutput([{ kind: "warn", text: "There's nothing to run." }]);
      return;
    }
    // Running different text is a new failure context. Do not keep explaining
    // (or fixing) the old build error against code it never described.
    const stale = session.failure;
    if (stale && (!stale.text || source !== stale.text)) {
      session.setFailure(null);
      if (session.build.phase === "failed") setBuild(IDLE_BUILD);
    }
    setRunning(true);
    setOutput([{ kind: "info", text: "▶ running…" }]);
    let failure: string | undefined;
    try {
      const status = await runInSandbox(source, (line) => {
        if (line.kind === "error") failure = line.text;
        setOutput((previous) => [...previous, line]);
      });
      const outcome = runOutcome(status);
      setOutput((previous) => [...previous, outcome.line]);
      const error = failure ?? outcome.error;
      recordRun({ ok: !error, ...(error ? { error } : {}), code: source, source: "manual" });
      if (!error) {
        // A successful manual run resolves a failed build, including one whose
        // draft the person just repaired by hand. The draft (if any) stays open.
        const hadFailure = session.failure !== null;
        session.setFailure(null);
        if (session.build.phase === "failed") setBuild(IDLE_BUILD);
        if (hadFailure) flash("Runs now — the failed build is cleared.", "kept");
      }
    } catch (error) {
      const text = error instanceof Error ? error.message : String(error);
      setOutput((previous) => [...previous, { kind: "error", text }]);
      recordRun({ ok: false, error: text, code: source, source: "manual" });
    } finally {
      setRunning(false);
    }
  }, [flash, recordRun, setBuild]);

  const selectEngine = useCallback(
    (next: EngineId) => {
      if (next === engine) return;
      setEngine(next);
      storeEngine(next);
      recognition.setEngine(next);
    },
    [engine, recognition],
  );

  const applySurgicalPlan = useCallback(
    (plan: SurgicalPlan, bridge: TextEditorBridge) => {
      if (plan.selection) {
        bridge.setSelection(plan.selection.start, plan.selection.end);
        bridge.focus?.();
        void voiceRef.current?.speak(plan.description);
        return;
      }
      if (!plan.edits.length) return;
      beginDraft(plan.description);
      for (const edit of [...plan.edits].sort((left, right) => right.from - left.from)) {
        bridge.replaceRange(edit.from, edit.to, edit.text);
      }
      bridge.focus?.();
    },
    [beginDraft],
  );

  const writer = useMemo<CodeWriter>(
    () => ({
      write: (file, request, signal, context) =>
        (buildWriterRef.current ?? codeWriter).write(file, request, signal, context),
      repair: (file, code, error, signal, context) => {
        const active = buildWriterRef.current ?? codeWriter;
        return active.repair
          ? active.repair(file, code, error, signal, context)
          : Promise.resolve(null);
      },
    }),
    [codeWriter],
  );

  /**
   * The build context is read at the start of each build. The previous code is
   * offered only for a real follow-up and only while it is still in the file,
   * so a discarded or edited build cannot be silently rewritten.
   */
  const buildContext = useCallback((request: string): BuildContext => {
    const bridge = bridgeRef.current;
    const file = bridge?.getText() ?? session.code;
    const selection = bridge?.getSelection();
    const selected =
      selection && selection.end > selection.start
        ? file.slice(selection.start, selection.end).trim()
        : "";
    // Fix it supplies the exact block the failed run belonged to; an empty
    // override deliberately suppresses lastBuild so a failed new build cannot
    // replace the previous, unrelated function.
    const override = session.fixContext;
    session.setFixContext(null);
    const run = override?.lastRun ?? session.lastRun;
    const basePrevious = override ? override.previous : session.lastBuild;
    const followUp = Boolean(
      basePrevious &&
        basePrevious.code.trim() &&
        file.includes(basePrevious.code.trim()) &&
        isFollowUpRequest(request, true),
    );
    const records = session.workspace.records;
    const resolved = override?.target
      ? { target: override.target }
      : resolveTarget(
          request,
          records,
          session.workspace.activeId,
          file,
          selected,
          followUp,
        );
    const target = resolved.target;
    // A named target is the previous block for this build: Fix it and the
    // merge must both land on the block the person pointed at.
    const previous = override
      ? override.previous
      : resolved.record && target?.code
        ? { request: resolved.record.request, code: target.code }
        : basePrevious;
    if (session.activeBuild?.request === request.trim()) {
      session.updateActiveBuild((active) => {
        active.previous = followUp && previous ? previous : undefined;
      });
    }
    const built = records
      .slice(-6)
      .map((record) => {
        const name = record.name ?? functionName(record.code) ?? "";
        const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        return {
          name,
          request: record.request,
          ...(name && new RegExp(`\\b${escaped}\\b`, "i").test(request)
            ? { code: record.code }
            : {}),
        };
      })
      .filter((record) => record.name);
    return {
      ...(followUp && previous ? { previous } : {}),
      ...(target ? { target } : {}),
      ...(run ? { lastRun: run } : {}),
      ...(selected ? { selection: selected } : {}),
      ...(override?.fixHint ? { fixHint: override.fixHint } : {}),
      ...(built.length ? { built } : {}),
      line: lineNumberAt(file, selection?.start ?? 0),
    };
  }, []);

  const coder = useMemo(
    () =>
      createVoiceCoder({
        writer,
        context: buildContext,
        merge: (file, code, context) => {
          const next = mergeWrittenCode(
            file,
            code,
            context,
            session.activeBuild?.request ?? "",
          );
          // A repair calls merge again with the fixed code; keep the last one.
          if (session.activeBuild) {
            session.updateActiveBuild((active) => {
              active.code = code.trim();
            });
          }
          return next;
        },
        synthesize: synthesizeBuild,
        safety: scanCode,
        ports: {
          getFile: () => bridgeRef.current?.getText() ?? session.code,
          beginReview: (note) => {
            if (session.draft || !bridgeRef.current) return false;
            beginDraft(note);
            const draft = session.draft;
            if (session.activeBuild && draft) {
              const currentDraft = draft as DraftState;
              const next: DraftState = {
                ...currentDraft,
                build: snapshotDraftBuild(session.activeBuild),
              };
              session.updateActiveBuild((active) => {
                active.draft = next;
              });
              setDraft(next);
            }
            return true;
          },
          replaceFile: (next) => {
            const live = bridgeRef.current;
            if (!live) return;
            live.replaceRange(0, live.getText().length, next);
            live.setSelection(next.length);
            live.focus?.();
            setCode(next);
          },
          getReview: () => session.draft,
          run: async (code, checks) => {
            const result = await runCaptured(code, checks);
            const checkProblem = firstCheckFailure(result.checks);
            const failure = result.error ?? checkProblem;
            recordRun(
              failure
                ? { ok: false, error: failure, code, source: "build" }
                : { ok: true, code, source: "build" },
            );
            setOutput([{ kind: "info", text: "▶ running…" }, ...result.lines]);
            return {
              ...(result.error ? { error: result.error } : {}),
              ...(result.checks ? { checks: result.checks } : {}),
            };
          },
        },
        onState: (state) => {
          if (coderDisposed.current) return;
          setBuild(state);
          const mine = session.activeBuild?.request === state.request;
          if (mine) {
            session.updateActiveBuild((active) => {
              if (state.checks) active.checks = state.checks;
              if (state.checkCases?.length) active.checkCases = state.checkCases;
              if (state.phase === "done") active.runnable = true;
              else if (state.phase === "failed") active.runnable = false;
            });
          }
          const draft = session.draft;
          const active = session.activeBuild;
          if (mine && active && draft && active.draft === draft) {
            const next = { ...draft, build: snapshotDraftBuild(active) };
            session.updateActiveBuild((current) => {
              current.draft = next;
            });
            setDraft(next);
          }
          if (state.phase === "failed") {
            // The enrichment above replaces the draft object. Capture the live
            // one afterwards so Fix can recognise the still-open review.
            const failureDraft = session.draft;
            const captured = session.activeBuild;
            session.setFailure({
              request: state.request,
              message: state.message,
              ...(state.error ? { error: state.error } : {}),
              ...(state.failure ? { failure: state.failure } : {}),
              ...(mine && captured?.code ? { code: captured.code } : {}),
              ...(mine && captured?.previous ? { previous: captured.previous } : {}),
              // Only the draft this build opened may be resolved by Fix it.
              draft:
                mine && failureDraft && captured?.draft === failureDraft ? failureDraft : null,
              text:
                mine && failureDraft
                  ? bridgeRef.current?.getText() ?? session.code
                  : "",
              ...(state.checks ? { checks: state.checks } : {}),
            });
          }
          if (state.phase === "done") session.setFailure(null);
          if (state.phase === "idle") return;
          if (state.phase === "done") {
            flash(state.message, "ai");
            const proof = state.checks
              ? ` ${state.checks.passed} of ${state.checks.total} checks passed.`
              : "";
            void voiceRef.current?.speak(
              `Written. The file runs.${proof} Say keep or discard.`,
            );
            return;
          }
          if (state.phase === "failed") {
            flash(state.message, "error");
            void voiceRef.current?.speak(
              state.failure === "check"
                ? "The code ran, but a check failed."
                : state.failure === "safety"
                  ? "That code was stopped for safety."
                  : "I couldn't finish that one.",
            );
            return;
          }
          flash(state.message, state.phase === "cancelled" ? "error" : "ai");
        },
      }),
    [beginDraft, buildContext, flash, recordRun, setBuild, setCode, setDraft, writer],
  );

  useEffect(() => {
    coderRef.current = coder;
    // StrictMode mounts, cleans up, then mounts again without a new render;
    // reset the flag so the remounted controller still reports its phases.
    coderDisposed.current = false;
    return () => {
      if (coderRef.current === coder) coderRef.current = null;
      coderDisposed.current = true;
      coder.cancel();
    };
  }, [coder]);

  const build = useCallback(
    async (request: string, options?: { skipClarify?: boolean; fixHint?: string }) => {
      if (!request.trim()) {
        flash("What should I build?", "error");
        return;
      }
      setFixHint(options?.fixHint?.trim() || null);
      if (session.draft) {
        flash("Keep or discard the current draft first.", "error");
        return;
      }
      const file = bridgeRef.current?.getText() ?? session.code;
      const previous = session.lastBuild;
      const followUp = Boolean(
        previous &&
          previous.code.trim() &&
          file.includes(previous.code.trim()) &&
          isFollowUpRequest(request, true),
      );
      const selection = bridgeRef.current?.getSelection();
      const selected =
        selection && selection.end > selection.start
          ? file.slice(selection.start, selection.end).trim()
          : "";
      const target = resolveTarget(
        request,
        session.workspace.records,
        session.workspace.activeId,
        file,
        selected,
        followUp,
      );
      if (target.missing) {
        const message = `The ${target.missing} block is no longer in the file. Ask me to build it again.`;
        flash(message, "error");
        void voiceRef.current?.speak(message);
        return;
      }
      const clarificationQuestion = options?.skipClarify
        ? null
        : clarifyRequest(request, {
            hasPrevious: Boolean(previous),
            isFollowUp: followUp,
            isRecipe: synthesizeBuild(request, previous ? { previous } : undefined) !== null,
            targetName: target.record?.name ?? target.target?.name ?? null,
            existingNames: session.workspace.records
              .map((record) => record.name ?? functionName(record.code))
              .filter((name): name is string => Boolean(name)),
          });
      if (clarificationQuestion) {
        const pending = { request: request.trim(), ...clarificationQuestion };
        setClarification(pending);
        flash(pending.question, "ai");
        void voiceRef.current?.speak(pending.question);
        return;
      }
      setClarification(null);
      setWalkthrough(null);
      session.setFailure(null);
      session.setActiveBuild({
        request: request.trim(),
        before: file,
      });
      try {
        await coder.build(request);
      } finally {
        // A context set for a fix is one-shot. If the controller never read it
        // (a getFile throw), it must not label the next build.
        session.setFixContext(null);
      }
    },
    [coder, flash],
  );

  const cancelBuild = useCallback(() => {
    coder.cancel();
  }, [coder]);

  const explainFailure = useCallback(() => {
    const failure = session.failure;
    if (failure) {
      if (failure.failure === "run" && failure.error) {
        void voiceRef.current?.speak(explainRunError(failure.error));
      } else if (failure.error) {
        void voiceRef.current?.speak(`The build stopped: ${failure.error}`);
      } else {
        void voiceRef.current?.speak(`The build stopped: ${failure.message}`);
      }
      return;
    }
    const run = session.lastRun;
    if (!run) {
      void voiceRef.current?.speak("Nothing has run yet. Say run the code, then ask again.");
      return;
    }
    if (run.ok) {
      void voiceRef.current?.speak("The last run finished without an error.");
      return;
    }
    void voiceRef.current?.speak(explainRunError(run.error ?? ""));
  }, []);

  const fixFailure = useCallback((hint?: string) => {
    const failure = session.failure;
    if (!failure) {
      if (session.draft) {
        flash("Finish or discard the current draft first.", "error");
        void voiceRef.current?.speak("Finish or discard the current draft first.");
        return;
      }
      const run = session.lastRun;
      // A build-derived run is only fixable while its frozen build failure is
      // present. Otherwise Discard/Keep resolved it; do not append a stray fix.
      if (!run || run.ok || !run.error || run.source === "build") {
        flash("There's no failing run to fix.", "error");
        void voiceRef.current?.speak("There's no failing run to fix.");
        return;
      }
      // A manual run failure has no build memory. Do not smuggle in the last
      // build as “previous” and replace an unrelated function.
      session.setFixContext({
        previous: undefined,
        lastRun: run,
        ...(hint?.trim() ? { fixHint: hint.trim() } : {}),
      });
      flash(hint?.trim() ? "Trying a fix with your hint…" : "Trying another fix…", "ai");
      void build("Fix the failed function", { fixHint: hint?.trim() || undefined });
      return;
    }

    if (!["run", "check"].includes(failure.failure ?? "") || !failure.code || !failure.error) {
      flash("That build stopped before it ran; there's no run error to fix.", "error");
      void voiceRef.current?.speak(
        "That build stopped before it ran; there's no run error to fix.",
      );
      return;
    }

    const draft = session.draft;
    let revertedOwnDraft = false;
    if (draft) {
      if (draft !== failure.draft) {
        flash("Finish or discard the current draft first.", "error");
        void voiceRef.current?.speak("Finish or discard the current draft first.");
        return;
      }
      const live = bridgeRef.current?.getText() ?? session.code;
      if (live !== failure.text) {
        // The person edited the failed draft. Never archive that work silently;
        // ask them to resolve it, or let a successful manual run clear the card.
        flash("The draft changed. Keep or discard it first.", "error");
        void voiceRef.current?.speak("The draft changed. Keep or discard it first.");
        return;
      }
      // Only an untouched failed draft is reverted before the second attempt;
      // it is archived in the Drafts card either way.
      discardDraft();
      revertedOwnDraft = true;
    }

    const file = bridgeRef.current?.getText() ?? session.code;
    const failedCode = failure.code.trim();
    const failedInFile = Boolean(failedCode && file.includes(failedCode));
    let previous = failure.previous;
    if (failedInFile) {
      // The failed code was kept (or is still there); fix that exact block.
      previous = { request: failure.request, code: failure.code! };
    } else if (previous && !file.includes(previous.code.trim())) {
      previous = undefined;
    }
    if (failure.previous && !previous) {
      // This was a follow-up, and both the failed block and the block it was
      // revising are gone. Do not append a lookalike or replace something else.
      flash("The failed code is no longer in the file. Ask me to build it again.", "error");
      void voiceRef.current?.speak(
        "The failed code is no longer in the file. Ask me to build it again.",
      );
      return;
    }
    if (!failure.previous && !failedInFile && !revertedOwnDraft) {
      // A failed new build whose code left the file (kept edited, or edited
      // after Keep) is not a retry target. Starting a new build is explicit and
      // cannot silently append a fix next to unrelated code.
      flash("The failed code is no longer in the file. Ask me to build it again.", "error");
      void voiceRef.current?.speak(
        "The failed code is no longer in the file. Ask me to build it again.",
      );
      return;
    }
    session.setFixContext({
      previous,
      lastRun: { ok: false, error: failure.error, code: failure.code, source: "build" },
      ...(hint?.trim() ? { fixHint: hint.trim() } : {}),
    });
    flash(hint?.trim() ? "Trying a fix with your hint…" : "Trying another fix…", "ai");
    void build("Fix the failed function", { fixHint: hint?.trim() || undefined });
  }, [build, discardDraft, flash]);

  const setBuildWriter = useCallback((next: CodeWriter | null) => {
    buildWriterRef.current = next;
  }, []);

  const dismissBuild = useCallback(() => {
    setBuild(IDLE_BUILD);
    // Dismissing hides the card; it must not let a later “fix it” silently
    // discard a draft the person kept editing after the failure.
    session.setFailure(null);
  }, [setBuild]);

  const selectBuild = useCallback(
    (id: string) => {
      const record = session.workspace.records.find((item) => item.id === id);
      if (!record) return;
      const file = bridgeRef.current?.getText() ?? session.code;
      const name = record.name ?? functionName(record.code);
      const block = name
        ? functionBlock(file, name)
        : record.code.trim() && file.includes(record.code.trim())
          ? record.code.trim()
          : null;
      if (!block) {
        flash("That build is no longer in the file.", "error");
        void voiceRef.current?.speak("That build is no longer in the file.");
        return;
      }
      session.setActiveId(id);
      session.setLastBuild({ request: record.request, code: block });
      const label = name ?? record.request;
      flash(`Using ${label} for the next follow-up.`, "kept");
      void voiceRef.current?.speak(`Using ${label} for the next follow-up.`);
    },
    [flash],
  );

  const listBuilds = useCallback(() => {
    const records = session.workspace.records;
    if (!records.length) {
      flash("Nothing is built yet. Ask for a function first.", "error");
      void voiceRef.current?.speak("Nothing is built yet. Ask for a function first.");
      return;
    }
    const names = records
      .slice(-6)
      .map((record) => record.name ?? functionName(record.code) ?? record.request)
      .filter(Boolean);
    const more = records.length > names.length ? ` and ${records.length - names.length} more` : "";
    const message = `You have ${records.length} kept build${records.length === 1 ? "" : "s"}: ${names.join(", ")}${more}.`;
    flash(message, "kept");
    void voiceRef.current?.speak(message);
  }, [flash]);

  const proveBuild = useCallback(
    async (id?: string) => {
      const active = session.activeBuild;
      const live = bridgeRef.current?.getText() ?? session.code;
      const record = id
        ? session.workspace.records.find((item) => item.id === id)
        : activeBuild(session.workspace);
      const useLive = !id && Boolean(active?.checkCases?.length);
      const source = useLive ? live : record?.code;
      const cases = useLive ? active!.checkCases : record?.checkCases;
      if (!source || !cases?.length) {
        flash("No checks were recorded for that build.", "error");
        void voiceRef.current?.speak("No checks were recorded for that build.");
        return;
      }
      setRunning(true);
      setOutput([{ kind: "info", text: "▶ running the checks…" }]);
      try {
        const run = await runChecksInSandbox(source, cases, (line) =>
          setOutput((previous) => [...previous, line]),
        );
        const outcome = runOutcome(run.status);
        setOutput((previous) => [
          ...previous,
          outcome.line,
          ...run.checks.map(checkLine),
        ]);
        const summary = summarizeChecks(run.checks);
        if (!summary) {
          const message = outcome.error ?? "The checks could not run.";
          recordRun({ ok: false, error: message, code: source, source: "manual" });
          flash(message, "error");
          void voiceRef.current?.speak(message);
          return;
        }
        if (useLive && active) {
          session.updateActiveBuild((current) => {
            current.checks = summary;
            current.runnable = summary.failed === 0;
          });
        } else if (record) {
          session.updateRecord(record.id, { checks: summary, runnable: summary.failed === 0 });
        }
        const allPassed = summary.failed === 0;
        recordRun({
          ok: allPassed,
          ...(allPassed ? {} : { error: firstCheckFailure(run.checks) ?? "A check failed." }),
          code: source,
          source: "manual",
        });
        const message = allPassed
          ? `All ${summary.total} check${summary.total === 1 ? "" : "s"} passed.`
          : `${summary.failed} of ${summary.total} checks failed — see the console.`;
        flash(message, allPassed ? "kept" : "error");
        void voiceRef.current?.speak(message);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        flash(message, "error");
        void voiceRef.current?.speak(message);
      } finally {
        setRunning(false);
      }
    },
    [flash, recordRun],
  );

  const tryBuild = useCallback(
    async (id: string | null, args: string) => {
      const record = id
        ? session.workspace.records.find((item) => item.id === id)
        : activeBuild(session.workspace);
      const active = session.activeBuild;
      // Before Keep, the draft is the thing on screen. Never run an older kept
      // record just because the current build has not been committed yet.
      const name = id
        ? record?.name
        : (active?.code ? functionName(active.code) : null) ??
          record?.name ??
          (session.lastBuild ? functionName(session.lastBuild.code) : null);
      if (!id && !active && record) {
        const live = bridgeRef.current?.getText() ?? session.code;
        const present = name
          ? Boolean(functionBlock(live, name))
          : Boolean(record.code.trim() && live.includes(record.code.trim()));
        if (!present) {
          flash("That build is no longer in the file.", "error");
          void voiceRef.current?.speak("That build is no longer in the file.");
          return;
        }
      }
      const source = id
        ? (record?.code ?? "")
        : active
          ? (bridgeRef.current?.getText() ?? session.code)
          : (record?.code ?? bridgeRef.current?.getText() ?? session.code ?? "");
      if (!name || !args.trim()) {
        flash("Name a built function and a value to try.", "error");
        void voiceRef.current?.speak("Name a built function and a value to try.");
        return;
      }
      const callLine = tryCallCode(name, args);
      if (!callLine) {
        flash("I couldn't turn those values into arguments.", "error");
        void voiceRef.current?.speak("I couldn't turn those values into arguments.");
        return;
      }
      const call = `${source.trimEnd()}\n\n${callLine}`;
      setRunning(true);
      setOutput([{ kind: "info", text: `▶ trying ${name}(${args.trim()})…` }]);
      try {
        let failure: string | undefined;
        const status = await runInSandbox(call, (line) => {
          if (line.kind === "error") failure = line.text;
          setOutput((previous) => [...previous, line]);
        });
        const outcome = runOutcome(status);
        setOutput((previous) => [...previous, outcome.line]);
        const error = failure ?? outcome.error;
        recordRun({ ok: !error, ...(error ? { error } : {}), code: call, source: "manual" });
        if (error) {
          flash("That call failed — see the console.", "error");
          void voiceRef.current?.speak("That call failed — see the console.");
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        flash(message, "error");
        void voiceRef.current?.speak(message);
      } finally {
        setRunning(false);
      }
    },
    [flash, recordRun],
  );

  const startFresh = useCallback(() => {
    coder.cancel();
    setClarification(null);
    setWalkthrough(null);
    clearNotice();
    const editor = bridgeRef.current;
    if (editor) {
      editor.replaceRange(0, editor.getText().length, STARTER);
      editor.setSelection(0, 0);
    }
    session.resetWorkspace(STARTER);
    setOutput([{ kind: "info", text: "Fresh workspace. Nothing was kept." }]);
  }, [clearNotice, coder]);

  const answerClarification = useCallback(
    (option: string) => {
      const pending = clarificationRef.current;
      if (!pending) return;
      setClarification(null);
      // The answer is the decision. Re-running the ambiguity preflight here
      // would ask the same question again after a name-collision choice.
      void build(clarifyAnswer(pending.request, option, pending.options), {
        skipClarify: true,
      });
    },
    [build],
  );

  const dismissClarification = useCallback(() => setClarification(null), []);

  const openCommands = useCallback(() => setCommandsOpen(true), []);
  const closeCommands = useCallback(() => setCommandsOpen(false), []);

  const describeBuild = useCallback(() => {
    const state = session.build;
    const active = session.activeBuild;
    const record = activeBuild(session.workspace);
    const live = bridgeRef.current?.getText() ?? session.code;
    // Walk through the built block, not the first function in the whole file.
    // The file may already contain STARTER’s helper or earlier builds.
    const recordBlock =
      record?.name ? functionBlock(record.code, record.name) ?? undefined : undefined;
    const source =
      active?.code ??
      recordBlock ??
      session.lastBuild?.code ??
      (session.draft ? live : record?.code);
    if (!source) {
      flash("There's no build to walk through yet.", "error");
      void voiceRef.current?.speak("There's no build to walk through yet.");
      return;
    }
    const name =
      (active?.code ? functionName(active.code) : null) ??
      record?.name ??
      (session.lastBuild ? functionName(session.lastBuild.code) : null);
    const walk = buildWalkthrough({
      request: state.request || record?.request || session.lastBuild?.request || "the last build",
      code: source,
      name,
      ...(state.checks ?? active?.checks ?? record?.checks
        ? { checks: state.checks ?? active?.checks ?? record?.checks }
        : {}),
      ...(session.draft ? { before: session.draft.before } : {}),
      runnable: state.phase === "done" || active?.runnable === true || record?.runnable === true,
      ...(state.error ? { error: state.error } : {}),
    });
    setWalkthrough(walk);
    void voiceRef.current?.speak(walk.steps.join(" "));
  }, [flash]);

  const dismissWalkthrough = useCallback(() => setWalkthrough(null), []);

  const useHint = useCallback(
    (hint: Hint) => {
      if (hint.kind === "build") {
        void build(hint.text);
        return;
      }
      if (hint.kind === "try") {
        void tryBuild(null, "5");
        return;
      }
      void voiceRef.current?.dispatch(hint.text);
    },
    [build, tryBuild],
  );

  const guide = useCallback(() => {
    const session = voiceRef.current;
    if (!session) return;
    flash("AI is reading the code…", "ai");
    void session
      .ask(GUIDE_QUESTION)
      .then((result) => {
        if (result.kind !== "assistant" || !result.text?.trim()) {
          flash("The local AI had no next step.", "error");
          return;
        }
        flash("AI next step", "ai");
      })
      .catch(() => flash("The local AI couldn't read the code.", "error"));
  }, [flash]);

  const api = useMemo<PlaygroundApi>(() => {
    const bridge = (): TextEditorBridge | null => {
      const real = bridgeRef.current;
      if (!real) return null;
      // Commands talk through this wrapper so any mutation starts a draft before
      // it changes the buffer. A command can pre-label the draft with beginDraft.
      return {
        getText: () => real.getText(),
        getSelection: () => real.getSelection(),
        setSelection: (start, end) => real.setSelection(start, end),
        replaceRange: (start, end, text) => {
          beginDraft();
          real.replaceRange(start, end, text);
        },
        focus: () => real.focus?.(),
        undo: () => real.undo?.(),
        redo: () => real.redo?.(),
        lineComment: real.lineComment,
        indentUnit: real.indentUnit,
      };
    };
    return {
      bridge,
      run,
      clearOutput: () => setOutput([]),
      readCode: () => {
        const source = bridgeRef.current?.getText() ?? session.code;
        if (source.trim()) void voiceRef.current?.speak(humanizeCode(source));
      },
      reset: () => {
        coderRef.current?.cancel();
        setBuild(IDLE_BUILD);
        setDraft(null);
        setLastKeep(null);
        session.setLastBuild(null);
        session.setActiveBuild(null);
        session.setFailure(null);
        session.setFixContext(null);
        recordRun(null);
        clearNotice();
        const editor = bridgeRef.current;
        if (editor) {
          // Route the reset through the bridge instead of assigning .value, so
          // the editor's undo history and React state stay in sync.
          editor.replaceRange(0, editor.getText().length, STARTER);
          editor.setSelection(0, 0);
        }
        setCode(STARTER);
        setOutput([{ kind: "info", text: "Reset to the starter file." }]);
      },
      startFresh,
      focusEditor: () => bridgeRef.current?.focus?.(),
      openCommands,
      build,
      cancelBuild,
      explainFailure,
      fixFailure,
      listBuilds,
      proveBuild,
      tryBuild,
      describeBuild,
      guide,
      beginDraft,
      applyDraft,
      keepFirstChange,
      keepWithoutLog,
      discardDraft,
      revertKeptDraft,
      describeDraft,
      describeArchivedDraft,
    };
  }, [
    run,
    setCode,
    startFresh,
    openCommands,
    build,
    cancelBuild,
    explainFailure,
    fixFailure,
    listBuilds,
    proveBuild,
    tryBuild,
    describeBuild,
    guide,
    recordRun,
    beginDraft,
    applyDraft,
    keepFirstChange,
    keepWithoutLog,
    discardDraft,
    revertKeptDraft,
    describeDraft,
    describeArchivedDraft,
    setDraft,
    setBuild,
    clearNotice,
  ]);
  apiRef.current = api;

  const config = useMemo<VoiceConfig>(
    () => ({
      recognition,
      wakeWord: ["hey lyra", "hey lira", "hey leera", "hi lyra"],
      mode: "hands-free",
      dictation: PLAYGROUND_DICTATION,
      commands: createPlaygroundCommands(() => apiRef.current),
      assistant,
      data: () => {
        const bridge = bridgeRef.current;
        const file = bridge?.getText() ?? session.code;
        const selection = bridge?.getSelection();
        const selected =
          selection && selection.end > selection.start
            ? file.slice(selection.start, selection.end)
            : "";
        const previous = session.lastBuild;
        const current = activeBuild(session.workspace);
        const build = session.build;
        return {
          code: file,
          line: lineNumberAt(file, selection?.start ?? 0),
          ...(selected.trim() ? { selection: selected } : {}),
          ...(session.lastRun ? { lastRun: session.lastRun } : {}),
          ...(previous && file.includes(previous.code.trim())
            ? { lastBuild: previous.request }
            : {}),
          ...(build.phase !== "idle" ? { build: build.phase } : {}),
          ...(build.phase === "done" ? { buildReady: true } : {}),
          ...(current?.name ? { activeBuild: current.name } : {}),
          ...(current?.checks ? { checks: `${current.checks.passed}/${current.checks.total}` } : {}),
        };
      },
      autoSubmitMs: 480,
      commandThreshold: 0.72,
      settings: { dictationMode: true },
      speakReplies: true,
      bargeIn: true,
      historyLimit: 8,
    }),
    [recognition, assistant],
  );

  // Global shortcuts: hold Right Ctrl anywhere to talk, Escape to stop, Ctrl+Enter to run.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.code === "ControlRight" && !event.repeat) {
        event.preventDefault();
        voiceRef.current?.press();
        return;
      }
      if (event.key === "Escape") {
        cancelBuild();
        voiceRef.current?.cancel();
        return;
      }
      if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
        event.preventDefault();
        void run();
      }
    };
    const onKeyUp = (event: KeyboardEvent) => {
      if (event.code === "ControlRight") voiceRef.current?.release();
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
    };
  }, [cancelBuild, run]);

  const onEditorReady = useCallback((bridge: TextEditorBridge) => {
    bridgeRef.current = bridge;
  }, []);

  const insertDictation = useCallback(
    async (text: string, source: DictationSource = "voice"): Promise<void> => {
      const bridge = bridgeRef.current;
      if (!bridge || !text.trim()) return;
      const value = bridge.getText();
      const selection = bridge.getSelection();

      // A spoken build is not an edit: start it before the repair gate, so the
      // model does not spend a turn rewording a request that is already clear.
      if (source === "voice" && isCodeRequest(text)) {
        void apiRef.current?.build(text);
        return;
      }

      const plan = parseSurgicalInstruction(text, value, selection);

      if (!shouldRepairDictation(source, text, plan, value)) {
        if (plan && "error" in plan) {
          // The typed fallback has no ears; make the reason visible as well as spoken.
          flash(plan.error, "error");
          void voiceRef.current?.speak(plan.error);
          return;
        }
        if (plan) {
          applySurgicalPlan(plan, bridge);
          return;
        }
        const inserted = insertDictatedText(value, selection, text);
        beginDraft("Dictated at cursor");
        bridge.replaceRange(selection.start, selection.end, inserted);
        bridge.setSelection(selection.start + inserted.length);
        bridge.focus?.();
        return;
      }

      repairController.current?.abort();
      const controller = new AbortController();
      repairController.current = controller;
      const turn = ++repairTurn.current;
      flash("AI is correcting that…", "ai");

      let heard = text;
      let repaired = false;
      try {
        heard = await repairer.repair(
          text,
          value,
          lineNumberAt(value, selection.start),
          controller.signal,
        );
        repaired = true;
      } catch {
        // A dead model is not a dead editor: fall back to the same local
        // parsing and literal insertion as before.
      }
      if (controller.signal.aborted || turn !== repairTurn.current) return;

      const live = bridgeRef.current;
      if (!live) return;
      if (live.getText() !== value) {
        flash("The file changed; say that again.", "error");
        return;
      }
      const caret = live.getSelection();
      if (caret.start !== selection.start || caret.end !== selection.end) {
        flash("The caret moved; say that again.", "error");
        return;
      }

      const nextPlan = parseSurgicalInstruction(heard, value, selection);
      if (nextPlan && "error" in nextPlan) {
        flash(nextPlan.error, "error");
        void voiceRef.current?.speak(nextPlan.error);
        return;
      }
      if (nextPlan) {
        applySurgicalPlan(nextPlan, live);
        if (repaired && heard !== text) flash(`AI heard “${shortSpeech(heard)}”`, "ai");
        return;
      }

      if (source === "voice" && isCodeRequest(heard)) {
        void apiRef.current?.build(heard);
        return;
      }

      const inserted = insertDictatedText(value, selection, heard);
      beginDraft("Dictated at cursor");
      live.replaceRange(selection.start, selection.end, inserted);
      live.setSelection(selection.start + inserted.length);
      live.focus?.();
      if (repaired && heard !== text) flash(`AI heard “${shortSpeech(heard)}”`, "ai");
    },
    [applySurgicalPlan, beginDraft, flash, repairer],
  );

  // If undo (or a manual edit) brings the buffer exactly back to the snapshot,
  // the draft has nothing left to review. Only react to text changes: beginning
  // a draft must not immediately clear itself.
  useEffect(() => {
    const current = session.draft;
    if (current && current.before === code) setDraft(null);
  }, [code, setDraft]);

  // Once the file moves past a kept snapshot, its Undo is no longer safe.
  useEffect(() => {
    if (lastKeep && code !== lastKeep.after) {
      setLastKeep(null);
      if (notice?.tone === "kept") clearNotice();
    }
  }, [code, lastKeep, notice, clearNotice]);

  const addTurn = useCallback((result: TurnResult) => {
    logId.current += 1;
    const text = result.text ?? "";
    const preview = text.length > 140 ? `${text.slice(0, 137).trimEnd()}…` : text;
    const entry: LogEntry = {
      id: logId.current,
      kind: result.kind,
      transcript: result.transcript,
      detail: result.kind === "command" ? result.commandId : preview || undefined,
      score: result.score,
      at: clockTime(),
    };
    setLog((previous) => [entry, ...previous].slice(0, 24));
  }, []);

  const addWake = useCallback((phrase: string) => {
    logId.current += 1;
    const entry: LogEntry = {
      id: logId.current,
      kind: "wake",
      transcript: phrase,
      detail: "Wake phrase detected",
      at: clockTime(),
    };
    setLog((previous) => [entry, ...previous].slice(0, 24));
  }, []);

  const clearOutput = useCallback(() => setOutput([]), []);
  const clearLog = useCallback(() => setLog([]), []);

  const currentRecord = activeBuild(workspace);
  const hints = hintsFor({
    draft: Boolean(draft),
    failed: buildState.phase === "failed",
    runnable: buildState.phase === "done" || currentRecord?.runnable === true,
    hasSelection: false,
    activeName: currentRecord?.name ?? null,
  });

  return {
    code,
    draft,
    draftHistory,
    canUndoKeep: lastKeep !== null,
    notice,
    output,
    log,
    running,
    engine,
    engines: ENGINES,
    selectEngine,
    brainStatus,
    reloadEngine: () => recognition.reload(),
    config,
    bridgeRef,
    voiceRef,
    setCode,
    applyDraft,
    setReviewSelection,
    discardDraft,
    revertKeptDraft,
    restoreDraftFromHistory,
    clearDraftHistory,
    describeDraft,
    describeArchivedDraft,
    describeDraftHistory,
    onEditorReady,
    run,
    clearOutput,
    insertDictation,
    build,
    cancelBuild,
    explainFailure,
    fixFailure,
    keepFirstChange,
    keepWithoutLog,
    workspace: workspace.records,
    activeBuildId: workspace.activeId,
    selectBuild,
    listBuilds,
    proveBuild,
    tryBuild,
    startFresh,
    clarification,
    answerClarification,
    dismissClarification,
    walkthrough,
    describeBuild,
    dismissWalkthrough,
    commandsOpen,
    openCommands,
    closeCommands,
    hints,
    useHint,
    setBuildWriter,
    buildState,
    fixHint,
    lastBuild: session.lastBuild?.request ?? null,
    dismissBuild,
    guide,
    addTurn,
    addWake,
    clearLog,
  };
}
