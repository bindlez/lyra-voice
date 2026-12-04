import { describe, expect, it, vi } from "vitest";
import { CommandRegistry, defineCommands } from "../src/commands/registry";
import { DEFAULT_SETTINGS } from "../src/core/settings";
import type { CommandContext, CommandDefinition } from "../src/types";

function context(overrides: Partial<CommandContext> = {}): CommandContext {
  return {
    transcript: "",
    state: "idle",
    mode: "hands-free",
    settings: DEFAULT_SETTINGS,
    data: {},
    ...overrides,
  };
}

const run = vi.fn();

const commands: CommandDefinition[] = defineCommands([
  { id: "run", phrases: ["run"], label: "Run", group: "Code", run },
  { id: "runCode", phrases: ["run the code"], label: "Run the code", group: "Code", run, priority: 1 },
  {
    id: "goTo",
    phrases: ["go to line {line:number}"],
    label: "Go to line",
    example: "go to line 12",
    group: "Editor",
    run,
  },
  { id: "gated", phrases: ["secret"], group: "Other", when: () => false, run },
]);

describe("CommandRegistry", () => {
  it("prefers the more specific phrase", () => {
    const registry = new CommandRegistry(commands);
    expect(registry.match("run the code", context())?.command.id).toBe("runCode");
    expect(registry.match("run", context())?.command.id).toBe("run");
  });

  it("extracts slots and reports a score", () => {
    const registry = new CommandRegistry(commands);
    const match = registry.match("go to line twenty two", context());
    expect(match?.command.id).toBe("goTo");
    expect(match?.slots).toEqual({ line: "22" });
    expect(match?.score).toBeGreaterThan(0.8);
  });

  it("returns null for nonsense", () => {
    const registry = new CommandRegistry(commands);
    expect(registry.match("make me a sandwich", context())).toBeNull();
  });

  it("respects when()", () => {
    const registry = new CommandRegistry(commands);
    expect(registry.match("secret", context())).toBeNull();
  });

  it("keeps close runners-up as alternatives", () => {
    const registry = new CommandRegistry([
      { id: "one", phrases: ["do the thing"], run, priority: 5 },
      { id: "two", phrases: ["do the thing"], run },
    ]);
    const match = registry.match("do the thing", context());
    expect(match?.command.id).toBe("one");
    expect(match?.alternatives.map((item) => item.id)).toContain("two");
  });

  it("replaces commands with the same id", () => {
    const registry = new CommandRegistry([{ id: "x", phrases: ["old"], run }]);
    registry.add({ id: "x", phrases: ["new"], run });
    expect(registry.size).toBe(1);
    expect(registry.match("new", context())?.command.id).toBe("x");
  });

  it("removes commands and notifies subscribers", () => {
    const registry = new CommandRegistry(commands);
    const listener = vi.fn();
    const off = registry.subscribe(listener);
    registry.remove(["run", "runCode"]);
    expect(registry.has("run")).toBe(false);
    expect(listener).toHaveBeenCalledTimes(1);
    off();
    registry.add({ id: "again", phrases: ["again"], run });
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it("builds hints for the UI", () => {
    const registry = new CommandRegistry(commands);
    const hints = registry.hints();
    const goto = hints.find((hint) => hint.id === "goTo");
    expect(goto?.example).toBe("go to line 12");
    expect(goto?.group).toBe("Editor");
    expect(hints.every((hint) => hint.example.length > 0)).toBe(true);
  });

  it("registers a batch atomically", () => {
    const registry = new CommandRegistry();
    const listener = vi.fn();
    registry.subscribe(listener);
    expect(() =>
      registry.add([
        { id: "fine", phrases: ["fine"], run },
        { id: "bad", phrases: [], run },
      ]),
    ).toThrow(/at least one phrase/);
    expect(registry.has("fine")).toBe(false);
    expect(listener).not.toHaveBeenCalled();
  });

  it("gives unlabelled commands a readable label", () => {
    const registry = new CommandRegistry([{ id: "x", phrases: ["jump to {target:word}"], run }]);
    expect(registry.hints()[0]?.label).toBe("jump to …");
  });

  it("understands ordinals in number slots", () => {
    const registry = new CommandRegistry(commands);
    expect(registry.match("go to line fourth", context())?.slots).toEqual({ line: "4" });
  });

  it("rejects invalid definitions", () => {
    expect(() => new CommandRegistry([{ id: "", phrases: ["x"], run }])).toThrow(/non-empty id/);
    expect(() => new CommandRegistry([{ id: "x", phrases: [], run }])).toThrow(/at least one phrase/);
  });
});
