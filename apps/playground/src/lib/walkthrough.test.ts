import { describe, expect, it } from "vitest";
import { buildWalkthrough } from "./walkthrough";

const passingCheck = {
  id: "sample-add",
  label: "add gives the sample answer",
  passed: true,
  actual: "5",
  expected: "5",
};

describe("buildWalkthrough", () => {
  it("names the function, its parameters, proof and change size", () => {
    const walk = buildWalkthrough({
      request: "add two numbers",
      code: "function add(a, b) {\n  return a + b;\n}\n\nconsole.log(add(2, 3));",
      name: "add",
      checks: { total: 1, passed: 1, failed: 0, results: [passingCheck] },
      before: "const original = true;",
      runnable: true,
    });

    expect(walk.title).toBe("Walkthrough: add");
    const text = walk.steps.join(" ");
    expect(text).toContain("You asked for “add two numbers”");
    expect(text).toContain("I wrote add(a, b).");
    expect(text).toContain("It returns a + b.");
    expect(text).toContain("All 1 check passed");
    expect(text).toContain("The sample returned 5.");
    expect(text).toContain("The draft changes");
    expect(text).not.toContain("Review note");
  });

  it("names the real return and loop instead of inventing identifiers", () => {
    const walk = buildWalkthrough({
      request: "sum a list",
      code: "function sum(numbers) {\n  let total = 0;\n  for (const n of numbers) total += n;\n  return total;\n}",
      runnable: false,
    });

    const text = walk.steps.join(" ");
    expect(text).toContain("I wrote sum(numbers).");
    expect(text).toContain("a loop");
    expect(text).toContain("It returns total.");
  });

  it("adds a review edge case only when the block makes it concrete", () => {
    const largest = buildWalkthrough({
      request: "largest",
      code: "function largest(numbers) {\n  return Math.max(...numbers);\n}",
      runnable: true,
    });
    expect(largest.steps.join(" ")).toContain("Review note: “numbers” is spread into Math.max");

    const guarded = buildWalkthrough({
      request: "largest",
      code: "function largest(numbers) {\n  if (!numbers.length) return 0;\n  return Math.max(...numbers);\n}",
      runnable: true,
    });
    expect(guarded.steps.join(" ")).not.toContain("Review note");

    const divide = buildWalkthrough({
      request: "divide",
      code: "function divide(a, b) {\n  return a / b;\n}",
      runnable: true,
    });
    expect(divide.steps.join(" ")).toContain("“b” can be zero");
  });

  it("flags a real empty-string read and an unguarded negative factorial", () => {
    const capitalize = buildWalkthrough({
      request: "capitalize",
      code: "function capitalize(text) {\n  return text.charAt(0).toUpperCase() + text.slice(1);\n}",
      runnable: true,
    });
    expect(capitalize.steps.join(" ")).toContain("“text” can be empty");

    const factorial = buildWalkthrough({
      request: "factorial",
      code: "function factorial(number) {\n  let result = 1;\n  for (let n = 2; n <= number; n += 1) result *= n;\n  return result;\n}",
      runnable: true,
    });
    expect(factorial.steps.join(" ")).toContain("A negative “number” is not guarded");
  });

  it("does not call an unchecked run a proof of correctness", () => {
    const walk = buildWalkthrough({
      request: "a script",
      code: "console.log(1);",
      runnable: true,
    });

    expect(walk.steps.join(" ")).toContain("not that the output is right");
    expect(walk.title).toBe("Build walkthrough");
    expect(walk.steps.join(" ")).toContain("I wrote this block: console.log(1);");
  });

  it("does not repeat a host name that is not in the block", () => {
    const walk = buildWalkthrough({
      request: "a script",
      code: "console.log(1);",
      name: "invented",
      runnable: true,
    });

    expect(walk.title).toBe("Build walkthrough");
    expect(walk.steps.join(" ")).not.toContain("invented");
  });

  it("uses check and error details when the build failed", () => {
    const walk = buildWalkthrough({
      request: "answer",
      code: "const answer = 41;",
      checks: {
        total: 1,
        passed: 0,
        failed: 1,
        results: [
          {
            id: "answer",
            label: "answer is 42",
            passed: false,
            actual: "41",
            expected: "42",
          },
        ],
      },
      runnable: false,
      error: "Check failed: answer is 42 — expected 42, got 41",
    });

    const text = walk.steps.join(" ");
    expect(text).toContain("0 of 1 checks passed");
    expect(text).toContain("The sample expected 42, but returned 41.");
    expect(text).toContain("The failing detail");
  });
});
