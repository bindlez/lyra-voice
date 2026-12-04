import { describe, expect, it } from "vitest";
import {
  countLines,
  createEditorCommands,
  getLineText,
  lineNumberAt,
  offsetOfLine,
  smartInsert,
  type EditorSelection,
  type TextEditorBridge,
} from "../src/commands/editor";
import type { CommandDefinition, VoiceFacade } from "../src/types";

function memoryBridge(initial: string): TextEditorBridge & {
  value(): string;
  selection(): EditorSelection;
  ranges(): Array<{ start: number; end: number }>;
} {
  let text = initial;
  let selection: EditorSelection = { start: 0, end: 0 };
  const ranges: Array<{ start: number; end: number }> = [];
  return {
    getText: () => text,
    getSelection: () => selection,
    setSelection(start, end = start) {
      selection = { start, end };
    },
    replaceRange(start, end, replacement) {
      ranges.push({ start, end });
      text = text.slice(0, start) + replacement + text.slice(end);
      selection = { start: start + replacement.length, end: start + replacement.length };
    },
    undo() {
      // Simulate native undo restoring the replaced range as the selection.
      selection = { start: 0, end: text.length };
    },
    value: () => text,
    selection: () => selection,
    ranges: () => ranges,
  };
}

const voice = {} as VoiceFacade;

async function run(command: CommandDefinition, slots: Record<string, string> = {}): Promise<void> {
  await command.run({ slots, transcript: "", phrase: command.phrases[0]!, score: 1, command, voice });
}

function find(commands: CommandDefinition[], id: string): CommandDefinition {
  const command = commands.find((item) => item.id === id);
  if (!command) throw new Error(`missing command ${id}`);
  return command;
}

describe("text helpers", () => {
  it("finds line boundaries", () => {
    const text = "one\ntwo\nthree";
    expect(countLines(text)).toBe(3);
    expect(offsetOfLine(text, 1)).toBe(0);
    expect(offsetOfLine(text, 2)).toBe(4);
    expect(offsetOfLine(text, 3)).toBe(8);
    expect(getLineText(text, 2)).toBe("two");
    expect(lineNumberAt(text, 5)).toBe(2);
    expect(lineNumberAt(text, 9)).toBe(3);
  });

  it("adds the spaces a person would have typed", () => {
    expect(smartInsert("world", "hello", "").text).toBe(" world");
    expect(smartInsert("hello", "", "world").text).toBe("hello ");
    expect(smartInsert("again", "const a = 1;", "").text).toBe(" again");
    expect(smartInsert("next", "line\n", "").text).toBe("next");
    expect(smartInsert("x", "(", ")").text).toBe("x");
  });
});

describe("editor commands", () => {
  it("moves the cursor to a line", async () => {
    const bridge = memoryBridge("one\ntwo\nthree");
    const commands = createEditorCommands(bridge);
    await run(find(commands, "editor.goToLine"), { line: "3" });
    expect(bridge.selection().start).toBe(8);
  });

  it("clamps out-of-range lines", async () => {
    const bridge = memoryBridge("one\ntwo");
    const commands = createEditorCommands(bridge);
    await run(find(commands, "editor.goToLine"), { line: "99" });
    expect(bridge.selection().start).toBe(4);
  });

  it("deletes a line", async () => {
    const bridge = memoryBridge("one\ntwo\nthree");
    const commands = createEditorCommands(bridge);
    await run(find(commands, "editor.deleteLine"), { line: "2" });
    expect(bridge.value()).toBe("one\nthree");
  });

  it("comments and uncomments the current line", async () => {
    const bridge = memoryBridge("let a = 1;");
    const commands = createEditorCommands(bridge, { comment: "//" });
    await run(find(commands, "editor.comment"));
    expect(bridge.value()).toBe("// let a = 1;");
    await run(find(commands, "editor.uncomment"));
    expect(bridge.value()).toBe("let a = 1;");
  });

  it("uses the bridge's declared comment and indent conventions", async () => {
    const bridge = memoryBridge("let a = 1;");
    bridge.lineComment = "#";
    bridge.indentUnit = "\t";
    const commands = createEditorCommands(bridge);

    await run(find(commands, "editor.comment"));
    expect(bridge.value()).toBe("# let a = 1;");

    await run(find(commands, "editor.uncomment"));
    expect(bridge.value()).toBe("let a = 1;");

    await run(find(commands, "editor.indent"));
    expect(bridge.value()).toBe("\tlet a = 1;");
  });

  it("keeps indentation when commenting", async () => {
    const bridge = memoryBridge("if (x) {\n  let a = 1;\n}");
    bridge.setSelection(12);
    const commands = createEditorCommands(bridge);
    await run(find(commands, "editor.comment"));
    expect(bridge.value()).toBe("if (x) {\n  // let a = 1;\n}");
  });

  it("does not include the next line when a selection ends at its start", async () => {
    const bridge = memoryBridge("one\ntwo\nthree");
    bridge.setSelection(0, 4);
    const commands = createEditorCommands(bridge);
    await run(find(commands, "editor.comment"));
    expect(bridge.value()).toBe("// one\ntwo\nthree");
  });

  it("comments only the affected line, never the whole document", async () => {
    const bridge = memoryBridge("one\ntwo\nthree");
    bridge.setSelection(5);
    const commands = createEditorCommands(bridge);
    await run(find(commands, "editor.comment"));
    expect(bridge.value()).toBe("one\n// two\nthree");
    expect(bridge.ranges().at(-1)).toEqual({ start: 4, end: 7 });
    expect(bridge.selection()).toEqual({ start: 4, end: 10 });
  });

  it("collapses the selection after undo so dictation cannot replace the file", async () => {
    const bridge = memoryBridge("one\ntwo");
    bridge.setSelection(2);
    const commands = createEditorCommands(bridge);
    await run(find(commands, "editor.undo"));
    expect(bridge.selection()).toEqual({ start: 2, end: 2 });
  });

  it("deletes the last line without leaving a dangling break", async () => {
    const bridge = memoryBridge("one\ntwo");
    bridge.setSelection(5);
    const commands = createEditorCommands(bridge);
    await run(find(commands, "editor.deleteLine"));
    expect(bridge.value()).toBe("one");
  });

  it("duplicates a single-line document into two lines", async () => {
    const bridge = memoryBridge("only");
    const commands = createEditorCommands(bridge);
    await run(find(commands, "editor.duplicateLine"));
    expect(bridge.value()).toBe("only\nonly");
  });

  it("leaves the first line alone when moving up", async () => {
    const bridge = memoryBridge("a\nb");
    const commands = createEditorCommands(bridge);
    await run(find(commands, "editor.moveLineUp"));
    expect(bridge.value()).toBe("a\nb");
  });

  it("inserts at the cursor and respects spacing", async () => {
    const bridge = memoryBridge("const a = 1;");
    bridge.setSelection(12);
    const commands = createEditorCommands(bridge);
    await run(find(commands, "editor.insert"), { text: "const b = 2;" });
    expect(bridge.value()).toBe("const a = 1; const b = 2;");
  });

  it("formats insert text when configured", async () => {
    const bridge = memoryBridge("");
    bridge.setSelection(0);
    const commands = createEditorCommands(bridge, { formatInsert: (text) => text.toUpperCase() });
    await run(find(commands, "editor.insert"), { text: "hello" });
    expect(bridge.value()).toBe("HELLO");
  });

  it("duplicates and moves lines", async () => {
    const bridge = memoryBridge("a\nb\nc");
    const commands = createEditorCommands(bridge);
    bridge.setSelection(2);
    await run(find(commands, "editor.moveLineDown"));
    expect(bridge.value()).toBe("a\nc\nb");
    bridge.setSelection(0);
    await run(find(commands, "editor.duplicateLine"));
    expect(bridge.value()).toBe("a\na\nc\nb");
  });

  it("is disabled without an editor", () => {
    const commands = createEditorCommands(() => null);
    const command = find(commands, "editor.goToLine");
    expect(command.when?.({ transcript: "", state: "idle", mode: "hands-free", settings: {} as never, data: {} })).toBe(
      false,
    );
  });
});
