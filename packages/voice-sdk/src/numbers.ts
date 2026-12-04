/**
 * Spoken numbers -> real numbers.
 *
 * Speech recognisers hand back "forty two" far more often than "42" when someone is
 * talking naturally, so number slots run every candidate through here.
 */

const SMALL: Record<string, number> = {
  zero: 0,
  oh: 0,
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  eleven: 11,
  twelve: 12,
  thirteen: 13,
  fourteen: 14,
  fifteen: 15,
  sixteen: 16,
  seventeen: 17,
  eighteen: 18,
  nineteen: 19,
};

const TENS: Record<string, number> = {
  twenty: 20,
  thirty: 30,
  forty: 40,
  fourty: 40, // a common misspelling, including from recognisers
  fifty: 50,
  sixty: 60,
  seventy: 70,
  eighty: 80,
  ninety: 90,
};

/**
 * Parse a number written as digits ("42") or words ("forty two",
 * "one hundred and five"). Returns `null` when the input isn't a number.
 */
export function parseNumberWords(input: string): number | null {
  const cleaned = input
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, " ")
    .replace(/-/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return null;

  // Plain digits: "42", "007" (a single token only — "4 2" is not 42).
  if (/^\d+$/.test(cleaned)) {
    const value = Number(cleaned);
    return Number.isSafeInteger(value) ? value : null;
  }

  const words = cleaned.split(" ").filter((word) => word !== "and");
  let total = 0;
  let current = 0;
  let seen = false;
  let last: "small" | "tens" | "scale" | null = null;

  for (const word of words) {
    if (word in SMALL) {
      // "two three" is two numbers, not five.
      if (last === "small") return null;
      current += SMALL[word]!;
      last = "small";
      seen = true;
    } else if (word in TENS) {
      if (last === "small" || last === "tens") return null;
      current += TENS[word]!;
      last = "tens";
      seen = true;
    } else if (word === "hundred") {
      current = (current || 1) * 100;
      last = "scale";
      seen = true;
    } else if (word === "thousand") {
      total += (current || 1) * 1000;
      current = 0;
      last = "scale";
      seen = true;
    } else if (word === "million") {
      total += (current || 1) * 1_000_000;
      current = 0;
      last = "scale";
      seen = true;
    } else {
      return null;
    }
  }

  return seen ? total + current : null;
}

const ORDINAL_WORDS: Record<string, number> = {
  first: 1,
  second: 2,
  third: 3,
  fourth: 4,
  fifth: 5,
  sixth: 6,
  seventh: 7,
  eighth: 8,
  ninth: 9,
  tenth: 10,
};

/** "third" -> 3. Useful for "the third line"-style phrasing. */
export function parseOrdinal(input: string): number | null {
  const word = input.toLowerCase().replace(/[^a-z]/g, "");
  return ORDINAL_WORDS[word] ?? null;
}
