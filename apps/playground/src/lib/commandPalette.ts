import type { CommandDefinition } from "@lyra/voice";

/**
 * The command palette is a view over the live voice registry. These helpers keep
 * the matching pure so the ordering and ranking can be tested without a browser:
 * a command is found by its label, its description, its spoken examples, or the
 * group it belongs to.
 */

export interface PaletteCommand {
  id: string;
  label: string;
  description: string;
  group: string;
  /** A phrase someone can actually say to run it. */
  example: string;
  /** False when the example still contains a slot placeholder. */
  runnable: boolean;
  phrases: string[];
}

export interface PaletteMatch {
  command: PaletteCommand;
  score: number;
}

export interface HighlightRange {
  start: number;
  end: number;
}

/** Browsing order: the things people reach for first, then the toolkits. */
const GROUP_ORDER = ["AI", "Draft", "Editor", "Playground", "Mode", "General"];

function groupRank(group: string): number {
  const index = GROUP_ORDER.indexOf(group);
  return index === -1 ? GROUP_ORDER.length : index;
}

function titleFromId(id: string): string {
  const tail = id.split(".").pop() ?? id;
  return tail
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[-_]+/g, " ")
    .toLowerCase()
    .replace(/^\w/, (first) => first.toUpperCase());
}

/** `command.example` when present; otherwise the first phrase with slots marked. */
function exampleFor(command: CommandDefinition): string {
  if (command.example?.trim()) return command.example.trim();
  const phrase = command.phrases[0] ?? command.id;
  return phrase.replace(/\{([^}:?]+)(?::[^}]+)?\??\}/g, "…");
}

export function toPaletteCommand(command: CommandDefinition): PaletteCommand {
  const example = exampleFor(command);
  const group =
    command.group?.trim() || (command.id.startsWith("editor.") ? "Editor" : "General");
  return {
    id: command.id,
    label: command.label?.trim() || titleFromId(command.id),
    description: command.description?.trim() ?? "",
    group,
    example,
    runnable: !example.includes("…"),
    phrases: [...command.phrases],
  };
}

/** The ones a coder reaches for first, ahead of the reference commands. */
const FEATURED = new Map<string, number>([
  ["playground.build", 0],
  ["playground.run", 1],
  ["playground.keepDraft", 2],
  ["playground.keepAndRun", 3],
  ["playground.discardDraft", 4],
  ["playground.fixFailure", 5],
  ["playground.describeDraft", 6],
  ["playground.guide", 7],
  ["playground.commands", 8],
]);

function byLabel(left: PaletteCommand, right: PaletteCommand): number {
  const leftRank = FEATURED.get(left.id) ?? Number.MAX_SAFE_INTEGER;
  const rightRank = FEATURED.get(right.id) ?? Number.MAX_SAFE_INTEGER;
  return leftRank - rightRank || left.label.localeCompare(right.label);
}

/**
 * The request part of a typed build. “build a function…” is a phrase, not part
 * of the request, so the verb is stripped before the app writes anything.
 */
export function buildRequest(query: string): string {
  const request = query.trim();
  if (!request) return "";
  if (/^(?:build|write|create|implement|generate|code up)$/i.test(request)) return "";
  return request
    .replace(/^(?:please\s+)?(?:build|write|create|implement|generate|code up)\s+/i, "")
    .trim();
}

/** Commands grouped for browsing, in the order a coder is likely to need them. */
export function groupCommands(
  commands: PaletteCommand[],
): Array<{ group: string; commands: PaletteCommand[] }> {
  const grouped = new Map<string, PaletteCommand[]>();
  for (const command of commands) {
    const list = grouped.get(command.group) ?? [];
    list.push(command);
    grouped.set(command.group, list);
  }
  return [...grouped.entries()]
    .map(([group, list]) => ({ group, commands: list.sort(byLabel) }))
    .sort(
      (left, right) =>
        groupRank(left.group) - groupRank(right.group) ||
        left.group.localeCompare(right.group),
    );
}

function termScore(field: string, term: string, weight: number): number {
  const text = field.toLowerCase();
  const index = text.indexOf(term);
  if (index < 0) return 0;

  let score = weight;
  if (index === 0) score += weight * 0.5;
  else if (!/[a-z0-9]/.test(text[index - 1]!)) score += weight * 0.3;
  if (text === term) score += weight;

  // An early hit in a short field is a better signal than a late one in a long
  // description, but never let the position overwhelm the field itself.
  const position = index / Math.max(text.length, 1);
  return score * (1 - Math.min(position, 0.5) * 0.25);
}

/**
 * Rank commands for a query. Every word must appear somewhere, so “keep draft”
 * narrows rather than widens. An empty query returns the browsing order.
 */
export function searchCommands(
  commands: PaletteCommand[],
  query: string,
  group = "All",
): PaletteMatch[] {
  const pool = group === "All" ? commands : commands.filter((command) => command.group === group);
  const trimmed = query.trim();

  if (!trimmed) {
    return groupCommands(pool).flatMap((entry) =>
      entry.commands.map((command) => ({ command, score: 0 })),
    );
  }

  const terms = trimmed.toLowerCase().split(/\s+/).filter(Boolean);
  const matches: PaletteMatch[] = [];

  for (const command of pool) {
    let total = 0;
    let complete = true;
    for (const term of terms) {
      const best = Math.max(
        termScore(command.label, term, 10),
        termScore(command.example, term, 7),
        termScore(command.description, term, 4),
        termScore(command.phrases.join(" · "), term, 3),
        termScore(command.group, term, 1),
      );
      if (!best) {
        complete = false;
        break;
      }
      total += best;
    }
    if (!complete) continue;

    const label = command.label.toLowerCase();
    const whole = trimmed.toLowerCase();
    if (label === whole) total += 40;
    else if (label.startsWith(whole)) total += 14;

    matches.push({ command, score: total });
  }

  return matches.sort(
    (left, right) =>
      right.score - left.score ||
      groupRank(left.command.group) - groupRank(right.command.group) ||
      byLabel(left.command, right.command),
  );
}

function mergeRanges(ranges: HighlightRange[]): HighlightRange[] {
  if (ranges.length < 2) return ranges;
  const sorted = [...ranges].sort((left, right) => left.start - right.start);
  const merged: HighlightRange[] = [{ ...sorted[0]! }];
  for (const range of sorted.slice(1)) {
    const last = merged[merged.length - 1]!;
    if (range.start <= last.end) last.end = Math.max(last.end, range.end);
    else merged.push({ ...range });
  }
  return merged;
}

/**
 * Ranges to mark in a label: only terms that actually appear in it. Search can
 * include a row for other reasons, and scattered character marks (“Rev i se t
 * he build”) look like corruption rather than an explanation.
 */
export function highlightRanges(label: string, query: string): HighlightRange[] {
  const terms = query.trim().split(/\s+/).filter(Boolean);
  if (!terms.length) return [];
  const lower = label.toLowerCase();
  const ranges: HighlightRange[] = [];

  for (const term of terms) {
    const needle = term.toLowerCase();
    const index = lower.indexOf(needle);
    if (index >= 0) ranges.push({ start: index, end: index + needle.length });
  }

  return mergeRanges(ranges);
}

const RECENTS_KEY = "lyra-playground:command-recents.v1";

/** Newest first, no duplicates, capped so the strip stays a shortcut. */
export function pushRecent(ids: string[], id: string, limit = 5): string[] {
  return [id, ...ids.filter((existing) => existing !== id)].slice(0, limit);
}

export function readRecents(storage: Pick<Storage, "getItem"> | null): string[] {
  try {
    const raw = storage?.getItem(RECENTS_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((value): value is string => typeof value === "string")
      .slice(0, 8);
  } catch {
    return [];
  }
}

export function writeRecents(storage: Pick<Storage, "setItem"> | null, ids: string[]): void {
  try {
    storage?.setItem(RECENTS_KEY, JSON.stringify(ids));
  } catch {
    // Private mode or a full quota; the palette still works for this visit.
  }
}
