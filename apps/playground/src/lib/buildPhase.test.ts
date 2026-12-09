import { describe, expect, it } from "vitest";
import type { BuildState } from "@lyra/voice";
import { buildPhaseView, formatElapsed } from "./buildPhase";

const build = (overrides: Partial<BuildState> = {}): BuildState => ({
  phase: "idle",
  request: "",
  message: "",
  ...overrides,
});

describe("build phase view", () => {
  it("keeps a headline while nothing has been built", () => {
    expect(buildPhaseView(build())).toEqual({
      active: false,
      failed: false,
      label: "",
      title: "Nothing staged",
      action: null,
      canExplain: false,
    });
    expect(buildPhaseView(build(), true)).toMatchObject({
      title: "Draft ready",
      action: "review",
    });
    // A manual run with no build in flight still says what is happening.
    expect(buildPhaseView(build(), false, true)).toMatchObject({
      title: "Running the file",
      action: null,
    });
    // An open draft outranks the run it may be waiting on.
    expect(buildPhaseView(build(), true, true).title).toBe("Draft ready");
  });

  it("runs only while the writer is working and offers Stop", () => {
    for (const phase of ["writing", "running", "repairing"] as const) {
      const view = buildPhaseView(build({ phase }), true);
      expect(view.active).toBe(true);
      expect(view.action).toBe("stop");
      expect(view.failed).toBe(false);
    }
    expect(buildPhaseView(build({ phase: "repairing" })).label).toBe("fixing");
  });

  it("reads a finished or stopped build as a draft when one is open", () => {
    expect(buildPhaseView(build({ phase: "done" }), true)).toMatchObject({
      label: "ready",
      title: "Draft ready",
      action: "review",
    });
    expect(buildPhaseView(build({ phase: "cancelled" }), true)).toMatchObject({
      label: "stopped",
      title: "Draft ready",
      action: "review",
    });
    // With nothing left to review there is no next move.
    expect(buildPhaseView(build({ phase: "done" })).action).toBeNull();
    expect(buildPhaseView(build({ phase: "cancelled" })).title).toBe("Build stopped");
  });

  it("keeps the draft headline while the write is still in flight", () => {
    // The review only opens after the write, so the strip has no draft yet.
    expect(buildPhaseView(build({ phase: "writing" })).title).toBe("Draft ready");
    expect(buildPhaseView(build({ phase: "done" })).title).toBe("Draft ready");
    expect(buildPhaseView(build({ phase: "running" })).title).toBe("Running the code");
    expect(buildPhaseView(build({ phase: "failed" }), true).title).toBe("Build failed");
  });

  it("offers a fix only for a failure the host can actually retry", () => {
    const run = build({ phase: "failed", error: "boom", failure: "run" });
    expect(buildPhaseView(run)).toMatchObject({
      failed: true,
      label: "failed",
      title: "Build failed",
      action: "fix",
      canExplain: true,
    });
    expect(buildPhaseView(build({ phase: "failed", error: "x", failure: "check" })).action).toBe(
      "fix",
    );

    // The host refuses these: there is no run error to fix.
    for (const failure of ["write", "safety", "review", "file"] as const) {
      const view = buildPhaseView(build({ phase: "failed", error: "x", failure }));
      expect(view.action).toBeNull();
      expect(view.canExplain).toBe(true);
    }
    // A failure without a reason cannot be explained or fixed.
    const bare = buildPhaseView(build({ phase: "failed", failure: "run" }));
    expect(bare.action).toBeNull();
    expect(bare.canExplain).toBe(false);
  });

  it("never turns a failure into a review because a draft is open", () => {
    const failed = build({ phase: "failed", error: "boom", failure: "run" });
    expect(buildPhaseView(failed, true).action).toBe("fix");
  });

  it("formats elapsed time the same way on both surfaces", () => {
    expect(formatElapsed(undefined)).toBe("");
    expect(formatElapsed(0)).toBe("");
    expect(formatElapsed(1234)).toBe("1.2s");
  });
});
