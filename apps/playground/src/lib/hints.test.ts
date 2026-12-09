import { describe, expect, it } from "vitest";
import { hintsFor } from "./hints";

describe("hintsFor", () => {
  it("offers review actions while a draft is open", () => {
    const hints = hintsFor({ draft: true, failed: false, runnable: false, hasSelection: false });
    expect(hints.map((hint) => hint.text)).toContain("keep it");
    expect(hints.map((hint) => hint.text)).toContain("what changed?");
  });

  it("offers repair actions after a failure", () => {
    const hints = hintsFor({ draft: false, failed: true, runnable: false, hasSelection: false });
    expect(hints.map((hint) => hint.text)).toContain("fix it");
    expect(hints.map((hint) => hint.text)).toContain("why did it fail?");
  });

  it("offers proof and walkthrough after a runnable build", () => {
    const hints = hintsFor({
      draft: false,
      failed: false,
      runnable: true,
      hasSelection: false,
      activeName: "answer",
    });
    expect(hints.map((hint) => hint.text)).toContain("prove it");
    expect(hints.map((hint) => hint.text)).toContain("walk me through it");
    expect(hints.map((hint) => hint.label)).toContain("Try answer");
    expect(hints).toHaveLength(3);
  });

  it("offers a first build before anything has run", () => {
    const hints = hintsFor({ draft: false, failed: false, runnable: false, hasSelection: false });
    expect(hints.some((hint) => hint.kind === "build")).toBe(true);
  });

  it("never offers more than three next steps in any state", () => {
    const states = [
      { draft: true, failed: false, runnable: false, hasSelection: false },
      { draft: false, failed: true, runnable: false, hasSelection: false },
      { draft: false, failed: false, runnable: true, hasSelection: false },
      { draft: false, failed: false, runnable: false, hasSelection: true },
      { draft: false, failed: false, runnable: false, hasSelection: false },
    ];
    for (const state of states) expect(hintsFor(state).length).toBeLessThanOrEqual(3);
  });
});
