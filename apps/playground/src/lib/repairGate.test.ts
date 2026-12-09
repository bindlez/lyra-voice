import { describe, expect, it } from "vitest";
import { EDIT_VERBS } from "./editVerbs";
import { GENERIC_VERBS, shouldRepairDictation, shouldRepairSpeech } from "./repairGate";
import { parseSurgicalInstruction } from "./surgical";

const CODE = [
  "function summarize(items) {",
  "  let total = 0;",
  "  for (const item of items) total += item;",
  "  return total / items.length;",
  "}",
].join("\n");
const SELECTION = { start: 0, end: 0 };

function planFor(text: string) {
  return parseSurgicalInstruction(text, CODE, SELECTION);
}

/** Prose a person might actually say near a code editor. */
const PROSE = [
  "hello there this is a quick note",
  "the total is not right",
  "this function looks fine",
  "please remember to run it",
  "can you show me the run button",
  "i think that reads well",
];

describe("repair gate", () => {
  it("repairs ambiguous speech, including a misheard rename", () => {
    expect(planFor("renaim total too amount")).toBeNull();
    expect(shouldRepairSpeech("renaim total too amount", null, CODE)).toBe(true);
  });

  it("leaves a recognised surgical edit alone", () => {
    const plan = planFor("rename total to sum");
    expect(plan).not.toBeNull();
    expect(shouldRepairSpeech("rename total to sum", plan, CODE)).toBe(false);
  });

  it("leaves literal code alone", () => {
    expect(shouldRepairSpeech("const answer = 42", null, CODE)).toBe(false);
    expect(shouldRepairSpeech("total += item", null, CODE)).toBe(false);
    expect(shouldRepairSpeech("return total", null, CODE)).toBe(false);
  });

  it("repairs a command that could not be read, but not an impossible one", () => {
    const unreadable = planFor("replace line banana with const x = 1;");
    expect(unreadable).toMatchObject({ error: expect.stringContaining("line number") });
    expect(shouldRepairSpeech("replace line banana with const x = 1;", unreadable, CODE)).toBe(true);

    const missing = planFor("delete line ninety nine");
    expect(missing).toMatchObject({ error: expect.stringContaining("doesn't exist") });
    expect(shouldRepairSpeech("delete line ninety nine", missing, CODE)).toBe(false);
  });

  it("leaves ordinary multi-word prose literal, even when it names a variable", () => {
    for (const text of PROSE) {
      expect(shouldRepairSpeech(text, null, CODE)).toBe(false);
      expect(shouldRepairDictation("voice", text, null, CODE)).toBe(false);
    }
  });

  it("does not repair on a code name alone, without edit intent", () => {
    expect(CODE).toContain("total");
    expect(shouldRepairSpeech("the total is fine as it is", null, CODE)).toBe(false);
  });

  it("keeps prose literal when a generic verb sits beside a file name", () => {
    // A name alone used to be enough: each of these loaded the repair model.
    for (const text of [
      "make sure the total is right",
      "i should set the total later",
      "we can add the total afterwards",
      "clear the total from the screen",
      "i will type the total later",
      "change the total later",
      "clera the total when you are done",
      // A shape alone is not enough either when no name is being edited.
      "remember to add the total later",
      "make sure to set the total correctly",
      "i want to type the total here",
      "it is important to make the total right",
      // “this line” and “the selection” are review comments, not line targets.
      "make sure this line reads well",
      "can you set this line nicely",
      "make sure the selected text reads well",
    ]) {
      expect(shouldRepairSpeech(text, null, CODE)).toBe(false);
      expect(shouldRepairDictation("voice", text, null, CODE)).toBe(false);
    }
  });

  it("still repairs a generic verb with a line reference or an X to Y shape", () => {
    expect(planFor("clear line four")).toBeNull();
    expect(shouldRepairSpeech("clear line four", null, CODE)).toBe(true);
    expect(planFor("set total to zero")).toBeNull();
    expect(shouldRepairSpeech("set total to zero", null, CODE)).toBe(true);
    expect(planFor("set total to 0")).toBeNull();
    expect(shouldRepairSpeech("set total to 0", null, CODE)).toBe(true);
    expect(planFor("set total to -1")).toBeNull();
    expect(shouldRepairSpeech("set total to -1", null, CODE)).toBe(true);
  });

  it("keeps every generic verb in the parser's vocabulary", () => {
    expect(GENERIC_VERBS).toEqual(
      expect.arrayContaining(["make", "set", "add", "clear", "type"]),
    );
    for (const verb of GENERIC_VERBS) expect(EDIT_VERBS).toContain(verb);
  });

  it("still lets a strong verb be anchored by a name alone", () => {
    expect(planFor("comment the total out")).toBeNull();
    expect(shouldRepairSpeech("comment the total out", null, CODE)).toBe(true);
  });

  it("still repairs a strong verb that only points at “this line”", () => {
    for (const text of ["comment this line", "comment line", "comment the selection"]) {
      expect(planFor(text)).toBeNull();
      expect(shouldRepairSpeech(text, null, CODE)).toBe(true);
    }
  });

  it("repairs a near-miss verb when it also points at a line", () => {
    expect(planFor("delte line three")).toBeNull();
    expect(shouldRepairSpeech("delte line three", null, CODE)).toBe(true);
  });

  it("does not repair a near-miss verb with nothing to aim at", () => {
    expect(shouldRepairSpeech("renaim something different", null, CODE)).toBe(false);
    // "remain" sits two edits from "rename" but never means it.
    expect(shouldRepairSpeech("please remain calm", null, CODE)).toBe(false);
  });

  it("does not pay the model for a single word", () => {
    expect(shouldRepairSpeech("hello", null, CODE)).toBe(false);
  });

  it("is voice-only", () => {
    expect(shouldRepairDictation("voice", "renaim total too sum", null, CODE)).toBe(true);
    expect(shouldRepairDictation("typed", "renaim total too sum", null, CODE)).toBe(false);
    expect(
      shouldRepairDictation(
        "typed",
        "replace line banana with const x = 1;",
        planFor("replace line banana with const x = 1;"),
        CODE,
      ),
    ).toBe(false);
  });
});
