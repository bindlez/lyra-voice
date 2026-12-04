import { describe, expect, it } from "vitest";
import { humanizeCode, stripMarkdown, toSpeakable } from "../src/output/speech-text";

describe("stripMarkdown", () => {
  it("removes formatting but keeps the words", () => {
    expect(stripMarkdown("## Done\n- added `retry()` and **tests**")).toBe("Done. added retry() and tests");
  });

  it("announces code blocks instead of reading them", () => {
    const text = toSpeakable("Here's the plan:\n```js\nconst a = 1;\n```\nDone.");
    expect(text).toBe("Here's the plan: code block. Done.");
  });

  it("keeps link text and drops URLs", () => {
    expect(stripMarkdown("Read [the docs](https://example.com) now.")).toBe("Read the docs now.");
  });

  it("handles empty input", () => {
    expect(stripMarkdown("")).toBe("");
  });
});

describe("humanizeCode", () => {
  it("splits identifiers into words", () => {
    expect(humanizeCode("const userName = userProfile.name")).toBe(
      "const user name equals user profile dot name",
    );
  });

  it("reads symbols", () => {
    const text = humanizeCode("const total = items.reduce((sum, item) => sum + item, 0)");
    expect(text).toContain("equals");
    expect(text).toContain("arrow");
    expect(text).toContain("items dot reduce");
    expect(text).not.toContain("=>");
    expect(text).not.toContain("{");
  });

  it("expands snake case and screaming snake case", () => {
    expect(humanizeCode("const MAX_RETRIES = 3;")).toContain("max retries");
    expect(humanizeCode("read_user_profile()")).toContain("read user profile");
  });
});

describe("toSpeakable", () => {
  it("treats input as code when asked", () => {
    expect(toSpeakable("let x = 1;", { code: true })).toBe("let x equals 1.");
  });

  it("caps very long input", () => {
    const text = toSpeakable("word ".repeat(200), { maxChars: 40 });
    expect(text.length).toBeLessThanOrEqual(40);
  });
});
