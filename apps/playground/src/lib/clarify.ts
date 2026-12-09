/**
 * Clarify only when the request is genuinely underspecified.
 *
 * A deterministic recipe or a named follow-up is never ambiguous: asking a
 * question there would turn a working build into a conversation. The narrow
 * list below is deliberately boring — “make a game” has no shape a small local
 * model can infer, while “make a calculator” is specific enough to attempt.
 *
 * The ambiguity checks run before the “it is a recipe” guard on purpose: the
 * recipe matcher’s first hit for “reverse it” is the string recipe, but that is
 * a guess, not a decision. A clear object (“a string”, “a list”, “two numbers”)
 * suppresses the question.
 */

export interface Clarification {
  question: string;
  options: string[];
}

/**
 * “Build as heard” must not loop back into the same question. The suffix keeps
 * the original wording for the writer while telling the preflight that this
 * request already made its choice.
 */
export const BUILD_AS_HEARD_SUFFIX = " (build as heard)";

export interface ClarifyContext {
  hasPrevious?: boolean;
  isFollowUp?: boolean;
  /** A deterministic recipe matched, but the request may still be a family tie. */
  isRecipe?: boolean;
  /** The named target the host resolved, if any. */
  targetName?: string | null;
  /** Function names already in the workspace, for a new-vs-change question. */
  existingNames?: string[];
}

const VAGUE =
  /^(?:please\s+)?(?:build|make|write|create)\s+(?:me\s+)?(?:a|an|the|some)?\s*(game|app|application|website|tool|thing|program|script|project|something|anything)\s*[.!?]*$/i;

const FOLLOW_UP_NOUN =
  /\b(?:it|this|that|the function|the code|the build|the one)\b/i;

const OPTIONS: Record<string, { question: string; options: string[] }> = {
  game: {
    question: "What kind of game?",
    options: ["a dice roller", "a rock-paper-scissors round", "a score tracker"],
  },
  app: {
    question: "What should the app do?",
    options: ["a word counter", "a unit converter", "a to-do list helper"],
  },
  application: {
    question: "What should the app do?",
    options: ["a word counter", "a unit converter", "a to-do list helper"],
  },
  website: {
    question: "What should the page show?",
    options: ["a small landing section", "a contact card", "a pricing table"],
  },
  tool: {
    question: "What should the tool do?",
    options: ["clean up text", "format a number", "validate an input"],
  },
  thing: {
    question: "What should it do?",
    options: ["work with text", "work with numbers", "work with a list"],
  },
  something: {
    question: "What should it do?",
    options: ["reverse some text", "add up a list", "check a value"],
  },
  anything: {
    question: "What should it do?",
    options: ["reverse some text", "add up a list", "check a value"],
  },
  program: {
    question: "What should the program do?",
    options: ["count words", "run a countdown", "make a simple calculator"],
  },
  script: {
    question: "What should the script do?",
    options: ["count words", "run a countdown", "make a simple calculator"],
  },
  project: {
    question: "What should the project do first?",
    options: ["a word counter", "a number utility", "a text formatter"],
  },
};

const REVERSE_OBJECT =
  /\b(?:string|text|word|sentence|phrase|list|array|items?|numbers?|letters?|characters?)\b/i;
const SORT_OBJECT =
  /\b(?:words?|names?|strings?|text|letters?|numbers?|array|list|items?|values?)\b/i;
const COUNT_OBJECT =
  /\b(?:characters?|words?|items?|array|list|vowels?|numbers?|letters?|down)\b/i;
const ADD_OBJECT = /\b(?:two|2|numbers?|array|list|items?|and|plus)\b/i;
const AVERAGE_OBJECT = /\b(?:two|2|array|list|numbers?|items?)\b/i;

function wordCount(text: string): number {
  return text.split(/\s+/).filter(Boolean).length;
}

function shortRequest(text: string): boolean {
  return wordCount(text) <= 12;
}

function family(
  question: string,
  options: string[],
): Clarification {
  return { question, options };
}

/**
 * The command form of a clarification answer. Direct, actionable options are
 * returned as-is so a resolution such as “reverse a list” is not glued onto the
 * original ambiguous sentence. Label-style options still compose with it.
 */
export function clarifyAnswer(request: string, option: string, options: string[] = []): string {
  let answer = option.trim();
  if (!answer) return request.trim();
  const ordinal = /^(?:the\s+)?(first|second|third|last|1st|2nd|3rd)\b/i.exec(answer)?.[1]?.toLowerCase();
  if (ordinal && options.length) {
    const index =
      ordinal === "first" || ordinal === "1st"
        ? 0
        : ordinal === "second" || ordinal === "2nd"
          ? 1
          : ordinal === "third" || ordinal === "3rd"
            ? 2
            : options.length - 1;
    answer = options[index] ?? answer;
  } else {
    const exact = options.find((candidate) => candidate.toLowerCase() === answer.toLowerCase());
    if (exact) answer = exact;
  }
  if (/^just build it$/i.test(answer)) {
    return `${request.trim().replace(/[.!?]+$/, "")}${BUILD_AS_HEARD_SUFFIX}`;
  }
  if (
    /^(?:build|make|write|create|reverse|sort|add|sum|count|average|change)\b/i.test(
      answer,
    )
  ) {
    return answer;
  }
  return `${request.trim().replace(/[.!?]+$/, "")} — ${answer}`;
}

/**
 * Null means proceed. A clarification is returned only for a whole-sentence
 * vague noun, a genuine family tie, or an exact new-vs-change name collision.
 */
export function clarifyRequest(request: string, context: ClarifyContext = {}): Clarification | null {
  const trimmed = request.trim();
  if (!trimmed) return null;
  if (trimmed.endsWith(BUILD_AS_HEARD_SUFFIX)) return null;

  const known = new Set(
    [...(context.existingNames ?? []), ...(context.targetName ? [context.targetName] : [])].map(
      (name) => name.toLowerCase(),
    ),
  );

  // “make a function called add” already chose a name and a new declaration;
  // asking “add two numbers?” there would be a non-sequitur. A name collision is
  // the exception: replace the existing one or pick a new name before writing.
  const explicitName =
    /\b(?:called|named)\s+["']?([A-Za-z_$][\w$]*)["']?/i.exec(trimmed)?.[1] ?? null;
  const wantsNew = /\b(?:new|another|separate|fresh)\b/i.test(trimmed);
  if (explicitName && known.has(explicitName.toLowerCase()) && !wantsNew) {
    return family(`There is already a ${explicitName}. Replace it, or use a new name?`, [
      `change the existing ${explicitName} function`,
      `build a new function called ${explicitName}2`,
    ]);
  }
  const hasExplicitName = Boolean(explicitName);

  // New function, or change the one already here? Only for the exact shape
  // “make add” — not “make a function called add” or “make add async”.
  const exactName =
    /^(?:build|make|write|create)\s+(?:a\s+|an\s+)?(?:function\s+|helper\s+)?([A-Za-z_$][\w$]*)\s*[.!?]*$/i.exec(
      trimmed,
    )?.[1] ?? null;
  if (exactName) {
    if (known.has(exactName.toLowerCase())) {
      return family(`Build a new ${exactName}, or change the existing one?`, [
        `build a new function called ${exactName}`,
        `change the existing ${exactName} function`,
      ]);
    }
  }

  // A clear follow-up already has its target. Do not interrupt “make it async”
  // just because the word “it” could theoretically mean a new function. The
  // exact-name check above runs first so “make add” can still ask new-vs-change.
  if (context.isFollowUp) return null;

  if (
    !hasExplicitName &&
    shortRequest(trimmed) &&
    /\brevers(?:e|es|ed|ing)\b/i.test(trimmed) &&
    !REVERSE_OBJECT.test(trimmed) &&
    !/["'`]/.test(trimmed)
  ) {
    return family("Reverse text or a list?", ["reverse a string", "reverse a list"]);
  }

  if (
    !hasExplicitName &&
    shortRequest(trimmed) &&
    /\bsort(?:s|ed|ing)?\b/i.test(trimmed) &&
    !SORT_OBJECT.test(trimmed)
  ) {
    return family("Sort words or numbers?", ["sort the words", "sort the numbers"]);
  }

  if (
    !hasExplicitName &&
    shortRequest(trimmed) &&
    /\b(?:add(?:s|ed|ing)?|sums?|totals?)\b/i.test(trimmed) &&
    !ADD_OBJECT.test(trimmed)
  ) {
    return family("Add two numbers, or add up a list?", [
      "add two numbers",
      "add up a list of numbers",
    ]);
  }

  if (
    !hasExplicitName &&
    shortRequest(trimmed) &&
    /\bcount(?:s|ed|ing)?\b/i.test(trimmed) &&
    !COUNT_OBJECT.test(trimmed)
  ) {
    return family("Count characters, words, or items?", [
      "count the characters",
      "count the words",
      "count the items",
    ]);
  }

  if (
    !hasExplicitName &&
    shortRequest(trimmed) &&
    /\b(?:average|averages|mean)\b/i.test(trimmed) &&
    !AVERAGE_OBJECT.test(trimmed)
  ) {
    return family("Average two numbers, or a list?", [
      "average two numbers",
      "average a list of numbers",
    ]);
  }

  // A clear recipe or a host-resolved target wins over the vague-noun fallback.
  if (context.isRecipe || context.targetName) return null;
  if (FOLLOW_UP_NOUN.test(trimmed)) return null;
  const match = VAGUE.exec(trimmed);
  if (!match) return null;
  const noun = match[1]!.toLowerCase();
  return OPTIONS[noun] ?? null;
}
