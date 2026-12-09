import type {
  BuildContext,
  BuildState,
  BuildTarget,
  CheckCase,
  CheckResult,
  CheckSummary,
  CodeWriteResult,
  SynthesisResult,
  VoiceCoder,
  VoiceCoderOptions,
} from "./types";

const IDLE: BuildState = { phase: "idle", request: "", message: "" };

function trimmedLabel(request: string): string {
  return request.length > 54 ? `${request.slice(0, 51).trimEnd()}…` : request;
}

function messageFor(request: string): string {
  return `AI: ${trimmedLabel(request)}`;
}

/** A compact, renderable summary of the checks a host ran. */
export function summarizeChecks(checks?: CheckResult[]): CheckSummary | undefined {
  if (!checks?.length) return undefined;
  const passed = checks.filter((check) => check.passed).length;
  return {
    total: checks.length,
    passed,
    failed: checks.length - passed,
    results: checks,
  };
}

/** The first failed check as one sentence the card and repair can both use. */
export function firstCheckFailure(checks?: CheckResult[]): string | undefined {
  const failed = checks?.find((check) => !check.passed);
  if (!failed) return undefined;
  if (failed.error) return `Check failed: ${failed.label} — ${failed.error}`;
  if (failed.expected !== undefined) {
    return `Check failed: ${failed.label} — expected ${failed.expected}, got ${failed.actual ?? "nothing"}`;
  }
  return `Check failed: ${failed.label}`;
}

/**
 * A requested proof only counts when the host actually returned a result for
 * every case. An empty or truncated result set is a failed check, never a
 * silent pass.
 */
function checkProblemFor(
  cases: CheckCase[] | undefined,
  results: CheckResult[] | undefined,
): string | undefined {
  if (!cases?.length) return firstCheckFailure(results);
  if (!results?.length) return "The checks did not run.";
  if (results.length !== cases.length) {
    return `Only ${results.length} of ${cases.length} checks ran.`;
  }
  return firstCheckFailure(results);
}

function normalizeSynthesis(
  synthesized: string | SynthesisResult | null,
): CodeWriteResult | null {
  if (synthesized === null) return null;
  if (typeof synthesized === "string") {
    return { ok: true, code: synthesized, attempts: 0 };
  }
  return { ok: true, code: synthesized.code, attempts: 0, checks: synthesized.checks };
}

/**
 * Create the generic build flow.
 *
 * Safety rules worth stating because they are easy to lose in a rewrite:
 * - The file must be identical to the snapshot before anything is edited.
 * - A repair may only replace the same live review, untouched. If the user
 *   kept or discarded it during a run or repair, the fix is dropped and the
 *   build settles as cancelled.
 * - A timed-out or cancelled write is not retried; the caller may start over.
 */
export function createVoiceCoder(options: VoiceCoderOptions): VoiceCoder {
  const { ports, writer, merge } = options;
  let state: BuildState = IDLE;
  let controller: AbortController | null = null;
  /** The prior request for the build in flight, copied into every visible phase. */
  let followUp: string | undefined;
  /** The scoped target for the build in flight, copied into every visible phase. */
  let target: BuildTarget | undefined;
  /** The check expressions for the build in flight, copied into visible phases. */
  let inFlightChecks: CheckCase[] | undefined;
  const listeners = new Set<(state: BuildState) => void>();

  const emit = (next: BuildState): BuildState => {
    const visible =
      next.phase === "idle"
        ? next
        : {
            ...next,
            ...(followUp ? { followUp } : {}),
            ...(target ? { target } : {}),
            ...(inFlightChecks?.length ? { checkCases: inFlightChecks } : {}),
          };
    state = visible;
    options.onState?.(visible);
    for (const listener of listeners) listener(visible);
    return visible;
  };

  const fail = (
    request: string,
    message: string,
    error?: string,
    failure: BuildState["failure"] = "write",
    checks?: CheckSummary,
  ): BuildState =>
    emit({
      phase: "failed",
      request,
      message,
      failure,
      ...(error ? { error } : {}),
      ...(checks ? { checks } : {}),
    });

  const cancelled = (local: AbortController): BuildState => {
    if (controller !== local) return state;
    return emit({ phase: "cancelled", request: state.request, message: "Build cancelled." });
  };

  const resolved = (local: AbortController): BuildState => {
    if (controller !== local) return state;
    return emit({
      phase: "cancelled",
      request: state.request,
      message: "The review was resolved; the build stopped.",
    });
  };

  const runOnce = async (
    code: string,
    checks?: CheckCase[],
  ): Promise<{ error?: string; checks?: CheckResult[] }> => {
    try {
      return await ports.run(code, checks);
    } catch (error) {
      return { error: error instanceof Error ? error.message : String(error) };
    }
  };

  async function build(request: string): Promise<BuildState> {
    // A previous follow-up or target must never label a build that fails before
    // its own context is read, including an empty request or a throwing getFile().
    followUp = undefined;
    target = undefined;
    inFlightChecks = undefined;
    const wanted = request.trim();
    if (!wanted) return fail("", "What should I build?");

    // A newer build supersedes an older one. The older build's abort check
    // sees that it is no longer current and stays silent.
    controller?.abort();
    const local = new AbortController();
    controller = local;

    try {
      const before = ports.getFile();
      // Host context is optional and must never take a build down with it.
      let context: BuildContext | undefined;
      try {
        context = options.context?.(wanted) ?? undefined;
      } catch {
        context = undefined;
      }
      followUp = context?.previous?.request;
      target = context?.target;
      const startedAt = Date.now();
      let preview = "";
      let timer: ReturnType<typeof setInterval> | null = null;
      const writing = () => {
        if (controller !== local) return;
        emit({
          phase: "writing",
          request: wanted,
          message: "Writing code…",
          elapsedMs: Date.now() - startedAt,
          ...(preview ? { preview } : {}),
        });
      };
      emit({
        phase: "writing",
        request: wanted,
        message: "Writing code…",
        elapsedMs: 0,
      });

      let written: CodeWriteResult | null = null;
      const synthesized = normalizeSynthesis(options.synthesize?.(wanted, context) ?? null);
      if (synthesized) {
        written = synthesized;
      } else {
        timer = setInterval(writing, 250);
        try {
          written = await writer.write(
            before,
            wanted,
            local.signal,
            context,
            (progress) => {
              if (progress.text) {
                preview = progress.text.slice(-1_200);
                writing();
              }
            },
          );
        } catch (error) {
          if (local.signal.aborted) return cancelled(local);
          return fail(
            wanted,
            "The local AI couldn't write that one.",
            error instanceof Error ? error.message : String(error),
          );
        } finally {
          if (timer) {
            clearInterval(timer);
            timer = null;
          }
        }
      }

      if (local.signal.aborted) return cancelled(local);
      if (!written.ok) {
        return fail(wanted, "The local AI couldn't write that one.", written.reason);
      }
      if (written.safety) {
        return fail(
          wanted,
          "That code was stopped before it could run.",
          written.safety,
          "safety",
        );
      }
      const unsafe = options.safety?.(written.code) ?? null;
      if (unsafe) {
        return fail(
          wanted,
          "That code was stopped before it could run.",
          unsafe,
          "safety",
        );
      }
      if (ports.getFile() !== before) {
        return fail(wanted, "The file changed; ask again.", undefined, "file");
      }

      const checks = written.checks;
      inFlightChecks = checks;
      const next = merge(before, written.code, context);
      let opened = false;
      try {
        opened = ports.beginReview(options.label?.(wanted) ?? messageFor(wanted)) !== false;
      } catch {
        opened = false;
      }
      if (!opened) {
        return fail(wanted, "Finish or discard the current draft first.", undefined, "review");
      }
      ports.replaceFile(next);
      emit({ phase: "running", request: wanted, message: "Running it…" });

      const first = await runOnce(next, checks);
      const firstChecks = summarizeChecks(first.checks);
      if (local.signal.aborted) return cancelled(local);
      // The review may have been kept or discarded while the file was running.
      // In that case the build is over and must not claim a stale “done”.
      const liveReview = ports.getReview();
      if (!liveReview) return resolved(local);
      if (ports.getFile() !== next || liveReview.before !== before) {
        return fail(
          wanted,
          "The file changed while it ran.",
          "The file changed while it ran.",
          "file",
          firstChecks,
        );
      }
      const checkProblem = checkProblemFor(checks, first.checks);
      if (!first.error && !checkProblem) {
        return emit({
          phase: "done",
          request: wanted,
          message: "Draft ready — keep or discard.",
          ...(firstChecks ? { checks: firstChecks } : {}),
        });
      }
      if (!writer.repair) {
        return first.error
          ? fail(wanted, "The code fails — see the console.", first.error, "run", firstChecks)
          : fail(
              wanted,
              "The code ran, but a check failed.",
              checkProblem,
              "check",
              firstChecks,
            );
      }

      emit({
        phase: "repairing",
        request: wanted,
        message: first.error ? "The run failed — fixing it…" : "A check failed — fixing it…",
      });
      let fixed: string | null = null;
      try {
        fixed = await writer.repair(
          next,
          written.code,
          first.error ?? checkProblem!,
          local.signal,
          context,
        );
      } catch {
        fixed = null;
      }
      if (local.signal.aborted) return cancelled(local);
      if (!fixed) {
        return first.error
          ? fail(wanted, "The code still fails — see the console.", first.error, "run", firstChecks)
          : fail(
              wanted,
              "The code ran, but a check still fails.",
              checkProblem,
              "check",
              firstChecks,
            );
      }

      const review = ports.getReview();
      if (!review) return resolved(local);
      if (ports.getFile() !== next || review.before !== before) {
        return fail(wanted, "The draft changed; the fix was not applied.", undefined, "review");
      }

      const repairedUnsafe = options.safety?.(fixed) ?? null;
      if (repairedUnsafe) {
        return fail(wanted, "The fix was stopped before it could run.", repairedUnsafe, "safety");
      }
      const repaired = merge(before, fixed, context);
      ports.replaceFile(repaired);
      const second = await runOnce(repaired, checks);
      const secondChecks = summarizeChecks(second.checks);
      if (local.signal.aborted) return cancelled(local);
      // The same guard applies to the repaired run: a review resolved or a file
      // edited while it ran means this result cannot be called “the file runs”.
      const finalReview = ports.getReview();
      if (!finalReview) return resolved(local);
      if (ports.getFile() !== repaired || finalReview.before !== before) {
        return fail(
          wanted,
          "The file changed while it ran.",
          "The file changed while it ran.",
          "file",
          secondChecks,
        );
      }
      const secondCheck = checkProblemFor(checks, second.checks);
      if (second.error) {
        return fail(wanted, "The fix still fails — see the console.", second.error, "run", secondChecks);
      }
      if (secondCheck) {
        return fail(
          wanted,
          "The code ran, but a check still fails.",
          secondCheck,
          "check",
          secondChecks,
        );
      }
      return emit({
        phase: "done",
        request: wanted,
        message: first.error
          ? "Fixed — the file runs. Keep or discard."
          : "Fixed — the checks pass. Keep or discard.",
        ...(secondChecks ? { checks: secondChecks } : {}),
      });
    } catch (error) {
      if (local.signal.aborted) return cancelled(local);
      return fail(
        wanted,
        "The build could not finish.",
        error instanceof Error ? error.message : String(error),
        "write",
      );
    } finally {
      if (controller === local) controller = null;
    }
  }

  return {
    build,

    cancel() {
      if (!controller) return false;
      const request = state.request;
      controller.abort();
      controller = null;
      emit({ phase: "cancelled", request, message: "Build cancelled." });
      return true;
    },

    state() {
      return state;
    },

    subscribe(listener) {
      listeners.add(listener);
      listener(state);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
