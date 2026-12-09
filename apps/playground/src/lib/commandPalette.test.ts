import { describe, expect, it } from "vitest";
import type { CommandDefinition } from "@lyra/voice";
import {
  buildRequest,
  groupCommands,
  highlightRanges,
  pushRecent,
  readRecents,
  searchCommands,
  toPaletteCommand,
} from "./commandPalette";

function command(
  id: string,
  overrides: Partial<CommandDefinition> = {},
): CommandDefinition {
  return {
    id,
    phrases: [id.split(".").pop()!.replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase()],
    run: () => undefined,
    ...overrides,
  };
}

const commands = [
  command("playground.keepDraft", {
    label: "Keep draft",
    description: "Accept the staged voice edit.",
    group: "Draft",
    example: "keep the draft",
    phrases: ["keep", "keep the draft"],
  }),
  command("playground.discardDraft", {
    label: "Discard draft",
    description: "Restore the file before the voice edit.",
    group: "Draft",
    example: "discard the draft",
  }),
  command("playground.fixFailure", {
    label: "Fix the error",
    description: "Try one more fix for the last failed run.",
    group: "AI",
    example: "fix it",
  }),
  command("playground.build", {
    label: "Write code",
    description: "Write, run and stage a function for a request.",
    group: "AI",
    example: "build a function that adds two numbers",
    phrases: ["build {request}", "write code for {request}"],
  }),
  command("editor.goToLine", {
    phrases: ["go to line {line:number}"],
    run: () => undefined,
  }),
];

const palette = commands.map(toPaletteCommand);
const paletteIds = (query: string, group = "All") =>
  searchCommands(palette, query, group).map((match) => match.command.id);

describe("palette commands", () => {
  it("falls back to a readable label, an editor group and a marked example", () => {
    const entry = toPaletteCommand(
      command("editor.goToLine", { phrases: ["go to line {line:number}"] }),
    );

    expect(entry.label).toBe("Go to line");
    expect(entry.group).toBe("Editor");
    expect(entry.example).toBe("go to line …");
    expect(entry.runnable).toBe(false);
  });

  it("prefers an explicit example and treats a bare phrase as runnable", () => {
    const entry = toPaletteCommand(commands[0]!);
    expect(entry.example).toBe("keep the draft");
    expect(entry.runnable).toBe(true);
    expect(entry.phrases).toContain("keep");
  });
});

describe("command search", () => {
  it("ranks a label hit above a description hit", () => {
    expect(paletteIds("keep draft")[0]).toBe("playground.keepDraft");
    expect(paletteIds("failed")[0]).toBe("playground.fixFailure");
  });

  it("requires every word instead of widening the list", () => {
    expect(paletteIds("keep the draft")).toContain("playground.keepDraft");
    expect(paletteIds("keep the banana")).toEqual([]);
  });

  it("finds commands through their spoken example", () => {
    expect(paletteIds("adds two numbers")[0]).toBe("playground.build");
    expect(paletteIds("go to line")[0]).toBe("editor.goToLine");
  });

  it("respects the group filter and keeps the browsing order stable", () => {
    expect(paletteIds("", "AI")).toEqual(["playground.build", "playground.fixFailure"]);
    expect(paletteIds("", "Draft")).toEqual([
      "playground.keepDraft",
      "playground.discardDraft",
    ]);
    expect(paletteIds("keep", "AI")).toEqual([]);
  });

  it("browses AI and Draft before the editor toolkit", () => {
    expect(groupCommands(palette).map((entry) => entry.group)).toEqual([
      "AI",
      "Draft",
      "Editor",
    ]);
  });
});

describe("building a typed request", () => {
  it("strips a spoken build verb and keeps a follow-up intact", () => {
    expect(buildRequest("reverse a string")).toBe("reverse a string");
    expect(buildRequest("build a function that reverses a string")).toBe(
      "a function that reverses a string",
    );
    expect(buildRequest("please write a range function")).toBe("a range function");
    expect(buildRequest("make it async")).toBe("make it async");
    expect(buildRequest("build")).toBe("");
    expect(buildRequest("  ")).toBe("");
  });
});

describe("label highlighting", () => {
  it("marks every whole-word hit", () => {
    expect(highlightRanges("Keep the draft", "keep draft")).toEqual([
      { start: 0, end: 4 },
      { start: 9, end: 14 },
    ]);
  });

  it("never scatters marks across a label that lacks the term", () => {
    expect(highlightRanges("Revise the build", "make it async")).toEqual([]);
  });

  it("does not highlight an unrelated query", () => {
    expect(highlightRanges("Keep draft", "run")).toEqual([]);
  });
});

describe("recent commands", () => {
  it("keeps the newest first without duplicates", () => {
    expect(pushRecent(["keep", "run"], "run")).toEqual(["run", "keep"]);
    expect(pushRecent(["run", "keep"], "keep")).toEqual(["keep", "run"]);
    expect(pushRecent(["keep", "run"], "fix", 2)).toEqual(["fix", "keep"]);
  });

  it("reads stored recents defensively", () => {
    expect(readRecents({ getItem: () => "not json" })).toEqual([]);
    expect(readRecents({ getItem: () => JSON.stringify(["keep", 3, "run"]) })).toEqual([
      "keep",
      "run",
    ]);
    expect(readRecents({ getItem: () => null })).toEqual([]);
  });
});
