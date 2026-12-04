import { describe, expect, it } from "vitest";
import { parseNumberWords, parseOrdinal } from "../src/numbers";

describe("parseNumberWords", () => {
  it("reads digits", () => {
    expect(parseNumberWords("42")).toBe(42);
    expect(parseNumberWords("7")).toBe(7);
  });

  it("reads small words", () => {
    expect(parseNumberWords("twelve")).toBe(12);
    expect(parseNumberWords("twenty")).toBe(20);
    expect(parseNumberWords("twenty-five")).toBe(25);
    expect(parseNumberWords("forty two")).toBe(42);
  });

  it("handles hundreds with and without 'and'", () => {
    expect(parseNumberWords("one hundred and five")).toBe(105);
    expect(parseNumberWords("three hundred twenty")).toBe(320);
    expect(parseNumberWords("one thousand two hundred")).toBe(1200);
  });

  it("accepts common recogniser misspellings", () => {
    expect(parseNumberWords("fourty two")).toBe(42);
  });

  it("rejects non-numbers", () => {
    expect(parseNumberWords("hello")).toBeNull();
    expect(parseNumberWords("")).toBeNull();
    expect(parseNumberWords("4 2")).toBeNull();
  });

  it("rejects two separate numbers in a row", () => {
    expect(parseNumberWords("two three")).toBeNull();
    expect(parseNumberWords("five twenty")).toBeNull();
    expect(parseNumberWords("twenty thirty")).toBeNull();
  });
});

describe("parseOrdinal", () => {
  it("reads ordinals", () => {
    expect(parseOrdinal("third")).toBe(3);
    expect(parseOrdinal("Tenth.")).toBe(10);
    expect(parseOrdinal("nope")).toBeNull();
  });
});
