/**
 * Phrase templates and fuzzy matching.
 *
 * A template looks like natural language with holes in it:
 *
 *   "go to line {line:number}"
 *   "insert {text}"            // bare slots take the rest of the sentence
 *   "load {name:word}"
 *
 * Speech-to-text is messy: "go to" arrives as "goto", "new line" as "newline",
 * "comment" as "comment" or "command". Matching therefore does token alignment
 * with fuzzy token comparison, merged-token handling, and spoken-number parsing.
 */

import { parseNumberWords, parseOrdinal } from "../numbers";

export type SlotKind = "rest" | "word" | "number";

export type PhrasePart =
  | { type: "literal"; text: string }
  | { type: "slot"; name: string; kind: SlotKind; optional: boolean };

export interface CompiledPhrase {
  source: string;
  parts: PhrasePart[];
  literalChars: number;
  literalCount: number;
  hasRest: boolean;
}

const SLOT_RE = /\{([a-zA-Z_][a-zA-Z0-9_]*)(?::(rest|word|number))?(\?)?\}/g;

/** Lowercase, unify quotes, drop punctuation that recognisers sprinkle in. */
export function normalizeText(text: string): string {
  return text
    .toLowerCase()
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201c\u201d]/g, '"')
    .replace(/[^\p{L}\p{N}'#+]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function splitTokens(text: string): string[] {
  return normalizeText(text).split(" ").filter(Boolean);
}

/** A single token with the noise that Levenshtein hates removed. */
function tokenKey(token: string): string {
  return token.replace(/'+$/g, "").replace(/(.)\1+/g, "$1").slice(0, 48);
}

function squash(text: string): string {
  return text.replace(/[^a-z0-9]/g, "");
}

function clamp01(value: number): number {
  return value < 0 ? 0 : value > 1 ? 1 : value;
}

function levenshtein(a: string, b: string): number {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  let previous = new Array<number>(b.length + 1);
  let current = new Array<number>(b.length + 1);
  for (let j = 0; j <= b.length; j++) previous[j] = j;
  for (let i = 1; i <= a.length; i++) {
    current[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      current[j] = Math.min(previous[j]! + 1, current[j - 1]! + 1, previous[j - 1]! + cost);
    }
    const swap = previous;
    previous = current;
    current = swap;
  }
  return previous[b.length]!;
}

/** Similarity in 0..1, tolerant of the mistakes recognisers actually make. */
export function similarity(a: string, b: string): number {
  const left = tokenKey(a);
  const right = tokenKey(b);
  if (left === right) return 1;
  const squashedLeft = squash(left);
  const squashedRight = squash(right);
  if (squashedLeft && squashedLeft === squashedRight) return 1;
  const longest = Math.max(left.length, right.length);
  if (!longest) return 1;
  const distance = levenshtein(left, right);
  const raw = 1 - distance / longest;
  // Editing "newline" -> "new line" is a tokenisation difference, not a big error.
  if (squashedLeft && squashedRight && levenshtein(squashedLeft, squashedRight) <= 1) {
    return Math.max(raw, 0.92);
  }
  return clamp01(raw);
}

/** Compile a template once; registries cache the result. */
export function compilePhrase(source: string): CompiledPhrase {
  const parts: PhrasePart[] = [];
  const names = new Set<string>();
  let literalChars = 0;
  let literalCount = 0;
  let cursor = 0;

  const pushLiteral = (text: string) => {
    for (const token of splitTokens(text)) {
      parts.push({ type: "literal", text: token });
      literalChars += token.length;
      literalCount += 1;
    }
  };

  SLOT_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = SLOT_RE.exec(source))) {
    pushLiteral(source.slice(cursor, match.index));
    const name = match[1]!;
    const kind = (match[2] as SlotKind | undefined) ?? "rest";
    if (names.has(name)) {
      throw new Error(`[lyra] duplicate slot {${name}} in phrase "${source}"`);
    }
    names.add(name);
    if (kind === "rest" && parts.some((part) => part.type === "slot" && part.kind === "rest")) {
      throw new Error(`[lyra] phrase "${source}" has more than one rest slot`);
    }
    parts.push({ type: "slot", name, kind, optional: match[3] === "?" });
    cursor = match.index + match[0].length;
  }
  pushLiteral(source.slice(cursor));

  if (!parts.length) throw new Error(`[lyra] phrase "${source}" is empty`);
  const restIndex = parts.findIndex((part) => part.type === "slot" && part.kind === "rest");
  if (restIndex !== -1 && restIndex !== parts.length - 1) {
    throw new Error(`[lyra] the rest slot must be last in phrase "${source}"`);
  }

  return { source, parts, literalChars, literalCount, hasRest: restIndex !== -1 };
}

export interface PhraseMatch {
  slots: Record<string, string>;
  /** 0..1; 1 is a perfect utterance for this phrase. */
  score: number;
}

const MIN_TOKEN_SIMILARITY = 0.76;
const MERGED_TOKEN_SIMILARITY = 0.86;

interface Candidate {
  slots: Record<string, string>;
  /** Sum of literal similarities, with merged literals counted twice. */
  similarity: number;
  covered: number;
}

/**
 * Try to explain `input` as `phrase`.
 *
 * Hard requirements: every literal is matched in order and every input token is
 * consumed. Ambiguity between phrases is the registry's job.
 */
export function matchPhrase(input: string, phrase: CompiledPhrase, threshold = 0): PhraseMatch | null {
  const raw = splitTokens(input);
  const tokens = raw.map(tokenKey);
  if (!tokens.length) return null;

  let best: Candidate | null = null;

  const walk = (
    partIndex: number,
    tokenIndex: number,
    slots: Record<string, string>,
    similaritySum: number,
    covered: number,
  ): void => {
    if (partIndex >= phrase.parts.length) {
      if (tokenIndex !== tokens.length || covered !== phrase.literalCount) return;
      if (!best || similaritySum > best.similarity) {
        best = { slots: { ...slots }, similarity: similaritySum, covered };
      }
      return;
    }

    const part = phrase.parts[partIndex]!;

    if (part.type === "slot") {
      if (part.kind === "rest") {
        const rest = raw.slice(tokenIndex);
        if (rest.length || part.optional) {
          walk(partIndex + 1, tokens.length, { ...slots, [part.name]: rest.join(" ") }, similaritySum, covered);
        }
        return;
      }
      if (part.kind === "word") {
        if (tokenIndex < tokens.length) {
          walk(partIndex + 1, tokenIndex + 1, { ...slots, [part.name]: raw[tokenIndex]! }, similaritySum, covered);
        }
        return;
      }
      // number: consume the longest run that parses.
      const maxLength = Math.min(5, tokens.length - tokenIndex);
      for (let length = maxLength; length >= 1; length -= 1) {
        const candidate = raw.slice(tokenIndex, tokenIndex + length).join(" ");
        const value =
          parseNumberWords(candidate) ?? (length === 1 ? parseOrdinal(raw[tokenIndex] ?? "") : null);
        if (value !== null) {
          walk(
            partIndex + 1,
            tokenIndex + length,
            { ...slots, [part.name]: String(value) },
            similaritySum,
            covered,
          );
        }
      }
      return;
    }

    const token = tokens[tokenIndex];
    if (token === undefined) return;

    const single = similarity(token, part.text);
    if (single >= MIN_TOKEN_SIMILARITY) {
      walk(partIndex + 1, tokenIndex + 1, slots, similaritySum + single, covered + 1);
    }

    // "newline" said as one word for the literals "new" + "line".
    const nextPart = phrase.parts[partIndex + 1];
    if (nextPart && nextPart.type === "literal") {
      const merged = similarity(token, part.text + nextPart.text);
      if (merged >= MERGED_TOKEN_SIMILARITY) {
        // One spoken token satisfies both literals, so it counts for both when
        // the average similarity is computed.
        walk(partIndex + 2, tokenIndex + 1, slots, similaritySum + merged * 2, covered + 2);
      }
    }

    // "go to" said as two tokens for a single literal like "goto".
    const following = tokens[tokenIndex + 1];
    if (following) {
      const split = similarity(token + following, part.text);
      if (split >= MERGED_TOKEN_SIMILARITY) {
        walk(partIndex + 1, tokenIndex + 2, slots, similaritySum + split, covered + 1);
      }
    }
  };

  walk(0, 0, {}, 0, 0);

  if (!best) return null;
  const candidate: Candidate = best;
  const average = candidate.covered ? candidate.similarity / candidate.covered : 0;
  const specificity = phrase.literalChars / (phrase.literalChars + 6);
  const score = clamp01(0.75 * average + 0.15 * specificity + 0.1 - (phrase.hasRest ? 0.05 : 0));

  return score < threshold ? null : { slots: candidate.slots, score };
}
