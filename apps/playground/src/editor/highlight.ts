/** A tiny, dependency-free tokenizer good enough for a playground. */

export type TokenKind = "plain" | "keyword" | "string" | "comment" | "number" | "function" | "type" | "punct";

export interface Token {
  text: string;
  kind: TokenKind;
}

const KEYWORDS = new Set([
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
  "default",
  "delete",
  "do",
  "else",
  "export",
  "extends",
  "false",
  "finally",
  "for",
  "from",
  "function",
  "if",
  "import",
  "in",
  "instanceof",
  "let",
  "new",
  "null",
  "of",
  "return",
  "satisfies",
  "static",
  "super",
  "switch",
  "this",
  "throw",
  "true",
  "try",
  "typeof",
  "undefined",
  "var",
  "void",
  "while",
  "yield",
]);

const TYPES = new Set([
  "Array",
  "BigInt",
  "Boolean",
  "Date",
  "Error",
  "Function",
  "Infinity",
  "JSON",
  "Map",
  "Math",
  "NaN",
  "Number",
  "Object",
  "Promise",
  "RegExp",
  "Set",
  "String",
  "Symbol",
  "WeakMap",
  "WeakSet",
  "console",
  "document",
  "fetch",
  "localStorage",
  "navigator",
  "setInterval",
  "setTimeout",
  "window",
]);

const IDENT_START = /[A-Za-z_$]/;
const IDENT = /[A-Za-z0-9_$]/;
const DIGIT = /[0-9]/;

export function tokenize(code: string): Token[] {
  const tokens: Token[] = [];
  const push = (text: string, kind: TokenKind) => {
    if (!text) return;
    const last = tokens[tokens.length - 1];
    if (last && last.kind === kind) last.text += text;
    else tokens.push({ text, kind });
  };

  let index = 0;
  while (index < code.length) {
    const character = code[index]!;

    if (character === "/" && code[index + 1] === "/") {
      const newline = code.indexOf("\n", index);
      const end = newline === -1 ? code.length : newline;
      push(code.slice(index, end), "comment");
      index = end;
      continue;
    }

    if (character === "/" && code[index + 1] === "*") {
      const close = code.indexOf("*/", index + 2);
      const end = close === -1 ? code.length : close + 2;
      push(code.slice(index, end), "comment");
      index = end;
      continue;
    }

    if (character === '"' || character === "'" || character === "`") {
      let cursor = index + 1;
      while (cursor < code.length) {
        if (code[cursor] === "\\") {
          cursor += 2;
          continue;
        }
        if (code[cursor] === character) {
          cursor += 1;
          break;
        }
        if (character !== "`" && code[cursor] === "\n") break;
        cursor += 1;
      }
      push(code.slice(index, cursor), "string");
      index = cursor;
      continue;
    }

    if (DIGIT.test(character)) {
      let cursor = index + 1;
      while (cursor < code.length && /[0-9._a-fA-FxX]/.test(code[cursor]!)) cursor += 1;
      push(code.slice(index, cursor), "number");
      index = cursor;
      continue;
    }

    if (IDENT_START.test(character)) {
      let cursor = index + 1;
      while (cursor < code.length && IDENT.test(code[cursor]!)) cursor += 1;
      const word = code.slice(index, cursor);
      const following = code[cursor];
      if (KEYWORDS.has(word)) push(word, "keyword");
      else if (following === "(") push(word, "function");
      else if (TYPES.has(word) || /^[A-Z]/.test(word)) push(word, "type");
      else push(word, "plain");
      index = cursor;
      continue;
    }

    if (/\s/.test(character)) {
      push(character, "plain");
      index += 1;
      continue;
    }

    push(character, "punct");
    index += 1;
  }

  return tokens;
}
