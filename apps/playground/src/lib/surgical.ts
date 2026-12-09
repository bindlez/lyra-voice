/**
 * The surgical layer.
 *
 * Speech is fuzzy; code is not. This module turns a spoken edit into exact text
 * edits before either one touches the buffer: line numbers, ranges, selections,
 * and whole-word renames. Anything it does not recognise falls back to plain
 * dictation at the cursor, which is the workflow's escape hatch.
 *
 * It is deliberately pure so the hard parts — offsets, indentation, ranges,
 * occurrence counts, and diffs — can be tested without a microphone.
 */

import {
  countLines,
  getLineText,
  lineNumberAt,
  offsetOfLine,
  parseNumberWords,
  parseOrdinal,
  smartInsert,
  type EditorSelection,
} from "@lyra/voice";

export interface TextEdit {
  from: number;
  to: number;
  text: string;
}

export interface SurgicalPlan {
  edits: TextEdit[];
  description: string;
  /** A target to select instead of editing, e.g. "select lines 3 through 5". */
  selection?: { start: number; end: number };
}

export interface SurgicalError {
  error: string;
}

export type SurgicalResult = SurgicalPlan | SurgicalError;

interface LineRange {
  start: number;
  end: number;
}

function isError(value: unknown): value is SurgicalError {
  return typeof value === "object" && value !== null && "error" in value;
}

function lineEndAt(text: string, offset: number): number {
  const end = text.indexOf("\n", offset);
  return end === -1 ? text.length : end;
}

function cleanWord(value: string): string {
  return value.replace(/^[`"']+|[`"']+$/g, "").trim();
}

function lineIndent(code: string, line: number): string {
  return /^[ \t]*/.exec(getLineText(code, line))?.[0] ?? "";
}

function indentPayload(payload: string, indent: string): string {
  // If the speaker already dictated indentation, respect it. Multi-line
  // payloads keep one consistent block indentation on every line.
  return payload
    .split("\n")
    .map((line) => (line && !/^[ \t]/.test(line) ? `${indent}${line}` : line))
    .join("\n");
}

/** A sentence that reads as a whole code line rather than a mid-line fragment. */
export function looksLikeCodeLine(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  if (/[;{}]$/.test(trimmed)) return true;
  if (/^(?:\/\/|\/\*|\*)/.test(trimmed)) return true;
  if (/^(?:await|yield|new|delete|typeof|void|async|throw)\b/.test(trimmed)) return true;
  // A call or index expression is a whole line at a line edge even without `;`.
  if (/[)\]]\s*$/.test(trimmed)) return true;
  return /^(?:if|else|for|while|switch|function|class|const|let|var|return|import|export|throw|try|catch|console\.|document\.|window\.|[A-Za-z_$][\w$]*\s*=)/.test(
    trimmed,
  );
}

/**
 * Code dictated at a line edge gets its own line, with the surrounding indentation.
 * Mid-line inserts stay literal and only gain spaces where needed.
 */
export function insertDictatedText(
  code: string,
  selection: EditorSelection,
  payload: string,
): string {
  if (selection.start !== selection.end) return payload;
  const at = selection.start;
  const start = code.lastIndexOf("\n", Math.max(0, at - 1)) + 1;
  const end = lineEndAt(code, at);
  if ((at === start || at === end) && looksLikeCodeLine(payload)) {
    const text = indentPayload(payload, lineIndent(code, lineNumberAt(code, at)));
    return at === start ? `${text}\n` : `\n${text}`;
  }
  return smartInsert(payload, code.slice(0, at), code.slice(at)).text;
}

function replaceLineBlock(code: string, range: LineRange, payload: string): TextEdit {
  const from = offsetOfLine(code, range.start);
  const to = lineEndAt(code, offsetOfLine(code, range.end));
  return { from, to, text: indentPayload(payload, lineIndent(code, range.start)) };
}

function insertLines(
  code: string,
  range: LineRange,
  where: "after" | "before",
  payload: string,
): TextEdit {
  const line = where === "after" ? range.end : range.start;
  const indent = lineIndent(code, line);
  const text = indentPayload(payload, indent);
  if (where === "after") {
    const at = lineEndAt(code, offsetOfLine(code, line));
    return { from: at, to: at, text: `\n${text}` };
  }
  const at = offsetOfLine(code, line);
  return { from: at, to: at, text: `${text}\n` };
}

function deleteLines(code: string, range: LineRange): TextEdit {
  let from = offsetOfLine(code, range.start);
  let to = lineEndAt(code, offsetOfLine(code, range.end));
  if (to < code.length) {
    // Take the newline with it so no blank line is left behind.
    to += 1;
  } else if (from > 0) {
    // The last line has no trailing newline; drop the one before it instead.
    from -= 1;
  }
  return { from, to, text: "" };
}

function parseLineNumber(raw: string, total: number): number | SurgicalError {
  const cleaned = cleanWord(raw);
  const numericOrdinal = /^(\d+)(?:st|nd|rd|th)$/i.exec(cleaned);
  const value =
    parseNumberWords(cleaned) ??
    (numericOrdinal ? Number(numericOrdinal[1]) : null) ??
    parseOrdinal(cleaned);
  if (value === null || value < 1) {
    return { error: `I need a line number, like “line 5”.` };
  }
  if (value > total) {
    return {
      error: `Line ${value} doesn't exist — this file has ${total} line${total === 1 ? "" : "s"}.`,
    };
  }
  return value;
}

function parseLineRange(raw: string, total: number): LineRange | SurgicalError {
  const cleaned = raw
    .trim()
    .replace(/[.,;:!?]+$/g, "")
    .replace(/\bthe\b/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return { error: "I need a line number, like “line 5”." };

  let parts = cleaned.split(/\s+(?:through|to|until)\s+/i);
  if (parts.length === 1) {
    // "5-7" is a range; "twenty-one" is one number, so only split on digits.
    if (/^\d+\s*[-–—]\s*\d+$/.test(cleaned)) parts = cleaned.split(/\s*[-–—]\s*/);
  }
  if (parts.length > 2 || parts.some((part) => !part.trim())) {
    return { error: "I couldn't read that line range." };
  }

  const start = parseLineNumber(parts[0]!, total);
  if (typeof start !== "number") return start;
  const end = parseLineNumber(parts[1] ?? parts[0]!, total);
  if (typeof end !== "number") return end;
  if (end < start) return { error: "That line range ends before it starts." };
  return { start, end };
}

/**
 * Split a line-edit body at the last separator that leaves a valid range. This
 * is what makes “change line 2 to 3 to …” a range instead of a payload.
 */
function parseLineEditBody(
  body: string,
  total: number,
): { range: LineRange; payload: string } | SurgicalError | null {
  const separators = [...body.matchAll(/\s+(?:to|with)\s+/gi)]
    .map((match) => ({ index: match.index ?? 0, length: match[0].length }))
    .sort((left, right) => right.index - left.index);

  let invalidRange: SurgicalError | null = null;
  for (const separator of separators) {
    const range = parseLineRange(body.slice(0, separator.index), total);
    if (isError(range)) {
      // A specific "line 99 doesn't exist" is more useful than a generic miss.
      if (!invalidRange || /(?:doesn't exist|range ends before|need a line number)/i.test(range.error)) {
        invalidRange = range;
      }
      continue;
    }
    const payload = body.slice(separator.index + separator.length).trim();
    if (!payload) return { error: "What should the new line say?" };
    return { range, payload };
  }
  return invalidRange;
}

function selectionLines(code: string, selection: EditorSelection): LineRange {
  const start = Math.min(selection.start, selection.end);
  const end = Math.max(selection.start, selection.end);
  return {
    start: lineNumberAt(code, start),
    end: lineNumberAt(code, end > start ? end - 1 : end),
  };
}

/** A word that can only be followed by a regex, never by a division. */
const REGEX_AFTER_WORD = new Set([
  "await",
  "case",
  "delete",
  "do",
  "else",
  "in",
  "instanceof",
  "new",
  "of",
  "return",
  "throw",
  "typeof",
  "void",
  "yield",
]);

/**
 * A slash starts a regex literal, not division, in expression position.
 *
 * This reads backwards from the slash instead of slicing the whole prefix: a
 * file with one division per line used to cost O(n²) here (370 ms at 2,000
 * lines), and it runs on the dictation path.
 */
function regexStartsAt(code: string, index: number): boolean {
  let cursor = index - 1;
  while (cursor >= 0 && /\s/.test(code[cursor]!)) cursor -= 1;
  if (cursor < 0) return true;
  const previous = code[cursor]!;
  // `total++ / 2` is division, not the start of a regex.
  if (
    (previous === "+" && code[cursor - 1] === "+") ||
    (previous === "-" && code[cursor - 1] === "-")
  ) {
    return false;
  }
  if (previous === ")") {
    // A regex can begin after an if/while/for header, while a call is divided.
    return /\b(?:if|while|for|with|switch|catch)\s*\([\s\S]*\)\s*$/.test(
      code.slice(0, cursor + 1),
    );
  }
  if (/[\w$\]\}"'`]/.test(previous)) {
    // Only the identifier immediately before the slash decides.
    let start = cursor;
    while (start >= 0 && /[\w$]/.test(code[start]!)) start -= 1;
    return REGEX_AFTER_WORD.has(code.slice(start + 1, cursor + 1));
  }
  return "([{=,:;!&|?+-*%^~<>".includes(previous);
}

function skipRegexLiteral(code: string, index: number, end: number): number {
  let cursor = index + 1;
  let inClass = false;
  while (cursor < end) {
    const char = code[cursor]!;
    if (char === "\\") {
      cursor += 2;
      continue;
    }
    if (char === "[") inClass = true;
    else if (char === "]") inClass = false;
    else if (char === "/" && !inClass) {
      cursor += 1;
      break;
    } else if (char === "\n" && !inClass) {
      break;
    }
    cursor += 1;
  }
  while (cursor < end && /[a-z]/i.test(code[cursor]!)) cursor += 1;
  return cursor;
}

/* ------------------------------------------------------------------ *
 * The names in a file
 * ------------------------------------------------------------------ */

/** Structure, never a name a speaker means. */
const NAME_KEYWORDS = new Set([
  "as",
  "async",
  "await",
  "break",
  "case",
  "catch",
  "class",
  "const",
  "continue",
  "debugger",
  "declare",
  "default",
  "delete",
  "do",
  "else",
  "enum",
  "export",
  "extends",
  "false",
  "finally",
  "for",
  "from",
  "function",
  "get",
  "if",
  "implements",
  "import",
  "in",
  "instanceof",
  "interface",
  "let",
  "namespace",
  "new",
  "null",
  "of",
  "private",
  "protected",
  "public",
  "readonly",
  "return",
  "set",
  "static",
  "super",
  "switch",
  "this",
  "throw",
  "true",
  "try",
  "type",
  "typeof",
  "undefined",
  "var",
  "void",
  "while",
  "with",
  "yield",
]);

export interface CodeName {
  word: string;
  /** 1-based line number. */
  line: number;
  /** 0-based column within its line. */
  column: number;
}

/**
 * Blank comment, string, regex and template *text* so only code is left. Every
 * offset and newline stays where it was, which is what makes the result usable
 * for line checks and name positions. A template's `${…}` is code, so it stays.
 */
export function maskNonCode(code: string): string {
  const out = code.split("");
  maskRange(code, out, 0, code.length);
  return out.join("");
}

/** Masks [from, to) in place; offsets and newlines never move. */
function maskRange(code: string, out: string[], from: number, to: number): void {
  let index = from;
  while (index < to) {
    const char = code[index]!;
    const next = code[index + 1];
    if (char === "/" && next === "/") {
      const newline = code.indexOf("\n", index + 2);
      const stop = newline === -1 || newline > to ? to : newline;
      blankRange(out, index, stop);
      index = stop;
      continue;
    }
    if (char === "/" && next === "*") {
      const close = code.indexOf("*/", index + 2);
      const stop = close === -1 || close + 2 > to ? to : close + 2;
      blankRange(out, index, stop);
      index = stop;
      continue;
    }
    if (char === "/" && regexStartsAt(code, index)) {
      const stop = Math.min(skipRegexLiteral(code, index, to), to);
      blankRange(out, index, stop);
      index = stop;
      continue;
    }
    if (char === "'" || char === '"') {
      const stop = Math.min(skipStringLiteral(code, index), to);
      blankRange(out, index, stop);
      index = stop;
      continue;
    }
    if (char === "`") {
      index = maskTemplateText(code, out, index, to);
      continue;
    }
    index += 1;
  }
}

function blankRange(out: string[], from: number, to: number): void {
  for (let index = from; index < to && index < out.length; index += 1) {
    if (out[index] !== "\n") out[index] = " ";
  }
}

/** Returns the index just past the closing quote, or the line break that ends it. */
function skipStringLiteral(code: string, index: number): number {
  const quote = code[index]!;
  let cursor = index + 1;
  while (cursor < code.length) {
    const char = code[cursor]!;
    if (char === "\\") {
      cursor += 2;
      continue;
    }
    if (char === quote) return cursor + 1;
    // An unterminated quote must not swallow the rest of the file.
    if (char === "\n") return cursor;
    cursor += 1;
  }
  return cursor;
}

/** Masks a template's text, leaving each `${…}` as the code it is. */
function maskTemplateText(code: string, out: string[], index: number, to: number): number {
  let cursor = index + 1;
  while (cursor < to) {
    const char = code[cursor]!;
    if (char === "\\") {
      out[cursor] = " ";
      if (cursor + 1 < to && code[cursor + 1] !== "\n") out[cursor + 1] = " ";
      cursor += 2;
      continue;
    }
    if (char === "`") return cursor + 1;
    if (char === "$" && code[cursor + 1] === "{") {
      // The sigil is syntax; the expression inside it is code, and any template
      // nested in it is masked by the same walk (rather than read as code).
      out[cursor] = " ";
      out[cursor + 1] = " ";
      const close = blockEnd(code, cursor + 1);
      const stop = close === -1 ? to : Math.min(close, to);
      maskRange(code, out, cursor + 2, Math.max(cursor + 2, stop - 1));
      cursor = stop;
      continue;
    }
    if (char !== "\n") out[cursor] = " ";
    cursor += 1;
  }
  return cursor;
}

/** 0-based line index for an offset, given where each line starts. */
function lineIndexAt(starts: number[], offset: number): number {
  let low = 0;
  let high = starts.length - 1;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (starts[mid]! <= offset) low = mid;
    else high = mid - 1;
  }
  return low;
}

/**
 * Every name a person could mean when they talk about this file, in reading
 * order: identifiers in code, never comment, string, regex or template text,
 * and never keywords, member names (`items.length`) or object keys.
 *
 * A rename behaves the same way, so a name listed here can actually be edited.
 */
export function codeNames(code: string): CodeName[] {
  const masked = maskNonCode(code);
  const starts = [0];
  for (let index = 0; index < masked.length; index += 1) {
    if (masked[index] === "\n") starts.push(index + 1);
  }

  const names: CodeName[] = [];
  for (const match of masked.matchAll(/[A-Za-z_$][\w$]*/g)) {
    const word = match[0];
    if (NAME_KEYWORDS.has(word)) continue;
    const at = match.index ?? 0;
    const end = at + word.length;
    const previous = previousNonSpace(masked, at);
    const member = previous >= 0 && masked[previous] === "." && masked[previous - 1] !== ".";
    if (member || isPropertyKey(masked, at, end) || isMethodKey(masked, at, end)) continue;
    const line = lineIndexAt(starts, at);
    names.push({ word, line: line + 1, column: at - starts[line]! });
  }
  return names;
}

/** Whether an occurrence sits inside a parameter/argument list. */
function parenDepthAt(code: string, index: number): number {
  let depth = 0;
  let lineComment = false;
  let blockComment = false;
  for (let cursor = 0; cursor < index; cursor += 1) {
    const char = code[cursor]!;
    const next = code[cursor + 1];
    if (lineComment) {
      if (char === "\n") lineComment = false;
      continue;
    }
    if (blockComment) {
      if (char === "*" && next === "/") {
        blockComment = false;
        cursor += 1;
      }
      continue;
    }
    if (char === "/" && next === "/") {
      lineComment = true;
      cursor += 1;
      continue;
    }
    if (char === "/" && next === "*") {
      blockComment = true;
      cursor += 1;
      continue;
    }
    if (char === "/" && regexStartsAt(code, cursor)) {
      cursor = skipRegexLiteral(code, cursor, index) - 1;
      continue;
    }
    if (char === "'" || char === '"' || char === "`") {
      const quote = char;
      cursor += 1;
      while (cursor < index) {
        if (code[cursor] === "\\") {
          cursor += 2;
          continue;
        }
        if (code[cursor] === quote) break;
        cursor += 1;
      }
      continue;
    }
    if (char === "(") depth += 1;
    else if (char === ")") depth = Math.max(0, depth - 1);
  }
  return depth;
}

/** Skip a template's literal text but scan the code inside each `${…}`. */
function skipTemplate(
  code: string,
  index: number,
  end: number,
  word: string,
  found: Array<{ from: number; to: number }>,
  includeMembers: boolean,
): number {
  let cursor = index + 1;
  while (cursor < end) {
    const char = code[cursor]!;
    if (char === "\\") {
      cursor += 2;
      continue;
    }
    if (char === "`") return cursor + 1;
    if (char === "$" && code[cursor + 1] === "{") {
      const close = blockEnd(code, cursor + 1);
      if (close === -1) return end;
      found.push(...findCodeWord(code, word, cursor + 2, close - 1, includeMembers));
      cursor = close;
      continue;
    }
    cursor += 1;
  }
  return end;
}

function previousNonSpace(code: string, index: number): number {
  let cursor = index - 1;
  while (cursor >= 0 && /\s/.test(code[cursor]!)) cursor -= 1;
  return cursor;
}

function isPropertyKey(code: string, start: number, endOfWord: number): boolean {
  let next = endOfWord;
  while (/\s/.test(code[next] ?? "")) next += 1;
  if (code[next] !== ":") return false;
  const previous = previousNonSpace(code, start);
  if (previous < 0) return true;
  const char = code[previous]!;
  // A ternary's colon is not a property separator. A label or object key is.
  if (char === "?" || char === ":") return false;
  return char === "{" || char === "," || char === ";" || char === "}";
}

/** `name(...) {` at property position is a method key, not a variable use. */
function isMethodKey(code: string, start: number, endOfWord: number): boolean {
  let next = endOfWord;
  while (/\s/.test(code[next] ?? "")) next += 1;
  if (code[next] !== "(") return false;
  const close = matchingParen(code, next);
  if (close === -1) return false;
  let cursor = close + 1;
  while (/\s/.test(code[cursor] ?? "")) cursor += 1;
  if (code[cursor] === ":") {
    const body = code.indexOf("{", cursor);
    if (body === -1 || /[;\n]/.test(code.slice(cursor, body))) return false;
    cursor = body;
  }
  if (code[cursor] !== "{") return false;
  const lineStart = code.lastIndexOf("\n", start - 1) + 1;
  const prefix = code.slice(lineStart, start).trim();
  return (
    !prefix ||
    /^(?:(?:async|static|get|set|public|private|protected|readonly|\*)\s*)*$/.test(prefix) ||
    /[{};,]$/.test(prefix)
  );
}

/**
 * Whole-word occurrences in code, not in comments, string text, regex literals,
 * property keys, or property accesses. Template expressions are code, so
 * `total` in `` `sum: ${total}` `` is renamed while the label stays put.
 */
function findCodeWord(
  code: string,
  word: string,
  from = 0,
  to = code.length,
  includeMembers = false,
): Array<{ from: number; to: number }> {
  const found: Array<{ from: number; to: number }> = [];
  const end = Math.min(to, code.length);
  let index = Math.max(0, from);
  while (index < end) {
    const char = code[index]!;
    const next = code[index + 1];
    if (char === "/" && next === "/") {
      const newline = code.indexOf("\n", index + 2);
      index = newline === -1 || newline > end ? end : newline + 1;
      continue;
    }
    if (char === "/" && next === "*") {
      const close = code.indexOf("*/", index + 2);
      index = close === -1 || close + 2 > end ? end : close + 2;
      continue;
    }
    if (char === "/" && regexStartsAt(code, index)) {
      index = skipRegexLiteral(code, index, end);
      continue;
    }
    if (char === "`") {
      index = skipTemplate(code, index, end, word, found, includeMembers);
      continue;
    }
    if (char === "'" || char === '"') {
      const quote = char;
      index += 1;
      while (index < end) {
        if (code[index] === "\\") {
          index += 2;
          continue;
        }
        if (code[index] === quote) {
          index += 1;
          break;
        }
        index += 1;
      }
      continue;
    }
    const before = index === 0 ? "" : code[index - 1]!;
    const after = code[index + word.length] ?? "";
    if (
      code.startsWith(word, index) &&
      !/[\w$]/.test(before) &&
      !/[\w$]/.test(after)
    ) {
      const previous = previousNonSpace(code, index);
      const propertyAccess =
        previous >= 0 && code[previous] === "." && code[previous - 1] !== ".";
      const member =
        !includeMembers &&
        (propertyAccess ||
          isPropertyKey(code, index, index + word.length) ||
          isMethodKey(code, index, index + word.length));
      if (!member) {
        found.push({ from: index, to: index + word.length });
      }
      index += word.length;
      continue;
    }
    index += 1;
  }
  return found;
}

/**
 * Rename a real identifier everywhere the parser considers code: not in
 * comments, strings, regexes, property keys or property accesses. Used by the
 * deterministic follow-up before the model is ever asked.
 */
export function renameCodeWord(code: string, from: string, to: string): string | null {
  if (!from || from === to) return null;
  const occurrences = findCodeWord(code, from);
  if (!occurrences.length) return null;
  let next = code;
  for (const occurrence of [...occurrences].reverse()) {
    next = `${next.slice(0, occurrence.from)}${to}${next.slice(occurrence.to)}`;
  }
  return next;
}

/**
 * The declaration for `name`, through its matching brace and a directly
 * following one-line console.log sample. Used to keep an edited build
 * addressable for a follow-up instead of falling back to an older function.
 */
export function functionBlock(code: string, name: string): string | null {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = new RegExp(`\\b(?:async\\s+)?function\\s+${escaped}\\s*\\(`).exec(code);
  if (!match) return null;
  // The body brace comes after the parameter list; a destructured parameter
  // has its own braces before it, so reuse the parser's body finder.
  const open = functionBodyAfterParens(code, match.index);
  if (open === -1) return null;
  const close = blockEnd(code, open);
  if (close === -1) return null;
  let end = close;
  // Build recipes put their proof directly after the function. Including it in
  // the remembered block lets a follow-up replace both, not leave a stale call.
  const sample = /^\s*console\.log\([^\n]*\)\s*;?\s*\n?/.exec(code.slice(close));
  if (sample) end = close + sample[0].length;
  return code.slice(match.index, end).trim();
}

/** Match braces while ignoring quotes, template strings, and comments. */
function blockEnd(code: string, open: number): number {
  let depth = 0;
  let quote: string | null = null;
  let lineComment = false;
  let blockComment = false;
  for (let index = open; index < code.length; index += 1) {
    const char = code[index]!;
    const next = code[index + 1];
    if (lineComment) {
      if (char === "\n") lineComment = false;
      continue;
    }
    if (blockComment) {
      if (char === "*" && next === "/") {
        blockComment = false;
        index += 1;
      }
      continue;
    }
    if (quote) {
      if (char === "\\") {
        index += 1;
        continue;
      }
      if (char === quote) quote = null;
      continue;
    }
    if (char === "/" && next === "/") {
      lineComment = true;
      index += 1;
      continue;
    }
    if (char === "/" && next === "*") {
      blockComment = true;
      index += 1;
      continue;
    }
    if (char === "/" && regexStartsAt(code, index)) {
      index = skipRegexLiteral(code, index, code.length) - 1;
      continue;
    }
    if (char === "'" || char === '"' || char === "`") {
      quote = char;
      continue;
    }
    if (char === "{") depth += 1;
    else if (char === "}") {
      depth -= 1;
      if (depth === 0) return index + 1;
    }
  }
  return -1;
}

function matchingParen(code: string, open: number): number {
  let depth = 0;
  let quote: string | null = null;
  let lineComment = false;
  let blockComment = false;
  for (let index = open; index < code.length; index += 1) {
    const char = code[index]!;
    const next = code[index + 1];
    if (lineComment) {
      if (char === "\n") lineComment = false;
      continue;
    }
    if (blockComment) {
      if (char === "*" && next === "/") {
        blockComment = false;
        index += 1;
      }
      continue;
    }
    if (quote) {
      if (char === "\\") {
        index += 1;
        continue;
      }
      if (char === quote) quote = null;
      continue;
    }
    if (char === "/" && next === "/") {
      lineComment = true;
      index += 1;
      continue;
    }
    if (char === "/" && next === "*") {
      blockComment = true;
      index += 1;
      continue;
    }
    if (char === "/" && regexStartsAt(code, index)) {
      index = skipRegexLiteral(code, index, code.length) - 1;
      continue;
    }
    if (char === "'" || char === '"' || char === "`") {
      quote = char;
      continue;
    }
    if (char === "(") depth += 1;
    else if (char === ")") {
      depth -= 1;
      if (depth === 0) return index;
    }
  }
  return -1;
}

/** The opening brace of a function/method body, after its balanced parameters. */
function functionBodyAfterParens(code: string, from: number): number {
  const open = code.indexOf("(", from);
  if (open === -1 || open - from > 240) return -1;
  const close = matchingParen(code, open);
  if (close === -1) return -1;
  let cursor = close + 1;
  while (/\s/.test(code[cursor] ?? "")) cursor += 1;
  if (code[cursor] === "{") return cursor;
  if (code[cursor] === ":") {
    const body = code.indexOf("{", cursor);
    if (body === -1) return -1;
    // A simple TypeScript return type, not a brace on the next statement.
    if (!/[;\n]/.test(code.slice(cursor, body))) return body;
  }
  return -1;
}

function arrowBodyAfter(code: string, from: number): number {
  const arrow = code.indexOf("=>", from);
  if (arrow === -1 || arrow - from > 240) return -1;
  if (/[;{}]/.test(code.slice(from, arrow))) return -1;
  let cursor = arrow + 2;
  while (/\s/.test(code[cursor] ?? "")) cursor += 1;
  return code[cursor] === "{" ? cursor : -1;
}

/**
 * Resolve a scope to the body of its declaration, not the first place the name
 * appears. A call before the declaration, a destructured parameter, and a nested
 * function are all common ways to pick the wrong brace.
 */
function scopeBodyOpen(code: string, occurrence: { from: number; to: number }): number {
  const before = code.slice(0, occurrence.from);
  const after = code.slice(occurrence.to);

  if (/(?:^|[^\w$])function\*?\s*$/.test(before)) {
    return functionBodyAfterParens(code, occurrence.to);
  }
  if (/(?:^|[^\w$])class\s*$/.test(before)) {
    return code.indexOf("{", occurrence.to);
  }

  const assignment = /^\s*=\s*([\s\S]{0,240})/.exec(after);
  if (assignment && parenDepthAt(code, occurrence.from) === 0) {
    const rest = assignment[1]!;
    if (/^(?:async\s+)?function\b/.test(rest)) {
      return functionBodyAfterParens(code, occurrence.to);
    }
    if (/^(?:async\s+)?(?:\([\s\S]*?\)|[A-Za-z_$][\w$]*)\s*=>/.test(rest)) {
      return arrowBodyAfter(code, occurrence.to);
    }
  }

  // A method/property definition: name(...) { ... }. Require the name to start
  // a property or statement, so a call inside `if (first())` is not a scope.
  if (after.trimStart().startsWith("(")) {
    const lineStart = code.lastIndexOf("\n", occurrence.from - 1) + 1;
    const prefix = code.slice(lineStart, occurrence.from).trim();
    const methodish =
      !prefix ||
      /^(?:(?:async|static|get|set|public|private|protected|readonly|\*)\s*)*$/.test(prefix) ||
      /[{};,]$/.test(prefix);
    if (methodish) return functionBodyAfterParens(code, occurrence.to);
  }

  return -1;
}

function scopeBlock(code: string, scope: string): { start: number; end: number } | SurgicalError {
  for (const occurrence of findCodeWord(code, scope, 0, code.length, true)) {
    const open = scopeBodyOpen(code, occurrence);
    if (open === -1) continue;
    const end = blockEnd(code, open);
    if (end > open) return { start: occurrence.from, end };
  }
  return { error: `I couldn't find a block for “${scope}”.` };
}

function lineEdits(
  code: string,
  range: LineRange,
  change: (line: string, start: number) => TextEdit | null,
): TextEdit[] {
  const edits: TextEdit[] = [];
  for (let line = range.start; line <= range.end; line += 1) {
    const start = offsetOfLine(code, line);
    const edit = change(getLineText(code, line), start);
    if (edit) edits.push(edit);
  }
  return edits;
}

function lineLabel(range: LineRange): string {
  return range.start === range.end ? `line ${range.start}` : `lines ${range.start}–${range.end}`;
}

/**
 * Parse one spoken instruction.
 *
 * Returns `null` when the sentence is ordinary code to insert at the cursor.
 * A recognised but impossible edit (a missing line, an unknown identifier)
 * returns an error so the app can say why it changed nothing.
 */
export function parseSurgicalInstruction(
  instruction: string,
  code: string,
  selection: EditorSelection,
): SurgicalResult | null {
  const text = instruction.trim();
  if (!text) return null;
  const total = countLines(code);
  const current = selectionLines(code, selection);

  // “replace this with …” / “replace the selection with …” wins before any
  // word-based interpretation: the person has already aimed at an exact range.
  const replaceSelection =
    /^(?:replace|change|set)\s+(?:the\s+)?(?:selection|selected text|selection text|this|that)\s+(?:with|to)\s+([\s\S]+)$/i.exec(
      text,
    );
  if (replaceSelection) {
    return {
      edits: [{ from: selection.start, to: selection.end, text: replaceSelection[1]!.trim() }],
      description: "Replace the selection",
    };
  }

  const scopedLine =
    /^(?:change|set|update|replace)\s+(?:the\s+)?line\s+(\d+)\s+(?:of|in)\s+(?:the\s+)?([A-Za-z_$][\w$]*)\s+(?:to|with)\s+([\s\S]+)$/i.exec(
      text,
    );
  if (scopedLine) {
    const name = scopedLine[2]!;
    const block = scopeBlock(code, name);
    if (isError(block)) return block;
    const blockCode = code.slice(block.start, block.end);
    const local = parseLineNumber(scopedLine[1]!, countLines(blockCode));
    if (typeof local !== "number") return local;
    const payload = scopedLine[3]!.trim();
    if (!payload) return { error: "What should the new line say?" };
    const edit = replaceLineBlock(blockCode, { start: local, end: local }, payload);
    return {
      edits: [{ from: block.start + edit.from, to: block.start + edit.to, text: edit.text }],
      description: `Change line ${local} of ${name}`,
    };
  }

  const replaceCurrentLine =
    /^(?:replace|change|set)\s+(?:the\s+)?(?:this|current|that|the current)?\s*line\s+(?:with|to)\s+([\s\S]+)$/i.exec(
      text,
    );
  if (replaceCurrentLine) {
    return {
      edits: [
        replaceLineBlock(
          code,
          { start: current.start, end: current.end },
          replaceCurrentLine[1]!.trim(),
        ),
      ],
      description: `Replace ${lineLabel(current)}`,
    };
  }

  const replaceOrdinalLine =
    /^(?:replace|change|set)\s+(?:the\s+)?([A-Za-z]+|\d+(?:st|nd|rd|th))\s+line\s+(?:with|to)\s+([\s\S]+)$/i.exec(
      text,
    );
  if (replaceOrdinalLine) {
    const line = parseLineNumber(replaceOrdinalLine[1]!, total);
    if (typeof line !== "number") return line;
    return {
      edits: [replaceLineBlock(code, { start: line, end: line }, replaceOrdinalLine[2]!.trim())],
      description: `Replace line ${line}`,
    };
  }

  const replaceLines = /^replace\s+(?:the\s+)?(?:line|lines)\s+([\s\S]+)$/i.exec(text);
  if (replaceLines) {
    const parsed = parseLineEditBody(replaceLines[1]!, total);
    if (!parsed) return { error: "I couldn't read that line range." };
    if (isError(parsed)) return parsed;
    return {
      edits: [replaceLineBlock(code, parsed.range, parsed.payload)],
      description: `Replace ${lineLabel(parsed.range)}`,
    };
  }

  const changeLine =
    /^(?:change|set|make|update|rewrite)\s+(?:the\s+)?(?:line|lines)\s+([\s\S]+)$/i.exec(text);
  if (changeLine) {
    const parsed = parseLineEditBody(changeLine[1]!, total);
    if (!parsed) return { error: "I couldn't read that line range." };
    if (isError(parsed)) return parsed;
    return {
      edits: [replaceLineBlock(code, parsed.range, parsed.payload)],
      description: `Replace ${lineLabel(parsed.range)}`,
    };
  }

  const bareInsertLine =
    /^(?:insert|add)\s+(?:a\s+)?(?:line\s+)?(?:after|before)\s+(?:the\s+)?line\s+\S+?[,:]?$/i.exec(text);
  if (bareInsertLine) return { error: "What should the new line say?" };

  const insertLine =
    /^(?:insert|add)\s+(?:a\s+)?(?:line\s+)?(after|before)\s+(?:the\s+)?line\s+(\S+?)[,:]?\s+([\s\S]+)$/i.exec(
      text,
    );
  const afterThenInsert =
    /^(?:after|before)\s+(?:the\s+)?line\s+(\S+?)[,:]?\s+(?:add|insert)\s+(?:a\s+)?line[:\s]+([\s\S]+)$/i.exec(
      text,
    );
  if (insertLine || afterThenInsert) {
    const where: "after" | "before" = insertLine
      ? (insertLine[1]!.toLowerCase() as "after" | "before")
      : afterThenInsert![0]!.toLowerCase().startsWith("before")
        ? "before"
        : "after";
    const lineRaw = insertLine?.[2] ?? afterThenInsert?.[1] ?? "";
    const payload = (insertLine?.[3] ?? afterThenInsert?.[2] ?? "")
      .replace(/^with\s+/i, "")
      .trim();
    const parsed = parseLineNumber(lineRaw, total);
    if (typeof parsed !== "number") return parsed;
    if (!payload) return { error: "What should the new line say?" };
    return {
      edits: [insertLines(code, { start: parsed, end: parsed }, where, payload)],
      description: `Insert ${where} line ${parsed}`,
    };
  }

  const removeComment =
    /^(?:remove|delete|drop)\s+(?:the\s+)?comment(?:\s+(?:on|in)\s+(?:line\s+)?(\S+))?$/i.exec(text);
  if (removeComment) {
    const range = removeComment[1] ? parseLineRange(removeComment[1], total) : current;
    if (isError(range)) return range;
    const edits = lineEdits(code, range, (line, start) => {
      const indent = /^[ \t]*/.exec(line)?.[0] ?? "";
      const body = line.slice(indent.length);
      if (!body.startsWith("//")) return null;
      const prefix = body.startsWith("// ") ? 3 : 2;
      return { from: start + indent.length, to: start + indent.length + prefix, text: "" };
    });
    if (!edits.length) {
      return { error: `There is no comment in ${lineLabel(range)} to remove.` };
    }
    return { edits, description: `Remove ${lineLabel(range)} comment` };
  }

  const deleteRequest = /^(?:delete|remove|drop)\s+(?:the\s+)?(?:line|lines)\s+(.+)$/i.exec(text);
  if (deleteRequest) {
    const range = parseLineRange(deleteRequest[1]!, total);
    if (isError(range)) return range;
    return {
      edits: [deleteLines(code, range)],
      description: `Delete ${lineLabel(range)}`,
    };
  }

  const selectRequest = /^select\s+(?:the\s+)?(?:line|lines)\s+(.+)$/i.exec(text);
  if (selectRequest) {
    const range = parseLineRange(selectRequest[1]!, total);
    if (isError(range)) return range;
    return {
      edits: [],
      description: `Select ${lineLabel(range)}`,
      selection: {
        start: offsetOfLine(code, range.start),
        end: lineEndAt(code, offsetOfLine(code, range.end)),
      },
    };
  }

  const commentRequest = /^(comment(?:\s+out)?|uncomment)\s+(?:the\s+)?(?:line|lines)\s+(.+)$/i.exec(text);
  if (commentRequest) {
    const action = commentRequest[1]!.toLowerCase().startsWith("un") ? "uncomment" : "comment";
    const range = parseLineRange(commentRequest[2]!, total);
    if (isError(range)) return range;
    const edits = lineEdits(code, range, (line, start) => {
      const indent = /^[ \t]*/.exec(line)?.[0] ?? "";
      const body = line.slice(indent.length);
      if (!body.trim()) return null;
      if (action === "comment") {
        return body.startsWith("//") ? null : { from: start + indent.length, to: start + indent.length, text: "// " };
      }
      if (!body.startsWith("//")) return null;
      const prefix = body.startsWith("// ") ? 3 : 2;
      return { from: start + indent.length, to: start + indent.length + prefix, text: "" };
    });
    if (!edits.length) {
      return { error: `Nothing in ${lineLabel(range)} can be ${action === "comment" ? "commented" : "uncommented"}.` };
    }
    return { edits, description: `${action === "comment" ? "Comment" : "Uncomment"} ${lineLabel(range)}` };
  }

  const rename =
    /^(?:rename|replace|change)\s+(?:the\s+)?(?:word\s+|variable\s+|function\s+)?([A-Za-z_$][\w$]*)\s+(?:with|to)\s+([A-Za-z_$][\w$]*)(?:\s+(?:in|inside)\s+([A-Za-z_$][\w$]*))?$/i.exec(
      text,
    );
  if (rename) {
    const fromWord = cleanWord(rename[1]!);
    const toWord = cleanWord(rename[2]!);
    const scope = rename[3];
    const scopeRange = scope ? scopeBlock(code, scope) : null;
    if (scopeRange && isError(scopeRange)) return scopeRange;
    const occurrences = findCodeWord(code, fromWord, scopeRange?.start ?? 0, scopeRange?.end ?? code.length);
    if (!occurrences.length) {
      return {
        error: `I couldn't find “${fromWord}”${scope ? ` in ${scope}` : " in the file"}.`,
      };
    }
    return {
      edits: occurrences.map((occurrence) => ({
        from: occurrence.from,
        to: occurrence.to,
        text: toWord,
      })),
      description: `Rename ${fromWord} → ${toWord} · ${occurrences.length} use${occurrences.length === 1 ? "" : "s"}${
        scope ? ` in ${scope}` : ""
      }`,
    };
  }

  const appendEnd =
    /^(?:append|add)\s+([\s\S]+?)\s+(?:to|at)\s+the\s+end(?:\s+of\s+(?:the\s+)?(?:file|code|program))?$/i.exec(
      text,
    );
  const appendToEnd = /^(?:append|add)\s+(?:this\s+)?(?:to|at)\s+the\s+end[:\s]+([\s\S]+)$/i.exec(text);
  const appendShort = /^append\s+([\s\S]+)$/i.exec(text);
  if (appendEnd || appendToEnd || appendShort) {
    const payload = (appendEnd?.[1] ?? appendToEnd?.[1] ?? appendShort?.[1] ?? "").trim();
    const missing =
      !payload ||
      /^(?:this|that|it|these|those|the following)$/i.test(payload) ||
      /^(?:to|at)\s+the\s+(?:end|top|beginning|begin)(?:\s+of\s+(?:the\s+)?(?:file|code|program))?$/i.test(
        payload,
      );
    if (missing) {
      return { error: "What should I append?" };
    }
    const separator = code.length && !code.endsWith("\n") ? "\n" : "";
    return {
      edits: [{ from: code.length, to: code.length, text: `${separator}${payload}` }],
      description: "Append to the file",
    };
  }

  const prependEnd =
    /^(?:prepend|add)\s+([\s\S]+?)\s+(?:to|at)\s+the\s+(?:top|beginning|begin)(?:\s+of\s+(?:the\s+)?(?:file|code|program))?$/i.exec(
      text,
    );
  const prependTo =
    /^(?:prepend|add)\s+(?:this\s+)?(?:to|at)\s+the\s+(?:top|beginning|begin)[:\s]+([\s\S]+)$/i.exec(text);
  const prependShort = /^prepend\s+([\s\S]+)$/i.exec(text);
  if (prependEnd || prependTo || prependShort) {
    const payload = (prependEnd?.[1] ?? prependTo?.[1] ?? prependShort?.[1] ?? "").trim();
    const missing =
      !payload ||
      /^(?:this|that|it|these|those|the following)$/i.test(payload) ||
      /^(?:to|at)\s+the\s+(?:end|top|beginning|begin)(?:\s+of\s+(?:the\s+)?(?:file|code|program))?$/i.test(
        payload,
      );
    if (missing) {
      return { error: "What should I prepend?" };
    }
    return {
      edits: [{ from: 0, to: 0, text: `${payload}${code.length ? "\n" : ""}` }],
      description: "Prepend to the file",
    };
  }

  if (
    /^(?:append|add|prepend)\s+(?:this|that|it|these|those)?\s*(?:to|at)\s+the\s+(?:end|top|beginning|begin)(?:\s+of\s+(?:the\s+)?(?:file|code|program))?$/i.test(
      text,
    )
  ) {
    return { error: "What should I add?" };
  }

  const explicitInsert = /^(?:insert|type|dictate|add)\s+([\s\S]+)$/i.exec(text);
  if (explicitInsert) {
    const payload = explicitInsert[1]!.trim();
    if (!payload) return { error: "What should I insert?" };
    return {
      edits: [
        {
          from: selection.start,
          to: selection.end,
          text: insertDictatedText(code, selection, payload),
        },
      ],
      description: "Insert at the cursor",
    };
  }

  return null;
}

/** The resulting text for a plan; useful for previews and tests. */
export function applyPlan(code: string, plan: SurgicalPlan): string {
  let next = code;
  for (const edit of [...plan.edits].sort((left, right) => right.from - left.from)) {
    next = next.slice(0, edit.from) + edit.text + next.slice(edit.to);
  }
  return next;
}

/* ------------------------------------------------------------------ *
 * A small line diff
 * ------------------------------------------------------------------ */

export type DiffKind = "context" | "add" | "remove" | "gap";

export interface DiffLine {
  kind: DiffKind;
  text: string;
  beforeLine?: number;
  afterLine?: number;
}

export interface LineDiff {
  lines: DiffLine[];
  added: number;
  removed: number;
  /** Line numbers in the `after` text that contain additions or edits. */
  addedLines: number[];
  changed: boolean;
}

interface RawOp {
  kind: "context" | "add" | "remove";
  text: string;
  beforeLine: number;
  afterLine: number;
}

function rawDiff(before: string[], after: string[]): RawOp[] {
  const ops: RawOp[] = [];
  const prefix: string[] = [];
  const suffix: string[] = [];
  let start = 0;
  while (start < before.length && start < after.length && before[start] === after[start]) {
    prefix.push(before[start]!);
    start += 1;
  }
  let endBefore = before.length - 1;
  let endAfter = after.length - 1;
  while (endBefore >= start && endAfter >= start && before[endBefore] === after[endAfter]) {
    suffix.unshift(before[endBefore]!);
    endBefore -= 1;
    endAfter -= 1;
  }

  const middleBefore = before.slice(start, endBefore + 1);
  const middleAfter = after.slice(start, endAfter + 1);
  const beforeLine = (index: number) => index + 1;
  const afterLine = (index: number) => index + 1;

  for (const [index, text] of prefix.entries()) {
    ops.push({ kind: "context", text, beforeLine: beforeLine(index), afterLine: afterLine(index) });
  }

  if (middleBefore.length * middleAfter.length > 400_000) {
    // A huge rewrite: don't freeze the tab trying to be clever in the card.
    for (const [index, text] of middleBefore.entries()) {
      ops.push({ kind: "remove", text, beforeLine: beforeLine(start + index), afterLine: 0 });
    }
    for (const [index, text] of middleAfter.entries()) {
      ops.push({ kind: "add", text, beforeLine: 0, afterLine: afterLine(start + index) });
    }
  } else {
    const rows = middleBefore.length + 1;
    const columns = middleAfter.length + 1;
    const lcs: number[][] = Array.from({ length: rows }, () => new Array<number>(columns).fill(0));
    for (let i = middleBefore.length - 1; i >= 0; i -= 1) {
      for (let j = middleAfter.length - 1; j >= 0; j -= 1) {
        lcs[i]![j] =
          middleBefore[i] === middleAfter[j]
            ? (lcs[i + 1]?.[j + 1] ?? 0) + 1
            : Math.max(lcs[i + 1]?.[j] ?? 0, lcs[i]?.[j + 1] ?? 0);
      }
    }
    let i = 0;
    let j = 0;
    while (i < middleBefore.length && j < middleAfter.length) {
      if (middleBefore[i] === middleAfter[j]) {
        ops.push({
          kind: "context",
          text: middleBefore[i]!,
          beforeLine: beforeLine(start + i),
          afterLine: afterLine(start + j),
        });
        i += 1;
        j += 1;
      } else if ((lcs[i + 1]?.[j] ?? 0) >= (lcs[i]?.[j + 1] ?? 0)) {
        ops.push({ kind: "remove", text: middleBefore[i]!, beforeLine: beforeLine(start + i), afterLine: 0 });
        i += 1;
      } else {
        ops.push({ kind: "add", text: middleAfter[j]!, beforeLine: 0, afterLine: afterLine(start + j) });
        j += 1;
      }
    }
    while (i < middleBefore.length) {
      ops.push({ kind: "remove", text: middleBefore[i]!, beforeLine: beforeLine(start + i), afterLine: 0 });
      i += 1;
    }
    while (j < middleAfter.length) {
      ops.push({ kind: "add", text: middleAfter[j]!, beforeLine: 0, afterLine: afterLine(start + j) });
      j += 1;
    }
  }

  for (const [index, text] of suffix.entries()) {
    const offsetBefore = endBefore + 1 + index;
    const offsetAfter = endAfter + 1 + index;
    ops.push({
      kind: "context",
      text,
      beforeLine: beforeLine(offsetBefore),
      afterLine: afterLine(offsetAfter),
    });
  }

  return ops;
}

function withHunks(ops: RawOp[]): DiffLine[] {
  const changedIndexes = ops
    .map((op, index) => (op.kind === "context" ? -1 : index))
    .filter((index) => index >= 0);
  if (!changedIndexes.length) return [];

  const show = new Set<number>();
  for (const index of changedIndexes) {
    for (let offset = Math.max(0, index - 2); offset <= Math.min(ops.length - 1, index + 2); offset += 1) {
      show.add(offset);
    }
  }

  const lines: DiffLine[] = [];
  let previous = -1;
  for (let index = 0; index < ops.length; index += 1) {
    if (!show.has(index)) continue;
    if (previous >= 0 && index > previous + 1) {
      lines.push({ kind: "gap", text: "" });
    }
    const op = ops[index]!;
    lines.push({
      kind: op.kind,
      text: op.text,
      ...(op.beforeLine ? { beforeLine: op.beforeLine } : {}),
      ...(op.afterLine ? { afterLine: op.afterLine } : {}),
    });
    previous = index;
  }
  return lines;
}

export function diffCode(before: string, after: string): LineDiff {
  if (before === after) {
    return { lines: [], added: 0, removed: 0, addedLines: [], changed: false };
  }
  const ops = rawDiff(before.split("\n"), after.split("\n"));
  const added = ops.filter((op) => op.kind === "add").length;
  const removed = ops.filter((op) => op.kind === "remove").length;
  const addedLines = [...new Set(ops.filter((op) => op.kind === "add").map((op) => op.afterLine))];
  return {
    lines: withHunks(ops),
    added,
    removed,
    addedLines,
    changed: true,
  };
}

export interface ReviewHunk {
  id: string;
  /** 0-based line in `before` where this change starts. */
  beforeStart: number;
  /** Lines removed from `before`. */
  beforeCount: number;
  /** Replacement lines for this hunk. */
  afterLines: string[];
  /** The changed lines, for a compact per-hunk review. */
  lines: DiffLine[];
}

/** Stable identity for one changed line inside a hunk. */
export function reviewLineKey(hunk: ReviewHunk, index: number): string {
  return `${hunk.id}:${index}`;
}

export interface ReviewAddedLine {
  line: DiffLine;
  /** Index in the hunk's full line list. */
  index: number;
  key: string;
}

/** The added lines in a hunk, with the identity the review uses for them. */
export function reviewAddedLines(hunk: ReviewHunk): ReviewAddedLine[] {
  return hunk.lines.flatMap((line, index) =>
    line.kind === "add" ? [{ line, index, key: reviewLineKey(hunk, index) }] : [],
  );
}

export interface ReviewSelection {
  hunks: string[];
  excludedLines?: string[];
}

/** A stable content/address id: re-running the same diff must reuse it. */
function hunkId(beforeStart: number, beforeCount: number, afterLines: string[]): string {
  const payload = `${beforeStart}:${beforeCount}:${afterLines.join("\n")}`;
  let hash = 2166136261;
  for (let index = 0; index < payload.length; index += 1) {
    hash ^= payload.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return `hunk-${beforeStart}-${beforeCount}-${(hash >>> 0).toString(36)}`;
}

/**
 * Split a diff into independently acceptable hunks. Consecutive removed and
 * added lines belong to one hunk; an unchanged line starts a new one.
 */
export function reviewHunks(before: string, after: string): ReviewHunk[] {
  if (before === after) return [];
  const ops = rawDiff(before.split("\n"), after.split("\n"));
  const hunks: ReviewHunk[] = [];
  let cursor = 0;
  let group: RawOp[] | null = null;
  let groupStart = 0;

  const flush = () => {
    if (!group) return;
    const lines: DiffLine[] = group.map((op) => ({
      kind: op.kind,
      text: op.text,
      ...(op.beforeLine ? { beforeLine: op.beforeLine } : {}),
      ...(op.afterLine ? { afterLine: op.afterLine } : {}),
    }));
    const beforeCount = group.filter((op) => op.kind === "remove").length;
    const afterLines = group.filter((op) => op.kind === "add").map((op) => op.text);
    hunks.push({
      id: hunkId(groupStart, beforeCount, afterLines),
      beforeStart: groupStart,
      beforeCount,
      afterLines,
      lines,
    });
    group = null;
  };

  for (const op of ops) {
    if (op.kind === "context") {
      flush();
      cursor += 1;
      continue;
    }
    if (!group) {
      groupStart = cursor;
      group = [];
    }
    group.push(op);
    if (op.kind === "remove") cursor += 1;
  }
  flush();
  return hunks;
}

/** Rebuild the file with only the chosen hunks. */
export function applyReviewHunks(
  before: string,
  hunks: ReviewHunk[],
  selected: Iterable<string>,
  excludedLines: Iterable<string> = [],
): string {
  const keep = new Set(selected);
  const dropLine = new Set(excludedLines);
  const lines = before.split("\n");
  const result: string[] = [];
  let cursor = 0;
  for (const hunk of [...hunks].sort((left, right) => left.beforeStart - right.beforeStart)) {
    if (!keep.has(hunk.id)) continue;
    const added = reviewAddedLines(hunk);
    const keptAdds = added
      .filter(({ key }) => !dropLine.has(key))
      .map(({ line }) => line.text);
    // If every added line is unchecked, leave the original lines alone. This
    // restores a replaced line instead of deleting both sides of the change.
    if (added.length && !keptAdds.length) continue;
    const partialReplacement =
      added.length > 0 && keptAdds.length < added.length && hunk.beforeCount > 0;
    if (partialReplacement) {
      // A replacement hunk mixes two intents. If the person keeps only some of
      // its added lines, preserve the removed originals too; dropping them as
      // well would silently change behavior behind a selection that still parses.
      result.push(...lines.slice(cursor, hunk.beforeStart));
      result.push(
        ...hunk.lines.filter((line) => line.kind === "remove").map((line) => line.text),
        ...keptAdds,
      );
      cursor = hunk.beforeStart + hunk.beforeCount;
      continue;
    }
    result.push(...lines.slice(cursor, hunk.beforeStart));
    result.push(...keptAdds);
    cursor = hunk.beforeStart + hunk.beforeCount;
  }
  result.push(...lines.slice(cursor));
  return result.join("\n");
}

/**
 * Remove only the added lines that match, keeping the rest of the draft.
 * This is what makes “keep the function, drop the sample log” work when the
 * function and its log arrive as one contiguous hunk.
 */
export function removeAddedLines(
  before: string,
  after: string,
  remove: (line: string) => boolean,
): string {
  if (before === after) return after;
  const ops = rawDiff(before.split("\n"), after.split("\n"));
  const lines: string[] = [];
  let group: RawOp[] = [];
  const flush = () => {
    if (!group.length) return;
    const added = group.filter((op) => op.kind === "add");
    const kept = added.filter((op) => !remove(op.text));
    if (added.length && !kept.length) {
      // The only additions were logs. If they replaced existing lines, put the
      // original code back instead of deleting both sides of the replacement.
      lines.push(...group.filter((op) => op.kind === "remove").map((op) => op.text));
    } else {
      lines.push(...kept.map((op) => op.text));
    }
    group = [];
  };
  for (const op of ops) {
    if (op.kind === "context") {
      flush();
      lines.push(op.text);
      continue;
    }
    group.push(op);
  }
  flush();
  return lines.join("\n");
}

/**
 * Does this file parse as the script the sandbox will run? Partial acceptance
 * uses `new Function` for the same parser as the runner, without executing it.
 */
export function partialReviewIssue(code: string): string | null {
  try {
    new Function(code);
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

/**
 * Validate a selected subset before Keep. The caller keeps the full draft
 * available when this reports an issue, rather than committing broken code.
 */
export function reviewSelection(
  before: string,
  after: string,
  selected: Iterable<string>,
  excludedLines: Iterable<string> = [],
): { text: string; issue: string | null } {
  const text = applyReviewHunks(before, reviewHunks(before, after), selected, excludedLines);
  return { text, issue: partialReviewIssue(text) };
}

/** One sentence for the spoken “what changed?” review. */
export function describeDiff(diff: LineDiff): string {
  if (!diff.changed) return "No changes yet.";
  const parts: string[] = [];
  if (diff.added) parts.push(`${diff.added} line${diff.added === 1 ? "" : "s"} added`);
  if (diff.removed) parts.push(`${diff.removed} line${diff.removed === 1 ? "" : "s"} removed`);
  return `${parts.join(", ")}.`;
}
