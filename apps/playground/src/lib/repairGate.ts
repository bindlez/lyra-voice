import { parseNumberWords, parseOrdinal } from "@lyra/voice";
import { EDIT_VERBS } from "./editVerbs";
import { editDistance } from "./editDistance";
import { codeNames, looksLikeCodeLine, type SurgicalResult } from "./surgical";

export type DictationSource = "voice" | "typed";

/**
 * The repair model costs ~275 MB and a round of inference, so it only runs for
 * speech that *meant* an edit and came out wrong. That needs two pieces of
 * evidence together:
 *
 *   1. edit intent — a verb the editor knows, or a spelling close enough to one
 *      that the recogniser probably misheard it ("renaim" for "rename");
 *   2. an anchor — a line the speaker points at (a numbered line for a generic
 *      verb, "this line" or the selection for a strong one), an "X to Y" shape
 *      that edits a name the file owns, or a name that already exists in the
 *      file. The name anchors only a *strong* verb: "make sure the total is
 *      right" is a sentence, so the everyday verbs ("make", "set", "add",
 *      "clear", "type"…) need a line they name, or a shape whose X is real.
 *
 * Ordinary prose carries neither, so it is inserted literally and the model is
 * never loaded or called. A recognised surgical edit is exact already; an
 * impossible one (a missing line, an unknown identifier) is not a hearing
 * problem.
 */
/** English words within a typo of a verb that never mean one. */
const PROSE_WORDS = new Set(["maintain", "remain", "remains", "remind", "reminder", "reminds"]);

/**
 * Everyday verbs that also read as prose. A name next to one of these is not
 * evidence of an edit: "make sure the total is right" is a sentence.
 */
export const GENERIC_VERBS: readonly string[] = [
  "add",
  "change",
  "clear",
  "convert",
  "drop",
  "join",
  "make",
  "move",
  "reverse",
  "select",
  "set",
  "split",
  "swap",
  "type",
  "update",
  "wrap",
];

/** Verbs that only show up when someone is asking for an edit. */
const STRONG_VERBS = EDIT_VERBS.filter((verb) => !GENERIC_VERBS.includes(verb));

/** A failure the model cannot fix: the line or name simply is not there. */
const IMPOSSIBLE = /(?:doesn't exist|ends before|Nothing in|What should|I couldn't find)/i;

/** "rename total to sum", and its misheard cousins "total too sum". */
const EDIT_SHAPE =
  /\b([a-z_$][\w$]*)\s+(?:to|too|with|into|as)\s+(?:[a-z_$][\w$]*|-?\d+(?:\.\d+)?)\b/gi;
/** A line the speaker numbers ("line 3", "line three"). */
const LINE_TARGET = /\blines?\s+(?:number\s+)?([\w-]+)/gi;
/** A line or selection a strong verb may aim at without naming it. */
const TARGET = /\b(?:line|lines|selection|selected)\b/i;

function tokensOf(text: string): string[] {
  return text.toLowerCase().match(/[a-z_$][\w$]*/g) ?? [];
}

/**
 * Whether the sentence uses one of `verbs`, exactly or as a plausible
 * mishearing. Short verbs only count exactly: within two edits of them sit
 * ordinary words.
 */
function mentions(tokens: string[], verbs: readonly string[]): boolean {
  return tokens.some((token) => {
    if (verbs.includes(token)) return true;
    if (token.length < 5 || PROSE_WORDS.has(token)) return false;
    return verbs.some(
      (verb) => verb.length >= 5 && editDistance(token, verb, 2) <= 2,
    );
  });
}

/** Names the speaker could plausibly mean, taken from the file itself. */
function namesIn(code: string): Set<string> {
  return new Set(codeNames(code).map((entry) => entry.word.toLowerCase()));
}

/**
 * Whether the sentence names a line it can point at ("line 3", "line three",
 * "lines three to five"). "make sure this line reads well" names no line, so a
 * generic verb there is still reviewing prose.
 */
function pointsAtLine(text: string): boolean {
  for (const match of text.matchAll(LINE_TARGET)) {
    const word = match[1]!.toLowerCase();
    if (/^\d+$/.test(word) || parseNumberWords(word) !== null || parseOrdinal(word) !== null) {
      return true;
    }
  }
  return false;
}

function isNearMissEdit(text: string, code: string): boolean {
  const tokens = tokensOf(text);
  const strong = mentions(tokens, STRONG_VERBS);
  if (!strong && !mentions(tokens, GENERIC_VERBS)) return false;

  // A strong verb talking about a line or the selection is an edit even without
  // a number ("comment this line"). A generic verb must name the line it means
  // ("clear line four"): "make sure this line reads well" is prose.
  if (strong && TARGET.test(text)) return true;
  if (pointsAtLine(text)) return true;

  const shapes = [...text.matchAll(EDIT_SHAPE)];
  // A strong verb plus a shape is an edit even when X is new ("rename foo to bar").
  if (strong && shapes.length) return true;

  const names = code.trim() ? namesIn(code) : new Set<string>();
  // A generic verb's shape only counts when X is a name the file owns
  // ("set total to zero"): "make sure to set the total correctly" edits none.
  if (shapes.some((match) => names.has(match[1]!.toLowerCase()))) return true;

  // A name alone only anchors a strong verb: "make sure the total is right"
  // carries a generic verb and a name but is still a sentence.
  if (!strong) return false;
  return tokens.some((token) => names.has(token));
}

export function shouldRepairSpeech(
  text: string,
  plan: SurgicalResult | null,
  code = "",
): boolean {
  if (plan) {
    return "error" in plan && !IMPOSSIBLE.test(plan.error);
  }
  if (!text.trim() || looksLikeCodeLine(text) || /[=;{}()[\]]/.test(text)) return false;
  return isNearMissEdit(text, code);
}

/** Typed text is literal by contract; the model repairs voice only. */
export function shouldRepairDictation(
  source: DictationSource,
  text: string,
  plan: SurgicalResult | null,
  code = "",
): boolean {
  return source === "voice" && shouldRepairSpeech(text, plan, code);
}
