/**
 * The scripted safety net.
 *
 * The local 360M model in `brain.ts` is the assistant. This responder runs only
 * when that model cannot load, so a failed download still leaves the voice with
 * a useful, honest answer instead of failing the turn.
 */

import { parseNumberWords, type AssistantHandler } from "@lyra/voice";
import { explainRunError, type RunSnapshot } from "./runInsight";

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

const FUNCTION_RE = /function\s+([A-Za-z_$][\w$]*)\s*\(([^)]*)\)|(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?\(([^)]*)\)\s*=>/g;
const ARROW_RE = /(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?\(?([^)=]*)\)?\s*=>/g;

function findFunctions(code: string): Array<{ name: string; params: string }> {
  const found = new Map<string, string>();
  for (const match of code.matchAll(FUNCTION_RE)) {
    const name = match[1] ?? match[3];
    const params = (match[2] ?? match[4] ?? "").trim();
    if (name) found.set(name, params);
  }
  for (const match of code.matchAll(ARROW_RE)) {
    const name = match[1];
    const params = (match[2] ?? "").trim();
    if (name) found.set(name, params);
  }
  return [...found.entries()].map(([name, params]) => ({ name, params }));
}

function list(items: string[]): string {
  if (items.length <= 1) return items[0] ?? "";
  return `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}

function explain(code: string, subject = "this file"): string {
  const trimmed = code.trim();
  if (!trimmed) {
    return "The editor is empty. Write a few lines — or say “insert a function that adds two numbers”, then ask me again.";
  }

  const lines = code.split("\n").length;
  const functions = findFunctions(code);
  const loops = (code.match(/\b(for|while)\b/g) ?? []).length;
  const conditionals = (code.match(/\bif\b/g) ?? []).length;
  const awaits = (code.match(/\bawait\b/g) ?? []).length;
  const tries = (code.match(/\btry\b/g) ?? []).length;
  const logs = (code.match(/console\.(log|warn|error|info)/g) ?? []).length;

  const parts: string[] = [
    `Here's a read of ${subject} — ${lines} line${lines === 1 ? "" : "s"}.`,
  ];

  if (functions.length) {
    const described = functions.map(({ name, params }) => {
      const parameterText = params ? ` taking ${params.replace(/\s+/g, " ")}` : " with no parameters";
      return `\`${name}\`${parameterText}`;
    });
    parts.push(`- The shape: ${list(described)}.`);
  } else {
    parts.push("- There are no named functions — it's a straight-line script.");
  }

  const behavior: string[] = [];
  if (loops) behavior.push(`loops ${loops} time${loops === 1 ? "" : "s"}`);
  if (conditionals) behavior.push(`branches on ${conditionals} condition${conditionals === 1 ? "" : "s"}`);
  if (awaits) behavior.push("waits on async work");
  if (tries) behavior.push("handles errors with try/catch");
  if (logs) behavior.push(`logs ${logs} value${logs === 1 ? "" : "s"}`);
  if (behavior.length) parts.push(`- Behavior: it ${list(behavior)}.`);

  const risks: string[] = [];
  if (/\/\s*[A-Za-z_$][\w$]*\.length/.test(code)) {
    risks.push("dividing by `.length` returns `Infinity` when the array is empty — worth a guard.");
  }
  if (/==[^=]/.test(code) && !/===/.test(code)) {
    risks.push("there's a loose `==` comparison; `===` avoids surprise coercions.");
  }
  if (!/\breturn\b/.test(code) && functions.length) {
    risks.push("a function never returns a value, so callers get `undefined`.");
  }
  if (risks.length) {
    parts.push(`- One thing to watch: ${list(risks)}`);
  } else {
    parts.push("- Nothing obviously risky jumped out.");
  }

  parts.push(
    'To change it, dictate the code — try “insert if open paren items dot length triple equals zero close paren return zero” — or say “read the code” to hear it.',
  );
  return parts.join("\n\n");
}

function capabilities(): string {
  return [
    "I'm the playground's scripted fallback; the local 360M model is the real assistant.",
    "",
    "You can drive the editor by voice: “go to line 9”, “insert const total = 0”, “comment this line”, “duplicate line”, “undo”, “run the code”, “read the code”, “explain this”.",
    "",
    "Ask again once the model is loaded, or say “what's next” for a concrete next step.",
  ].join("\n");
}

export function buildReply(
  transcript: string,
  code: string,
  data: Record<string, unknown> = {},
): string {
  const text = transcript.toLowerCase();
  const run = data.lastRun as RunSnapshot | undefined;
  // “Why is the sky blue?” is not a question about the run, even though the
  // run failed and the sentence starts with “why”.
  const failureQuestion =
    /\bwhy\s+(?:did|does|is)\s+(?:it|that|this|the\s+(?:code|run|program))\s+(?:fail|failing|error)\b/.test(
      text,
    ) ||
    /\b(?:what\s+went\s+wrong|what\s+was\s+the\s+error|what(?:'s|\s+is)\s+the\s+(?:error|problem)|why\s+did\s+that\s+happen)\b/.test(
      text,
    );
  if (run && !run.ok && run.error && failureQuestion) {
    return explainRunError(run.error);
  }

  const selection = typeof data.selection === "string" ? data.selection.trim() : "";
  if (
    selection &&
    /(explain|review|what does|what is|walk me through|look at|fix|improve)/.test(text)
  ) {
    return explain(selection, "the selected code");
  }

  const askedLine = /\bline\s+([A-Za-z0-9-]+)\b/i.exec(transcript)?.[1];
  const line = askedLine ? parseNumberWords(askedLine) : null;
  if (line && /(what|explain|mean|does|do|tell)/.test(text)) {
    const lineText = (code.split("\n")[line - 1] ?? "").trim();
    if (lineText) {
      const shown = lineText.length > 140 ? `${lineText.slice(0, 137).trimEnd()}…` : lineText;
      return `Line ${line} is \`${shown}\`. Ask me to change it, or say “what's next” for one concrete edit.`;
    }
  }

  if (/(what did you (?:just )?build|what did you make)/.test(text)) {
    const built = typeof data.lastBuild === "string" ? data.lastBuild.trim() : "";
    if (built) {
      return `The last build was “${built}”. Say “make it …” to revise it, or “fix it” if its run failed.`;
    }
  }

  if (/(what can|what do|help|commands|how do i).*(say|do|use|command)/.test(text) || /^help$/.test(text.trim())) {
    return capabilities();
  }
  if (/^(hi|hey|hello|yo)\b/.test(text)) {
    return "Hey. I'm listening. Ask me to explain the file, or say “run the code”.";
  }
  if (/(explain|review|what does|what is this|walk me through|look at)/.test(text)) {
    return explain(code);
  }
  if (/(faster|optim|improve|better|clean|refactor|bug|problem|wrong)/.test(text)) {
    return `${explain(code)}\n\nThe local model reviews this file in its own words once it is loaded — ask again for a deeper answer.`;
  }
  if (/(test|unit)/.test(text)) {
    return "I don't run tests in this demo. Say “run the code” to execute the file in a sandboxed iframe, or wire your test runner into a command.";
  }

  return [
    "The local model didn't answer that one.",
    "",
    "Try “explain this”, “run the code”, or “what's next” — or ask again once the model finishes loading.",
  ].join("\n");
}

export const demoAssistant: AssistantHandler = async function* (context) {
  await sleep(240);
  const code = typeof context.data.code === "string" ? context.data.code : "";
  const reply = buildReply(context.transcript, code, context.data);
  const tokens = reply.match(/\S+\s*/g) ?? [];

  for (const token of tokens) {
    if (context.signal.aborted) return;
    await sleep(9 + Math.random() * 12);
    yield token;
  }
};
