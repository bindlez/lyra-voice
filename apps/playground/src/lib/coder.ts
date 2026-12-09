/**
 * The code-writing half of the assistant.
 *
 * A spoken request ("make a function that adds two numbers") becomes real code.
 * Common asks map to a known shape built here, so they work without waiting for
 * a tiny model. Everything else goes to the local model: the code is extracted
 * from whatever prose came with it, checked for syntax and blocking dialogs, and
 * asked for again once with the problem when it is not usable. The playground
 * stages the result as a reviewable draft and runs it; nothing here touches the
 * editor.
 */

import type { BuildContext, CheckCase, SynthesisResult } from "@lyra/voice";
import type { BrainEngine, BrainMessage } from "./brain";
import { scanCode } from "./safety";
import { renameCodeWord } from "./surgical";

/** The model is small: a long file would crowd out the request. */
const MAX_FILE_CHARS = 3_000;

/** Enough for a small function and its call, not a whole module. */
const MAX_NEW_TOKENS = 320;

/** One attempt may not hold the build forever, even if the model loops. */
const ATTEMPT_TIMEOUT_MS = 90_000;

const ASK_PREFIX =
  "(?:(?:please|lyra|hey\\s+lyra)[, ]+)?(?:(?:can|could|would|will)\\s+you\\s+(?:please\\s+)?)?";

const ASK = new RegExp(
  `^${ASK_PREFIX}(?:build|make|write|create|implement|generate|code)\\b`,
  "i",
);
/** These verbs are also ordinary dictation verbs; only a code noun makes them a build. */
const STRICT_VERB = new RegExp(`^${ASK_PREFIX}(?:make|write|create)\\b`, "i");
const CODE_NOUN_WORDS =
  "function|method|class|script|program|snippet|helper|code|loop|algorithm|calculator|game|app|component|sort|search|validator|converter|parser|formatter|checker";
const CODE_NOUN = new RegExp(`\\b(?:${CODE_NOUN_WORDS})\\b`, "i");

/** These are editor operations, questions or reviews, even when they contain “make”. */
const NOT_ASK =
  /^(?:please\s+)?(?:(?:add|write|make)\s+(?:a\s+|the\s+|this\s+|that\s+)?(?:comments?|lines?|blanks?|notes?)\b|(?:make|write)\s+(?:the|this|that|a|an)\s+(?:code|file|function|program|script)\s+(?:faster|shorter|better|cleaner|simpler|smaller|longer|quicker|tidier|neater)\b|insert|replace|rename|delete|remove|move|go\s+to|select|undo|redo|run|execute|stop|keep|discard|read|explain|what|why|how|show|find|fix)\b/i;

/** A request that refers back to the function the last build wrote. */
const FOLLOW_UP_REFERENCE =
  /\b(?:it|this|the (?:last|previous|same) (?:function|code|one)|the function|the code)\b/i;
const FOLLOW_UP_LEAD =
  /^(?:(?:now|also|and|then|please|can you|could you)\s+)*(?:make|change|update|adjust|modify|tweak|fix|improve|rename|call|name|turn|convert|add|remove|delete|use|return|handle)\b/i;
const NEW_TOPIC =
  /\b(?:new|another|separate|different|second)\s+(?:function|helper|script|program|one)\b/i;
// The same noun set as CODE_NOUN: “make a component”, “make a calculator” and
// “make a quick function” are new code, not revisions of the last function.
const NEW_FUNCTION = new RegExp(
  `\\b(?:a|an|another|new|separate|different|second|third)\\s+(?:(?:async|quick|working|clean|little|small|simple|short|generic|utility|tiny|basic|complete|fresh|reusable|new)\\s+)*(?:${CODE_NOUN_WORDS})\\b`,
  "i",
);

/**
 * Does this request revise what was just built? Deliberately conservative: no
 * previous build means no follow-up, and a request that asks for a new function
 * is a new topic even if it contains “it”.
 */
export function isFollowUpRequest(text: string, hasPrevious: boolean): boolean {
  if (!hasPrevious) return false;
  const trimmed = text.trim();
  if (!trimmed || NEW_TOPIC.test(trimmed)) return false;
  // “make a function that adds” is a new function, not a revision of the old
  // one — even though the sentence contains “that”. A reference to “the
  // function” or “it” is different and deliberately survives this guard.
  if (NEW_FUNCTION.test(trimmed) && !FOLLOW_UP_REFERENCE.test(trimmed)) return false;
  if (/\b(?:build|write|create|implement|generate)\b/i.test(trimmed) && !FOLLOW_UP_REFERENCE.test(trimmed)) {
    return false;
  }
  if (FOLLOW_UP_REFERENCE.test(trimmed)) return true;
  return FOLLOW_UP_LEAD.test(trimmed) && trimmed.split(/\s+/).length <= 12;
}

/** A spoken sentence that asks for code rather than asking about the code. */
export function isCodeRequest(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed || !ASK.test(trimmed) || NOT_ASK.test(trimmed)) return false;
  // “write a comment” and “make it shorter” are dictation and edits, not code
  // requests; in these verbs only an explicit code noun makes it a build.
  if (STRICT_VERB.test(trimmed) && !CODE_NOUN.test(trimmed)) return false;
  return true;
}

interface Recipe {
  name: string;
  params: string;
  body: string;
  /** Arguments for the sample call that proves the function works. */
  sample: string;
  test: (text: string) => boolean;
}

const RECIPES: Recipe[] = [
  {
    name: "countCharacters",
    params: "text",
    body: "  return text.length;",
    sample: '"hello"',
    test: (text) => /\bcharacters?\b/.test(text) && /\bcount(?:s|ed|ing)?\b/.test(text),
  },
  {
    name: "countWords",
    params: "text",
    body: "  return text.trim().split(/\\s+/).filter(Boolean).length;",
    sample: '"the quick brown fox"',
    test: (text) => /\bcount(?:s|ed|ing)?\b/.test(text) && /\bwords?\b/.test(text),
  },
  {
    name: "add",
    params: "a, b",
    body: "  return a + b;",
    sample: "2, 3",
    test: (text) =>
      /\b(?:adds?|adding|plus|sum)\b/.test(text) &&
      /\b(?:two|2|numbers?|and)\b/.test(text) &&
      !/\b(?:array|list|items)\b/.test(text),
  },
  {
    name: "sum",
    params: "numbers",
    body: "  return numbers.reduce((total, n) => total + n, 0);",
    sample: "[4, 8, 15, 16, 23, 42]",
    test: (text) =>
      /\b(?:sum|total|adds?\s+up|add\s+up)\b/.test(text) &&
      /\b(?:array|list|numbers|items)\b/.test(text),
  },
  {
    name: "average",
    params: "a, b",
    body: "  return (a + b) / 2;",
    sample: "2, 3",
    test: (text) =>
      /\b(?:average|averages|mean)\b/.test(text) &&
      /\b(?:two|2)\b/.test(text) &&
      !/\b(?:array|list|items)\b/.test(text),
  },
  {
    name: "average",
    params: "numbers",
    body: "  if (!numbers.length) return 0;\n  return numbers.reduce((total, n) => total + n, 0) / numbers.length;",
    sample: "[4, 8, 15, 16, 23, 42]",
    test: (text) => /\b(?:average|averages|mean)\b/.test(text),
  },
  {
    name: "clamp",
    params: "value, min, max",
    body: "  return Math.min(Math.max(value, min), max);",
    sample: "15, 0, 10",
    test: (text) => /\bclamp(?:s|ed|ing)?\b/.test(text),
  },
  {
    name: "largest",
    params: "a, b",
    body: "  return Math.max(a, b);",
    sample: "2, 3",
    test: (text) =>
      /\b(?:largest|maximum|max|biggest)\b/.test(text) &&
      /\b(?:two|2)\b/.test(text) &&
      !/\b(?:array|list|items)\b/.test(text),
  },
  {
    name: "largest",
    params: "numbers",
    body: "  return Math.max(...numbers);",
    sample: "[4, 8, 15, 16, 23, 42]",
    test: (text) => /\b(?:largest|maximum|max|biggest)\b/.test(text),
  },
  {
    name: "smallest",
    params: "a, b",
    body: "  return Math.min(a, b);",
    sample: "2, 3",
    test: (text) =>
      /\b(?:smallest|minimum|min)\b/.test(text) &&
      /\b(?:two|2)\b/.test(text) &&
      !/\b(?:array|list|items)\b/.test(text),
  },
  {
    name: "smallest",
    params: "numbers",
    body: "  return Math.min(...numbers);",
    sample: "[4, 8, 15, 16, 23, 42]",
    test: (text) => /\b(?:smallest|minimum|min)\b/.test(text),
  },
  {
    name: "factorial",
    params: "number",
    body: "  let result = 1;\n  for (let n = 2; n <= number; n += 1) result *= n;\n  return result;",
    sample: "5",
    test: (text) => /\bfactorial\b/.test(text),
  },
  {
    name: "fibonacci",
    params: "count",
    body: "  let previous = 0;\n  let current = 1;\n  for (let i = 0; i < count; i += 1) {\n    [previous, current] = [current, previous + current];\n  }\n  return previous;",
    sample: "10",
    test: (text) => /\bfibonacci\b/.test(text),
  },
  {
    name: "reverseList",
    params: "items",
    body: "  return [...items].reverse();",
    sample: "[1, 2, 3]",
    test: (text) =>
      /\brevers(?:e|es|ed|ing)\b/.test(text) && /\b(?:array|list|items)\b/.test(text),
  },
  {
    name: "reverse",
    params: "text",
    body: '  return text.split("").reverse().join("");',
    sample: '"hello world"',
    test: (text) => /\brevers(?:e|es|ed|ing)\b/.test(text),
  },
  {
    name: "capitalize",
    params: "text",
    body: "  return text.charAt(0).toUpperCase() + text.slice(1);",
    sample: '"hello world"',
    test: (text) => /\bcapitali[sz](?:e|es|ed|ing)\b/.test(text),
  },
  {
    name: "unique",
    params: "items",
    body: "  return [...new Set(items)];",
    sample: "[1, 2, 2, 3, 3, 4]",
    test: (text) => /\b(?:unique|duplicates?|dedupe)\b/.test(text),
  },
  {
    name: "sortWords",
    params: "words",
    body: "  return [...words].sort();",
    sample: '["Ada", "Grace", "Linus"]',
    test: (text) =>
      /\bsort(?:s|ed|ing)?\b/.test(text) &&
      /\b(?:names?|words?|strings?|text|letters?)\b/.test(text),
  },
  {
    name: "sort",
    params: "numbers",
    body: "  return [...numbers].sort((a, b) => a - b);",
    sample: "[5, 2, 9, 1, 7]",
    test: (text) => /\bsort(?:s|ed|ing)?\b/.test(text),
  },
  {
    name: "isEven",
    params: "number",
    body: "  return number % 2 === 0;",
    sample: "42",
    test: (text) => /\beven\b/.test(text),
  },
  {
    name: "isOdd",
    params: "number",
    body: "  return number % 2 !== 0;",
    sample: "7",
    test: (text) => /\bodd\b/.test(text),
  },
  {
    name: "countItems",
    params: "items",
    body: "  return items.length;",
    sample: "[4, 8, 15, 16]",
    test: (text) =>
      /\bcount(?:s|ed|ing)?\b/.test(text) && /\b(?:items?|array|list)\b/.test(text),
  },
  {
    name: "helloWorld",
    params: "",
    body: '  return "Hello, World!";',
    sample: "",
    test: (text) => /\bhello\s+world\b/.test(text),
  },
  {
    name: "greet",
    params: "name",
    body: '  return "Hello, " + name + "!";',
    sample: '"Ada"',
    test: (text) => /\bgreet(?:s|ed|ing)?\b/.test(text) || /\b(?:hello|welcome)\b/.test(text),
  },
  {
    name: "double",
    params: "number",
    body: "  return number * 2;",
    sample: "21",
    test: (text) => /\bdouble(?:s|d)?\b/.test(text),
  },
  {
    name: "square",
    params: "number",
    body: "  return number * number;",
    sample: "9",
    test: (text) => /\bsquare(?:s|d)?\b/.test(text),
  },
  {
    name: "multiply",
    params: "a, b",
    body: "  return a * b;",
    sample: "6, 7",
    test: (text) => /\bmultipl(?:y|ies|ied|ying)\b/.test(text),
  },
  {
    name: "divide",
    params: "a, b",
    body: "  return a / b;",
    sample: "20, 4",
    test: (text) => /\bdivi(?:de|des|ded|ding)\b/.test(text),
  },
  {
    name: "subtract",
    params: "a, b",
    body: "  return a - b;",
    sample: "10, 4",
    test: (text) => /\b(?:subtract(?:s|ed|ing)?|minus|difference)\b/.test(text),
  },
  {
    name: "stringLength",
    params: "text",
    body: "  return text.length;",
    sample: '"hello"',
    test: (text) =>
      /\blength\b/.test(text) && /\b(?:string|text|sentence|phrase|word)\b/.test(text),
  },
  {
    name: "countVowels",
    params: "text",
    body: "  return (text.match(/[aeiou]/gi) ?? []).length;",
    sample: '"hello world"',
    test: (text) => /\bvowels?\b/.test(text) && /\bcount(?:s|ed|ing)?\b/.test(text),
  },
  {
    name: "isPalindrome",
    params: "text",
    body: '  const cleaned = text.toLowerCase().replace(/[^a-z0-9]/g, "");\n  return cleaned === cleaned.split("").reverse().join("");',
    sample: '"racecar"',
    test: (text) => /\bpalindromes?\b/.test(text),
  },
  {
    name: "isValidEmail",
    params: "email",
    body: "  return /^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$/.test(email);",
    sample: '"ada@example.com"',
    test: (text) =>
      /\be-?mails?\b/.test(text) &&
      /\b(?:validat(?:e|es|ed|ing|ion|or)|valid|check|verify)\b/.test(text),
  },
  {
    name: "titleCase",
    params: "text",
    body: "  return text.replace(/\\w\\S*/g, (word) => word.charAt(0).toUpperCase() + word.slice(1).toLowerCase());",
    sample: '"hello world"',
    test: (text) => /\btitle\s*cases?\b/.test(text),
  },
  {
    name: "slugify",
    params: "text",
    body: '  return text.toLowerCase().trim().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");',
    sample: '"Hello, World!"',
    test: (text) => /\bslugif(?:y|ies|ied)\b/.test(text),
  },
  {
    name: "trim",
    params: "text",
    body: "  return text.trim();",
    sample: '"  hello  "',
    test: (text) => /\btrim(?:s|med|ming)?\b/.test(text),
  },
  {
    name: "removeWhitespace",
    params: "text",
    body: '  return text.replace(/\\s+/g, "");',
    sample: '"a b c"',
    test: (text) =>
      /\b(?:removes?|removing|strips?|stripping|deletes?|deleting)\b/.test(text) &&
      /\b(?:whitespace|spaces?)\b/.test(text),
  },
  {
    name: "truncate",
    params: "text, length",
    body: '  return text.length > length ? text.slice(0, length) + "…" : text;',
    sample: '"hello world", 5',
    test: (text) => /\btruncat(?:e|es|ed|ing)\b/.test(text),
  },
  {
    name: "shuffle",
    params: "items",
    body: "  const copy = [...items];\n  for (let i = copy.length - 1; i > 0; i -= 1) {\n    const j = Math.floor(Math.random() * (i + 1));\n    [copy[i], copy[j]] = [copy[j], copy[i]];\n  }\n  return copy;",
    sample: "[1, 2, 3, 4]",
    test: (text) => /\bshuffle(?:s|d|ing)?\b/.test(text),
  },
  {
    name: "countdown",
    params: "number",
    body: "  const result = [];\n  for (let n = number; n > 0; n -= 1) result.push(n);\n  return result;",
    sample: "5",
    test: (text) => /\bcountdowns?\b/.test(text) || /\bcount(?:s|ed|ing)?\s+down\b/.test(text),
  },
  {
    name: "range",
    params: "start, end",
    body: "  const result = [];\n  for (let n = start; n <= end; n += 1) result.push(n);\n  return result;",
    sample: "1, 5",
    test: (text) =>
      /\brange\b/.test(text) &&
      /\b(?:from|to|between)\b/.test(text) &&
      !/\b(?:array|list)\b/.test(text),
  },
  {
    name: "flatten",
    params: "items",
    body: "  return items.flat(Infinity);",
    sample: "[1, [2, [3]]]",
    test: (text) => /\bflatten(?:s|ed|ing)?\b/.test(text),
  },
  {
    name: "isPrime",
    params: "number",
    body: "  if (number < 2) return false;\n  for (let i = 2; i <= Math.sqrt(number); i += 1) {\n    if (number % i === 0) return false;\n  }\n  return true;",
    sample: "29",
    test: (text) => /\bprimes?\b/.test(text) && !/\bfactors?\b/.test(text),
  },
  {
    name: "isLeapYear",
    params: "year",
    body: "  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;",
    sample: "2024",
    test: (text) => /\bleap\s*years?\b/.test(text),
  },
  {
    name: "celsiusToFahrenheit",
    params: "celsius",
    body: "  return (celsius * 9) / 5 + 32;",
    sample: "20",
    test: (text) => /\bcelsius\b/.test(text) && /\bfahrenheit\b/.test(text),
  },
];

/**
 * Expected sample output per recipe shape, keyed by name and parameters.
 * The runner formats strings as-is, numbers with String() and arrays with
 * JSON.stringify, which is what these values use.
 */
const RECIPE_EXPECTED: Record<string, string | undefined> = {
  "countCharacters|text": "5",
  "countWords|text": "4",
  "add|a, b": "5",
  "sum|numbers": "108",
  "average|a, b": "2.5",
  "average|numbers": "18",
  "clamp|value, min, max": "10",
  "largest|a, b": "3",
  "largest|numbers": "42",
  "smallest|a, b": "2",
  "smallest|numbers": "4",
  "factorial|number": "120",
  "fibonacci|count": "55",
  "reverseList|items": "[3,2,1]",
  "reverse|text": "dlrow olleh",
  "capitalize|text": "Hello world",
  "unique|items": "[1,2,3,4]",
  "sortWords|words": '["Ada","Grace","Linus"]',
  "sort|numbers": "[1,2,5,7,9]",
  "isEven|number": "true",
  "isOdd|number": "true",
  "countItems|items": "4",
  "helloWorld|": "Hello, World!",
  "greet|name": "Hello, Ada!",
  "double|number": "42",
  "square|number": "81",
  "multiply|a, b": "42",
  "divide|a, b": "5",
  "subtract|a, b": "6",
  "stringLength|text": "5",
  "countVowels|text": "3",
  "isPalindrome|text": "true",
  "isValidEmail|email": "true",
  "titleCase|text": "Hello World",
  "slugify|text": "hello-world",
  "trim|text": "hello",
  "removeWhitespace|text": "abc",
  "truncate|text, length": "hello…",
  "shuffle|items": undefined,
  "countdown|number": "[5,4,3,2,1]",
  "range|start, end": "[1,2,3,4,5]",
  "flatten|items": "[1,2,3]",
  "isPrime|number": "true",
  "isLeapYear|year": "true",
  "celsiusToFahrenheit|celsius": "68",
};

/** A recipe whose proof is about shape rather than a fixed random result. */
const RECIPE_CHECK_EXPRESSION: Record<string, string> = {
  "shuffle|items": "{name}([1, 2, 3, 4]).length",
};

export interface RecipeQualityCase {
  name: string;
  code: string;
  check: CheckCase;
}

/** A testable catalog of every recipe and the proof it is supposed to pass. */
export function recipeQualityCases(): RecipeQualityCase[] {
  return RECIPES.map((recipe) => {
    const name = recipe.name;
    return {
      name,
      code: `function ${name}(${recipe.params}) {\n${recipe.body}\n}`,
      check: recipeChecks(recipe, name)[0]!,
    };
  });
}

function recipeChecks(recipe: Recipe, name: string): CheckCase[] {
  const key = `${recipe.name}|${recipe.params}`;
  const expression =
    RECIPE_CHECK_EXPRESSION[key]?.replace("{name}", name) ??
    `${name}(${recipe.sample})`;
  const customShape = Boolean(RECIPE_CHECK_EXPRESSION[key]);
  const expected = customShape ? "4" : RECIPE_EXPECTED[key];
  return [
    {
      id: `sample-${name}`,
      label: customShape
        ? `${name} keeps every item`
        : expected === undefined
          ? `${name} ran without throwing`
          : `${name} gives the sample answer`,
      expression,
      ...(expected !== undefined ? { expected } : {}),
    },
  ];
}

/** A name the speaker gave the function, e.g. “called total”. */
function spokenName(request: string): string | null {
  const match = request.match(/\b(?:called|named)\s+["']?([A-Za-z_$][\w$]*)["']?/i);
  return match?.[1] ?? null;
}

const RESERVED = new Set(
  "await async break case catch class const continue debugger default delete do else enum export extends false finally for function if implements import in instanceof interface let new null package private protected public return static super switch this throw true try typeof var void while with yield".split(
    " ",
  ),
);

/** A JS identifier, or null when the spoken name cannot be one. */
function safeName(name: string): string | null {
  const cleaned = name.replace(/[^A-Za-z0-9_$]/g, "");
  return /^[A-Za-z_$]/.test(cleaned) && !RESERVED.has(cleaned) ? cleaned : null;
}

/** Every declared function name, in source order. */
export function functionNames(code: string): string[] {
  return [...code.matchAll(/\b(?:async\s+)?function\s+([A-Za-z_$][\w$]*)/g)].map(
    (match) => match[1]!,
  );
}

/** The first function name in a block, or null for a straight script. */
export function functionName(code: string): string | null {
  const declared = functionNames(code)[0];
  if (declared) return declared;
  const arrow = code.match(
    /\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*=>/,
  );
  return arrow?.[1] ?? null;
}

/**
 * Turn “5 and 7” or “the empty list” into a JavaScript argument list. This is
 * for the “try it with …” path: it never guesses what a function does, it only
 * makes the spoken sample parse as the call the person asked for.
 */
export function sampleArgs(text: string): string | null {
  let source = text.trim().replace(/^(?:with|on|using)\s+/i, "").trim();
  if (!source) return null;
  const aliases: Record<string, string> = {
    "an empty list": "[]",
    "the empty list": "[]",
    "an empty array": "[]",
    "the empty array": "[]",
    "an empty string": '\"\"',
    "the empty string": '\"\"',
    "an empty object": "{}",
    "the empty object": "{}",
  };
  source = aliases[source.toLowerCase()] ?? source;

  const parts: string[] = [];
  let current = "";
  let depth = 0;
  let quote: string | null = null;
  for (let index = 0; index < source.length; index += 1) {
    const char = source[index]!;
    if (quote) {
      current += char;
      if (char === quote && source[index - 1] !== "\\") quote = null;
      continue;
    }
    if (char === '"' || char === "'" || char === "`") {
      quote = char;
      current += char;
      continue;
    }
    if (char === "[" || char === "(" || char === "{") depth += 1;
    if (char === "]" || char === ")" || char === "}") depth = Math.max(0, depth - 1);
    if (depth === 0 && char === ",") {
      parts.push(current);
      current = "";
      continue;
    }
    if (depth === 0 && source.slice(index, index + 5).toLowerCase() === " and ") {
      parts.push(current);
      current = "";
      index += 4;
      continue;
    }
    current += char;
  }
  parts.push(current);
  const args = parts.map((part) => part.trim()).filter(Boolean).join(", ");
  return args || null;
}

/** The runnable sample call for a built function, or null without a name/args. */
export function tryCallCode(name: string, argsText: string): string | null {
  const args = sampleArgs(argsText);
  return name && args ? `console.log(${name}(${args}));` : null;
}

/** “What does it return for an empty list?” → the argument list to run. */
export function questionSampleArgs(text: string): string | null {
  const match = /^what does it return (?:for|with|on)\s+(.+?)\s*\?*$/i.exec(text.trim());
  return match ? sampleArgs(match[1]!) : null;
}

/** Names or behavior words that would make “change it to …” a false rename. */
const RENAME_STOP = new Set([
  "a",
  "an",
  "the",
  "it",
  "this",
  "that",
  "something",
  "anything",
  "async",
  "lowercase",
  "uppercase",
  "sorted",
  "sort",
  "filter",
  "handle",
  "run",
  "work",
  "print",
  "log",
  "number",
  "string",
  "array",
  "list",
  "object",
  "boolean",
  "true",
  "false",
  "null",
  "undefined",
  "empty",
  "faster",
  "slower",
  "shorter",
  "longer",
  "cleaner",
  "better",
  "safe",
  "simple",
  "pure",
  "smaller",
  "larger",
]);

function cleanedFollowUp(request: string): string {
  return request
    .trim()
    .replace(/^(?:now|and|then|also|please|can you|could you)\s+/i, "")
    .replace(/[,.]?\s*please\s*$/i, "")
    .replace(/[.!?]+$/, "")
    .trim();
}

/**
 * The name a follow-up asks the function to take, or null when it is not a
 * rename. One parser for the deterministic rename, the merge decision and the
 * command path, so “change it to flip” cannot diverge from “rename it to flip”.
 */
export function renameTarget(request: string): string | null {
  const text = cleanedFollowUp(request);
  // A deterministic rename must be the whole request. “change it to handle
  // empty arrays” is a behavior request, not a rename to a function called
  // handle; it goes to the model with the previous function as context.
  const match =
    /^(?:rename|call|name|update|turn|convert|make)\s+(?:it|this|that|the function|the function'?s name|its name|the name)\s*(?:(?:to|as|into)\s+)?(?:be\s+called\s+)?["']?([A-Za-z_$][\w$]*)["']?$/i.exec(
      text,
    );
  const nameChange =
    /^change\s+(?:the\s+(?:function'?s\s+)?name|its\s+name)\s+(?:to|into)\s+["']?([A-Za-z_$][\w$]*)["']?$/i.exec(
      text,
    );
  const genericChange =
    /^change\s+it\s+(?:to|into)\s+(?:be\s+called\s+)?["']?([A-Za-z_$][\w$]*)["']?$/i.exec(
      text,
    );
  const found = match ?? nameChange ?? genericChange;
  if (!found) return null;
  const target = safeName(found[1]!);
  return target && !RENAME_STOP.has(target.toLowerCase()) ? target : null;
}

/**
 * The deterministic follow-up: rename the function the last build wrote, and
 * every call to it, without asking the model. Other follow-ups go to the model
 * with the previous function as context.
 */
export function reviseCode(previous: string, request: string): string | null {
  const code = previous.trim();
  const current = functionName(code);
  if (!current) return null;
  const target = renameTarget(request);
  if (!target || target === current) return null;
  // Use the surgical parser's rename so comments, strings, property keys and
  // the `.reverse()` string method are not rewritten with the function.
  const updated = renameCodeWord(code, current, target);
  if (!updated) return null;
  return syntaxIssue(updated) === null && codeConcern(updated) === null ? updated : null;
}

/** These are dictation or edits, not code requests, even though a recipe's loose
 * keyword (“hello”, “code”) might match them. */
const DICTATION_TARGET =
  /^(?:please\s+)?(?:write|make|add)\s+(?:a\s+|the\s+|this\s+|that\s+)?(?:comments?|lines?|blanks?|notes?)\b/i;
const COMPARATIVE_EDIT =
  /^(?:please\s+)?(?:make|write)\s+(?:the|this|that|a|an)\s+(?:code|file|function|program|script)\s+(?:faster|shorter|better|cleaner|simpler|smaller|longer|quicker|tidier|neater)\b/i;

/**
 * Build a function for a request that matches a known shape, with a sample call
 * that logs the result. Returns null when the request needs the model.
 */
export function synthesizeBuild(
  request: string,
  context?: BuildContext,
): SynthesisResult | null {
  const trimmed = request.trim();
  if (DICTATION_TARGET.test(trimmed) || COMPARATIVE_EDIT.test(trimmed)) return null;
  // A follow-up is never a new recipe: that would append a second function and
  // ignore what the person just built. Rename is the deterministic one.
  if (context?.previous && isFollowUpRequest(trimmed, true)) {
    const revised = reviseCode(context.previous.code, trimmed);
    if (!revised) return null;
    const name = functionName(revised);
    return {
      code: revised,
      ...(name
        ? {
            checks: [
              {
                id: `rename-${name}`,
                label: `${name} is callable after the rename`,
                expression: `typeof ${name} === "function"`,
                expected: "true",
              },
            ],
          }
        : {}),
    };
  }
  const text = trimmed.toLowerCase();
  const recipe = RECIPES.find((entry) => entry.test(text));
  if (!recipe) return null;
  const custom = spokenName(request);
  const name = (custom ? safeName(custom) : null) ?? recipe.name;
  const code = [
    `function ${name}(${recipe.params}) {`,
    recipe.body,
    "}",
    "",
    `console.log(${name}(${recipe.sample}));`,
  ].join("\n");
  // Hand-written recipes plus a name cannot normally fail, but a draft is a
  // promise that the code parses; never stage one that does not.
  return syntaxIssue(code) === null ? { code, checks: recipeChecks(recipe, name) } : null;
}

export function synthesizeCode(request: string, context?: BuildContext): string | null {
  return synthesizeBuild(request, context)?.code ?? null;
}

function clip(text: string, limit: number): string {
  const source = text.trim();
  return source.length > limit ? `${source.slice(0, limit)}\n… (truncated)` : source;
}

function clippedFile(file: string): string {
  return clip(file, MAX_FILE_CHARS);
}

/** The extra facts a small model cannot infer from the file alone. */
function contextNotes(request: string, context?: BuildContext): string[] {
  const notes: string[] = [];
  const run = context?.lastRun;
  if (run && !run.ok && run.error) {
    notes.push(`The last sandbox run failed with: ${run.error}`);
    if (run.code && /\b(?:fix|repair|error|fail|wrong)\b/i.test(request)) {
      notes.push(`The code that failed was:\n\n${clip(run.code, 1_600)}`);
    }
  }
  const selection = context?.selection?.trim();
  if (selection) notes.push(`The user selected this code:\n\n${clip(selection, 800)}`);
  const target = context?.target;
  if (target?.code?.trim()) {
    notes.push(
      `The user pointed at this exact block. Change only this block and keep its name unless asked:\n\n${clip(target.code, 1_600)}`,
    );
    if (target.line) {
      notes.push(`Keep the change on line ${target.line} of that block unless the request needs more.`);
    }
  } else if (target?.name) {
    notes.push(`The user pointed at the function “${target.name}” in the file.`);
  }
  const hint = context?.fixHint?.trim();
  if (hint) notes.push(`The user's hint for the fix: ${hint}`);
  const built = context?.built ?? [];
  if (built.length) {
    notes.push(
      `Other builds in this session:\n${built
        .slice(-4)
        .map((item) => `- ${item.name}: “${item.request}”`)
        .join("\n")}`,
    );
  }
  return notes;
}

export function codeMessages(
  file: string,
  request: string,
  context?: BuildContext,
): BrainMessage[] {
  const clipped = clippedFile(file);
  const notes = contextNotes(request, context);
  const previous = context?.previous;
  const named = (context?.built ?? [])
    .filter((item) => {
      if (!item.code?.trim()) return false;
      const escaped = item.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      return new RegExp(`\\b${escaped}\\b`, "i").test(request);
    })
    .slice(-2);
  const contextText = named.length
    ? named
        .map((item) => `// ${item.name}\n${clip(item.code!, 1_200)}`)
        .join("\n\n")
    : clipped;
  // A follow-up only needs the block it is revising. Sending the whole file
  // invites the small model to rewrite unrelated functions.
  const focus = context?.target?.code?.trim() || previous?.code?.trim() || "";
  if (previous && isFollowUpRequest(request, true)) {
    return [
      {
        role: "system",
        content: [
          "You update one JavaScript function in a code playground.",
          "Keep its name and existing behavior unless the request asks otherwise.",
          "Reply with the complete updated function and its sample call using console.log.",
          "Never use prompt, alert, document or window.",
          "Reply with code only: no explanation, no markdown fences.",
        ].join(" "),
      },
      {
        role: "user",
        content: [
          previous.code
            ? `The function you wrote for “${previous.request}” is:\n\n${clip(previous.code, 2_000)}`
            : "",
          focus ? `The block in the editor is:\n\n${clip(focus, 2_000)}` : "",
          notes.join("\n\n"),
          `Follow-up request: ${request}`,
          "Write the complete updated function, including its sample call. Start with:\nfunction",
        ]
          .filter(Boolean)
          .join("\n\n"),
      },
    ];
  }
  return [
    {
      role: "system",
      content: [
        "You write short JavaScript functions.",
        "Take inputs as function parameters.",
        "Call the function once with sample values and log the result using console.log.",
        "Never use prompt, alert, document or window.",
        "Reply with code only: no explanation, no markdown fences.",
      ].join(" "),
    },
    {
      role: "user",
      content: [
        contextText ? `The blocks this request names:\n\n${contextText}` : "",
        notes.join("\n\n"),
        `Request: ${request}\n\nWrite the JavaScript for the request. Start with:\nfunction`,
      ]
        .filter(Boolean)
        .join("\n\n"),
    },
  ];
}

export function repairCodeMessages(
  file: string,
  code: string,
  error: string,
  hint?: string,
): BrainMessage[] {
  const clipped = clippedFile(file);
  return [
    {
      role: "system",
      content: [
        "You fix JavaScript.",
        "Reply with the corrected code only: no explanation, no markdown fences.",
        "Change only what the problem requires.",
        "Never use prompt, alert, document or window.",
      ].join(" "),
    },
    {
      role: "user",
      content: [
        clipped ? `The file in the editor is:\n\n${clipped}` : "",
        `The code to fix is:\n\n${code.trim()}`,
        `It has this problem: ${error.trim()}`,
        hint?.trim() ? `The user's hint for the fix: ${hint.trim()}` : "",
        "Write only the corrected code:",
      ]
        .filter(Boolean)
        .join("\n\n"),
    },
  ];
}

/** A line that plausibly begins code, used to drop “Sure! Here is…” lead-ins. */
const CODE_START =
  /^\s*(?:\/\/|\/\*|\*|function\b|class\b|const\b|let\b|var\b|import\b|export\b|async\b|await\b|if\s*\(|for\s*\(|while\s*\(|try\b|switch\b|return\b|throw\b|console\.|[A-Za-z_$][\w$]*\s*\(|[{}[\]])/;

/** A trailing sentence that is prose rather than source, e.g. “This adds them.” */
const PROSE_LINE =
  /^(?:this|these|that|here|the code|i hope|hope|note|explanation|output|it will|you can)\b/i;

function looksLikeProse(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed) return false;
  if (trimmed.endsWith("```")) return true;
  return PROSE_LINE.test(trimmed) && !/[;{}()[\]=]/.test(trimmed);
}

/**
 * Pull the code out of a model answer: the longest fence when there is one,
 * then the first code-looking line to the last one. Prose around it is dropped.
 */
export function extractCode(raw: string): string {
  let text = raw.replace(/\r\n?/g, "\n").replace(/<\|[^|]*\|>/g, "").trim();
  if (!text) return "";

  const fences = [...text.matchAll(/```[a-zA-Z]*\s*\n?([\s\S]*?)```/g)]
    .map((match) => match[1]!.trim())
    .filter(Boolean);
  if (fences.length) text = fences.sort((left, right) => right.length - left.length)[0]!;

  const lines = text.split("\n");
  const start = lines.findIndex((line) => CODE_START.test(line));
  if (start === -1) return "";
  lines.splice(0, start);
  while (lines.length && looksLikeProse(lines[lines.length - 1]!)) lines.pop();
  return lines.join("\n").trim();
}

/**
 * The model continues a seeded “function” so a spoken task becomes a real
 * declaration, not a loose expression. A model that writes the keyword itself
 * is left alone.
 */
export function completeFunction(code: string): string {
  const trimmed = code.trim();
  if (!trimmed) return "";
  if (/^(?:function|class|const|let|var|async|console|if|for|while|return|try|import|export)\b/.test(trimmed)) {
    return trimmed;
  }
  return /^[A-Za-z_$][\w$]*\s*\(/.test(trimmed) ? `function ${trimmed}` : trimmed;
}

/** The parser the playground's sandbox uses, so a pass here means it can run. */
export function syntaxIssue(code: string): string | null {
  const source = code.trim();
  if (!source) return "the reply had no code";
  try {
    new Function(source);
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

function topLevelCall(code: string, name: string): boolean {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(
    `(?:^|\\n)\\s*(?:(?:const|let|var)\\s+[A-Za-z_$][\\w$]*\\s*=\\s*)?${escaped}\\s*\\(`,
    "m",
  ).test(code);
}

/**
 * Model code has to show that it works: a blocking dialog cannot be answered
 * here, and without a log or a sample call the draft proves nothing.
 */
export function codeConcern(code: string): string | null {
  if (/\b(?:prompt|alert)\s*\(/.test(code)) {
    return "it calls prompt or alert, which cannot run here";
  }
  if (/\bconsole\.log\s*\(/.test(code)) return null;
  const names = [...code.matchAll(/\bfunction\s+([A-Za-z_$][\w$]*)\s*\(/g)].map(
    (match) => match[1]!,
  );
  if (names.some((name) => topLevelCall(code, name))) return null;
  return "the code has no console.log or sample call, so it cannot show that it works";
}

/** A repaired version may only replace the same live draft, untouched. */
export function canApplyRepair(
  liveText: string,
  written: string,
  draft: { before: string } | null,
  before: string,
): boolean {
  return Boolean(draft) && liveText === written && draft!.before === before;
}

/** The file's first real declaration, used to spot a whole-file rewrite. */
function fileMarker(file: string): string {
  return (
    file
      .split("\n")
      .map((line) => line.trim())
      .find((line) => /^(?:function|class|const|let|var)\b/.test(line)) ?? ""
  );
}

/**
 * Put the written code into the file. A model that returns the whole updated
 * file replaces it; a model that returns only the new code appends it.
 */
export function mergeWrittenCode(
  file: string,
  written: string,
  context?: BuildContext,
  request = "",
): string {
  const code = written.trim();
  if (!code) return file;
  // A scoped follow-up may revise a block that is not the immediately previous
  // build. Replace only that block, and only when the block is still intact.
  const target = context?.target?.code?.trim();
  if (target && file.includes(target)) {
    const targetName = context?.target?.name ?? functionName(target);
    const nextName = functionName(code);
    if (!targetName || !nextName || nextName === targetName || code.includes(`function ${targetName}(`)) {
      const at = file.indexOf(target);
      return `${file.slice(0, at)}${code}${file.slice(at + target.length)}`;
    }
  }
  const previous = context?.previous?.code.trim();
  if (previous && file.includes(previous)) {
    const previousName = functionName(previous);
    const nextName = functionName(code);
    const renamed = renameTarget(request) !== null;
    // “change it to …” is a revision even when it is a behavior request (and
    // even if the model gives the result a different name). A fix is always
    // about the failed block. A new test or helper is appended instead.
    const fixing = /^(?:fix|repair)\b/i.test(request.trim());
    const changing =
      /^(?:please\s+)?(?:rename|call|name|change|update|turn|convert)\b/i.test(
        request.trim(),
      ) || /^(?:please\s+)?make\s+it\b/i.test(request.trim());
    const revises =
      fixing ||
      changing ||
      renamed ||
      !previousName ||
      !nextName ||
      nextName === previousName ||
      code.includes(`function ${previousName}(`) ||
      code.includes(`function ${previousName} (`);
    if (revises) {
      const at = file.indexOf(previous);
      return `${file.slice(0, at)}${code}${file.slice(at + previous.length)}`;
    }
  }
  const marker = fileMarker(file);
  if (marker.length > 8 && code.includes(marker)) return `${code}\n`;
  return `${file.trimEnd()}\n\n${code}\n`;
}

export interface WriteResult {
  ok: boolean;
  /** The extracted, parseable code when `ok`; empty otherwise. */
  code: string;
  attempts: number;
  reason?: string;
  checks?: CheckCase[];
  safety?: string;
}

export interface CodeWriter {
  /** Ask for code, validate it, and retry once with the problem. */
  write(
    file: string,
    request: string,
    signal: AbortSignal,
    context?: BuildContext,
    onProgress?: (progress: { text?: string; chars?: number }) => void,
  ): Promise<WriteResult>;
  /** One attempt at fixing code that parsed but failed while running. */
  repair(
    file: string,
    code: string,
    error: string,
    signal: AbortSignal,
    context?: BuildContext,
  ): Promise<string | null>;
}

class CodeTimeout extends Error {}

export interface CodeWriterOptions {
  /** Per-attempt budget; injectable for tests. Defaults to 90 s. */
  timeoutMs?: number;
}

/** A model-written function gets a visible smoke check, not a false “correct.” */
function smokeChecks(code: string): CheckCase[] | undefined {
  const name = functionNames(code).at(-1);
  return name
    ? [
        {
          id: `smoke-${name}`,
          label: `${name} is callable`,
          expression: `typeof ${name} === "function"`,
          expected: "true",
        },
      ]
    : undefined;
}

export function createCodeWriter(engine: BrainEngine, options: CodeWriterOptions = {}): CodeWriter {
  const timeoutMs = options.timeoutMs ?? ATTEMPT_TIMEOUT_MS;

  async function generate(
    messages: BrainMessage[],
    signal: AbortSignal,
    onChunk?: (raw: string) => void,
  ): Promise<string> {
    // The caller's signal still cancels; this only keeps one attempt from
    // taking minutes when a small model loops. A timed-out attempt is not
    // retried: the pipeline is still busy, so a second call would stack on it.
    const local = new AbortController();
    const stop = () => local.abort();
    signal.addEventListener("abort", stop);
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      stop();
    }, timeoutMs);
    let raw = "";
    try {
      for await (const chunk of engine.stream(messages, local.signal, {
        maxNewTokens: MAX_NEW_TOKENS,
        doSample: false,
        temperature: 0,
      })) {
        raw += chunk;
        onChunk?.(raw);
      }
    } finally {
      clearTimeout(timer);
      signal.removeEventListener("abort", stop);
    }
    if (timedOut) throw new CodeTimeout("the model took too long");
    return raw;
  }

  return {
    async write(file, request, signal, context, onProgress) {
      let suggestion = "";
      let reason = "the reply had no code";
      const progress = (raw: string) => {
        const text = completeFunction(extractCode(raw));
        onProgress?.({ text: text.slice(-1_200), chars: raw.length });
      };
      for (let attempt = 0; attempt < 2; attempt += 1) {
        if (signal.aborted) return { ok: false, code: "", attempts: attempt };
        let raw = "";
        try {
          raw =
            attempt === 0
              ? await generate(codeMessages(file, request, context), signal, progress)
              : await generate(repairCodeMessages(file, suggestion, reason, context?.fixHint), signal, progress);
        } catch (error) {
          return {
            ok: false,
            code: "",
            attempts: attempt + 1,
            reason: error instanceof Error ? error.message : String(error),
          };
        }
        if (signal.aborted) return { ok: false, code: "", attempts: attempt + 1 };
        const code = completeFunction(extractCode(raw));
        // A safety stop is not retried: the model should never get a second
        // chance to place network, storage or host-page access.
        const safety = scanCode(code);
        if (safety) return { ok: true, code, attempts: attempt + 1, safety };
        const issue = syntaxIssue(code) ?? codeConcern(code);
        if (!issue) {
          const checks = smokeChecks(code);
          return {
            ok: true,
            code,
            attempts: attempt + 1,
            ...(checks ? { checks } : {}),
          };
        }
        suggestion = code || raw.trim();
        reason = issue;
      }
      return { ok: false, code: "", attempts: 2, reason };
    },

    async repair(file, code, error, signal, context) {
      if (signal.aborted) return null;
      let raw = "";
      try {
        raw = await generate(repairCodeMessages(file, code, error, context?.fixHint), signal);
      } catch {
        return null;
      }
      if (signal.aborted) return null;
      const fixed = completeFunction(extractCode(raw));
      return fixed && !syntaxIssue(fixed) && !codeConcern(fixed) && !scanCode(fixed)
        ? fixed
        : null;
    },
  };
}
