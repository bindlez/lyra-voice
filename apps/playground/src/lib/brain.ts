/**
 * The playground's local brain: SmolLM2 360M through Transformers.js.
 *
 * It is the only assistant. The model interprets ambiguous speech ("renaim to-tal
 * too sum"), reviews the file, and names the next step. The deterministic surgical
 * parser stays as the execution layer, so the model never has to be trusted with
 * raw offsets.
 *
 * Loading is lazy: the first question, ambiguous edit or guide turn downloads the
 * quantised weights. A dead brain falls back to the scripted responder so it never
 * takes the voice down with it.
 */

import { parseNumberWords, type AssistantContext, type AssistantHandler } from "@lyra/voice";
import { codeNames } from "./surgical";
import {
  keepsRenameTarget,
  prepareCommand,
  repairContext,
  repairContextPrompt,
  startsWithEditVerb,
  type RepairContext,
} from "./repairContext";

/** About 260–275 MB quantised. Still under the 500 MB cap, and much better at instruction following. */
export const DEFAULT_BRAIN_MODEL = "HuggingFaceTB/SmolLM2-360M-Instruct";

/** Pinned: a CDN release should never change under a shipped app. */
const TRANSFORMERS_VERSION = "3.7.6";
const TRANSFORMERS_CDN = `https://cdn.jsdelivr.net/npm/@huggingface/transformers@${TRANSFORMERS_VERSION}`;
const TRANSFORMERS_ASSETS = `${TRANSFORMERS_CDN}/dist/`;

export type BrainState = "idle" | "loading" | "ready" | "error";

export interface BrainStatus {
  state: BrainState;
  message?: string;
}

export interface BrainMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

/** Bound the prompt: short context is both faster and easier for a small model. */
const MAX_CODE_CHARS = 1_200;
const MAX_HISTORY_TURNS = 4;

/** The exact question `guide()` asks; the guide turn is validated, chat is not. */
export const GUIDE_QUESTION = "What is the single most useful next code step?";

/** One spoken edit is short. Past this, the model has started writing prose. */
const MAX_GUIDE_CHARS = 160;

/** First word of a real edit suggestion. Anything else is explanation. */
const GUIDE_VERBS = new Set([
  "add",
  "append",
  "change",
  "check",
  "clear",
  "comment",
  "convert",
  "delete",
  "drop",
  "duplicate",
  "extract",
  "guard",
  "handle",
  "indent",
  "insert",
  "join",
  "log",
  "make",
  "move",
  "outdent",
  "prepend",
  "remove",
  "rename",
  "replace",
  "return",
  "reverse",
  "rewrite",
  "select",
  "set",
  "simplify",
  "sort",
  "split",
  "swap",
  "type",
  "uncomment",
  "update",
  "use",
  "validate",
  "wrap",
]);

/** “Suggest adding …” is advice around the same edit; the imperative is “Add …”. */
const GUIDE_GERUNDS = new Map([
  ["adding", "add"],
  ["changing", "change"],
  ["replacing", "replace"],
  ["removing", "remove"],
  ["renaming", "rename"],
  ["moving", "move"],
  ["returning", "return"],
  ["guarding", "guard"],
  ["using", "use"],
  ["wrapping", "wrap"],
  ["extracting", "extract"],
  ["simplifying", "simplify"],
  ["updating", "update"],
  ["inserting", "insert"],
  ["deleting", "delete"],
  ["setting", "set"],
  ["sorting", "sort"],
  ["splitting", "split"],
  ["joining", "join"],
  ["checking", "check"],
  ["clearing", "clear"],
  ["commenting", "comment"],
  ["converting", "convert"],
  ["duplicating", "duplicate"],
  ["handling", "handle"],
  ["logging", "log"],
  ["making", "make"],
  ["selecting", "select"],
  ["swapping", "swap"],
  ["validating", "validate"],
  ["keeping", "keep"],
  ["undoing", "undo"],
  ["dropping", "drop"],
  ["prepending", "prepend"],
  ["rewriting", "rewrite"],
  ["reversing", "reverse"],
  ["uncommenting", "uncomment"],
  ["indenting", "indent"],
  ["outdenting", "outdent"],
]);

/** Words that show the suggestion is explaining itself instead of editing. */
const GUIDE_EXPLANATION =
  /\b(?:because|here(?:'s| is)|i (?:would|can|could|think|suggest)|let me|we (?:should|can)|you (?:should|could|can)|this (?:will|would|means|fixes|avoids)|it (?:would|will|looks|seems)|consider|note that|in summary|for example)\b/i;

/** A concrete code token, not just the word “function” in an explanation. */
const GUIDE_CODE_SHAPE = /(?:===|!==|=>|\b(?:return|null|undefined|true|false)\b)/;

/**
 * Standard method and syntax words that make a suggestion concrete. Everyday
 * words (“find”, “some”, “length”, “log”) are deliberately absent: they let a
 * vague sentence pass as a concrete edit.
 */
const GUIDE_JS_TERMS = new Set([
  "reduce",
  "map",
  "filter",
  "findIndex",
  "forEach",
  "sort",
  "includes",
  "slice",
  "splice",
  "join",
  "split",
  "flat",
  "flatMap",
  "toFixed",
  "isInteger",
  "keys",
  "entries",
  "parse",
  "stringify",
  "async",
  "await",
  "throw",
]);

/** Universal properties a suggestion may read on a file value. */
const BUILTIN_PROPERTIES = new Set([
  "length",
  "name",
  "value",
  "id",
  "index",
  "size",
  "text",
  "key",
  "type",
  "data",
  "message",
  "code",
  "status",
  "result",
  "error",
  "cause",
  "stack",
  "parent",
  "children",
  "node",
  "tag",
  "ok",
  "body",
  "href",
  "src",
  "done",
]);

/** Methods a suggestion may call on a value; anything else must be in the file. */
const BUILTIN_MEMBERS = new Set([
  "at",
  "concat",
  "copyWithin",
  "entries",
  "every",
  "fill",
  "filter",
  "find",
  "findIndex",
  "findLast",
  "findLastIndex",
  "flat",
  "flatMap",
  "forEach",
  "group",
  "groupBy",
  "includes",
  "indexOf",
  "join",
  "keys",
  "lastIndexOf",
  "map",
  "pop",
  "push",
  "reduce",
  "reduceRight",
  "reverse",
  "shift",
  "slice",
  "some",
  "sort",
  "splice",
  "toReversed",
  "toSorted",
  "toSpliced",
  "unshift",
  "values",
  "with",
  "charAt",
  "charCodeAt",
  "codePointAt",
  "endsWith",
  "localeCompare",
  "match",
  "matchAll",
  "normalize",
  "padEnd",
  "padStart",
  "repeat",
  "replace",
  "replaceAll",
  "search",
  "startsWith",
  "substr",
  "substring",
  "toLocaleLowerCase",
  "toLocaleUpperCase",
  "toLowerCase",
  "toUpperCase",
  "trim",
  "trimEnd",
  "trimStart",
  "toFixed",
  "toPrecision",
  "toExponential",
  "isFinite",
  "isInteger",
  "isNaN",
  "parseFloat",
  "parseInt",
  "abs",
  "ceil",
  "floor",
  "hypot",
  "log",
  "log10",
  "log2",
  "max",
  "min",
  "pow",
  "random",
  "round",
  "sign",
  "sqrt",
  "trunc",
  "UTC",
  "now",
  "of",
  "from",
  "fromCharCode",
  "fromCodePoint",
  "raw",
  "assign",
  "create",
  "freeze",
  "fromEntries",
  "defineProperty",
  "defineProperties",
  "getOwnPropertyDescriptor",
  "getOwnPropertyDescriptors",
  "getOwnPropertyNames",
  "getOwnPropertySymbols",
  "getPrototypeOf",
  "setPrototypeOf",
  "hasOwn",
  "is",
  "isArray",
  "isExtensible",
  "isFrozen",
  "isSealed",
  "preventExtensions",
  "seal",
  "stringify",
  "parse",
  "apply",
  "bind",
  "call",
  "toString",
  "valueOf",
  "then",
  "catch",
  "finally",
  "all",
  "allSettled",
  "any",
  "race",
  "resolve",
  "reject",
  "add",
  "clear",
  "delete",
  "get",
  "has",
  "set",
  "getTime",
  "toISOString",
  "toJSON",
  "toDateString",
  "getDay",
  "getFullYear",
  "getMonth",
  "format",
  "formatToParts",
  "toLocaleString",
  "toLocaleDateString",
  "toLocaleTimeString",
  "toUTCString",
  "toTimeString",
  "isSafeInteger",
  "getDate",
  "getHours",
  "getMinutes",
  "getSeconds",
  "getMilliseconds",
  "getTimezoneOffset",
  "getUTCDate",
  "getUTCDay",
  "getUTCFullYear",
  "getUTCMonth",
  "getUTCHours",
  "getUTCMinutes",
  "getUTCSeconds",
  "setDate",
  "setFullYear",
  "setHours",
  "setMinutes",
  "setMonth",
  "setSeconds",
  "setTime",
  "resolvedOptions",
  "NumberFormat",
  "DateTimeFormat",
  "Collator",
  "ListFormat",
  "RelativeTimeFormat",
  "warn",
  "error",
  "info",
  "debug",
  "table",
  "assert",
  "dir",
  "trace",
  "time",
  "timeEnd",
]);

/** Real console methods; `console.print` is the invented API that started this. */
const CONSOLE_METHODS = new Set([
  "log",
  "info",
  "warn",
  "error",
  "debug",
  "table",
  "dir",
  "dirxml",
  "trace",
  "group",
  "groupCollapsed",
  "groupEnd",
  "time",
  "timeEnd",
  "timeLog",
  "count",
  "countReset",
  "assert",
  "clear",
]);

/** Globals a suggestion may call without the file defining them. */
const BUILTIN_CALLS = new Set([
  "Number",
  "String",
  "Boolean",
  "Array",
  "Object",
  "Math",
  "JSON",
  "Date",
  "Promise",
  "RegExp",
  "Error",
  "Map",
  "Set",
  "Symbol",
  "BigInt",
  "parseInt",
  "parseFloat",
  "isNaN",
  "isFinite",
  "encodeURIComponent",
  "decodeURIComponent",
  "setTimeout",
  "clearTimeout",
  "setInterval",
  "clearInterval",
  "queueMicrotask",
  "structuredClone",
  "fetch",
  "alert",
  "confirm",
  "prompt",
]);

/** Control keywords look like calls to the caller check, but are not APIs. */
const CONTROL_CALLS = new Set([
  "if",
  "for",
  "while",
  "switch",
  "catch",
  "function",
  "return",
  "typeof",
  "new",
  "await",
]);

function readLastRun(data: Record<string, unknown>): { ok: boolean; error?: string } | null {
  const value = data.lastRun;
  if (!value || typeof value !== "object") return null;
  const run = value as { ok?: unknown; error?: unknown };
  if (typeof run.ok !== "boolean") return null;
  return typeof run.error === "string" ? { ok: run.ok, error: run.error } : { ok: run.ok };
}

/** “line 12” or “line twelve”, parsed only when the question names a line. */
function lineFromTranscript(transcript: string): number | null {
  const match = transcript.match(/\bline\s+([A-Za-z0-9-]+)\b/i);
  if (!match) return null;
  const line = parseNumberWords(match[1]!);
  return line && line > 0 ? line : null;
}

function trimmedLine(code: string, line: number): string {
  return (code.split("\n")[line - 1] ?? "").trim();
}

export function brainMessages(context: AssistantContext): BrainMessage[] {
  const code = typeof context.data.code === "string" ? context.data.code.trim() : "";
  const clipped = code.length > MAX_CODE_CHARS ? `${code.slice(0, MAX_CODE_CHARS)}\n… (truncated)` : code;
  const notes: string[] = [];

  const run = readLastRun(context.data);
  if (run && !run.ok && run.error) {
    notes.push(`The last sandbox run failed with: ${run.error}`);
  } else if (run?.ok) {
    notes.push("The last sandbox run finished without an error.");
  }

  if (typeof context.data.lastBuild === "string" && context.data.lastBuild.trim()) {
    notes.push(`The most recent build request was: ${context.data.lastBuild.trim()}`);
  }

  const selection = typeof context.data.selection === "string" ? context.data.selection.trim() : "";
  if (selection) {
    const clippedSelection = selection.length > 800 ? `${selection.slice(0, 800)}\n… (truncated)` : selection;
    notes.push(`The user selected this code:\n\n${clippedSelection}`);
  }

  // An explicit “line twelve” beats the cursor line; otherwise show where the
  // caret is so “this” has something concrete to attach to.
  const askedLine = lineFromTranscript(context.transcript);
  const line =
    askedLine ?? (typeof context.data.line === "number" ? Math.max(1, Math.floor(context.data.line)) : null);
  if (line) {
    const source = trimmedLine(code, line);
    if (source) notes.push(`Line ${line} is: ${source}`);
  }

  // A tiny model attends to the current turn far better than to a long system
  // message, so the file travels with the question rather than above it.
  const messages: BrainMessage[] = [
    {
      role: "system",
      content: [
        "You are Lyra, the coding lead inside a JavaScript code playground.",
        "Answer in at most two spoken sentences.",
        "Say what the code does and name one concrete next edit.",
        "No markdown, lists or code blocks.",
        "Use the file, the selection and the recent run when the question says this, it or that.",
        "Use only the file and the conversation; if the answer isn't there, say so.",
      ].join(" "),
    },
  ];
  for (const turn of context.history.slice(-MAX_HISTORY_TURNS)) {
    if (turn.text) messages.push({ role: turn.role, content: turn.text });
  }
  messages.push({
    role: "user",
    content: [
      clipped ? `The file in the editor is:\n\n${clipped}` : "",
      notes.join("\n\n"),
      `Question: ${context.transcript}`,
    ]
      .filter(Boolean)
      .join("\n\n"),
  });
  return messages;
}

/** Chat tokens, markdown labels and a continued dialogue are never spoken. */
export function cleanBrainReply(text: string): string {
  return text
    .replace(/<\|[^|]*\|>/g, " ")
    .replace(/<\/?s>/g, " ")
    .replace(/\[\/?INST\]/g, " ")
    .split(/\n\s*(?:user|human)\s*[:：]/i)[0]!
    .split(/\n\s*(?:assistant|lyra)\s*[:：]/i)[0]!
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^(?:assistant|lyra)\s*[:：]\s*/i, "");
}

/**
 * The “what's next” prompt: one sentence, one edit, real identifiers only. The
 * file travels with the question because a 360M model attends to the last turn
 * far better than to a system message.
 */
export function guideMessages(context: AssistantContext): BrainMessage[] {
  const code = typeof context.data.code === "string" ? context.data.code.trim() : "";
  const clipped = code.length > MAX_CODE_CHARS ? `${code.slice(0, MAX_CODE_CHARS)}\n… (truncated)` : code;
  const names = guideNames(code);
  const rules = [
    "You write one JavaScript edit for the file in a code playground.",
    "Reply with exactly one short sentence and nothing else.",
    "Start with an edit verb such as Add, Change, Replace, Remove, Rename, Move, Return, Guard, Use or Wrap.",
    "Name the function or variable the edit changes, using a real name from the file.",
    "Do not explain, justify, greet, ask a question, or use markdown.",
    "Use only the file's own APIs and standard JavaScript; never invent a method.",
  ].join(" ");
  return [
    { role: "system", content: rules },
    {
      role: "user",
      content: clipped
        ? `The file in the editor is:\n\n${clipped}${
            names.length ? `\nNames in this file: ${names.join(", ")}` : ""
          }\n\n${GUIDE_QUESTION}\nNext edit:`
        : `${GUIDE_QUESTION}\nNext edit:`
    },
  ];
}

/** Unique real names in the file, in the order they appear. */
function guideNames(code: string): string[] {
  return [...new Set(codeNames(code).map((entry) => entry.word))].slice(0, 12);
}

/**
 * Second chance: the model already had the idea, it just padded it. Rewriting a
 * sentence into a command is the task this model does best.
 */
export function guideRewriteMessages(
  context: AssistantContext,
  suggestion: string,
  rejection: string,
): BrainMessage[] {
  const code = typeof context.data.code === "string" ? context.data.code : "";
  const names = guideNames(code);
  return [
    {
      role: "system",
      content: [
        "You rewrite a coding suggestion as one JavaScript edit command.",
        "Reply only with the rewritten sentence, never an explanation.",
        `The previous wording was rejected because ${rejection}.`,
        "Start with one edit verb: Add, Change, Replace, Remove, Rename, Move, Return, Guard, Use or Wrap.",
        "Keep the edit the suggestion names; do not invent a new one.",
        "Name a real identifier from the list.",
      ].join(" "),
    },
    {
      role: "user",
      content: `Suggestion: ${suggestion.slice(0, 400)}${
        names.length ? `\nNames in this file: ${names.join(", ")}` : ""
      }\nNext edit:`,
    },
  ];
}

export interface GuideVerdict {
  ok: boolean;
  /** The sentence to speak when `ok`; otherwise the rejected text. */
  text: string;
  reason?: string;
}

/** Remove the lead-in that turns an edit into advice (“You could …”). */
function guideStripLeadIn(value: string): string {
  return value
    .replace(/^\s*(?:and|but|then|so)\s+/i, "")
    .replace(
      /^(?:one|the)\s+(?:most\s+)?(?:important|useful|essential|logical|valuable|beneficial)?\s*next\s+(?:step|edit)\s+(?:would\s+be|could\s+be|is|might\s+be)\s+to\s+/i,
      "",
    )
    .replace(
      /^(?:you\s+(?:should|could|can|might\s+want\s+to)|we\s+(?:should|can)|i\s+(?:would|suggest|recommend|think|believe|guess))\s+/i,
      "",
    )
    .replace(/^(?:instead|perhaps|maybe),?\s+/i, "")
    .replace(/^(?:suggest(?:s|ing)?|consider)\s+/i, "")
    .replace(/^to\s+/i, "")
    .replace(/^for\s+example,?\s+/i, "")
    .trim();
}

function isEditClause(value: string): boolean {
  const first = /^[A-Za-z_$][\w$]*/.exec(value)?.[0].toLowerCase() ?? "";
  return GUIDE_VERBS.has(first) || GUIDE_GERUNDS.has(first);
}

/** “adding a guard” → “add a guard”, so a gerund becomes the edit itself. */
function imperativeFromGerund(value: string): string {
  const match = /^([A-Za-z]+ing)\b/.exec(value);
  if (!match) return value;
  const base = GUIDE_GERUNDS.get(match[1]!.toLowerCase());
  if (!base) return value;
  return `${base}${value.slice(match[1]!.length)}`;
}

/** Walk the top-level characters of `text`, skipping code and string contents. */
function scanTopLevel(text: string, onChar: (char: string, index: number) => void): void {
  let depth = 0;
  let quote = "";
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index]!;
    if (quote) {
      if (char === "\\") index += 1;
      else if (char === quote) quote = "";
      continue;
    }
    // An apostrophe inside a word (“don't”) is prose, not a string opener.
    if (char === "'" && /[\w$]/.test(text[index - 1] ?? "")) continue;
    if (char === '"' || char === "'" || char === "`") {
      quote = char;
      continue;
    }
    if (char === "(" || char === "[" || char === "{") {
      depth += 1;
      continue;
    }
    if (char === ")" || char === "]" || char === "}") {
      depth = Math.max(0, depth - 1);
      continue;
    }
    if (depth === 0) onChar(char, index);
  }
}

/**
 * Split at top-level clause punctuation only: a comma, colon or semicolon
 * inside a call, array, object or string is code, not the end of a clause. A
 * ternary's colon is not a separator either.
 */
function splitClauses(sentence: string): string[] {
  const cuts: number[] = [];
  let ternary = false;
  scanTopLevel(sentence, (char, index) => {
    if (char === "?") {
      ternary = true;
      return;
    }
    if (char === ":") {
      if (ternary) ternary = false;
      else cuts.push(index);
      return;
    }
    if (char === "," || char === ";") cuts.push(index);
  });
  const clauses: string[] = [];
  let start = 0;
  for (const cut of cuts) {
    const clause = sentence.slice(start, cut).trim();
    if (clause) clauses.push(clause);
    start = cut + 1;
  }
  const tail = sentence.slice(start).trim();
  if (tail) clauses.push(tail);
  return clauses.flatMap((clause) => clause.split(/\s+(?:and then|then|so that|so)\s+/i));
}

/** End of the first sentence, ignoring punctuation inside code or strings. */
function firstSentenceEnd(text: string): number {
  let end = -1;
  scanTopLevel(text, (char, index) => {
    if (end === -1 && (char === "." || char === "!") && /\s/.test(text[index + 1] ?? " ")) {
      end = index + 1;
    }
  });
  return end;
}

/** A name from the file, a real JS term, or a code token makes an edit concrete. */
function hasConcreteEvidence(value: string, names: Set<string>): boolean {
  const words = value.match(/[A-Za-z_$][\w$]*/g) ?? [];
  return (
    words.some((word) => names.has(word) || GUIDE_JS_TERMS.has(word)) ||
    GUIDE_CODE_SHAPE.test(value)
  );
}

/** The first clause that reads as a concrete edit, if the sentence rambles. */
function findEditClause(sentence: string, names: Set<string>): string {
  let firstEdit = "";
  for (const clause of splitClauses(sentence)) {
    const cleaned = guideStripLeadIn(clause);
    if (!isEditClause(cleaned)) continue;
    if (hasConcreteEvidence(cleaned, names)) return cleaned;
    if (!firstEdit) firstEdit = cleaned;
  }
  return firstEdit;
}

/**
 * The answer the model meant, not the paragraph around it: the first clause in
 * it that starts like an edit, or its first sentence when none does. The model
 * rambles; whatever it says around the edit is dropped here.
 */
export function guideSentence(raw: string, code: string): string {
  let text = cleanBrainReply(raw)
    .replace(/\*\*/g, "")
    .replace(/^(?:next edit|edit|answer)\s*[:：]\s*/i, "")
    .replace(/^please\s+/i, "")
    .trim();
  // A template literal is code: keep its backticks or it stops being JavaScript.
  if (!text.includes("${")) text = text.replace(/`/g, "");
  const end = firstSentenceEnd(text);
  const firstSentence = end !== -1 ? text.slice(0, end) : text;
  const names = new Set(codeNames(code).map((entry) => entry.word));
  let clause = findEditClause(text, names) || firstSentence;
  const clauseEnd = firstSentenceEnd(clause);
  if (clauseEnd !== -1) clause = clause.slice(0, clauseEnd);
  let cleaned = guideStripLeadIn(clause)
    .replace(/\s+(?:like so|as follows)\s*[:.]?$/i, "")
    .replace(/[,\s:;]+$/, "")
    .trim();
  cleaned = imperativeFromGerund(cleaned);
  if (!cleaned) return "";
  cleaned = cleaned.charAt(0).toUpperCase() + cleaned.slice(1);
  return /[.!?]$/.test(cleaned) ? cleaned : `${cleaned}.`;
}

export function validateGuideReply(raw: string, code: string): GuideVerdict {
  const text = guideSentence(raw, code);
  if (!text) return { ok: false, text, reason: "the reply was empty" };
  if (text.length > MAX_GUIDE_CHARS) {
    return { ok: false, text, reason: "the reply was too long to be one edit" };
  }
  if (/\?\s*$/.test(text)) {
    return { ok: false, text, reason: "the reply asked a question instead of editing" };
  }
  if (GUIDE_EXPLANATION.test(text)) {
    return { ok: false, text, reason: "the reply explained instead of editing" };
  }
  const first = /^[A-Za-z_$][\w$]*/.exec(text)?.[0].toLowerCase() ?? "";
  if (!GUIDE_VERBS.has(first)) {
    return { ok: false, text, reason: "the reply did not start with an edit verb" };
  }

  const names = new Set(codeNames(code).map((entry) => entry.word));
  if (!hasConcreteEvidence(text, names)) {
    return { ok: false, text, reason: "the reply did not name anything from the file" };
  }

  for (const match of text.matchAll(/\bconsole\.([A-Za-z_$][\w$]*)/g)) {
    if (!CONSOLE_METHODS.has(match[1]!)) {
      return { ok: false, text, reason: `console.${match[1]} is not a JavaScript method` };
    }
  }
  // A member call must be a standard method, a console method, or a name the
  // file defines: `console.print` and `items.last` are the same invention.
  for (const match of text.matchAll(/\b([A-Za-z_$][\w$]*)\.([A-Za-z_$][\w$]*)\s*\(/g)) {
    const receiver = match[1]!;
    const member = match[2]!;
    if (receiver === "console") continue;
    if (BUILTIN_MEMBERS.has(member) || names.has(member)) continue;
    return { ok: false, text, reason: `${receiver}.${member}() is not in the file or JavaScript` };
  }
  // A property read on the file's own value must exist in the file or be
  // universal: `scores.total` is as invented as `console.print`.
  for (const match of text.matchAll(/\b([A-Za-z_$][\w$]*)\.([A-Za-z_$][\w$]*)\b(?!\s*\()/g)) {
    const receiver = match[1]!;
    const property = match[2]!;
    if (!names.has(receiver)) continue;
    if (names.has(property) || BUILTIN_MEMBERS.has(property) || BUILTIN_PROPERTIES.has(property)) {
      continue;
    }
    return { ok: false, text, reason: `${receiver}.${property} is not in the file` };
  }
  // Bare calls must be the file's own functions or real globals.
  for (const match of text.matchAll(/(^|[^.\w$])([A-Za-z_$][\w$]*)\s*\(/g)) {
    const name = match[2]!;
    if (CONTROL_CALLS.has(name) || names.has(name) || BUILTIN_CALLS.has(name)) continue;
    return { ok: false, text, reason: `${name}() is not in the file or JavaScript` };
  }
  return { ok: true, text };
}

/** Only the app's own guide question takes the strict path; chat stays chat. */
function isGuideTranscript(text: string): boolean {
  return text.trim().toLowerCase() === GUIDE_QUESTION.toLowerCase();
}

/**
 * Speech-to-text is the weak link, not the intent. Give the model the words it
 * heard, ask for the corrected command, and keep the output shape explicit.
 * The 360M model follows the short example far better than a long code window —
 * so the file arrives as the caret's line and its real names, not as source.
 */
export function repairMessages(transcript: string, context?: RepairContext): BrainMessage[] {
  const rules = [
    "You fix misheard coding words in spoken JavaScript commands.",
    "Reply only with the corrected command, never an explanation.",
    "Example: “renaim total too sum” becomes “rename total to sum”.",
  ].join(" ");
  const editor = context ? repairContextPrompt(context) : "";
  return [
    {
      role: "system",
      content: editor
        ? `${rules}\n${editor}\nIf a heard name sounds like one of these, use that name exactly; do not make up a different one.`
        : rules,
    },
    {
      role: "user",
      content: `Spoken command: ${transcript}`,
    },
  ];
}

/** Strip labels, fences and a continued dialogue from a repair response. */
export function cleanSpeechRepair(text: string): string {
  let cleaned = text
    .replace(/<\|[^|]*\|>/g, " ")
    .replace(/<\/?s>/g, " ")
    .replace(/\[\/?INST\]/g, " ")
    .replace(/\r/g, "")
    .trim();

  let previous = "";
  while (previous !== cleaned) {
    previous = cleaned;
    cleaned = cleaned
      .replace(/^[\s\S]*?\bcorrected(?:\s+(?:code|command|instruction|line))?\s*[:：]\s*/i, "")
      .trim();
  }
  cleaned = cleaned.replace(/^```[^\n]*\n?/i, "").replace(/\n?```\s*$/i, "");
  cleaned = cleaned.replace(/^(?:sure|okay|ok|here(?:'s| is)[^\n:]*)[,:]\s*/i, "");
  cleaned = cleaned.split(/\n\s*(?:user|human|assistant|lyra)\s*[:：]/i)[0]!.trim();
  cleaned = cleaned
    .replace(/^[“”‘’"']+|[“”‘’"']+$/g, "")
    .replace(/[.。]\s*$/, "")
    // The model sometimes repairs “too” as “and to”; both mean the same edit.
    .replace(/\b(rename|replace|change)\s+([A-Za-z_$][\w$]*)\s+and\s+(to|with)\s+/gi, "$1 $2 $3 ")
    .trim();
  return cleaned.slice(0, 600).trim();
}

export interface BrainPipeline {
  tokenizer: unknown;
  invoke: (messages: BrainMessage[], options: Record<string, unknown>) => Promise<unknown>;
  Streamer: new (
    tokenizer: unknown,
    options: {
      skip_prompt?: boolean;
      skip_special_tokens?: boolean;
      callback_function?: (text: string) => void;
    },
  ) => unknown;
}

/** Injectable so the engine can be tested without the model download. */
export type BrainLoader = () => Promise<BrainPipeline>;

export interface BrainStreamOptions {
  /** Cap the answer. Repairs need far fewer tokens than a spoken review. */
  maxNewTokens?: number;
  doSample?: boolean;
  temperature?: number;
}

export interface BrainEngine {
  readonly name: string;
  /** Yield text as the model writes it; aborting `signal` stops the turn. */
  stream(
    messages: BrainMessage[],
    signal?: AbortSignal,
    options?: BrainStreamOptions,
  ): AsyncIterable<string>;
}

export interface SpeechRepairer {
  /** Correct a spoken edit; falls back to the input. */
  repair(transcript: string, code: string, line: number, signal?: AbortSignal): Promise<string>;
}

/** Deterministic decoding: a repair should not get creative with identifiers. */
export function createSpeechRepairer(engine: BrainEngine): SpeechRepairer {
  return {
    async repair(transcript, code, line, signal) {
      // The editor context is what turns a heard “tottle” into the file's “total”.
      // Names are resolved here rather than trusted to the model: a 360M model
      // shown a list of names invents plurals and singulars instead.
      const context = repairContext(code, line);
      const prepared = prepareCommand(transcript, context.identifiers);
      let output = "";
      for await (const chunk of engine.stream(repairMessages(prepared, context), signal, {
        maxNewTokens: 72,
        doSample: false,
        temperature: 0,
      })) {
        output += chunk;
      }
      const repaired = cleanSpeechRepair(output);
      if (!repaired) return prepared;
      // Let the model reword the command, but never re-aim a rename, and never
      // accept an answer that stopped being a command at all.
      const candidate = prepareCommand(repaired, context.identifiers);
      const usable = startsWithEditVerb(candidate) && keepsRenameTarget(prepared, candidate);
      return usable ? candidate : prepared;
    },
  };
}

interface TransformersModule {
  pipeline?: (task: string, model: string, options?: Record<string, unknown>) => Promise<unknown>;
  TextStreamer?: new (tokenizer: unknown, options: Record<string, unknown>) => unknown;
  env?: {
    backends?: {
      onnx?: { wasm?: { wasmPaths?: string | Record<string, string> } };
    };
  };
}

interface ProgressEventLike {
  status?: string;
}

async function pickDevice(): Promise<"webgpu" | "wasm"> {
  if (typeof navigator === "undefined") return "wasm";
  const gpu = (navigator as Navigator & { gpu?: { requestAdapter(): Promise<unknown | null> } }).gpu;
  if (!gpu) return "wasm";
  try {
    return (await gpu.requestAdapter()) ? "webgpu" : "wasm";
  } catch {
    return "wasm";
  }
}

function generatedText(output: unknown): string {
  const first = Array.isArray(output) ? output[0] : output;
  if (!first || typeof first !== "object") return "";
  const text = (first as { generated_text?: unknown }).generated_text;
  if (typeof text === "string") return text;
  if (Array.isArray(text)) {
    const last = text[text.length - 1] as { content?: unknown } | undefined;
    if (last && typeof last.content === "string") return last.content;
  }
  return "";
}

async function loadFromCdn(
  model: string,
  onStatus: (status: BrainStatus) => void,
): Promise<BrainPipeline> {
  const module = (await import(/* @vite-ignore */ TRANSFORMERS_CDN)) as TransformersModule;
  const build = module.pipeline;
  const Streamer = module.TextStreamer;
  if (typeof build !== "function" || typeof Streamer !== "function") {
    throw new Error("Transformers.js loaded, but it did not export text generation.");
  }
  // The browser bundle asks for its runtime next to itself; the .wasm files ship
  // in dist/. Point at them explicitly rather than trusting the bundle path.
  if (module.env?.backends?.onnx?.wasm) {
    module.env.backends.onnx.wasm.wasmPaths = TRANSFORMERS_ASSETS;
  }

  // Several files download in sequence and each reports its own percentage, so a
  // number would jump between them. Say it once instead.
  let announced = false;
  const device = await pickDevice();
  const create = (target: "webgpu" | "wasm") =>
    build("text-generation", model, {
      device: target,
      // WebGPU runs fp16 activations, so 4-bit weights stay small on a tiny GPU.
      // WASM uses the uint8 ONNX file: ~131 MB, versus ~262 MB for q8.
      dtype: target === "webgpu" ? "q4f16" : "uint8",
      progress_callback: (event: ProgressEventLike) => {
        if (event.status !== "progress" || announced) return;
        announced = true;
        onStatus({
          state: "loading",
          message: `Downloading the local model (~${target === "webgpu" ? "260" : "275"} MB) — first run only…`,
        });
      },
    });

  let pipe: { tokenizer?: unknown };
  try {
    pipe = (await create(device)) as { tokenizer?: unknown };
  } catch (error) {
    // WebGPU is uneven across drivers; a slow brain beats no brain.
    if (device !== "webgpu") throw error;
    pipe = (await create("wasm")) as { tokenizer?: unknown };
  }

  const invoke = pipe as unknown as (messages: BrainMessage[], options: Record<string, unknown>) => Promise<unknown>;
  return { tokenizer: pipe.tokenizer, invoke, Streamer: Streamer as BrainPipeline["Streamer"] };
}

export interface SuperlightBrainOptions {
  /** Hugging Face model id. Default `HuggingFaceTB/SmolLM2-360M-Instruct`. */
  model?: string;
  /** Injectable loader — return a text-generation pipeline from your own bundle. */
  load?: BrainLoader;
  /** Loading progress, for the local-AI status pill. */
  onStatus?: (status: BrainStatus) => void;
}

export function createSuperlightBrain(options: SuperlightBrainOptions = {}): BrainEngine {
  const model = options.model ?? DEFAULT_BRAIN_MODEL;
  let completion: BrainPipeline | null = null;
  let loading: Promise<BrainPipeline> | null = null;

  const report = (status: BrainStatus) => options.onStatus?.(status);
  const load = options.load ?? (() => loadFromCdn(model, report));

  const ready = (): Promise<BrainPipeline> => {
    if (completion) return Promise.resolve(completion);
    if (loading) return loading;
    report({ state: "loading", message: "Loading the brain…" });
    loading = Promise.resolve()
      .then(load)
      .then((loaded) => {
        completion = loaded;
        loading = null;
        report({ state: "ready" });
        return loaded;
      })
      .catch((error: unknown) => {
        const reason = error instanceof Error ? error : new Error(String(error));
        loading = null;
        report({ state: "error", message: reason.message });
        throw reason;
      });
    return loading;
  };

  return {
    name: "smollm",
    async *stream(messages, signal, streamOptions) {
      const brain = await ready();
      const queue: string[] = [];
      let wake: (() => void) | null = null;
      let done = false;
      let failed: unknown = null;
      let sawText = false;

      const streamer = new brain.Streamer(brain.tokenizer, {
        skip_prompt: true,
        skip_special_tokens: true,
        callback_function: (text: string) => {
          if (!text) return;
          if (text.trim()) sawText = true;
          queue.push(text);
          wake?.();
          wake = null;
        },
      });

      // A silent pipeline can wait forever; make the wait itself abortable so a
      // cancelled turn does not hold the editor until the model finishes.
      let onAbort: (() => void) | null = null;
      const aborted = new Promise<void>((resolve) => {
        if (!signal) return;
        onAbort = () => resolve();
        if (signal.aborted) onAbort();
        else signal.addEventListener("abort", onAbort, { once: true });
      });

      const running = brain
        .invoke(messages, {
          max_new_tokens: streamOptions?.maxNewTokens ?? 72,
          do_sample: streamOptions?.doSample ?? true,
          // A tiny model drifts into one-word or looping answers at high heat.
          temperature: streamOptions?.temperature ?? 0.4,
          top_p: 0.9,
          repetition_penalty: 1.15,
          no_repeat_ngram_size: 3,
          streamer,
          return_full_text: false,
        })
        .catch((error: unknown) => {
          failed = error;
        })
        .finally(() => {
          done = true;
          wake?.();
          wake = null;
        });

      try {
        while (!done || queue.length) {
          if (signal?.aborted) return;
          if (!queue.length) {
            await Promise.race([
              new Promise<void>((resolve) => {
                wake = resolve;
              }),
              aborted,
            ]);
            if (signal?.aborted) return;
            continue;
          }
          if (signal?.aborted) return;
          yield queue.shift()!;
        }
      } finally {
        if (onAbort) signal?.removeEventListener("abort", onAbort);
      }

      if (failed) throw failed;
      const output = await running;
      // Some pipelines write through their streamer; if this one didn't, the text
      // is still in the output.
      if (!sawText) {
        const text = cleanBrainReply(generatedText(output));
        if (text) yield text;
      }
    },
  };
}

async function* delegate(fallback: AssistantHandler, context: AssistantContext): AsyncGenerator<string> {
  const produced = await fallback(context);
  if (typeof produced === "string") {
    yield produced;
    return;
  }
  for await (const chunk of produced) {
    if (context.signal.aborted) return;
    yield chunk;
  }
}

/**
 * The guide turn is buffered, not streamed: one sentence can be checked before
 * it is spoken. A refused answer gets one stricter retry, then silence — the
 * scripted fallback would only replace rambling with prose of its own.
 */
async function* guideTurn(
  context: AssistantContext,
  engine: BrainEngine,
  onError?: (error: unknown) => void,
  onReady?: () => void,
): AsyncGenerator<string> {
  const code = typeof context.data.code === "string" ? context.data.code : "";
  let suggestion = "";
  let reason = "the reply was not one concrete edit";
  for (let attempt = 0; attempt < 2; attempt += 1) {
    if (context.signal.aborted) return;
    const messages =
      attempt === 0 ? guideMessages(context) : guideRewriteMessages(context, suggestion, reason);
    let output = "";
    try {
      for await (const chunk of engine.stream(messages, context.signal, {
        maxNewTokens: 48,
        doSample: false,
        temperature: 0,
      })) {
        output += chunk;
      }
    } catch (error) {
      // An aborted turn is a cancelled question, not a bad suggestion.
      if (context.signal.aborted) return;
      // A dead brain is not a bad suggestion either; report it and stop the guide.
      onError?.(error);
      return;
    }
    // A cancelled turn must not speak an answer that arrived after the cancel.
    if (context.signal.aborted) return;
    const verdict = validateGuideReply(output, code);
    if (verdict.ok) {
      onReady?.();
      yield verdict.text;
      return;
    }
    if (import.meta.env.DEV && typeof window !== "undefined") {
      console.debug(`[lyra] guide answer refused (${verdict.reason}): ${verdict.text}`);
    }
    suggestion = output.trim().slice(0, 400);
    reason = verdict.reason ?? reason;
  }
  // Two refused answers: say nothing. `guide()` reports there was no next step.
}

export function createBrainAssistant({
  engine,
  fallback,
  onError,
  onReady,
}: {
  engine: BrainEngine;
  fallback: AssistantHandler;
  onError?: (error: unknown) => void;
  /** The brain answered, so a previous failure is no longer the current state. */
  onReady?: () => void;
}): AssistantHandler {
  return async function* (context) {
    if (isGuideTranscript(context.transcript)) {
      yield* guideTurn(context, engine, onError, onReady);
      return;
    }
    let spoke = false;
    let failed = false;
    try {
      for await (const chunk of engine.stream(brainMessages(context), context.signal)) {
        if (context.signal.aborted) return;
        if (!chunk.trim()) {
          // A leading space is not an answer; keep only spacing between words.
          if (spoke) yield chunk;
          continue;
        }
        spoke = true;
        yield chunk;
      }
    } catch (error) {
      // A dead brain shouldn't take the turn with it, but the picker should say so.
      failed = true;
      onError?.(error);
    }
    if (!spoke && !context.signal.aborted) yield* delegate(fallback, context);
    else if (spoke && !failed) onReady?.();
  };
}

