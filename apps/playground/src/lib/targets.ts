/**
 * Scoped follow-ups need one honest target.
 *
 * A target is a function that still exists in the file, chosen by name or by
 * the active toolbox build. A selection is a target only when the request
 * actually points at it. If none survives, the build is unscoped rather than
 * silently revising a different block.
 */

import type { BuildTarget } from "@lyra/voice";
import { functionBlock } from "./surgical";
import type { BuildRecord } from "./buildSession";

export interface TargetSelection {
  record?: BuildRecord;
  target?: BuildTarget;
  /** A named function that no longer exists in the current file. */
  missing?: string;
}

function wordInName(request: string, name: string): boolean {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`\\b${escaped}\\b`, "i").test(request);
}

/** “change line 2 of add” is a scoped revision, not a whole-file line edit. */
function requestedLine(request: string, name?: string): number | undefined {
  const scoped = name
    ? new RegExp(`\\bline\\s+(\\d+)\\s+(?:of|in)\\s+(?:the\\s+)?${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i")
    : /\bline\s+(\d+)\b/i;
  const match = scoped.exec(request);
  if (!match) return undefined;
  const line = Number(match[1]);
  return Number.isInteger(line) && line > 0 ? line : undefined;
}

/** A named target is a revision, not a request to build something new. */
const REVISION_VERB =
  /^(?:please\s+)?(?:make|change|update|fix|rename|call|name|turn|convert|refactor|remove|delete|add|return|use|split|extract)\b/i;
const NEW_BUILD =
  /\b(?:a|an|another|new|separate|different|second|third)\s+(?:\w+\s+){0,2}(?:function|helper|component|script|program|class)\b/i;

function blockFor(file: string, record: BuildRecord): string | null {
  const name = record.name;
  if (name) {
    const block = functionBlock(file, name);
    if (block) return block;
  }
  // A straight script has no function name; its exact kept text is the block.
  return record.code.trim() && file.includes(record.code.trim()) ? record.code.trim() : null;
}

export function resolveTarget(
  request: string,
  records: BuildRecord[],
  activeId: string | null,
  file: string,
  selection: string,
  isFollowUp = false,
): TargetSelection {
  const trimmed = request.trim();
  if (!trimmed) return {};

  // A named function wins over the active one: “fix factorial” must not revise
  // whatever happened to be selected in the toolbox.
  for (let index = records.length - 1; index >= 0; index -= 1) {
    const record = records[index]!;
    if (!record.name || !wordInName(trimmed, record.name)) continue;
    if (!REVISION_VERB.test(trimmed) || NEW_BUILD.test(trimmed)) continue;
    const code = blockFor(file, record);
    if (!code) return { record, missing: record.name };
    const line = requestedLine(trimmed, record.name);
    return { record, target: { name: record.name, code, ...(line ? { line } : {}) } };
  }

  // “make this async” points at the selected text. That beats the toolbox’s
  // active build: the person aimed at something concrete on screen.
  if (selection.trim() && /\b(?:this|that|selection|selected|hi(?:gh)?lighted)\b/i.test(trimmed)) {
    return { target: { selection: selection.trim(), code: selection.trim() } };
  }

  const active = activeId ? records.find((record) => record.id === activeId) : undefined;
  if (active && isFollowUp) {
    const code = blockFor(file, active);
    if (!code) return { record: active, missing: active.name ?? "active build" };
    const line = requestedLine(trimmed);
    return {
      record: active,
      target: {
        ...(active.name ? { name: active.name } : {}),
        code,
        ...(line ? { line } : {}),
      },
    };
  }

  return {};
}
