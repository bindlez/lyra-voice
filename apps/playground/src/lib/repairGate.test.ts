import { describe, expect, it } from "vitest";
import { shouldRepairDictation, shouldRepairSpeech } from "./repairGate";
import { parseSurgicalInstruction } from "./surgical";

const CODE = [
  "function summarize(items) {",
  "  let total = 0;",
  "  return total / items.length;",
  "}",
].join("\n");
const SELECTION = { start: 0, end: 0 };

function planFor(text: string) {
  return parseSurgicalInstruction(text, CODE, SELECTION);
}

describe("repair gate", () => {
  it("repairs ambiguous speech, including a misheard rename", () => {
    expect(planFor("renaim total too sum")).toBeNull();
    expect(shouldRepairSpeech("renaim total too sum", null)).toBe(true);
  });

  it("leaves a recognised surgical edit alone", () => {
    const plan = planFor("rename total to sum");
    expect(plan).not.toBeNull();
    expect(shouldRepairSpeech("rename total to sum", plan)).toBe(false);
  });

  it("leaves literal code alone", () => {
    expect(shouldRepairSpeech("const answer = 42", null)).toBe(false);
    expect(shouldRepairSpeech("total += item", null)).toBe(false);
    expect(shouldRepairSpeech("return total", null)).toBe(false);
  });

  it("repairs a command that could not be read, but not an impossible one", () => {
    const unreadable = planFor("replace line banana with const x = 1;");
    expect(unreadable).toMatchObject({ error: expect.stringContaining("line number") });
    expect(shouldRepairSpeech("replace line banana with const x = 1;", unreadable)).toBe(true);

    const missing = planFor("delete line ninety nine");
    expect(missing).toMatchObject({ error: expect.stringContaining("doesn't exist") });
    expect(shouldRepairSpeech("delete line ninety nine", missing)).toBe(false);
  });

  it("does not pay the model for a single word", () => {
    expect(shouldRepairSpeech("hello", null)).toBe(false);
  });

  it("is voice-only", () => {
    expect(shouldRepairDictation("voice", "renaim total too sum", null)).toBe(true);
    expect(shouldRepairDictation("typed", "renaim total too sum", null)).toBe(false);
    expect(shouldRepairDictation("typed", "replace line banana with const x = 1;", planFor("replace line banana with const x = 1;"))).toBe(false);
  });
});