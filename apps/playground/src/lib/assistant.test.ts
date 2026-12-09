import { describe, expect, it } from "vitest";
import { buildReply } from "./assistant";

const CODE = ["function total(items) {", "  return items.reduce((sum, item) => sum + item, 0);", "}"].join(
  "\n",
);

describe("scripted assistant grounding", () => {
  it("explains the last failing run instead of the whole file", () => {
    const reply = buildReply("why did it fail?", CODE, {
      lastRun: { ok: false, error: "ReferenceError: total is not defined" },
    });

    expect(reply).toContain("“total” is not defined");
    expect(reply).not.toContain("Here's a read");
  });

  it("does not treat every sentence containing why as a run failure", () => {
    const reply = buildReply("why is the sky blue?", CODE, {
      lastRun: { ok: false, error: "ReferenceError: total is not defined" },
    });

    expect(reply).not.toContain("“total” is not defined");
  });

  it("explains the selected code when the question says this", () => {
    const reply = buildReply("explain this", `${CODE}\nconsole.log(total([1, 2]));`, {
      selection: "return items.reduce((sum, item) => sum + item, 0);",
    });

    expect(reply).toContain("the selected code");
    expect(reply).not.toContain("function total");
  });

  it("answers a question about a named line", () => {
    expect(buildReply("what does line 2 do?", CODE)).toContain("Line 2 is");
    expect(buildReply("what does line two do?", CODE)).toContain("Line 2 is");
  });

  it("remembers the request it just built", () => {
    expect(buildReply("what did you just build?", CODE, { lastBuild: "reverse a string" })).toContain(
      "reverse a string",
    );
  });
});
