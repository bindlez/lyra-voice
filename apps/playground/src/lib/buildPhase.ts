import type { BuildState } from "@lyra/voice";

/**
 * The one reading of a build phase, shared by the workflow strip and the build
 * card so the two can never call the same build different things or offer
 * different first moves.
 */
export interface BuildPhaseView {
  active: boolean;
  failed: boolean;
  /** The badge on the build card. */
  label: string;
  /** The headline for this phase; a build that ends in a draft reads as one. */
  title: string;
  /** The one move that resolves the phase, or nothing when none applies. */
  action: "stop" | "fix" | "review" | null;
  /** A failure that carries a reason can be explained. */
  canExplain: boolean;
}

const LABELS = {
  writing: "writing",
  running: "running",
  repairing: "fixing",
  done: "ready",
  failed: "failed",
  cancelled: "stopped",
} as const;

const TITLES: Record<BuildState["phase"], string> = {
  idle: "Nothing staged",
  writing: "Writing the code",
  running: "Running the code",
  repairing: "Fixing the failure",
  done: "Draft ready",
  failed: "Build failed",
  cancelled: "Build stopped",
};

/** One rule for the running time both surfaces show. */
export function formatElapsed(ms?: number): string {
  if (!ms) return "";
  return `${(ms / 1000).toFixed(1)}s`;
}

/**
 * Only a failure that ran carries something to fix; a write, safety, review or
 * file failure has no run error, so the host would refuse the retry.
 */
function retryableFailure(state: BuildState): boolean {
  return (
    state.phase === "failed" &&
    (state.failure === "run" || state.failure === "check") &&
    Boolean(state.error)
  );
}

/**
 * A write, or a finished one, is on its way to a review even before its draft
 * opens; a stopped build only reads that way while its draft is still there.
 * A failure keeps its own headline either way.
 */
function headline(phase: BuildState["phase"], drafting: boolean, running: boolean): string {
  if (phase !== "failed" && (drafting || phase === "writing" || phase === "done")) {
    return "Draft ready";
  }
  // With no build in flight, a manual run is what the strip is reporting.
  if (phase === "idle" && running) return "Running the file";
  return TITLES[phase];
}

export function buildPhaseView(
  state: BuildState,
  drafting = false,
  running = false,
): BuildPhaseView {
  const phase = state.phase;
  const active = phase === "writing" || phase === "running" || phase === "repairing";
  const failed = phase === "failed";
  // Stopping only makes sense while it runs; a stopped build is picked back up
  // through its draft, which is a review.
  const action: BuildPhaseView["action"] = active
    ? "stop"
    : failed
      ? retryableFailure(state)
        ? "fix"
        : null
      : drafting
        ? "review"
        : null;
  return {
    active,
    failed,
    label: phase === "idle" ? "" : LABELS[phase],
    title: headline(phase, drafting, running),
    action,
    canExplain: failed && Boolean(state.error),
  };
}
