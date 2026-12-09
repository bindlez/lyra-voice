import { describe, expect, it } from "vitest";
import {
  keepsRenameTarget,
  prepareCommand,
  renameTarget,
  repairContext,
  repairContextPrompt,
  startsWithEditVerb,
} from "./repairContext";

const CODE = [
  "// Rename total to sum when you are ready.",
  "function summarize(items) {",
  "  let total = 0;",
  "  for (const item of items) {",
  "    total += item;",
  "  }",
  "  return total / items.length;",
  "}",
  "",
  'const label = "total amount";',
  "console.log(label);",
].join("\n");

const SCORES = [
  "function summarize(items) {",
  "  return items.length;",
  "}",
  "const scores = [12, 8, 19, 4];",
  "console.log(summarize(scores));",
].join("\n");

describe("repair context", () => {
  it("points at the caret's line", () => {
    const context = repairContext(CODE, 7);
    expect(context.line).toBe(7);
    expect(context.currentLine).toBe("return total / items.length;");
  });

  it("lists the file's names nearest the caret first", () => {
    expect(repairContext(CODE, 7).names).toEqual([
      "total",
      "items",
      "item",
      "label",
      "console",
      "summarize",
    ]);
  });

  it("never offers comment, string or member text as a name", () => {
    const { names } = repairContext(CODE, 7);
    for (const noise of ["Rename", "sum", "ready", "when", "amount", "length", "log"]) {
      expect(names).not.toContain(noise);
    }
  });

  it("does not treat an object key or a member as a name", () => {
    const code = "const shape = { total: 1 };\nconst size = shape.total + items.length;\n";
    const { names } = repairContext(code, 1);
    expect(names).toContain("shape");
    expect(names).toContain("size");
    expect(names).toContain("items");
    expect(names).not.toContain("total");
    expect(names).not.toContain("length");
  });

  it("resolves a heard name and a heard verb from the file", () => {
    expect(prepareCommand("renaim scroes too amount", repairContext(SCORES, 4).identifiers)).toBe(
      "rename scores to amount",
    );
  });

  it("never snaps the rename destination to an existing name", () => {
    const scores = repairContext(SCORES, 4).identifiers;
    expect(prepareCommand("rename scroes too amounts", scores)).toBe("rename scores to amounts");
    // “scores” is the destination here, so it stays even though it is a name.
    expect(prepareCommand("rename total too scores", repairContext(CODE, 7).identifiers)).toBe(
      "rename total to scores",
    );
  });

  it("repairs the verb but never a name inside a spoken code payload", () => {
    const scores = repairContext(SCORES, 4).identifiers;
    expect(prepareCommand("insert const scroes = 1", scores)).toBe("insert const scroes = 1");
    expect(prepareCommand("replce this with console log totles", scores)).toBe(
      "replace this with console log totles",
    );
    const line = "replace line 3 with const scroes = 1;";
    expect(prepareCommand(line, scores)).toBe(line);
    // A payload's first word is a keyword, not a destination to protect.
    expect(renameTarget("replace this with const totals = 1")).toBeUndefined();
  });

  it("leaves ordinary prose alone and drops a spoken please", () => {
    expect(prepareCommand("hello there this is a note", [])).toBe("hello there this is a note");
    expect(prepareCommand("please rename scroes to amount", [])).toBe("rename scroes to amount");
  });

  it("reads a real English word one typo from a name as that name", () => {
    // The cost of resolving names: “date” is a word, but “data” is the file's.
    expect(prepareCommand("renaim date to tomorrow", ["data"])).toBe("rename data to tomorrow");
  });

  it("keeps a scope the prompt list does not reach", () => {
    const wide = [
      ...Array.from({ length: 25 }, (_, index) => `const near${index} = ${index};`),
      "function helper() {",
      "  return near0;",
      "}",
    ].join("\n");
    const context = repairContext(wide, 1);
    expect(context.names).not.toContain("helper");
    expect(context.identifiers).toContain("helper");
    expect(prepareCommand("rename near0 to sum in helper", context.identifiers)).toBe(
      "rename near0 to sum in helper",
    );
    // A scope is a block the speaker chose, never a name to snap to.
    expect(prepareCommand("rename near0 to sum in helpr", context.identifiers)).toBe(
      "rename near0 to sum in helpr",
    );
  });

  it("refuses a repaired command that re-aims the rename", () => {
    expect(startsWithEditVerb("rename scores to amount")).toBe(true);
    expect(startsWithEditVerb("please delete line two")).toBe(true);
    expect(startsWithEditVerb("Scores is correct")).toBe(false);
    expect(startsWithEditVerb("Sure, I can help")).toBe(false);
    expect(keepsRenameTarget("rename scores to amount", "rename scores to amounts")).toBe(false);
    expect(keepsRenameTarget("rename scores to amount", "rename scores to amount")).toBe(true);
    expect(keepsRenameTarget("delete line two", "delete line 2")).toBe(true);
  });

  it("omits a blank or comment-only caret line", () => {
    expect(repairContext(CODE, 1)).toMatchObject({ line: 1, currentLine: "" });
    expect(repairContext(CODE, 9).currentLine).toBe("");
    expect(repairContextPrompt(repairContext(CODE, 1))).not.toContain("The cursor is on line");
    // A block comment's inside is still a comment, even though this line is not.
    const block = "/*\n  Rename total to sum\n*/\nconst total = 0;";
    expect(repairContext(block, 2).currentLine).toBe("");
  });

  it("clamps a caret outside the file", () => {
    expect(repairContext(CODE, 0).line).toBe(1);
    expect(repairContext(CODE, 999)).toMatchObject({
      line: 11,
      currentLine: "console.log(label);",
    });
    expect(repairContext("")).toEqual({ line: 1, currentLine: "", names: [], identifiers: [] });
  });

  it("caps the list and skips one-letter names", () => {
    const many = Array.from({ length: 40 }, (_, index) => `const name${index} = x;`).join("\n");
    const { names } = repairContext(many, 1);
    expect(names).toHaveLength(20);
    expect(names[0]).toBe("name0");
    expect(names).not.toContain("x");
  });

  it("says nothing when there is no context", () => {
    expect(repairContextPrompt({ line: 1, currentLine: "", names: [], identifiers: [] })).toBe("");
  });
});
