import { looksLikeCodeLine, type SurgicalResult } from "./surgical";

export type DictationSource = "voice" | "typed";

/**
 * Only ambiguous speech pays the model cost. A clear surgical edit is exact
 * already, and plain code with punctuation should stay literal. An impossible
 * edit (a missing line, an unknown identifier) is also not a hearing problem.
 */
export function shouldRepairSpeech(text: string, plan: SurgicalResult | null): boolean {
  if (plan) {
    return (
      "error" in plan &&
      !/(?:doesn't exist|ends before|Nothing in|What should|I couldn't find)/i.test(plan.error)
    );
  }
  if (looksLikeCodeLine(text) || /[=;{}()\[\]]/.test(text)) return false;
  return text.trim().split(/\s+/).length >= 2;
}

/** Typed text is literal by contract; the model repairs voice only. */
export function shouldRepairDictation(
  source: DictationSource,
  text: string,
  plan: SurgicalResult | null,
): boolean {
  return source === "voice" && shouldRepairSpeech(text, plan);
}