/**
 * A reusable “speak a request, get reviewed code” flow.
 *
 * The SDK owns the orchestration: write, stage a review, run, repair once,
 * and never overwrite a review the user kept or a file that moved. The host
 * owns the model, the editor, the runner and the copy. That is the seam a
 * host app needs to add a voice coder without copying the playground.
 */

export interface CodeWriteResult {
  ok: boolean;
  /** The code to place when `ok`; empty otherwise. */
  code: string;
  attempts: number;
  reason?: string;
  /** What the writer wants the host to prove before calling the build done. */
  checks?: CheckCase[];
  /** A safety stop: the code was not placed or run. */
  safety?: string;
}

/** One executable check for written code. `expression` runs after the code. */
export interface CheckCase {
  id: string;
  label: string;
  /** A JavaScript expression, evaluated in the same invocation as the code. */
  expression: string;
  /** The expected display value. Omit for a smoke check that only must not throw. */
  expected?: string;
}

export interface CheckResult {
  id: string;
  label: string;
  passed: boolean;
  actual?: string;
  expected?: string;
  error?: string;
}

export interface CheckSummary {
  total: number;
  passed: number;
  failed: number;
  results: CheckResult[];
}

export interface WriteProgress {
  /** The code so far, for a read-only preview. Hosts should bound it. */
  text?: string;
  chars?: number;
}

export interface SynthesisResult {
  code: string;
  checks?: CheckCase[];
}

/** A named target for a scoped follow-up. */
export interface BuildTarget {
  /** The built function's name, when the request names one. */
  name?: string;
  /** A 1-based line inside the target block. */
  line?: number;
  /** A selection the request refers to. */
  selection?: string;
  /** The exact block the host wants revised. */
  code?: string;
}

/**
 * What the host knows when a build starts. It is the difference between a
 * command and a conversation: a follow-up can revise the function just built,
 * and a fix can see the run that failed.
 */
export interface BuildContext {
  /**
   * The last build's request and the exact code placed for it. The host should
   * include this only when the code is still in the file and the new request
   * refers back to it ("now make it async").
   */
  previous?: { request: string; code: string };
  /** The most recent sandbox run, whether from a build or the Run button. */
  lastRun?: { ok: boolean; error?: string; code?: string };
  /** The text selected in the editor when the build started, if any. */
  selection?: string;
  /** The cursor's 1-based line. */
  line?: number;
  /**
   * A scoped target for a follow-up: a named function, a line inside it or the
   * current selection. Hosts set this only when the request actually names it.
   */
  target?: BuildTarget;
  /** A person's hint for a fix build (“use a loop”). */
  fixHint?: string;
  /** Other kept builds this session, for composition and named follow-ups. */
  built?: Array<{ name: string; request: string; code?: string }>;
  /** Host-owned extras (preferences, framework, etc.). Opaque to the SDK. */
  data?: Record<string, unknown>;
}

/** A model-backed code writer. The host can plug in any model or local runtime. */
export interface CodeWriter {
  /** Write code for `request`, given the current file and build context. */
  write(
    file: string,
    request: string,
    signal: AbortSignal,
    context?: BuildContext,
    onProgress?: (progress: WriteProgress) => void,
  ): Promise<CodeWriteResult>;
  /** One attempt at fixing code that failed while running. */
  repair?(
    file: string,
    code: string,
    error: string,
    signal: AbortSignal,
    context?: BuildContext,
  ): Promise<string | null>;
}

export type BuildPhase =
  | "idle"
  | "writing"
  | "running"
  | "repairing"
  | "done"
  | "failed"
  | "cancelled";

export type BuildFailure =
  /** The writer could not produce usable code. */
  | "write"
  /** The code was written and run, and the run failed. */
  | "run"
  /** The code ran, but a check it was supposed to pass did not. */
  | "check"
  /** The code was stopped before running because it tried something unsafe. */
  | "safety"
  /** A review was already open, so the build stopped before editing. */
  | "review"
  /** The file moved while the build was working. */
  | "file";

export interface BuildState {
  phase: BuildPhase;
  /** The spoken request being built, or the last one. */
  request: string;
  /** Human-readable status suitable for a status card. */
  message: string;
  /** Why it failed, when it did. */
  error?: string;
  /** What kind of failure this was, so a host can offer the right recovery. */
  failure?: BuildFailure;
  /** The earlier request this build is revising, when the host supplied one. */
  followUp?: string;
  /** The target of a scoped follow-up, when the host supplied one. */
  target?: BuildTarget;
  /** The checks the build ran, when the host supplied any. */
  checks?: CheckSummary;
  /** The expressions, so a host can re-run the same proof later. */
  checkCases?: CheckCase[];
  /** A bounded preview of the code while the writer is still working. */
  preview?: string;
  /** How long the current write has been running. */
  elapsedMs?: number;
}

/** The editor/runner hooks the flow needs. */
export interface VoiceCoderPorts {
  /** The live file text. */
  getFile(): string;
  /**
   * Start a review for the new code. Return false when a review is already
   * open or the host cannot start one; the flow then fails without editing.
   */
  beginReview(note: string): boolean | void;
  /** Replace the whole file with the new text. */
  replaceFile(next: string): void;
  /** The open review, or null when the user kept/discarded it. */
  getReview(): { before: string } | null;
  /**
   * Run the file once and report the first runtime error and any check results.
   * Checks must execute in the same invocation as the code so declarations are
   * in scope. A host without checks can keep returning only `{ error }`.
   */
  run(code: string, checks?: CheckCase[]): Promise<{ error?: string; checks?: CheckResult[] }>;
}

export interface VoiceCoderOptions {
  writer: CodeWriter;
  ports: VoiceCoderPorts;
  /**
   * Read the host context at the moment the build starts. Include `previous`
   * only for a request that refers back to the last build; a new topic must not
   * inherit the old one.
   */
  context?(request: string): BuildContext | null | undefined;
  /**
   * Place the written code into the file (append, replace, merge). Called after
   * the write and before the review opens; it must be pure, because a review
   * that refuses leaves the file untouched. The host's edit is the returned
   * text, not a side effect of this callback.
   */
  merge(file: string, code: string, context?: BuildContext): string;
  /**
   * Optional deterministic writer for common asks or follow-ups. When it
   * returns code the model is not called at all. The playground uses this for
   * its recipes and renaming the function it just wrote.
   */
  synthesize?(
    request: string,
    context?: BuildContext,
  ): string | SynthesisResult | null;
  /**
   * A host-owned safety preflight. Return a short reason to stop before the
   * code is placed or run; null lets it through.
   */
  safety?(code: string): string | null;
  /** Label for the review card; defaults to `AI: <request>`. */
  label?(request: string): string;
  /** Called for every phase transition. */
  onState?(state: BuildState): void;
}

export interface VoiceCoder {
  /** Write, stage, run and (once) repair code for a request. */
  build(request: string): Promise<BuildState>;
  /** Abort an in-flight build; returns false when nothing was running. */
  cancel(): boolean;
  /** The current state. */
  state(): BuildState;
  /** Observe phase transitions; the listener is called once immediately. */
  subscribe(listener: (state: BuildState) => void): () => void;
}
