import { describe, expect, it } from "vitest";
import type { EditorSelection } from "@lyra/voice";
import {
  applyPlan,
  describeDiff,
  diffCode,
  insertDictatedText,
  parseSurgicalInstruction,
  type SurgicalPlan,
} from "./surgical";

const LINES = [
  "function add(a, b) {",
  "  const total = a + b;",
  "  return total;",
  "}",
  "",
  "const total = 0;",
  "",
  "function report() {",
  "  return total;",
  "}",
];
const CODE = LINES.join("\n");

const at = (start: number, end = start): EditorSelection => ({ start, end });
const lineStart = (line: string) => CODE.indexOf(line);
const lineEnd = (line: string) => CODE.indexOf("\n", lineStart(line));

function parsePlan(
  instruction: string,
  code = CODE,
  selection: EditorSelection = at(0),
): SurgicalPlan {
  const result = parseSurgicalInstruction(instruction, code, selection);
  if (!result || "error" in result) {
    throw new Error(`Expected a plan for "${instruction}", got ${JSON.stringify(result)}`);
  }
  return result;
}

function parseError(
  instruction: string,
  code = CODE,
  selection: EditorSelection = at(0),
): string {
  const result = parseSurgicalInstruction(instruction, code, selection);
  if (!result || !("error" in result)) {
    throw new Error(`Expected an error for "${instruction}", got ${JSON.stringify(result)}`);
  }
  return result.error;
}

describe("surgical line edits", () => {
  it("replaces a spoken line number and keeps the line's indentation", () => {
    const plan = parsePlan("replace line three with return total * 2;");

    expect(plan.description).toBe("Replace line 3");
    expect(plan.edits).toHaveLength(1);
    expect(applyPlan(CODE, plan).split("\n")[2]).toBe("  return total * 2;");
  });

  it("replaces a range with one line", () => {
    const plan = parsePlan("replace lines 2 through 3 with const sum = a + b;");

    expect(plan.description).toBe("Replace lines 2–3");
    expect(applyPlan(CODE, plan).split("\n").slice(0, 4)).toEqual([
      "function add(a, b) {",
      "  const sum = a + b;",
      "}",
      "",
    ]);
  });

  it("understands the range's own 'to' when the separator is also 'to'", () => {
    const plan = parsePlan("change lines 2 to 3 to const sum = a + b;");

    expect(plan.description).toBe("Replace lines 2–3");
    expect(applyPlan(CODE, plan).split("\n")[2]).toBe("}");
  });

  it("reads a singular range with two 'to' separators", () => {
    const plan = parsePlan("change line 2 to 3 to const sum = a + b;");

    expect(plan.description).toBe("Replace lines 2–3");
    expect(applyPlan(CODE, plan).split("\n").slice(0, 4)).toEqual([
      "function add(a, b) {",
      "  const sum = a + b;",
      "}",
      "",
    ]);
  });

  it("reads ordinals and 'the line' as the current line", () => {
    const ordinal = parsePlan("replace the third line with return total * 3;");
    expect(applyPlan(CODE, ordinal).split("\n")[2]).toBe("  return total * 3;");

    const current = parsePlan(
      "replace the line with const sum = a + b;",
      CODE,
      at(lineStart("  const total")),
    );
    expect(applyPlan(CODE, current).split("\n")[1]).toBe("  const sum = a + b;");
  });

  it("applies multi-line payloads with the block's indentation", () => {
    const replaced = parsePlan("replace line 2 with const sum = a + b;\nreturn sum;");
    expect(applyPlan(CODE, replaced).split("\n").slice(0, 4)).toEqual([
      "function add(a, b) {",
      "  const sum = a + b;",
      "  return sum;",
      "  return total;",
    ]);

    const inserted = parsePlan("insert after line 3 console.log(a);\nconsole.log(b);");
    expect(applyPlan(CODE, inserted).split("\n").slice(2, 6)).toEqual([
      "  return total;",
      "  console.log(a);",
      "  console.log(b);",
      "}",
    ]);

    const appended = parsePlan("append const x = 1;\nconst y = 2;");
    expect(applyPlan(CODE, appended).endsWith("\nconst x = 1;\nconst y = 2;")).toBe(true);

    const dictated = parsePlan("insert const x = 1;\nconst y = 2;");
    expect(applyPlan(CODE, dictated).startsWith("const x = 1;\nconst y = 2;\nfunction add")).toBe(true);
  });

  it("inserts after a line with that line's indentation", () => {
    const plan = parsePlan("insert a line after line 3 console.log(total);");

    expect(plan.description).toBe("Insert after line 3");
    expect(applyPlan(CODE, plan).split("\n").slice(2, 5)).toEqual([
      "  return total;",
      "  console.log(total);",
      "}",
    ]);
  });

  it("inserts before the first line without leaving a leading newline", () => {
    const plan = parsePlan("insert before line 1 const first = 1;");

    expect(applyPlan(CODE, plan).startsWith("const first = 1;\nfunction add")).toBe(true);
  });

  it("deletes a range and the newline that follows it, leaving no empty gap", () => {
    const plan = parsePlan("delete lines 5 through 6");

    expect(plan.description).toBe("Delete lines 5–6");
    expect(applyPlan(CODE, plan).split("\n")).toEqual([
      ...LINES.slice(0, 4),
      ...LINES.slice(6),
    ]);
  });

  it("selects a line range without editing anything", () => {
    const plan = parsePlan("select lines 2 through 3");

    expect(plan.edits).toEqual([]);
    expect(plan.selection).toEqual({
      start: lineStart("  const total"),
      end: lineEnd("  return total"),
    });
  });

  it("replaces the current line and the selection precisely", () => {
    const selection = at(lineStart("  const total") + 8, lineStart("  const total") + 13);
    const bySelection = parsePlan("replace this with const sum = a + b;", CODE, selection);
    expect(applyPlan(CODE, bySelection).split("\n")[1]).toBe(
      "  const const sum = a + b; = a + b;",
    );

    const byLine = parsePlan("replace this line with const sum = a + b;", CODE, selection);
    expect(applyPlan(CODE, byLine).split("\n")[1]).toBe("  const sum = a + b;");
  });
});

describe("surgical comments and whole-word renames", () => {
  it("comments and uncomments a line range", () => {
    const commented = applyPlan(CODE, parsePlan("comment lines 2 through 3"));
    expect(commented.split("\n").slice(1, 3)).toEqual([
      "  // const total = a + b;",
      "  // return total;",
    ]);

    const back = applyPlan(commented, parsePlan("uncomment lines 2 through 3", commented));
    expect(back).toBe(CODE);
  });

  it("renames every whole-word occurrence", () => {
    const plan = parsePlan("replace total with sum");

    expect(plan.edits).toHaveLength(4);
    expect(plan.description).toBe("Rename total → sum · 4 uses");
    expect(applyPlan(CODE, plan).match(/\bsum\b/g)).toHaveLength(4);
    expect(applyPlan(CODE, plan)).not.toContain("const sum = a + b;\n  return total");
  });

  it("can scope a rename to one block", () => {
    const plan = parsePlan("rename total to sum in add");

    expect(plan.edits).toHaveLength(2);
    expect(plan.description).toBe("Rename total → sum · 2 uses in add");
    const renamed = applyPlan(CODE, plan);
    expect(renamed.split("\n")[1]).toBe("  const sum = a + b;");
    expect(renamed.split("\n")[5]).toBe("const total = 0;");
  });

  it("resolves a scope from its declaration, not an earlier call or brace", () => {
    const code = [
      "first();",
      "function other() {",
      "  let total = 1;",
      "}",
      "function first({ a }) {",
      "  let total = a;",
      "  return total;",
      "}",
    ].join("\n");

    const plan = parsePlan("rename total to sum in first", code);
    expect(plan.description).toBe("Rename total → sum · 2 uses in first");
    const renamed = applyPlan(code, plan);
    expect(renamed.split("\n")[2]).toBe("  let total = 1;");
    expect(renamed).toContain("let sum = a;");
    expect(renamed).toContain("return sum;");
  });

  it("scopes a rename inside a nested function", () => {
    const code = [
      "function outer() {",
      "  function inner() {",
      "    let total = 1;",
      "    return total;",
      "  }",
      "  let total = 2;",
      "  return total;",
      "}",
    ].join("\n");

    const plan = parsePlan("rename total to sum in inner", code);
    expect(plan.edits).toHaveLength(2);
    const renamed = applyPlan(code, plan);
    expect(renamed.split("\n")[2]).toBe("    let sum = 1;");
    expect(renamed).toContain("let total = 2;");
  });

  it("explains a scope that has no block", () => {
    expect(parseError("rename total to sum in missing", CODE)).toContain("couldn't find a block");
  });

  it("does not rename a longer identifier that merely contains the word", () => {
    const code = "const total = 1;\nconst subtotal = total + 1;";
    const plan = parsePlan("rename total to sum", code);

    expect(plan.edits).toHaveLength(2);
    expect(applyPlan(code, plan)).toBe("const sum = 1;\nconst subtotal = sum + 1;");
  });

  it("does not touch comments or strings", () => {
    const code = [
      "// total is the accumulator",
      "const total = 1;",
      'const label = "total";',
      "console.log(total);",
    ].join("\n");
    const plan = parsePlan("rename total to sum", code);

    expect(plan.edits).toHaveLength(2);
    expect(applyPlan(code, plan)).toBe(
      [
        "// total is the accumulator",
        "const sum = 1;",
        'const label = "total";',
        "console.log(sum);",
      ].join("\n"),
    );
  });

  it("renames template expressions without rewriting the literal text", () => {
    const code = ["const total = 1;", 'const label = `total is ${total}`;'].join("\n");
    const plan = parsePlan("rename total to sum", code);

    expect(applyPlan(code, plan)).toBe(
      ["const sum = 1;", 'const label = `total is ${sum}`;'].join("\n"),
    );
  });

  it("does not edit regex literals or division", () => {
    const code = [
      "const total = 1;",
      "const re = /total/;",
      "const half = total / 2;",
    ].join("\n");
    const plan = parsePlan("rename total to sum", code);

    expect(applyPlan(code, plan)).toBe(
      ["const sum = 1;", "const re = /total/;", "const half = sum / 2;"].join("\n"),
    );
  });

  it("does not rename object keys or property accesses", () => {
    const code = [
      "const total = 2;",
      "const obj = { total: 2, other: total, nested: { total: 3 } };",
      "console.log(obj.total, total);",
      "const pick = flag ? total : 0;",
    ].join("\n");
    const plan = parsePlan("rename total to sum", code);

    expect(applyPlan(code, plan)).toBe(
      [
        "const sum = 2;",
        "const obj = { total: 2, other: sum, nested: { total: 3 } };",
        "console.log(obj.total, sum);",
        "const pick = flag ? sum : 0;",
      ].join("\n"),
    );
  });

  it("rejects a scope that is only a parameter default", () => {
    const code = "function outer(first = () => { let total = 1; }) { let total = 2; }";
    expect(parseError("rename total to sum in first", code)).toContain("couldn't find a block");
  });

  it("does not rename method definitions", () => {
    const code = [
      "const total = 1;",
      "const obj = { total() { return 2; }, value: total };",
    ].join("\n");
    const plan = parsePlan("rename total to sum", code);

    expect(applyPlan(code, plan)).toBe(
      ["const sum = 1;", "const obj = { total() { return 2; }, value: sum };"].join("\n"),
    );
  });

  it("still scopes a rename to a method declaration", () => {
    const code = [
      "const obj = {",
      "  first(a) {",
      "    const total = a;",
      "    return total;",
      "  },",
      "  other() {",
      "    const total = 0;",
      "  },",
      "};",
    ].join("\n");
    const plan = parsePlan("rename total to sum in first", code);

    expect(plan.edits).toHaveLength(2);
    const renamed = applyPlan(code, plan);
    expect(renamed).toContain("const sum = a;");
    expect(renamed).toContain("const total = 0;");
  });

  it("does not edit a regex after an if header", () => {
    const code = [
      "const total = 1;",
      "if (flag) /total/.test(text);",
      "console.log(total);",
    ].join("\n");
    const plan = parsePlan("rename total to sum", code);

    expect(applyPlan(code, plan)).toBe(
      ["const sum = 1;", "if (flag) /total/.test(text);", "console.log(sum);"].join("\n"),
    );
  });

  it("treats division after a postfix increment as division", () => {
    const code = "const total = 1;\nconst x = total++ / total;";
    const plan = parsePlan("rename total to sum", code);

    expect(applyPlan(code, plan)).toBe("const sum = 1;\nconst x = sum++ / sum;");
  });

  it("keeps a scope open past a brace inside a regex", () => {
    const code = "function add() { const re = /}/; const total = 1; return total; }";
    const plan = parsePlan("rename total to sum in add", code);

    expect(plan.edits).toHaveLength(2);
    expect(applyPlan(code, plan)).toBe(
      "function add() { const re = /}/; const sum = 1; return sum; }",
    );
  });

  it("keeps a parameter list open past a paren inside a regex", () => {
    const code = "function add(re = /)/) { const total = 1; return total; }";
    const plan = parsePlan("rename total to sum in add", code);

    expect(plan.edits).toHaveLength(2);
    expect(applyPlan(code, plan)).toBe(
      "function add(re = /)/) { const sum = 1; return sum; }",
    );
  });

  it("explains a missing line instead of silently editing the wrong one", () => {
    expect(parseError("replace line 99 with const x = 1;")).toContain("Line 99 doesn't exist");
  });

  it("explains a missing identifier", () => {
    expect(parseError("rename missing to anything")).toContain("couldn't find “missing”");
  });
});

describe("surgical insertion fallbacks", () => {
  it("leaves ordinary code to plain dictation", () => {
    expect(parseSurgicalInstruction("const answer = 42;", CODE, at(0))).toBeNull();
  });

  it("gives dictated code its own line at a line edge, with indentation", () => {
    expect(insertDictatedText(CODE, at(0), "const answer = 42;")).toBe(
      "const answer = 42;\n",
    );
    expect(insertDictatedText(CODE, at(lineEnd("  const total")), "return total;")).toBe(
      "\n  return total;",
    );
    expect(insertDictatedText(CODE, at(0), "a fragment")).not.toContain("\n");
  });

  it("recognises calls, awaits, indexes and comments as code lines", () => {
    expect(insertDictatedText(CODE, at(0), "await fetchData()")).toBe("await fetchData()\n");
    expect(insertDictatedText(CODE, at(0), "fetchData()")).toBe("fetchData()\n");
    expect(insertDictatedText(CODE, at(0), "arr[0]")).toBe("arr[0]\n");
    expect(insertDictatedText(CODE, at(0), "// note")).toBe("// note\n");
  });

  it("honours an explicit insert verb at the cursor", () => {
    const plan = parsePlan("insert const answer = 42;");

    expect(plan.description).toBe("Insert at the cursor");
    expect(applyPlan(CODE, plan).startsWith("const answer = 42;\nfunction add")).toBe(true);
  });

  it("appends and prepends at the file edges", () => {
    const appended = parsePlan('append console.log("done");');
    expect(applyPlan(CODE, appended).endsWith('\nconsole.log("done");')).toBe(true);

    const appendedInWords = parsePlan('add console.log("done") at the end');
    expect(applyPlan(CODE, appendedInWords).endsWith('\nconsole.log("done")')).toBe(true);

    const prepended = parsePlan("add const first = 1; to the beginning");
    expect(applyPlan(CODE, prepended).startsWith("const first = 1;\nfunction add")).toBe(true);
  });

  it("rejects an insert-line instruction with no payload", () => {
    expect(parseError("insert after line 3")).toContain("What should the new line say?");
  });

  it("rejects append and prepend with no payload", () => {
    expect(parseError("append to the end")).toContain("What should I append?");
    expect(parseError("prepend to the top")).toContain("What should I prepend?");
    expect(parseError("append this to the end")).toContain("What should I append?");
    expect(parseError("add this to the end")).toContain("What should I append?");
    expect(parseError("add to the end")).toContain("What should I add?");
    expect(parseError("add to the top")).toContain("What should I add?");
  });

  it("understands trailing phrasing around a line or file edge", () => {
    const prepended = parsePlan("prepend const first = 1; to the top");
    expect(applyPlan(CODE, prepended).startsWith("const first = 1;\nfunction add")).toBe(true);

    const appended = parsePlan("append console.log(1); to the end of the file");
    expect(applyPlan(CODE, appended).endsWith("\nconsole.log(1);")).toBe(true);

    const inserted = parsePlan("insert after line 1 with const x = 1;");
    expect(applyPlan(CODE, inserted).split("\n").slice(0, 3)).toEqual([
      "function add(a, b) {",
      "const x = 1;",
      "  const total = a + b;",
    ]);
  });
});

describe("line diff", () => {
  it("reports exact additions, removals, and changed line numbers", () => {
    const diff = diffCode("one\ntwo\nthree", "one\nTWO\nthree");

    expect(diff.changed).toBe(true);
    expect(diff.added).toBe(1);
    expect(diff.removed).toBe(1);
    expect(diff.addedLines).toEqual([2]);
    expect(diff.lines.map((line) => `${line.kind}:${line.text}`)).toEqual([
      "context:one",
      "remove:two",
      "add:TWO",
      "context:three",
    ]);
  });

  it("tracks a line appended at the end", () => {
    const diff = diffCode("one\ntwo", "one\ntwo\nthree");

    expect(diff.added).toBe(1);
    expect(diff.removed).toBe(0);
    expect(diff.addedLines).toEqual([3]);
    expect(describeDiff(diff)).toBe("1 line added.");
  });

  it("is quiet when nothing changed", () => {
    const diff = diffCode(CODE, CODE);

    expect(diff).toMatchObject({ changed: false, added: 0, removed: 0, lines: [] });
    expect(describeDiff(diff)).toBe("No changes yet.");
  });
});
