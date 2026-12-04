import { describe, expect, it } from "vitest";
import { SentenceStream, splitIntoChunks, splitLong } from "../src/output/chunk";

describe("SentenceStream", () => {
  it("waits for a complete sentence", () => {
    const stream = new SentenceStream();
    expect(stream.push("Hello wor")).toEqual([]);
    expect(stream.push("ld. Next")).toEqual(["Hello world."]);
    expect(stream.flush()).toEqual(["Next"]);
  });

  it("splits on newlines too", () => {
    const stream = new SentenceStream();
    expect(stream.push("First line\nSecond line\n")).toEqual(["First line", "Second line"]);
  });

  it("does not split decimals", () => {
    const stream = new SentenceStream();
    expect(stream.push("Pi is 3.14 exactly. Next.")).toEqual(["Pi is 3.14 exactly.", "Next."]);
  });

  it("holds a streaming code fence until it closes", () => {
    const stream = new SentenceStream();
    const first = stream.push("Here:\n```js\nconst a = 1;");
    expect(first.join(" ")).not.toContain("const a");
    const rest = [...stream.push("\n```\nDone."), ...stream.flush()];
    expect([...first, ...rest].join(" ")).toContain("code block.");
    expect([...first, ...rest].join(" ")).toContain("Done.");
  });

  it("splits very long text at word boundaries", () => {
    const stream = new SentenceStream(40);
    const chunks = [...stream.push("word ".repeat(40)), ...stream.flush()];
    expect(chunks.length).toBeGreaterThan(1);
    for (const chunk of chunks) expect(chunk.length).toBeLessThanOrEqual(40);
  });
});

describe("helpers", () => {
  it("splitIntoChunks handles a whole reply", () => {
    expect(splitIntoChunks("One. Two! Three?")).toEqual(["One.", "Two!", "Three?"]);
  });

  it("splitLong respects the limit", () => {
    const chunks = splitLong("a bb ccc dddd eeeee", 9);
    expect(chunks.join(" ")).toBe("a bb ccc dddd eeeee");
    for (const chunk of chunks) expect(chunk.length).toBeLessThanOrEqual(9);
  });
});
