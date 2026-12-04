import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from "react";
import {
  humanizeCode,
  lineNumberAt,
  type AssistantHandler,
  type EditorSelection,
  type TextEditorBridge,
  type TurnKind,
  type TurnResult,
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
  createBrainAssistant,
  createSpeechRepairer,
  createSuperlightBrain,
  type BrainStatus,
} from "./brain";
import { createPlaygroundCommands, PLAYGROUND_DICTATION, type PlaygroundApi } from "./commands";
import { runInSandbox, type OutputLine } from "./runner";
import { STARTER } from "./samples";
import {
  describeDiff,
  diffCode,
  insertDictatedText,
  looksLikeCodeLine,
  parseSurgicalInstruction,
  type SurgicalPlan,
  type SurgicalResult,
} from "./surgical";
import {
  DRAFT_OUTCOME_LABEL,
  addDraftHistory,
  draftRestoreState,
  setDraftHistoryStatus,
  type DraftHistoryEntry,
  type DraftOutcome,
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

export interface DraftState {
  before: string;
  selection: EditorSelection;
  note: string;
}

interface KeptDraft {
  before: string;
  after: string;
  selection: EditorSelection;
  historyId: number;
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
  applyDraft(): boolean;
  discardDraft(): boolean;
  /** Undo the last keep as one action, if the file has not moved since. */
  revertKeptDraft(): "reverted" | "none" | "changed" | "draft";
  restoreDraftFromHistory(id: number): void;
  clearDraftHistory(): void;
  describeDraft(): void;
  describeDraftHistory(id: number): void;
  onEditorReady(bridge: TextEditorBridge): void;
  run(): Promise<void>;
  clearOutput(): void;
  insertDictation(text: string, source?: "voice" | "typed"): void;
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

/**
 * Only ambiguous speech pays the model cost. A clear surgical edit is exact
 * already, and plain code with punctuation should stay literal. An impossible
 * edit (a missing line, an unknown identifier) is also not a hearing problem.
 */
function shouldRepairSpeech(text: string, plan: SurgicalResult | null): boolean {
  if (plan) {
    return (
      "error" in plan &&
      !/(?:doesn't exist|ends before|Nothing in|What should|I couldn't find)/i.test(plan.error)
    );
  }
  if (looksLikeCodeLine(text) || /[=;{}()\[\]]/.test(text)) return false;
  return text.trim().split(/\s+/).length >= 2;
}

export function usePlayground(): Playground {
  const [code, setCodeState] = useState(STARTER);
  const [draft, setDraftState] = useState<DraftState | null>(null);
  const [notice, setNoticeState] = useState<DraftNotice | null>(null);
  const [output, setOutput] = useState<OutputLine[]>([
    { kind: "info", text: "Ready. Say “run the code” or press Ctrl+Enter." },
  ]);
  const [log, setLog] = useState<LogEntry[]>([]);
  const [draftHistory, setDraftHistory] = useState<DraftHistoryEntry[]>([]);
  const [lastKeep, setLastKeep] = useState<KeptDraft | null>(null);
  const [running, setRunning] = useState(false);
  const [engine, setEngine] = useState<EngineId>(readStoredEngine);
  const historyIdRef = useRef(0);
  const [brainStatus, setBrainStatus] = useState<BrainStatus>({ state: "idle" });

  // Built once, and only loaded on the first turn that needs it: no startup download.
  const brainEngine = useMemo(() => createSuperlightBrain({ onStatus: setBrainStatus }), []);
  const repairer = useMemo(() => createSpeechRepairer(brainEngine), [brainEngine]);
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

  const codeRef = useRef(code);
  const bridgeRef = useRef<TextEditorBridge | null>(null);
  const voiceRef = useRef<VoiceSession | null>(null);
  const apiRef = useRef<PlaygroundApi | null>(null);
  const logId = useRef(0);
  const draftRef = useRef<DraftState | null>(null);
  const noticeTimer = useRef<number | null>(null);
  const repairTurn = useRef(0);
  const repairController = useRef<AbortController | null>(null);

  const setCode = useCallback((next: string) => {
    codeRef.current = next;
    setCodeState(next);
  }, []);

  const setDraft = useCallback((next: DraftState | null) => {
    draftRef.current = next;
    setDraftState(next);
  }, []);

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
      historyIdRef.current += 1;
      const id = historyIdRef.current;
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
      if (draftRef.current) return;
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
        const current = draftRef.current;
        const latest = bridgeRef.current?.getText() ?? codeRef.current;
        if (current?.before === latest) setDraft(null);
      }, 60);
    },
    [clearNotice, setDraft],
  );

  const applyDraft = useCallback(() => {
    const current = draftRef.current;
    if (!current) return false;
    const after = bridgeRef.current?.getText() ?? codeRef.current;
    setDraft(null);
    if (after === current.before) return false;
    const historyId = recordDraft(current.note, current.before, after, "kept");
    setLastKeep({
      before: current.before,
      after,
      selection: current.selection,
      historyId,
    });
    flash("Draft kept", "kept");
    return true;
  }, [flash, recordDraft, setDraft]);

  const revertKeptDraft = useCallback((): "reverted" | "none" | "changed" | "draft" => {
    const kept = lastKeep;
    if (!kept) return "none";
    if (draftRef.current) {
      flash("Finish or discard the current draft first.", "error");
      return "draft";
    }
    const bridge = bridgeRef.current;
    const current = bridge?.getText() ?? codeRef.current;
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
    flash("Kept draft undone", "discarded");
    return "reverted";
  }, [flash, lastKeep, setCode]);

  const discardDraft = useCallback(() => {
    const current = draftRef.current;
    if (!current) return false;
    setDraft(null);
    const bridge = bridgeRef.current;
    const after = bridge?.getText() ?? codeRef.current;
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
  }, [flash, recordDraft, setCode, setDraft]);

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
      const restore = draftRestoreState(entry, current, Boolean(draftRef.current));
      if (restore.blocked) {
        flash(restore.hint, "error");
        return;
      }
      beginDraft(entry.note);
      bridge.replaceRange(0, current.length, entry.after);
      bridge.setSelection(0, 0);
      bridge.focus?.();
      setCode(entry.after);
    },
    [beginDraft, draftHistory, flash, setCode],
  );

  const clearDraftHistory = useCallback(() => setDraftHistory([]), []);

  const speakDraftDiff = useCallback(
    (note: string, before: string, after: string, outcome?: DraftOutcome) => {
      const diff = diffCode(before, after);
      const lead = outcome ? `${DRAFT_OUTCOME_LABEL[outcome]} draft.` : "Live draft.";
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

  const describeDraft = useCallback(() => {
    const current = draftRef.current;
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
    const after = bridgeRef.current?.getText() ?? codeRef.current;
    speakDraftDiff(current.note, current.before, after);
  }, [draftHistory, speakDraftDiff]);

  const run = useCallback(async () => {
    const source = bridgeRef.current?.getText() ?? codeRef.current;
    if (!source.trim()) {
      setOutput([{ kind: "warn", text: "There's nothing to run." }]);
      return;
    }
    setRunning(true);
    setOutput([{ kind: "info", text: "▶ running…" }]);
    try {
      const status = await runInSandbox(source, (line) => setOutput((previous) => [...previous, line]));
      if (status === "done") setOutput((previous) => [...previous, { kind: "done", text: "— finished" }]);
    } catch (error) {
      setOutput((previous) => [
        ...previous,
        { kind: "error", text: error instanceof Error ? error.message : String(error) },
      ]);
    } finally {
      setRunning(false);
    }
  }, []);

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

  const guide = useCallback(() => {
    const session = voiceRef.current;
    if (!session) return;
    flash("AI is reading the code…", "ai");
    void session
      .ask("What is the single most useful next code step?")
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
        const source = bridgeRef.current?.getText() ?? codeRef.current;
        if (source.trim()) void voiceRef.current?.speak(humanizeCode(source));
      },
      reset: () => {
        setDraft(null);
        setLastKeep(null);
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
      focusEditor: () => bridgeRef.current?.focus?.(),
      guide,
      beginDraft,
      applyDraft,
      discardDraft,
      revertKeptDraft,
      describeDraft,
    };
  }, [
    run,
    setCode,
    guide,
    beginDraft,
    applyDraft,
    discardDraft,
    revertKeptDraft,
    describeDraft,
    setDraft,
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
      data: () => ({ code: codeRef.current }),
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
  }, [run]);

  const onEditorReady = useCallback((bridge: TextEditorBridge) => {
    bridgeRef.current = bridge;
  }, []);

  const insertDictation = useCallback(
    (text: string, source: "voice" | "typed" = "voice") => {
      const bridge = bridgeRef.current;
      if (!bridge || !text.trim()) return;
      const value = bridge.getText();
      const selection = bridge.getSelection();
      const plan = parseSurgicalInstruction(text, value, selection);

      if (source !== "voice" || !shouldRepairSpeech(text, plan)) {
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

      void (async () => {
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

        const inserted = insertDictatedText(value, selection, heard);
        beginDraft("Dictated at cursor");
        live.replaceRange(selection.start, selection.end, inserted);
        live.setSelection(selection.start + inserted.length);
        live.focus?.();
        if (repaired && heard !== text) flash(`AI heard “${shortSpeech(heard)}”`, "ai");
      })();
    },
    [applySurgicalPlan, beginDraft, flash, repairer],
  );

  // If undo (or a manual edit) brings the buffer exactly back to the snapshot,
  // the draft has nothing left to review. Only react to text changes: beginning
  // a draft must not immediately clear itself.
  useEffect(() => {
    const current = draftRef.current;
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
    discardDraft,
    revertKeptDraft,
    restoreDraftFromHistory,
    clearDraftHistory,
    describeDraft,
    describeDraftHistory,
    onEditorReady,
    run,
    clearOutput,
    insertDictation,
    guide,
    addTurn,
    addWake,
    clearLog,
  };
}
