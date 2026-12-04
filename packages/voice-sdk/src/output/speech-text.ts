/**
 * Turn written text into something worth hearing.
 *
 * Two modes:
 *  - prose (default): strips Markdown, skips fenced code blocks.
 *  - code: reads identifiers and symbols aloud ("const" / "total" / "equals").
 */

export interface SpeakableOptions {
  /** Treat the input as source code instead of prose. */
  code?: boolean;
  /** Hard cap before truncating. Default 6000 characters. */
  maxChars?: number;
}

const CODE_SYMBOLS: Array<[RegExp, string]> = [
  [/=>/g, " arrow "],
  [/===/g, " triple equals "],
  [/!==/g, " not equals "],
  [/==/g, " double equals "],
  [/!=/g, " not equals "],
  [/>=/g, " greater than or equal to "],
  [/<=/g, " less than or equal to "],
  [/&&/g, " and "],
  [/\|\|/g, " or "],
  [/\?\?/g, " nullish "],
  [/\.\.\./g, " spread "],
  [/[+]{2}/g, " plus plus "],
  [/[=]/g, " equals "],
  [/[+]/g, " plus "],
  [/[%]/g, " percent "],
  [/[*]/g, " times "],
  [/[/]/g, " slash "],
  [/[<]/g, " less than "],
  [/[>]/g, " greater than "],
  [/[&]/g, " and "],
  [/[|]/g, " or "],
  [/[!]/g, " not "],
  [/[~]/g, " tilde "],
  [/[?]/g, " "],
  [/[{}()[\]]/g, " "],
  [/[;]/g, ". "],
  [/[,]/g, ", "],
  [/[:]/g, " "],
];

function expandIdentifiers(text: string): string {
  return text
    // SCREAMING_SNAKE_CASE
    .replace(/\b([A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+)\b/g, (match) => match.toLowerCase().replace(/_/g, " "))
    // snake_case and kebab-case
    .replace(/\b([a-zA-Z][a-zA-Z0-9]*(?:[_-][a-zA-Z0-9]+)+)\b/g, (match) => match.replace(/[_-]/g, " "))
    // camelCase and PascalCase
    .replace(/\b([a-z]+)([A-Z][a-zA-Z0-9]*)\b/g, (_match, head: string, tail: string) =>
      `${head} ${tail.replace(/([a-z0-9])([A-Z])/g, "$1 $2").toLowerCase()}`,
    )
    .replace(/\b([A-Z][a-z]+)([A-Z][a-zA-Z0-9]*)\b/g, (_match, head: string, tail: string) =>
      `${head} ${tail.replace(/([a-z0-9])([A-Z])/g, "$1 $2").toLowerCase()}`,
    );
}

/** Code -> words, without reading every brace. */
export function humanizeCode(source: string): string {
  let text = source;
  // Comments: keep the words, drop the markers.
  text = text.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/\/\/[^\n]*/g, " ");
  text = expandIdentifiers(text);
  // Keep decimal points intact.
  text = text.replace(/(?<!\d)\.(?!\d)/g, " dot ");
  for (const [pattern, replacement] of CODE_SYMBOLS) text = text.replace(pattern, replacement);
  text = text
    .replace(/[`"']/g, " ")
    .replace(/\\n/g, " new line ")
    .replace(/\s+/g, " ")
    .trim();
  return text;
}

/** Markdown -> plain sentences. */
export function stripMarkdown(source: string): string {
  let text = source;
  text = text.replace(/```[\s\S]*?```/g, " code block. ");
  text = text.replace(/~~~[\s\S]*?~~~/g, " code block. ");
  text = text.replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1");
  text = text.replace(/\[([^\]]+)\]\([^)]*\)/g, "$1");
  text = text.replace(/<[^>]+>/g, " ");
  text = text.replace(/^\s{0,3}#{1,6}\s+/gm, "");
  text = text.replace(/^\s{0,3}>\s?/gm, "");
  text = text.replace(/^\s*[-*+]\s+/gm, "");
  text = text.replace(/^\s*\d+\.\s+/gm, "");
  text = text.replace(/`([^`]*)`/g, "$1");
  text = text.replace(/[*_~]{1,3}/g, "");
  text = text.replace(/\|/g, ", ");
  text = text.replace(/[ \t]+\n/g, "\n");
  text = text.replace(/([.!?:;])\n+/g, "$1 ");
  text = text.replace(/\n{2,}/g, ". ");
  text = text.replace(/\n/g, ". ");
  text = text.replace(/\.{2,}/g, ".");
  text = text.replace(/\s+/g, " ").trim();
  return text;
}

/**
 * Convert anything a model or a command wants to say into speakable text.
 *
 * ```ts
 * toSpeakable("## Done\n- added `retry()`");  // "Done. added retry()."
 * toSpeakable("const total = items.reduce(fn, 0)", { code: true });
 * // "const total equals items dot reduce fn, 0."
 * ```
 */
export function toSpeakable(input: string, options: SpeakableOptions = {}): string {
  const maxChars = options.maxChars ?? 6000;
  const trimmed = input.slice(0, maxChars);
  const text = options.code ? humanizeCode(trimmed) : stripMarkdown(trimmed);
  return text.replace(/\s+/g, " ").trim();
}
