import { describe, expect, it } from "vitest";
import { createBuildRecord } from "./buildSession";
import { resolveTarget } from "./targets";

const file = [
  "function add(a, b) {",
  "  return a + b;",
  "}",
  "console.log(add(2, 3));",
  "",
  "function average(numbers) {",
  "  return numbers.reduce((total, n) => total + n, 0) / numbers.length;",
  "}",
  "console.log(average([2, 4]));",
].join("\n");

const add = createBuildRecord({
  request: "add two numbers",
  name: "add",
  code: "function add(a, b) {\n  return a + b;\n}",
  runnable: true,
  at: 1,
});
const average = createBuildRecord({
  request: "average a list",
  name: "average",
  code: "function average(numbers) {\n  return numbers.reduce((total, n) => total + n, 0) / numbers.length;\n}",
  runnable: true,
  at: 2,
});

describe("resolveTarget", () => {
  it("uses a named revision even when another build is active", () => {
    const result = resolveTarget("fix add", [add, average], average.id, file, "");

    expect(result.record?.id).toBe(add.id);
    expect(result.target?.name).toBe("add");
    expect(result.target?.code).toContain("function add(a, b)");
    expect(result.target?.code).toContain("console.log(add(2, 3))");
  });

  it("uses the active toolbox record for a follow-up that says “it”", () => {
    const result = resolveTarget("make it async", [add, average], average.id, file, "", true);

    expect(result.record?.id).toBe(average.id);
    expect(result.target?.name).toBe("average");
  });

  it("keeps a line number inside the named function", () => {
    const result = resolveTarget("change line 2 of add to return a * b", [add, average], average.id, file, "");

    expect(result.record?.id).toBe(add.id);
    expect(result.target).toMatchObject({ name: "add", line: 2 });
    expect(result.target?.code).toContain("function add(a, b)");
  });

  it("does not turn composition into a replacement", () => {
    const result = resolveTarget(
      "make a function that uses add",
      [add, average],
      add.id,
      file,
      "",
      false,
    );

    expect(result).toEqual({});
  });

  it("ignores a record whose block no longer exists", () => {
    const missing = createBuildRecord({
      request: "missing",
      name: "missing",
      code: "function missing() {}",
      runnable: true,
      at: 3,
    });
    const result = resolveTarget("fix missing", [missing], missing.id, file, "", false);

    expect(result).toEqual({ record: missing, missing: "missing" });
  });

  it("fails honestly when the active follow-up target disappeared", () => {
    const missing = createBuildRecord({
      request: "missing",
      name: "missing",
      code: "function missing() {}",
      runnable: true,
      at: 4,
    });
    const result = resolveTarget("make it async", [missing], missing.id, file, "", true);

    expect(result).toEqual({ record: missing, missing: "missing" });
  });

  it("uses only the current text of a named function, not stale record code", () => {
    const stale = { ...add, code: "function add(a, b) { return 0; }" };
    const result = resolveTarget("rename add to total", [stale], null, file, "");

    expect(result.target?.code).toContain("return a + b");
    expect(result.target?.code).not.toContain("return 0");
  });

  it("targets a selection only when the request points at it", () => {
    expect(resolveTarget("change this to uppercase", [], null, file, "function add() {}").target).toEqual({
      selection: "function add() {}",
      code: "function add() {}",
    });
    expect(resolveTarget("add a comment", [], null, file, "function add() {}")).toEqual({});
  });

  it("prefers the selection over the active build when the request says this", () => {
    const selected = "function average(numbers) {\n  return 1;\n}";
    const result = resolveTarget("make this async", [add, average], add.id, file, selected, true);

    expect(result.record).toBeUndefined();
    expect(result.target).toEqual({ selection: selected, code: selected });
  });

  it("does nothing for an empty request", () => {
    expect(resolveTarget("   ", [add], add.id, file, "x", true)).toEqual({});
  });
});
