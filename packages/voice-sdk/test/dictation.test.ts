import { describe, expect, it } from "vitest";
import { formatDictation } from "../src/dictation/format";

describe("formatDictation", () => {
  it("turns spoken punctuation into punctuation", () => {
    expect(formatDictation("hello world period")).toBe("Hello world.");
    expect(formatDictation("are you there question mark")).toBe("Are you there?");
    expect(formatDictation("one comma two comma three period")).toBe("One, two, three.");
  });

  it("handles line breaks without trailing spaces", () => {
    expect(formatDictation("hello comma new line world period")).toBe("Hello,\nWorld.");
    expect(formatDictation("title colon new paragraph body")).toBe("Title:\n\nBody");
  });

  it("keeps quotes tight", () => {
    expect(formatDictation("open quote hello close quote", { capitalize: false })).toBe('"hello"');
  });

  it("writes code symbols with code spacing", () => {
    expect(formatDictation("const answer equals forty two semicolon", { code: true })).toBe(
      "const answer = 42;",
    );
    expect(formatDictation("call foo open paren one comma two close paren period", { code: true })).toBe(
      "call foo(1, 2).",
    );
    expect(formatDictation("open brace close brace", { code: true })).toBe("{}");
  });

  it("dictates a real guard clause", () => {
    expect(
      formatDictation(
        "if open paren items dot length triple equals zero close paren return zero",
        { code: true },
      ),
    ).toBe("if(items.length === 0) return 0");
  });

  it("preserves literal punctuation when someone types code", () => {
    expect(formatDictation("let total = 100;", { code: true })).toBe("let total = 100;");
    expect(formatDictation("const x = 1;", { code: true })).toBe("const x = 1;");
    expect(formatDictation("call foo(1, 2);", { code: true })).toBe("call foo(1, 2);");
    expect(formatDictation("if (a === 1) { return a; }", { code: true })).toBe(
      "if (a === 1) { return a; }",
    );
  });

  it("does not capitalise code by default", () => {
    expect(formatDictation("return total slash count", { code: true })).toBe("return total / count");
    expect(formatDictation("return total slash count")).toBe("Return total / count");
  });

  it("builds identifiers from case phrases", () => {
    expect(formatDictation("camel case user profile name", { capitalize: false })).toBe("userProfileName");
    expect(formatDictation("snake case user profile name", { capitalize: false })).toBe("user_profile_name");
    expect(formatDictation("pascal case user profile", { capitalize: false })).toBe("UserProfile");
    expect(formatDictation("kebab case user profile", { capitalize: false })).toBe("user-profile");
    expect(formatDictation("constant case max retries", { capitalize: false })).toBe("MAX_RETRIES");
  });

  it("applies a custom vocabulary, including multi-word entries", () => {
    expect(
      formatDictation("type script and java script are nice", {
        dictionary: { "type script": "TypeScript", "java script": "JavaScript" },
        capitalize: false,
      }),
    ).toBe("TypeScript and JavaScript are nice");
  });

  it("can remove filler words", () => {
    expect(formatDictation("um hello uh world", { removeFillers: true })).toBe("Hello world");
  });

  it("leaves punctuation alone when disabled", () => {
    expect(formatDictation("hello comma world", { punctuation: false })).toBe("Hello comma world");
  });

  it("accepts custom symbols", () => {
    expect(formatDictation("use the arrow thing here", { symbols: { "arrow thing": "->" }, capitalize: false })).toBe(
      "use the -> here",
    );
  });

  it("returns an empty string for empty input", () => {
    expect(formatDictation("   ")).toBe("");
  });
});
