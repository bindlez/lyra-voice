/**
 * Ready-made commands for a text editor: navigation, line editing, commenting.
 *
 * They talk to a tiny `TextEditorBridge` instead of a specific editor, so they work
 * with the bundled textarea bridge, CodeMirror, Monaco, or anything else in ~15 lines.
 */

import type { CommandDefinition } from "../types";

export interface EditorSelection {
  start: number;
  end: number;
}

export interface TextEditorBridge {
  getText(): string;
  getSelection(): EditorSelection;
  setSelection(start: number, end?: number): void;
  replaceRange(start: number, end: number, text: string): void;
  focus?(): void;
  undo?(): void;
  redo?(): void;
  /** Prefix used by the comment commands. Default `"//"`. */
  lineComment?: string;
  /** Unit used by indent/outdent. Default two spaces. */
  indentUnit?: string;
}

export type EditorTarget = TextEditorBridge | (() => TextEditorBridge | null) | null;

export interface EditorCommandOptions {
  group?: string;
  comment?: string;
  indent?: string;
  /**
   * Format text before the `insert` command writes it. Point this at
   * `formatDictation` to turn spoken punctuation and symbols into code.
   */
  formatInsert?: (text: string) => string;
}

/* ------------------------------------------------------------------ *
 * Pure text helpers (exported for tests and custom commands)
 * ------------------------------------------------------------------ */

export function lineStartAt(text: string, offset: number): number {
  return text.lastIndexOf("\n", Math.max(0, offset - 1)) + 1;
}

export function lineEndAt(text: string, offset: number): number {
  const end = text.indexOf("\n", offset);
  return end === -1 ? text.length : end;
}

export function lineNumberAt(text: string, offset: number): number {
  let line = 1;
  for (let index = 0; index < offset && index < text.length; index += 1) {
    if (text[index] === "\n") line += 1;
  }
  return line;
}

export function offsetOfLine(text: string, lineNumber: number): number {
  const target = Math.max(1, Math.floor(lineNumber));
  if (target === 1) return 0;
  let line = 1;
  for (let index = 0; index < text.length; index += 1) {
    if (text[index] === "\n") {
      line += 1;
      if (line === target) return index + 1;
    }
  }
  return text.length;
}

export function countLines(text: string): number {
  if (!text) return 1;
  let lines = 1;
  for (let index = 0; index < text.length; index += 1) if (text[index] === "\n") lines += 1;
  return lines;
}

export function getLineText(text: string, lineNumber: number): string {
  const start = offsetOfLine(text, lineNumber);
  return text.slice(start, lineEndAt(text, start));
}

/**
 * Add the spaces a person would have typed when dictating into existing text, so
 * "hello" inserted after "world" becomes "world hello" instead of "worldhello".
 */
export function smartInsert(
  text: string,
  before: string,
  after: string,
): { text: string; leading: number; trailing: number } {
  const leading =
    Boolean(before) &&
    !/\s$/.test(before) &&
    /[\p{L}\p{N}.,;:!?)\]}]$/u.test(before) &&
    /^[\p{L}\p{N}]/u.test(text);
  const trailing = Boolean(after) && /[\p{L}\p{N}]$/u.test(text) && /^[\p{L}\p{N}]/u.test(after);
  return {
    text: `${leading ? " " : ""}${text}${trailing ? " " : ""}`,
    leading: leading ? 1 : 0,
    trailing: trailing ? 1 : 0,
  };
}

/* ------------------------------------------------------------------ *
 * Textarea bridge
 * ------------------------------------------------------------------ */

function insertWithUndo(element: HTMLTextAreaElement, start: number, end: number, text: string): boolean {
  element.focus();
  element.setSelectionRange(start, end);
  if (typeof document === "undefined" || typeof document.execCommand !== "function") return false;
  try {
    // execCommand keeps the native undo stack intact.
    return document.execCommand("insertText", false, text);
  } catch {
    return false;
  }
}

/**
 * Bridge a `<textarea>` (or `<input>`) into the editor commands, preserving undo.
 *
 * ```ts
 * const el = document.querySelector("textarea")!;
 * createVoice({ commands: createEditorCommands(createTextareaBridge(el)) });
 * ```
 */
export function createTextareaBridge(
  target: HTMLTextAreaElement | (() => HTMLTextAreaElement | null),
): TextEditorBridge {
  const element = () => (typeof target === "function" ? target() : target);

  return {
    getText: () => element()?.value ?? "",
    getSelection() {
      const node = element();
      return node ? { start: node.selectionStart, end: node.selectionEnd } : { start: 0, end: 0 };
    },
    setSelection(start, end = start) {
      const node = element();
      if (!node) return;
      const length = node.value.length;
      const clampedStart = Math.max(0, Math.min(start, length));
      const clampedEnd = Math.max(clampedStart, Math.min(end, length));
      node.focus();
      node.setSelectionRange(clampedStart, clampedEnd);
    },
    replaceRange(start, end, text) {
      const node = element();
      if (!node) return;
      if (insertWithUndo(node, start, end, text)) {
        // Chrome fires `input` itself; dispatching again is a harmless no-op and
        // guarantees controlled wrappers see voice edits.
        node.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: text }));
        return;
      }
      node.focus();
      node.setRangeText(text, start, end, "end");
      node.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: text }));
    },
    focus() {
      element()?.focus();
    },
    undo() {
      element()?.focus();
      try {
        document.execCommand("undo");
      } catch {
        // Nothing to undo.
      }
    },
    redo() {
      element()?.focus();
      try {
        document.execCommand("redo");
      } catch {
        // Nothing to redo.
      }
    },
    lineComment: "//",
    indentUnit: "  ",
  };
}

/* ------------------------------------------------------------------ *
 * Commands
 * ------------------------------------------------------------------ */

function resolve(target: EditorTarget): TextEditorBridge | null {
  if (!target) return null;
  return typeof target === "function" ? target() : target;
}

function currentLines(text: string, selection: EditorSelection): { start: number; end: number } {
  const start = Math.min(selection.start, selection.end);
  const end = Math.max(selection.start, selection.end);
  // A selection that ends at column 0 of the next line does not include that line.
  const last = end > start ? end - 1 : end;
  return { start: lineStartAt(text, start), end: lineEndAt(text, last) };
}

function clampLine(line: number, total: number): number {
  if (!Number.isFinite(line)) return 1;
  return Math.min(Math.max(1, Math.floor(line)), Math.max(1, total));
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function createEditorCommands(target: EditorTarget, options: EditorCommandOptions = {}): CommandDefinition[] {
  const group = options.group ?? "Editor";
  // The bridge declares its language conventions; options override them.
  const commentFor = (bridge: TextEditorBridge) => options.comment ?? bridge.lineComment ?? "//";
  const indentFor = (bridge: TextEditorBridge) => options.indent ?? bridge.indentUnit ?? "  ";

  const bridgeOrFail = (): TextEditorBridge => {
    const bridge = resolve(target);
    if (!bridge) throw new Error("The editor isn't ready.");
    return bridge;
  };

  const available = () => Boolean(resolve(target));

  const withSelectionLines = (transform: (line: string, bridge: TextEditorBridge) => string) => {
    const bridge = bridgeOrFail();
    const text = bridge.getText();
    const selection = bridge.getSelection();
    const bounds = currentLines(text, selection);
    const block = text.slice(bounds.start, bounds.end);
    const nextBlock = block
      .split("\n")
      .map((line) => transform(line, bridge))
      .join("\n");
    if (nextBlock === block) return;
    // Replace only the affected line block. Replacing the whole document makes
    // a later native undo restore a document-wide selection, so the next
    // dictation would overwrite the file.
    bridge.replaceRange(bounds.start, bounds.end, nextBlock);
    bridge.setSelection(bounds.start, bounds.start + nextBlock.length);
  };

  const commands: CommandDefinition[] = [
    {
      id: "editor.insert",
      phrases: ["insert {text}", "type {text}", "add {text}", "dictate {text}"],
      label: "Insert text",
      description: "Dictate into the editor at the cursor.",
      group,
      example: "insert const answer = 42",
      when: available,
      run: ({ slots }) => {
        const bridge = bridgeOrFail();
        const raw = slots.text ?? "";
        const text = options.formatInsert ? options.formatInsert(raw) : raw;
        if (!text) return;
        const value = bridge.getText();
        const selection = bridge.getSelection();
        const before = value.slice(0, selection.start);
        const after = value.slice(selection.end);
        const inserted = smartInsert(text, before, after);
        bridge.replaceRange(selection.start, selection.end, inserted.text);
        bridge.setSelection(selection.start + inserted.leading + text.length + inserted.trailing);
      },
    },
    {
      id: "editor.newLine",
      phrases: ["new line", "newline", "line break", "next line"],
      label: "New line",
      description: "Insert a line break, keeping indentation.",
      group,
      when: available,
      run: () => {
        const bridge = bridgeOrFail();
        const value = bridge.getText();
        const selection = bridge.getSelection();
        const start = lineStartAt(value, selection.start);
        const indentation = /^[ \t]*/.exec(value.slice(start))?.[0] ?? "";
        bridge.replaceRange(selection.start, selection.end, `\n${indentation}`);
        bridge.setSelection(selection.start + 1 + indentation.length);
      },
    },
    {
      id: "editor.goToLine",
      phrases: ["go to line {line:number}", "jump to line {line:number}", "line {line:number}"],
      label: "Go to line",
      description: "Move the cursor to a line number.",
      group,
      example: "go to line 12",
      when: available,
      run: ({ slots }) => {
        const bridge = bridgeOrFail();
        const text = bridge.getText();
        const line = clampLine(Number(slots.line), countLines(text));
        const offset = offsetOfLine(text, line);
        bridge.setSelection(offset);
        bridge.focus?.();
      },
    },
    {
      id: "editor.selectAll",
      phrases: ["select all", "select everything"],
      label: "Select all",
      group,
      when: available,
      run: () => {
        const bridge = bridgeOrFail();
        bridge.setSelection(0, bridge.getText().length);
        bridge.focus?.();
      },
    },
    {
      id: "editor.selectLine",
      phrases: ["select line {line:number}", "select this line"],
      label: "Select line",
      group,
      example: "select line 4",
      when: available,
      run: ({ slots }) => {
        const bridge = bridgeOrFail();
        const text = bridge.getText();
        const selection = bridge.getSelection();
        const line = slots.line ? clampLine(Number(slots.line), countLines(text)) : lineNumberAt(text, selection.start);
        const start = offsetOfLine(text, line);
        bridge.setSelection(start, lineEndAt(text, start));
        bridge.focus?.();
      },
    },
    {
      id: "editor.deleteLine",
      phrases: ["delete line", "delete this line", "remove line", "delete line {line:number}", "remove line {line:number}"],
      label: "Delete line",
      group,
      example: "delete line 4",
      when: available,
      run: ({ slots }) => {
        const bridge = bridgeOrFail();
        const text = bridge.getText();
        const selection = bridge.getSelection();
        const line = slots.line ? clampLine(Number(slots.line), countLines(text)) : lineNumberAt(text, selection.start);
        const start = offsetOfLine(text, line);
        const end = lineEndAt(text, start);
        if (end < text.length) {
          bridge.replaceRange(start, end + 1, "");
          bridge.setSelection(Math.min(start, bridge.getText().length));
        } else if (start > 0) {
          bridge.replaceRange(start - 1, end, "");
          bridge.setSelection(start - 1);
        } else {
          bridge.replaceRange(0, end, "");
          bridge.setSelection(0);
        }
      },
    },
    {
      id: "editor.duplicateLine",
      phrases: ["duplicate line", "duplicate this line", "copy this line"],
      label: "Duplicate line",
      group,
      example: "duplicate line",
      when: available,
      run: () => {
        const bridge = bridgeOrFail();
        const text = bridge.getText();
        const line = lineNumberAt(text, bridge.getSelection().start);
        const start = offsetOfLine(text, line);
        const end = lineEndAt(text, start);
        const lineText = text.slice(start, end);
        bridge.replaceRange(end, end, `\n${lineText}`);
        bridge.setSelection(end + 1);
      },
    },
    {
      id: "editor.comment",
      phrases: ["comment line", "comment this line", "comment out this line", "comment out line"],
      label: "Comment out",
      group,
      example: "comment this line",
      when: available,
      run: () =>
        withSelectionLines((line, bridge) => {
          const comment = commentFor(bridge);
          const indentation = /^[ \t]*/.exec(line)?.[0] ?? "";
          const body = line.slice(indentation.length);
          return body.trim() && !body.startsWith(comment) ? `${indentation}${comment} ${body}` : line;
        }),
    },
    {
      id: "editor.uncomment",
      phrases: ["uncomment line", "uncomment this line", "uncomment out this line"],
      label: "Uncomment",
      group,
      example: "uncomment this line",
      when: available,
      run: () =>
        withSelectionLines((line, bridge) => {
          const comment = commentFor(bridge);
          return line.replace(new RegExp(`^(\\s*)${escapeRegExp(comment)}\\s?`), "$1");
        }),
    },
    {
      id: "editor.indent",
      phrases: ["indent", "indent line", "indent this line"],
      label: "Indent",
      group,
      when: available,
      run: () => withSelectionLines((line, bridge) => `${indentFor(bridge)}${line}`),
    },
    {
      id: "editor.outdent",
      phrases: ["outdent", "unindent", "dedent"],
      label: "Outdent",
      group,
      when: available,
      run: () =>
        withSelectionLines((line, bridge) => {
          const indent = indentFor(bridge);
          if (line.startsWith(indent)) return line.slice(indent.length);
          return line.replace(/^[ \t]{1,2}/, "");
        }),
    },
    {
      id: "editor.moveLineUp",
      phrases: ["move line up", "move this line up"],
      label: "Move line up",
      group,
      when: available,
      run: () => {
        const bridge = bridgeOrFail();
        const text = bridge.getText();
        const line = lineNumberAt(text, bridge.getSelection().start);
        if (line <= 1) return;
        const start = offsetOfLine(text, line);
        const prevStart = offsetOfLine(text, line - 1);
        const prevEnd = lineEndAt(text, prevStart);
        const end = lineEndAt(text, start);
        const previous = text.slice(prevStart, prevEnd);
        const current = text.slice(start, end);
        bridge.replaceRange(prevStart, end, `${current}\n${previous}`);
        bridge.setSelection(prevStart, prevStart + current.length);
      },
    },
    {
      id: "editor.moveLineDown",
      phrases: ["move line down", "move this line down"],
      label: "Move line down",
      group,
      when: available,
      run: () => {
        const bridge = bridgeOrFail();
        const text = bridge.getText();
        const line = lineNumberAt(text, bridge.getSelection().start);
        const start = offsetOfLine(text, line);
        const end = lineEndAt(text, start);
        if (end >= text.length) return;
        const nextStart = end + 1;
        const nextEnd = lineEndAt(text, nextStart);
        const current = text.slice(start, end);
        const next = text.slice(nextStart, nextEnd);
        bridge.replaceRange(start, nextEnd, `${next}\n${current}`);
        bridge.setSelection(start + next.length + 1, start + next.length + 1 + current.length);
      },
    },
    {
      id: "editor.undo",
      phrases: ["undo", "undo that", "revert that"],
      label: "Undo",
      group,
      when: available,
      run: () => {
        const bridge = bridgeOrFail();
        // Native undo restores the range it replaced. Collapse it, otherwise a
        // following dictation replaces that whole range.
        const caret = bridge.getSelection().start;
        bridge.undo?.();
        bridge.setSelection(Math.min(caret, bridge.getText().length));
      },
    },
    {
      id: "editor.redo",
      phrases: ["redo", "redo that"],
      label: "Redo",
      group,
      when: available,
      run: () => {
        const bridge = bridgeOrFail();
        const caret = bridge.getSelection().start;
        bridge.redo?.();
        bridge.setSelection(Math.min(caret, bridge.getText().length));
      },
    },
  ];

  return commands;
}
