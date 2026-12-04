import { describe, expect, it } from "vitest";
import { compilePhrase, matchPhrase, normalizeText, similarity } from "../src/commands/phrase";

const goTo = compilePhrase("go to line {line:number}");
const insert = compilePhrase("insert {text}");
const runTheCode = compilePhrase("run the code");
const newLine = compilePhrase("new line");

describe("compilePhrase", () => {
  it("defaults slots to the rest of the utterance", () => {
    const phrase = compilePhrase("load {name}");
    expect(phrase.parts.at(-1)).toMatchObject({ type: "slot", kind: "rest" });
  });

  it("rejects duplicate slot names", () => {
    expect(() => compilePhrase("from {a} to {a}")).toThrow(/duplicate slot/);
  });

  it("rejects a rest slot in the middle", () => {
    expect(() => compilePhrase("insert {text} now")).toThrow(/rest slot must be last/);
  });
});

describe("matchPhrase", () => {
  it("matches exactly and extracts numbers", () => {
    expect(matchPhrase("go to line 42", goTo)?.slots).toEqual({ line: "42" });
  });

  it("turns spoken numbers into digits", () => {
    expect(matchPhrase("go to line forty two", goTo)?.slots).toEqual({ line: "42" });
    expect(matchPhrase("go to line twenty five", goTo)?.slots).toEqual({ line: "25" });
  });

  it("handles words the recogniser merges", () => {
    expect(matchPhrase("goto line twenty", goTo)?.slots).toEqual({ line: "20" });
    expect(matchPhrase("newline", newLine)?.score).toBeGreaterThan(0.7);
  });

  it("captures the rest of the sentence for a rest slot", () => {
    expect(matchPhrase("insert hello wonderful world", insert)?.slots).toEqual({
      text: "hello wonderful world",
    });
  });

  it("requires every word to be consumed", () => {
    expect(matchPhrase("insert", insert)).toBeNull();
    expect(matchPhrase("run the code please", runTheCode)).toBeNull();
    expect(matchPhrase("run", runTheCode)).toBeNull();
  });

  it("tolerates a small recogniser error", () => {
    // "runn" collapses to "run" via doubled-letter normalisation.
    expect(matchPhrase("runn the code", runTheCode)).not.toBeNull();
    // "commant" is one edit away from "comment".
    expect(matchPhrase("commant this line", compilePhrase("comment this line"))).not.toBeNull();
  });

  it("respects the threshold", () => {
    expect(matchPhrase("delete everything", runTheCode, 0.72)).toBeNull();
  });

  it("does not match a different sentence with shared words", () => {
    expect(matchPhrase("go to the store", goTo)).toBeNull();
  });
});

describe("similarity", () => {
  it("scores tokenisation differences as equal", () => {
    expect(similarity("newline", "new line")).toBe(1);
    expect(similarity("goto", "go to")).toBe(1);
  });

  it("scores unrelated words low", () => {
    expect(similarity("banana", "code")).toBeLessThan(0.4);
  });
});

describe("normalizeText", () => {
  it("strips punctuation without eating code symbols", () => {
    expect(normalizeText("Hey,  Lyra!  go to line #4.")).toBe("hey lyra go to line #4");
    expect(normalizeText("what about c++?")).toBe("what about c++");
  });
});
