/**
 * Spoken dictation -> written text.
 *
 * Handles spoken punctuation ("comma", "new line"), code symbols ("open brace",
 * "arrow"), identifier casing ("camel case foo bar") and a user vocabulary.
 *
 * The spacing rules are the fiddly part: punctuation attaches to the previous
 * word, brackets attach to what they wrap, and a new line never keeps trailing
 * spaces on the line before it.
 */

import { parseNumberWords } from "../numbers";
import type { DictationConfig, DictationRule } from "../types";

interface Segment {
  text: string;
  /** Do not put a space before this segment. */
  before?: boolean;
  /** Do not put a space after this segment. */
  after?: boolean;
  /** Toggling quote — spacing is decided by whether a quote is already open. */
  quote?: boolean;
}

interface SymbolDef {
  text: string;
  before?: boolean;
  after?: boolean;
  quote?: boolean;
}

const PUNCTUATION: Record<string, SymbolDef> = {
  period: { text: ".", before: true },
  "full stop": { text: ".", before: true },
  dot: { text: ".", before: true },
  comma: { text: ",", before: true },
  "question mark": { text: "?", before: true },
  "exclamation mark": { text: "!", before: true },
  "exclamation point": { text: "!", before: true },
  colon: { text: ":", before: true },
  semicolon: { text: ";", before: true },
  "semi colon": { text: ";", before: true },
  "new line": { text: "\n" },
  newline: { text: "\n" },
  "line break": { text: "\n" },
  "new paragraph": { text: "\n\n" },
  paragraph: { text: "\n\n" },
  tab: { text: "\t" },
  quote: { text: '"', quote: true },
  "double quote": { text: '"', quote: true },
  "open quote": { text: '"', quote: true },
  "close quote": { text: '"', quote: true },
  "single quote": { text: "'", quote: true },
  apostrophe: { text: "'", before: true },
  dash: { text: "-" },
  "em dash": { text: "\u2014" },
  hyphen: { text: "-" },
  underscore: { text: "_", before: true, after: true },
  slash: { text: "/" },
  "forward slash": { text: "/" },
  backslash: { text: "\\" },
  "back slash": { text: "\\" },
  ellipsis: { text: "\u2026", before: true },
  asterisk: { text: "*" },
  star: { text: "*" },
  ampersand: { text: "&" },
  percent: { text: "%", before: true },
  "percent sign": { text: "%", before: true },
  "dollar sign": { text: "$", after: true },
  hash: { text: "#" },
  "number sign": { text: "#" },
  "pound sign": { text: "#" },
  "at sign": { text: "@", after: true },
  tilde: { text: "~" },
  pipe: { text: "|" },
  caret: { text: "^" },
  plus: { text: "+" },
  "plus sign": { text: "+" },
  equals: { text: "=" },
  "equal sign": { text: "=" },
  "equals sign": { text: "=" },
};

const CODE_SYMBOLS: Record<string, SymbolDef> = {
  "open paren": { text: "(", before: true, after: true },
  "open parenthesis": { text: "(", before: true, after: true },
  "close paren": { text: ")", before: true },
  "close parenthesis": { text: ")", before: true },
  parens: { text: "()", before: true },
  parentheses: { text: "()", before: true },
  "open brace": { text: "{", after: true },
  "open curly": { text: "{", after: true },
  "curly brace": { text: "{", after: true },
  "curly braces": { text: "{}" },
  "open bracket": { text: "[", before: true, after: true },
  "open square bracket": { text: "[", before: true, after: true },
  "square bracket": { text: "[", before: true, after: true },
  "close bracket": { text: "]", before: true },
  "close square bracket": { text: "]", before: true },
  "square brackets": { text: "[]", before: true },
  "close brace": { text: "}", before: true },
  "close curly": { text: "}", before: true },
  dot: { text: ".", before: true, after: true },
  backtick: { text: "`", before: true, after: true },
  "double backtick": { text: "``", before: true },
  "triple backtick": { text: "```" },
  arrow: { text: "=>" },
  "fat arrow": { text: "=>" },
  "arrow function": { text: "=>" },
  "double equals": { text: "==" },
  "triple equals": { text: "===" },
  "strict equals": { text: "===" },
  "not equals": { text: "!=" },
  "triple not equals": { text: "!==" },
  "strict not equals": { text: "!==" },
  "and and": { text: "&&" },
  "or or": { text: "||" },
  bang: { text: "!", after: true },
  "greater than": { text: ">" },
  "less than": { text: "<" },
  "greater than or equal": { text: ">=" },
  "less than or equal": { text: "<=" },
  "open angle": { text: "<", after: true },
  "close angle": { text: ">" },
  "member access": { text: ".", before: true, after: true },
};

const CASE_KEYWORDS: Record<string, "camel" | "pascal" | "snake" | "kebab" | "constant"> = {
  "camel case": "camel",
  "pascal case": "pascal",
  "snake case": "snake",
  "kebab case": "kebab",
  "constant case": "constant",
};

const FILLERS = new Set(["um", "uh", "erm", "ah", "hmm"]);

const MAX_SYMBOL_WORDS = 4;
const MAX_DICTIONARY_WORDS = 5;
const MAX_IDENTIFIER_WORDS = 6;

interface Token {
  raw: string;
  clean: string;
}

function tokenize(raw: string): Token[] {
  return raw
    .split(/\s+/)
    .filter(Boolean)
    .map((value) => ({
      raw: value,
      clean: value
        .toLowerCase()
        .replace(/^[^\p{L}\p{N}#+$@]+/u, "")
        .replace(/[^\p{L}\p{N}#+]+$/u, ""),
    }));
}

function toLookup(
  dictionary: Record<string, string> | DictationRule[] | undefined,
  maxWords: number,
): Map<string, string> {
  const map = new Map<string, string>();
  if (!dictionary) return map;
  const entries: Array<[string, string]> = Array.isArray(dictionary)
    ? dictionary.map((rule) => [rule.from, rule.to])
    : Object.entries(dictionary);
  for (const [from, to] of entries) {
    const key = from.toLowerCase().split(/\s+/).filter(Boolean).slice(0, maxWords).join(" ");
    if (key) map.set(key, to);
  }
  return map;
}

/** Longest phrase starting at `index`, if any. */
function lookup<T>(map: Map<string, T>, tokens: Token[], index: number, maxWords: number): { value: T; words: number } | null {
  for (let words = Math.min(maxWords, tokens.length - index); words >= 1; words -= 1) {
    const key = tokens
      .slice(index, index + words)
      .map((token) => token.clean)
      .join(" ");
    const value = map.get(key);
    if (value !== undefined) return { value, words };
  }
  return null;
}

function applyCase(words: string[], style: "camel" | "pascal" | "snake" | "kebab" | "constant"): string {
  const clean = words.map((word) => word.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "")).filter(Boolean);
  if (!clean.length) return "";
  const capitalize = (word: string) => word.charAt(0).toUpperCase() + word.slice(1);
  switch (style) {
    case "camel":
      return clean.map((word, index) => (index === 0 ? word : capitalize(word))).join("");
    case "pascal":
      return clean.map(capitalize).join("");
    case "snake":
      return clean.join("_");
    case "kebab":
      return clean.join("-");
    case "constant":
      return clean.join("_").toUpperCase();
  }
}

/** Is this token a plain word that can join an identifier? */
function isIdentifierWord(token: Token): boolean {
  return /^\p{L}[\p{L}\p{N}]*$/u.test(token.clean);
}

function assemble(segments: Segment[]): string {
  let out = "";
  let noSpaceAfter = false;
  let quoteOpen = false;

  for (const segment of segments) {
    if (!segment.text) continue;

    if (segment.text === "\n" || segment.text === "\n\n" || segment.text === "\t") {
      out = out.replace(/[ \t]+$/g, "") + segment.text;
      noSpaceAfter = false;
      continue;
    }

    let before = Boolean(segment.before);
    let after = Boolean(segment.after);

    if (segment.quote) {
      if (quoteOpen) {
        before = true;
        after = false;
      } else {
        before = false;
        after = true;
      }
      quoteOpen = !quoteOpen;
    }

    if (!out) {
      out = segment.text;
    } else if (out.endsWith("\n") || out.endsWith("\t")) {
      out += segment.text;
    } else if (before || noSpaceAfter) {
      out += segment.text;
    } else {
      out += " " + segment.text;
    }
    noSpaceAfter = after;
  }

  return out
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function capitalizeSentences(text: string): string {
  let result = "";
  let capitalizeNext = true;
  for (const character of text) {
    if (capitalizeNext && /\p{L}/u.test(character)) {
      result += character.toUpperCase();
      capitalizeNext = false;
      continue;
    }
    result += character;
    if (character === "." || character === "!" || character === "?" || character === "\n") {
      capitalizeNext = true;
    }
  }
  return result;
}

/**
 * Format a dictated utterance.
 *
 * ```ts
 * formatDictation("const answer equals forty two period new line done", { code: true })
 * // "const answer = 42.\nDone"
 * ```
 */
export function formatDictation(raw: string, config: DictationConfig = {}): string {
  const words = tokenize(raw);
  if (!words.length) return "";

  const code = config.code ?? false;
  const punctuation = config.punctuation ?? true;
  const capitalize = config.capitalize ?? !code;

  const symbols = new Map<string, SymbolDef>();
  if (punctuation) {
    for (const [key, value] of Object.entries(PUNCTUATION)) symbols.set(key, value);
    if (code) for (const [key, value] of Object.entries(CODE_SYMBOLS)) symbols.set(key, value);
    if (config.symbols) {
      for (const [key, value] of Object.entries(config.symbols)) {
        symbols.set(key.toLowerCase(), { text: value });
      }
    }
  }

  const dictionary = toLookup(config.dictionary, MAX_DICTIONARY_WORDS);
  const segments: Segment[] = [];
  let index = 0;

  while (index < words.length) {
    const token = words[index]!;

    // 1. User vocabulary always wins.
    const dictMatch = lookup(dictionary, words, index, MAX_DICTIONARY_WORDS);
    if (dictMatch) {
      segments.push({ text: dictMatch.value });
      index += dictMatch.words;
      continue;
    }

    // 2. Spoken punctuation and symbols.
    const symbolMatch = lookup(symbols, words, index, MAX_SYMBOL_WORDS);
    if (symbolMatch) {
      segments.push({ ...symbolMatch.value });
      index += symbolMatch.words;
      continue;
    }

    // 3. "camel case foo bar" -> fooBar. The keyword itself is two words.
    let caseStyle: "camel" | "pascal" | "snake" | "kebab" | "constant" | null = null;
    let keywordWords = 0;
    for (const [keyword, style] of Object.entries(CASE_KEYWORDS)) {
      const length = keyword.split(" ").length;
      const candidate = words
        .slice(index, index + length)
        .map((word) => word.clean)
        .join(" ");
      if (candidate === keyword) {
        caseStyle = style;
        keywordWords = length;
        break;
      }
    }
    if (caseStyle) {
      let cursor = index + keywordWords;
      const identifierWords: string[] = [];
      while (cursor < words.length && identifierWords.length < MAX_IDENTIFIER_WORDS) {
        const next = words[cursor]!;
        if (!isIdentifierWord(next)) break;
        if (symbols.has(next.clean) || dictionary.has(next.clean)) break;
        identifierWords.push(next.clean);
        cursor += 1;
      }
      if (identifierWords.length) {
        segments.push({ text: applyCase(identifierWords, caseStyle) });
        index = cursor;
        continue;
      }
    }

    // 4. Filler words.
    if (config.removeFillers && FILLERS.has(token.clean)) {
      index += 1;
      continue;
    }

    // 5. In code, spoken numbers become digits: "equals zero" -> "= 0".
    //
    // Only start on a token that actually begins with its number text. A typed
    // "=" or "(1" must not be swallowed while looking for a number, and any
    // punctuation attached to the final token ("100;" or "two,") is preserved.
    const startsWithNumberText =
      Boolean(token.clean) && token.raw.toLowerCase().startsWith(token.clean.toLowerCase());
    if (code && startsWithNumberText) {
      let matched = false;
      for (let length = Math.min(4, words.length - index); length >= 1; length -= 1) {
        const phrase = words.slice(index, index + length);
        // A symbol token has an empty clean value; parseNumberWords would happily
        // ignore it and swallow the following brace/paren as part of the number.
        if (
          phrase.some(
            (word) => !word.clean || !word.raw.toLowerCase().startsWith(word.clean.toLowerCase()),
          )
        ) {
          continue;
        }
        const candidate = phrase.map((word) => word.clean).join(" ");
        const value = parseNumberWords(candidate);
        if (value !== null) {
          const last = words[index + length - 1]!;
          const start = last.raw.toLowerCase().indexOf(last.clean.toLowerCase());
          const suffix = start >= 0 ? last.raw.slice(start + last.clean.length) : "";
          segments.push({ text: `${String(value)}${suffix}` });
          index += length;
          matched = true;
          break;
        }
      }
      if (matched) continue;
    }

    segments.push({ text: token.raw });
    index += 1;
  }

  const output = assemble(segments);
  return capitalize ? capitalizeSentences(output) : output;
}
