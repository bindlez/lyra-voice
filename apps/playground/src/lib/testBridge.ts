import type { CodeWriter } from "@lyra/voice";
import { dictateRecordedClip } from "./audioFixture";
import { setRunTimeoutForTests } from "./runner";
import { reviewHunks } from "./surgical";
import type { Playground } from "./usePlayground";

/** Deterministic writers for exercising the build's fault paths in a browser. */
function faultWriter(
  mode:
    | "slow"
    | "repair"
    | "timeout"
    | "failOnce"
    | "checkFail"
    | "checkFix"
    | "hunks"
    | "bundle"
    | "compose"
    | "mixed"
    | "replace"
    | "hint",
): CodeWriter {
  if (mode === "slow") {
    return {
      write: (_file, _request, signal) =>
        new Promise((resolve) => {
          signal.addEventListener(
            "abort",
            () => resolve({ ok: false, code: "", attempts: 1 }),
            { once: true },
          );
        }),
    };
  }
  if (mode === "repair") {
    return {
      write: async () => ({ ok: true, code: 'throw new Error("planned failure");', attempts: 1 }),
      repair: async () => 'console.log("repaired");',
    };
  }
  if (mode === "failOnce") {
    let writes = 0;
    return {
      write: async () => {
        writes += 1;
        return writes === 1
          ? { ok: true, code: 'throw new Error("planned failure");', attempts: 1 }
          : {
              ok: true,
              code: 'function fixed() {\n  return 42;\n}\n\nconsole.log(fixed());',
              attempts: 1,
            };
      },
    };
  }
  if (mode === "checkFail" || mode === "checkFix") {
    return {
      write: async () => ({
        ok: true,
        code: `function answer() {\n  return ${mode === "checkFix" ? 42 : 41};\n}\n\nconsole.log(answer());`,
        attempts: 1,
        checks: [
          {
            id: "answer",
            label: "answer is 42",
            expression: "answer()",
            expected: "42",
          },
        ],
      }),
    };
  }
  if (mode === "hunks") {
    return {
      write: async (file) => {
        const lines = file.split("\n");
        lines[0] = "// Changed first line";
        lines.push('console.log("extra hunk");');
        return { ok: true, code: lines.join("\n"), attempts: 1 };
      },
    };
  }
  if (mode === "bundle") {
    return {
      write: async () => ({
        ok: true,
        code: 'function helper() {\n  return 1;\n}\n\nconsole.log(helper());',
        attempts: 1,
      }),
    };
  }
  if (mode === "compose") {
    return {
      write: async () => ({
        ok: true,
        code: 'function doubleAverage(items) {\n  return summarize(items) * 2;\n}\n\nconsole.log(doubleAverage([1, 3]));',
        attempts: 1,
      }),
    };
  }
  if (mode === "mixed") {
    return {
      write: async (file) => {
        const lines = file.split("\n");
        lines[0] = "// Changed first line";
        lines.push(
          "",
          "function helper() {",
          "  return 1;",
          "}",
          'console.log(helper());',
        );
        return { ok: true, code: lines.join("\n"), attempts: 1 };
      },
    };
  }
  if (mode === "replace") {
    return {
      write: async (file) => {
        const lines = file.split("\n");
        const index = lines.findIndex((line) => line.includes("const scores"));
        if (index >= 0) {
          lines[index] = "const points = [12, 8, 19, 4];";
          const average = lines.findIndex((line) => line.includes("summarize(scores)"));
          if (average >= 0) {
            lines[average] = 'console.log("Average:", summarize(points));';
          }
          lines.splice(index + 1, 0, "console.log(points);");
        }
        return { ok: true, code: lines.join("\n"), attempts: 1 };
      },
    };
  }
  if (mode === "hint") {
    return {
      write: async (_file, _request, _signal, context) => {
        lastHint = context?.fixHint ?? null;
        return { ok: true, code: 'console.log("hint fix");', attempts: 1 };
      },
    };
  }
  return {
    // The safety preflight deliberately rejects an obvious `while (true)`.
    // Keep the timeout fixture a real infinite loop without tripping it.
    write: async () => ({ ok: true, code: "while (Date.now() >= 0) {}", attempts: 1 }),
    repair: async () => 'console.log("recovered");',
  };
}

let lastHint: string | null = null;

interface TestRecord {
  id: string;
  name?: string;
  request: string;
  runnable: boolean;
  checks?: { total: number; passed: number; failed: number };
}

/**
 * A development-only seam for browser tests. It deliberately calls the same
 * `insertDictation` the SDK dictation event calls, so the test exercises the
 * real repair gate, prompt, model, cleanup and surgical parser.
 */
export interface LyraTestBridge {
  dictate(text: string, source?: "voice" | "typed"): Promise<void>;
  /** Base64 WAV → Whisper → the same dictation path. Returns what was heard. */
  dictateAudio(base64: string): Promise<{ transcript: string; repaired: boolean }>;
  /** Route text through the real voice pipeline: commands first, then dictation. */
  say(text: string): Promise<{ kind: string; commandId?: string; slots?: Record<string, string> }>;
  editorReady(): boolean;
  code(): string;
  /** Replace the editor text through the live bridge, for recovery tests. */
  replaceCode(text: string): void;
  /** Run the current file and wait for the sandbox result. */
  runCode(): Promise<void>;
  /** Console lines, as “kind: text”. */
  output(): string[];
  brainState(): string;
  /** idle, writing, running, repairing, done, failed or cancelled. */
  buildPhase(): string;
  buildMessage(): string;
  /** The visible checks on the current build, if any. */
  buildChecks(): {
    total: number;
    passed: number;
    failed: number;
    results: Array<{ label: string; passed: boolean; actual?: string; expected?: string }>;
  } | null;
  /** The request whose block is still addressable for a follow-up. */
  buildMemory(): string | null;
  /** Force the next build through a known fault path. */
  setBuildFault(
    mode:
      | "slow"
      | "repair"
      | "timeout"
      | "failOnce"
      | "checkFail"
      | "checkFix"
      | "hunks"
      | "bundle"
      | "compose"
      | "mixed"
      | "replace"
      | "hint"
      | null,
  ): void;
  /** Start a build without waiting for it, for mid-flight fault tests. */
  startBuild(request: string): void;
  /** Widen the sandbox timeout for a mid-run interaction test. */
  setRunTimeout(ms: number | null): void;
  draftNote(): string | null;
  /** Kept builds and the active target. */
  workspace(): { activeId: string | null; records: TestRecord[] };
  selectBuild(id: string): void;
  proveBuild(id?: string): Promise<void>;
  tryBuild(id: string | null, args: string): Promise<void>;
  /** Pending clarification, if the last request was genuinely vague. */
  clarification(): { request: string; question: string; options: string[] } | null;
  answerClarification(option: string): void;
  /** The walkthrough card state, after “walk me through it”. */
  walkthrough(): { title: string; steps: string[] } | null;
  /** Selectable diff hunks in the live draft. */
  hunks(): Array<{ id: string; added: number; removed: number; lines: string[] }>;
  keepHunks(ids: string[]): boolean;
  fixWithHint(hint: string): void;
  lastFixHint(): string | null;
  notice(): string | null;
  /** The archived reviews, newest first. */
  drafts(): { count: number; statuses: string[] };
}

declare global {
  interface Window {
    __lyraTest?: LyraTestBridge;
  }
}

export function installTestBridge(getPlayground: () => Playground): () => void {
  const bridge: LyraTestBridge = {
    dictate: (text, source = "voice") => getPlayground().insertDictation(text, source),
    dictateAudio: (base64) =>
      dictateRecordedClip(
        base64,
        (text) => getPlayground().insertDictation(text, "voice"),
        () => getPlayground().brainStatus.state,
      ),
    say: async (text) => {
      const voice = getPlayground().voiceRef.current;
      if (!voice) return { kind: "ignored" };
      const result = await voice.dispatch(text, { source: "voice" });
      return { kind: result.kind, commandId: result.commandId, slots: result.slots };
    },
    editorReady: () => Boolean(getPlayground().bridgeRef.current),
    code: () => getPlayground().bridgeRef.current?.getText() ?? getPlayground().code,
    replaceCode: (text) => {
      const bridge = getPlayground().bridgeRef.current;
      if (!bridge) return;
      bridge.replaceRange(0, bridge.getText().length, text);
    },
    runCode: () => getPlayground().run(),
    setRunTimeout: (ms) => setRunTimeoutForTests(ms),
    output: () => getPlayground().output.map((line) => `${line.kind}: ${line.text}`),
    brainState: () => getPlayground().brainStatus.state,
    buildPhase: () => getPlayground().buildState.phase,
    buildMessage: () => getPlayground().buildState.message,
    buildChecks: () => {
      const checks = getPlayground().buildState.checks;
      return checks
        ? {
            total: checks.total,
            passed: checks.passed,
            failed: checks.failed,
            results: checks.results.map((check) => ({
              label: check.label,
              passed: check.passed,
              ...(check.actual !== undefined ? { actual: check.actual } : {}),
              ...(check.expected !== undefined ? { expected: check.expected } : {}),
            })),
          }
        : null;
    },
    buildMemory: () => getPlayground().lastBuild,
    setBuildFault: (mode) =>
      getPlayground().setBuildWriter(mode ? faultWriter(mode) : null),
    startBuild: (request) => {
      void getPlayground().build(request);
    },
    draftNote: () => getPlayground().draft?.note ?? null,
    workspace: () => {
      const state = getPlayground();
      return {
        activeId: state.activeBuildId,
        records: state.workspace.map((record) => ({
          id: record.id,
          ...(record.name ? { name: record.name } : {}),
          request: record.request,
          runnable: record.runnable,
          ...(record.checks
            ? {
                checks: {
                  total: record.checks.total,
                  passed: record.checks.passed,
                  failed: record.checks.failed,
                },
              }
            : {}),
        })),
      };
    },
    selectBuild: (id) => getPlayground().selectBuild(id),
    proveBuild: (id) => getPlayground().proveBuild(id),
    tryBuild: (id, args) => getPlayground().tryBuild(id, args),
    clarification: () => {
      const pending = getPlayground().clarification;
      return pending
        ? { request: pending.request, question: pending.question, options: pending.options }
        : null;
    },
    answerClarification: (option) => getPlayground().answerClarification(option),
    walkthrough: () => {
      const walk = getPlayground().walkthrough;
      return walk ? { title: walk.title, steps: walk.steps } : null;
    },
    hunks: () => {
      const state = getPlayground();
      const draft = state.draft;
      if (!draft) return [];
      return reviewHunks(draft.before, state.code).map((hunk) => ({
        id: hunk.id,
        added: hunk.lines.filter((line) => line.kind === "add").length,
        removed: hunk.lines.filter((line) => line.kind === "remove").length,
        lines: hunk.lines.map((line) => `${line.kind}: ${line.text}`),
      }));
    },
    keepHunks: (ids) => getPlayground().applyDraft(ids),
    fixWithHint: (hint) => getPlayground().fixFailure(hint),
    lastFixHint: () => lastHint,
    notice: () => getPlayground().notice?.text ?? null,
    drafts: () => {
      const history = getPlayground().draftHistory;
      return { count: history.length, statuses: history.map((entry) => entry.status) };
    },
  };
  window.__lyraTest = bridge;
  return () => {
    if (window.__lyraTest === bridge) delete window.__lyraTest;
  };
}