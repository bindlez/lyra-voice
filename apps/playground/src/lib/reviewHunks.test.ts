import { describe, expect, it } from "vitest";
import {
  applyReviewHunks,
  diffCode,
  partialReviewIssue,
  reviewHunks,
  reviewSelection,
} from "./surgical";

describe("review hunks", () => {
  it("groups a replacement into one independently acceptable hunk", () => {
    const before = ["function answer() {", "  return 41;", "}", "", "console.log(answer());"].join(
      "\n",
    );
    const after = before.replace("41", "42");
    const hunks = reviewHunks(before, after);

    expect(hunks).toHaveLength(1);
    expect(hunks[0]!.beforeCount).toBe(1);
    expect(hunks[0]!.afterLines).toEqual(["  return 42;"]);
    expect(applyReviewHunks(before, hunks, [hunks[0]!.id])).toBe(after);
  });

  it("keeps additions independently and preserves the rest verbatim", () => {
    const before = ["const a = 1;", "const b = 2;", "console.log(a + b);"].join("\n");
    const after = [
      "const a = 1;",
      "const b = 2;",
      "console.log(a + b);",
      "",
      "function answer() {",
      "  return 42;",
      "}",
    ].join("\n");
    const hunks = reviewHunks(before, after);

    expect(hunks).toHaveLength(1);
    expect(hunks[0]!.beforeStart).toBe(3);
    expect(applyReviewHunks(before, hunks, [])).toBe(before);
    expect(applyReviewHunks(before, hunks, [hunks[0]!.id])).toBe(after);
  });

  it("can accept one of two separated changes and leave the other out", () => {
    const before = ["one", "two", "three", "four"].join("\n");
    const after = ["one", "TWO", "three", "FOUR", "five"].join("\n");
    const hunks = reviewHunks(before, after);

    expect(hunks).toHaveLength(2);
    const first = applyReviewHunks(before, hunks, [hunks[0]!.id]);
    expect(first).toBe(["one", "TWO", "three", "four"].join("\n"));
    const second = applyReviewHunks(before, hunks, [hunks[1]!.id]);
    expect(second).toBe(["one", "two", "three", "FOUR", "five"].join("\n"));
  });

  it("returns no hunks when the text did not change", () => {
    expect(reviewHunks("same", "same")).toEqual([]);
    expect(diffCode("same", "same").changed).toBe(false);
  });

  it("keeps hunk ids stable across repeated diffs", () => {
    const before = ["one", "two", "three", "four"].join("\n");
    const after = ["one", "TWO", "three", "FOUR", "five"].join("\n");
    const first = reviewHunks(before, after);
    const second = reviewHunks(before, after);

    expect(first.map((hunk) => hunk.id)).toEqual(second.map((hunk) => hunk.id));
    expect(new Set(first.map((hunk) => hunk.id)).size).toBe(first.length);
  });

  it("reports a valid partial subset and an invalid one honestly", () => {
    const before = [
      "function answer() {",
      "  return 41;",
      "}",
      "",
      "console.log(answer());",
    ].join("\n");
    const after = [
      "function answer() {",
      "  return 42;",
      "}",
      "",
      "console.log(answer(;",
    ].join("\n");
    const hunks = reviewHunks(before, after);

    expect(hunks).toHaveLength(2);
    const valueOnly = reviewSelection(before, after, [hunks[0]!.id]);
    expect(valueOnly.text).toContain("return 42;");
    expect(valueOnly.text).toContain("console.log(answer());");
    expect(valueOnly.issue).toBeNull();

    const brokenCall = reviewSelection(before, after, [hunks[1]!.id]);
    expect(brokenCall.text).toContain("console.log(answer(;");
    expect(brokenCall.issue).not.toBeNull();

    expect(partialReviewIssue("function answer() { return 42; }")).toBeNull();
    expect(partialReviewIssue("function answer( {")).not.toBeNull();
  });
});
