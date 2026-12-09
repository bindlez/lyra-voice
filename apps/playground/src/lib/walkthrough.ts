/**
 * A walkthrough is the review after the review: what was asked for, what was
 * written, what the sandbox actually proved, and the next safe move. Every
 * sentence is derived from the build, not from the model's description.
 *
 * The parser here is deliberately small. It names only identifiers that appear
 * in the block, and it adds a review edge case only when a concrete pattern
 * (empty array spread, charAt(0), division by a parameter, an unguarded
 * factorial) makes that edge case real.
 */

import type { CheckSummary } from "@lyra/voice";
import { diffCode } from "./surgical";

export interface WalkthroughInput {
  request: string;
  code: string;
  name?: string | null;
  checks?: CheckSummary;
  before?: string;
  runnable: boolean;
  error?: string;
}

export interface Walkthrough {
  title: string;
  steps: string[];
}

interface Shape {
  name: string | null;
  params: string[];
  returns: string[];
  hasBranch: boolean;
  hasLoop: boolean;
  helpers: string[];
}

function clip(text: string, limit = 90): string {
  const value = text.replace(/\s+/g, " ").trim();
  return value.length > limit ? `${value.slice(0, limit - 1).trimEnd()}…` : value;
}

function identifiers(list: string): string[] {
  return list
    .split(",")
    .map((part) => part.trim().split(/[:=]/)[0]?.trim() ?? "")
    .filter((name) => /^[A-Za-z_$][\w$]*$/.test(name));
}

function parseShape(code: string): Shape {
  const fn = /\bfunction\s+([A-Za-z_$][\w$]*)\s*\(([^)]*)\)/.exec(code);
  const arrow =
    /\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?(?:\(([^)]*)\)|([A-Za-z_$][\w$]*))\s*=>/.exec(
      code,
    );
  const name = fn?.[1] ?? arrow?.[1] ?? null;
  const rawParams = fn?.[2] ?? arrow?.[2] ?? arrow?.[3] ?? "";
  const returns = [...code.matchAll(/\breturn\s+([^;\n}]+)/g)]
    .map((match) => clip(match[1] ?? "", 70))
    .filter(Boolean);
  const helpers = [
    ...new Set(
      [...code.matchAll(/\.(map|filter|reduce|sort|flat|slice|split|replace|join|charAt|match|trim)\s*\(/g)].map(
        (match) => match[1]!,
      ),
    ),
  ];
  return {
    name,
    params: identifiers(rawParams),
    returns,
    hasBranch: /\bif\s*\(/.test(code),
    hasLoop: /\b(?:for|while)\s*\(/.test(code),
    helpers,
  };
}

function joinList(items: string[]): string {
  if (items.length === 0) return "";
  if (items.length === 1) return items[0]!;
  if (items.length === 2) return `${items[0]} and ${items[1]}`;
  return `${items.slice(0, -1).join(", ")}, and ${items[items.length - 1]}`;
}

function escape(name: string): string {
  return name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function hasEmptyGuard(code: string, param: string): boolean {
  const name = escape(param);
  return new RegExp(
    `(?:!\\s*${name}\\.length|${name}\\.length\\s*(?:===?|<=?)\\s*0|${name}\\.length\\s*<\\s*1|if\\s*\\(\\s*!\\s*${name}\\b)`,
  ).test(code);
}

function hasZeroGuard(code: string, param: string): boolean {
  const name = escape(param);
  return new RegExp(`(?:!\\s*${name}\\b|${name}\\s*===?\\s*0|${name}\\s*==\\s*0)`).test(
    code,
  );
}

function isStringParam(code: string, param: string): boolean {
  if (/\b(?:text|string|str|word|sentence|phrase|email|message)\b/i.test(param)) return true;
  return new RegExp(
    `${escape(param)}\\.(?:charAt|toLowerCase|toUpperCase|split|trim|replace)\\s*\\(`,
  ).test(code);
}

/** The first concrete edge case the block itself makes visible. */
function deriveEdgeCase(code: string, shape: Shape): string | null {
  for (const param of shape.params) {
    const name = escape(param);
    const string = isStringParam(code, param);
    const array =
      /\b(?:numbers?|items?|list|array|values?|words?|names?|rows?)\b/i.test(param) ||
      new RegExp(
        `${name}(?:\\.(?:length|map|filter|reduce|sort|flat|slice|at)|\\[|\\.\\.\\.)`,
      ).test(code);

    if (string && !hasEmptyGuard(code, param)) {
      if (new RegExp(`${name}\\[0\\]|${name}\\.charAt\\(0\\)`).test(code)) {
        return `“${param}” can be empty, and there is no first character to read.`;
      }
    }

    if (array && !hasEmptyGuard(code, param)) {
      const spread = new RegExp(`Math\\.(max|min)\\(\\s*\\.\\.\\.${name}\\b`).exec(code);
      if (spread) {
        return `“${param}” is spread into Math.${spread[1]}; an empty list returns ${
          spread[1] === "max" ? "-Infinity" : "Infinity"
        }.`;
      }
      if (new RegExp(`${name}\\[0\\]|${name}\\.at\\(0\\)`).test(code)) {
        return `“${param}” can be empty, and there is no first item to read.`;
      }
    }

    if (!hasZeroGuard(code, param) && !hasEmptyGuard(code, param)) {
      if (new RegExp(`\\/\\s*${name}(?:\\.length)?\\b`).test(code)) {
        return `“${param}” can be zero; this division would return Infinity or NaN.`;
      }
    }
  }

  if (/\b(?:factorial|fibonacci)\b/i.test(code)) {
    const param = shape.params[0] ?? "number";
    const name = escape(param);
    if (!new RegExp(`${name}\\s*(?:<|<=)\\s*[01]`).test(code)) {
      return `A negative “${param}” is not guarded.`;
    }
  }

  return null;
}

export function buildWalkthrough(input: WalkthroughInput): Walkthrough {
  const steps: string[] = [];
  const code = input.code.trim();
  const shape = parseShape(code);
  // Prefer the declaration in the code. A host-supplied name is only a fallback
  // when it actually appears in the block; never invent a name for a script.
  const name =
    shape.name ?? (input.name && new RegExp(`\\b${escape(input.name)}\\b`).test(code) ? input.name : null);
  const signature = shape.name
    ? `${shape.name}(${shape.params.join(", ")})`
    : code.split("\n").find((line) => line.trim())?.trim() ?? "";

  steps.push(`You asked for “${input.request.trim()}”.`);
  steps.push(
    signature
      ? name
        ? `I wrote ${signature}.`
        : `I wrote this block: ${clip(signature, 80)}.`
      : "I wrote an empty block.",
  );

  const details = [
    shape.hasBranch ? "a branch" : "",
    shape.hasLoop ? "a loop" : "",
    shape.helpers.length ? shape.helpers.map((helper) => `${helper}()`).join(", ") : "",
  ].filter(Boolean);
  if (details.length) steps.push(`Inside, it uses ${joinList(details)}.`);
  if (shape.returns.length === 1) {
    steps.push(`It returns ${shape.returns[0]}.`);
  } else if (shape.returns.length > 1) {
    steps.push(`It returns from ${shape.returns.length} places.`);
  }

  if (input.checks?.total) {
    const { passed, total } = input.checks;
    const firstFailed = input.checks.results.find((check) => !check.passed);
    steps.push(
      passed === total
        ? `All ${total} check${total === 1 ? "" : "s"} passed in the sandbox.`
        : `${passed} of ${total} checks passed${firstFailed ? `; “${firstFailed.label}” did not` : ""}.`,
    );
    const sample = input.checks.results.find((check) => check.actual !== undefined);
    if (sample) {
      if (sample.passed) {
        steps.push(`The sample returned ${sample.actual}.`);
      } else {
        steps.push(
          `The sample expected ${sample.expected ?? "a different result"}, but returned ${
            sample.actual ?? "nothing"
          }.`,
        );
      }
    }
  } else if (input.runnable) {
    steps.push(
      "The sandbox ran it without a check set, so this proves it runs — not that the output is right.",
    );
  } else {
    steps.push("It did not run, so there is no proof yet.");
  }

  const edgeCase = deriveEdgeCase(code, shape);
  if (edgeCase) steps.push(`Review note: ${edgeCase}`);

  if (input.before !== undefined) {
    const diff = diffCode(input.before, input.code);
    if (diff.changed) {
      steps.push(
        `The draft changes ${diff.added} line${diff.added === 1 ? "" : "s"} and removes ${diff.removed}.`,
      );
    }
  }
  if (input.error) steps.push(`The failing detail: ${clip(input.error, 180)}`);
  steps.push(
    input.runnable
      ? "Next: keep it, try a named follow-up, or ask “prove it” to re-run the checks."
      : "Next: ask why, add a hint, or fix the failed function.",
  );
  return { title: name ? `Walkthrough: ${name}` : "Build walkthrough", steps };
}
