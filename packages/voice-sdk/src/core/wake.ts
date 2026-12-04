/**
 * Wake-word detection.
 *
 * Deliberately conservative: the phrase tokens must appear consecutively (allowing
 * fuzzy per-token matches), and it can start at most two tokens into the utterance
 * so "okay, hey lyra ..." works without random mentions triggering it.
 */

import { normalizeText, similarity } from "../commands/phrase";

export interface WakeMatch {
  /** The configured phrase that matched. */
  phrase: string;
  /** Everything after the wake phrase, which may itself be a command. */
  remainder: string;
}

const MIN_TOKEN_SIMILARITY = 0.8;
const MAX_LEADING_TOKENS = 2;

export interface WakeDetector {
  readonly phrases: string[];
  detect(text: string): WakeMatch | null;
}

export function createWakeDetector(input: string | string[] | undefined): WakeDetector | null {
  const phrases = (Array.isArray(input) ? input : input ? [input] : [])
    .map((phrase) => normalizeText(phrase))
    .filter(Boolean)
    .sort((left, right) => right.length - left.length);

  if (!phrases.length) return null;

  return {
    phrases,
    detect(text: string): WakeMatch | null {
      const rawTokens = text.split(/\s+/).filter(Boolean);
      const tokens = normalizeText(text).split(" ").filter(Boolean);
      if (!tokens.length) return null;

      let best: { phrase: string; end: number; similarity: number } | null = null;

      for (const phrase of phrases) {
        const phraseTokens = phrase.split(" ");
        for (let start = 0; start <= Math.min(MAX_LEADING_TOKENS, tokens.length - phraseTokens.length); start += 1) {
          let total = 0;
          for (let offset = 0; offset < phraseTokens.length; offset += 1) {
            const score = similarity(tokens[start + offset]!, phraseTokens[offset]!);
            if (score < MIN_TOKEN_SIMILARITY) {
              total = -1;
              break;
            }
            total += score;
          }
          if (total < 0) continue;
          const end = start + phraseTokens.length;
          if (!best || total > best.similarity) best = { phrase, end, similarity: total };
          break;
        }
      }

      if (!best) return null;
      return {
        phrase: best.phrase,
        remainder: rawTokens.slice(best.end).join(" ").trim(),
      };
    },
  };
}
