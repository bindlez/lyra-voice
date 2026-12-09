import { describe, expect, it } from "vitest";
import { explainRunError } from "./runInsight";

describe("explainRunError", () => {
  it("names an undefined identifier", () => {
    expect(explainRunError("ReferenceError: total is not defined\n    at <anonymous>:3:1")).toContain(
      "“total” is not defined",
    );
  });

  it("calls out a timeout as a loop that never ends", () => {
    expect(explainRunError("Timed out — the file may be stuck in a loop.")).toContain(
      "loop probably never ends",
    );
  });

  it("turns a type error into the value to check", () => {
    expect(explainRunError("TypeError: Cannot read properties of undefined (reading 'length')")).toContain(
      "Cannot read properties of undefined",
    );
  });

  it("handles a syntax error and a generic throw", () => {
    expect(explainRunError("SyntaxError: Unexpected token ')'")).toContain("did not parse");
    expect(explainRunError("Error: planned failure")).toContain("planned failure");
  });

  it("never leaves an empty explanation", () => {
    expect(explainRunError("")).toContain("did not report a reason");
    expect(explainRunError("boom")).toContain("boom");
  });
});
