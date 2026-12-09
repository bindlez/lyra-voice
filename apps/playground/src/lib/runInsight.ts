/**
 * Turn a sandbox failure into something useful to hear.
 *
 * A stack trace is precise but not conversational. This names the failure and
 * the one thing to look at, without asking a 360M model to guess. It is the
 * scripted answer behind “why did it fail?” and the fallback assistant.
 */

export interface RunSnapshot {
  ok: boolean;
  error?: string;
  /** The code that produced the result (used when a fix is attempted). */
  code?: string;
  /** A build's automatic run is not the same offer as a manual Run. */
  source?: "build" | "manual";
}

function firstLine(error: string): string {
  return error.split("\n").map((line) => line.trim()).find(Boolean) ?? "It failed.";
}

export function explainRunError(error: string): string {
  const message = error.trim();
  if (!message) return "The last run failed, but it did not report a reason.";

  if (/timed out|stuck in a loop|stopped after/i.test(message)) {
    return "It never finished, so a loop probably never ends. Check the loop's exit condition.";
  }

  const reference = /ReferenceError:\s*([A-Za-z_$][\w$]*)\s+is not defined/i.exec(message);
  if (reference) {
    return `“${reference[1]}” is not defined. Check its spelling, or declare it before the line that uses it.`;
  }

  const syntax = /SyntaxError:\s*([^\n]+)/i.exec(firstLine(message));
  if (syntax) {
    return `The file did not parse: ${syntax[1]!.replace(/\s+/g, " ").trim()}. Fix that line before running again.`;
  }

  const type = /TypeError:\s*([^\n]+)/i.exec(firstLine(message));
  if (type) {
    return `The code used a value the wrong way: ${type[1]!.replace(/\s+/g, " ").trim()}. Check what was passed on that line.`;
  }

  if (/RangeError/i.test(message)) {
    return "A number or array index was outside its allowed range. Check the value that set it.";
  }

  const thrown = /^(?:Uncaught\s+)?(?:Error:\s*)?([^\n]+)/i.exec(firstLine(message))?.[1]?.trim();
  return thrown
    ? `The sandbox stopped with “${thrown}”. That first line is the clue; check the value it names.`
    : "The sandbox stopped without a readable reason. The console has the last output.";
}
