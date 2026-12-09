/**
 * The editor context a speech repair gets to see.
 *
 * A 360M model cannot know that "tottle" was meant to be a name in *this* file.
 * "total" is sitting two lines above the caret, so the repair prompt carries the
 * caret's line and the file's real names (nearest first).
 *
 * The list in the prompt is not enough on its own: measured on SmolLM2-360M,
 * asking it to pick a name from the list produces plurals, singulars and plain
 * chat. So the names are also resolved here, deterministically: a heard word one
 * typo away from exactly one name in the file becomes that name before the model
 * runs, and the model may not change the destination of a rename.
 */

import { EDIT_VERBS } from "./editVerbs";
import { editDistance } from "./editDistance";
import { codeNames, maskNonCode } from "./surgical";

/** Bounded so the prompt stays short enough for a tiny model to attend to. */
const MAX_NAMES = 20;
const MAX_LINE_CHARS = 120;

/**
 * A rename destination is a new name, and a scope is a block the speaker chose,
 * so neither is ever snapped to a different name. Only an exact match is kept.
 */
const TARGET_SEPARATORS = new Set(["to", "too", "with", "into", "as", "from", "in", "inside"]);

/** The verb's payload is fresh code, not a reference to what is already there. */
const LITERAL_PAYLOAD = /^(?:insert|type|dictate|append|prepend|add)\b/i;

/** A line edit's payload is code too, so nothing inside it is a name reference. */
const LINE_PAYLOAD = /^(?:replace|change|set)\s+(?:the\s+)?(?:\S+\s+)?line[s]?\b/i;

const RENAME_TARGET =
  /^(?:rename|replace|change)\s+(?:the\s+)?(?:word\s+|variable\s+|function\s+)?([A-Za-z_$][\w$]*)\s+(?:to|with)\s+([A-Za-z_$][\w$]*)/i;

export interface RepairContext {
  /** 1-based line the caret is on. */
  line: number;
  /** That line's text, trimmed and capped; empty when it is blank or a comment. */
  currentLine: string;
  /** The nearest real identifiers, sized for the prompt. */
  names: string[];
  /**
   * Every real identifier, nearest first. Resolution uses all of them: a scope
   * or a name outside the prompt's short list must still win over its own typo.
   */
  identifiers: string[];
}

/** “replace this with …” hands the rest of the sentence to the parser as code. */
const SELECTION_PAYLOAD =
  /^(?:replace|change|set)\s+(?:the\s+)?(?:selection|selected text|selection text|this|that)\s+(?:with|to)\s+/i;

export function repairContext(code: string, line = 1): RepairContext {
  const lines = code.split("\n");
  const count = Math.max(1, lines.length);
  const wanted = Number.isFinite(line) ? Math.min(Math.max(1, Math.floor(line)), count) : 1;
  const raw = (lines[wanted - 1] ?? "").trim();
  const masked = maskNonCode(code).split("\n");
  const ranked = namesNear(code, wanted);
  return {
    line: wanted,
    // A comment line is not code the speaker is editing; the names carry the rest.
    // The whole file is masked first, so the inside of a block comment counts too.
    currentLine: masked[wanted - 1]?.trim() ? raw.slice(0, MAX_LINE_CHARS) : "",
    names: ranked.slice(0, MAX_NAMES),
    identifiers: ranked,
  };
}

interface NamePlace {
  /** Lines between this occurrence and the caret. */
  distance: number;
  /** Column of that nearest occurrence, so a tie reads left to right. */
  column: number;
  /** First appearance in the file, the last tie-break. */
  first: number;
}

function namesNear(code: string, caret: number): string[] {
  const nearest = new Map<string, NamePlace>();
  let seen = 0;
  for (const entry of codeNames(code)) {
    // One-letter names are real, but they are noise in a prompt.
    if (entry.word.length < 2) continue;
    seen += 1;
    const distance = Math.abs(entry.line - caret);
    const known = nearest.get(entry.word);
    if (!known) nearest.set(entry.word, { distance, column: entry.column, first: seen });
    else if (distance < known.distance) {
      known.distance = distance;
      known.column = entry.column;
    }
  }
  return [...nearest.entries()]
    .sort(
      ([, left], [, right]) =>
        left.distance - right.distance || left.column - right.column || left.first - right.first,
    )
    .map(([name]) => name);
}

/** The repair prompt's context block; empty when there is nothing useful to say. */
export function repairContextPrompt(context: RepairContext): string {
  const parts: string[] = [];
  if (context.currentLine) {
    parts.push(`The cursor is on line ${context.line}: ${context.currentLine}`);
  }
  if (context.names.length) {
    parts.push(`Names in this file, nearest the cursor first: ${context.names.join(", ")}.`);
  }
  return parts.join("\n");
}

/**
 * Rewrites the words that only the file can disambiguate: a leading near-miss of
 * an edit verb, a heard name one typo from exactly one real name, and the
 * "too" that is really "to". Everything else is left for the model.
 */
export function prepareCommand(transcript: string, names: string[]): string {
  const command = stripFiller(transcript);
  if (!command) return command;

  const words = [...command.matchAll(/[A-Za-z_$][\w$]*/g)];
  if (!words.length) return command;

  const first = words[0]!;
  const verb = first[0].toLowerCase();
  const canonical = EDIT_VERBS.includes(verb) ? verb : closestVerb(verb) ?? verb;
  const renameShaped = /^(?:rename|replace|change)$/.test(canonical);
  const canonicalCommand =
    canonical === verb ? command : `${canonical}${command.slice(first[0].length)}`;
  // Whatever follows the separator of one of these is fresh code, not a name
  // reference: only the verb is repaired, and the payload is left exactly heard.
  if (
    LITERAL_PAYLOAD.test(canonicalCommand) ||
    LINE_PAYLOAD.test(canonicalCommand) ||
    SELECTION_PAYLOAD.test(canonicalCommand)
  ) {
    return canonicalCommand;
  }

  const edits: { from: number; to: number; text: string }[] = [];
  const known = new Set(names.map((name) => name.toLowerCase()));
  if (canonical !== verb) {
    edits.push({ from: first.index!, to: first.index! + first[0].length, text: canonical });
  }

  for (const [index, word] of words.entries()) {
    if (index === 0) continue;
    const heard = word[0];
    const lower = heard.toLowerCase();
    const at = word.index!;
    if (renameShaped && lower === "too" && words[index + 1]) {
      edits.push({ from: at, to: at + heard.length, text: "to" });
      continue;
    }
    const previous = words[index - 1]![0].toLowerCase();
    if (TARGET_SEPARATORS.has(previous) || known.has(lower) || heard.length < 4) continue;
    const resolved = closestName(lower, names);
    if (resolved) edits.push({ from: at, to: at + heard.length, text: resolved });
  }

  let repaired = command;
  for (const edit of edits.sort((left, right) => right.from - left.from)) {
    repaired = repaired.slice(0, edit.from) + edit.text + repaired.slice(edit.to);
  }
  return repaired;
}

/** The destination of a rename-shaped command; `undefined` for anything else. */
export function renameTarget(command: string): string | undefined {
  // A command whose payload is code is not a rename, even though it reads like
  // “replace … with …”: the word after the separator is a keyword, not a name.
  if (
    LITERAL_PAYLOAD.test(command) ||
    LINE_PAYLOAD.test(command) ||
    SELECTION_PAYLOAD.test(command)
  ) {
    return undefined;
  }
  return RENAME_TARGET.exec(command)?.[2];
}

/**
 * A model may clean up the command but not re-aim it: when the speaker named a
 * rename destination, the repaired command must keep exactly that one.
 *
 * This deliberately refuses a model fix to a misheard destination too (“amont”
 * to “amount”): the two are indistinguishable from the model inventing a plural
 * (“amount” to “amounts”), and a wrong destination is a wrong edit.
 */
export function keepsRenameTarget(prepared: string, candidate: string): boolean {
  const expected = renameTarget(prepared);
  if (!expected) return true;
  return renameTarget(candidate) === expected;
}

/** A repaired sentence is only a command if it still starts with one. */
export function startsWithEditVerb(command: string): boolean {
  const first = /^[A-Za-z_$][\w$]*/.exec(stripFiller(command))?.[0].toLowerCase();
  return Boolean(first && EDIT_VERBS.includes(first));
}

function stripFiller(text: string): string {
  return text
    .trim()
    .replace(/^please[,\s]+/i, "")
    .replace(/[,\s]+please[.!?]*$/i, "")
    .trim();
}

/** The edit verb a near-miss was meant to be, if there is one. */
function closestVerb(word: string): string | null {
  if (word.length < 5) return null;
  let best: string | null = null;
  let bestDistance = 3;
  for (const verb of EDIT_VERBS) {
    if (verb.length < 5) continue;
    const distance = editDistance(word, verb, 2);
    if (distance < bestDistance) {
      bestDistance = distance;
      best = verb;
    }
  }
  return bestDistance <= 2 ? best : null;
}

/**
 * Exactly one name has to be the closest: two candidates one typo away is a
 * guess, and a guess is what invented names look like.
 */
function closestName(word: string, names: string[]): string | null {
  const allowed = word.length >= 5 ? 2 : 1;
  let best: string | null = null;
  let bestDistance = allowed + 1;
  let tied = false;
  for (const name of names) {
    const distance = editDistance(word, name.toLowerCase(), allowed);
    if (distance < bestDistance) {
      bestDistance = distance;
      best = name;
      tied = false;
    } else if (distance === bestDistance) {
      tied = true;
    }
  }
  return best && !tied ? best : null;
}
