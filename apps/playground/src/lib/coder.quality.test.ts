import { describe, expect, it } from "vitest";
import { recipeQualityCases, synthesizeBuild } from "./coder";

/** Mirrors the runner's display formatting for strings, numbers and arrays. */
function format(value: unknown): string {
  if (typeof value === "string") return value;
  if (value === undefined) return "undefined";
  if (value === null) return "null";
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}

describe("recipe quality harness", () => {
  const cases = recipeQualityCases();

  it("has a proof for every recipe", () => {
    expect(cases.length).toBe(45);
    for (const recipe of cases) {
      expect(recipe.check.expression.length, recipe.name).toBeGreaterThan(0);
      expect(recipe.check.expected, recipe.name).toBeDefined();
    }
  });

  it("every recipe sample returns its expected value", () => {
    for (const recipe of cases) {
      const value = new Function(`${recipe.code}\nreturn ${recipe.check.expression};`)();
      expect(format(value), `${recipe.name} ${recipe.check.expression}`).toBe(
        recipe.check.expected,
      );
    }
  });

  it("synthesis carries the check into the build result", () => {
    const built = synthesizeBuild("make a function that adds two numbers");
    expect(built).not.toBeNull();
    expect(built!.checks).toHaveLength(1);
    expect(built!.checks![0]).toMatchObject({
      label: "add gives the sample answer",
      expression: "add(2, 3)",
      expected: "5",
    });
  });

  it("a deterministic rename carries a callable check", () => {
    const built = synthesizeBuild("rename it to flip", {
      previous: { request: "reverse", code: "function reverse(text) {\n  return text.split('').reverse().join('');\n}\nconsole.log(reverse('hi'));" },
    });
    expect(built?.checks?.[0]?.expression).toBe("typeof flip === \"function\"");
    expect(built?.checks?.[0]?.expected).toBe("true");
  });
});
