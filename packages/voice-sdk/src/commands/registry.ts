import type { CommandAlternative, CommandContext, CommandDefinition, CommandHint } from "../types";
import { compilePhrase, matchPhrase, type CompiledPhrase } from "./phrase";

export interface CommandMatch {
  command: CommandDefinition;
  phrase: string;
  slots: Record<string, string>;
  score: number;
  alternatives: CommandAlternative[];
}

interface Entry {
  command: CommandDefinition;
  phrases: CompiledPhrase[];
}

const DEFAULT_THRESHOLD = 0.72;

/**
 * Holds commands, compiles their templates, and routes an utterance to the best one.
 *
 * Adding a command with an existing id replaces it, which is how apps override the
 * built-in editor shortcuts without forking anything.
 */
export class CommandRegistry {
  private entries = new Map<string, Entry>();
  private listeners = new Set<() => void>();
  private version = 0;

  constructor(definitions: CommandDefinition[] = []) {
    for (const definition of definitions) this.add(definition);
  }

  get size(): number {
    return this.entries.size;
  }

  /** Changes whenever commands are added or removed — handy for `useSyncExternalStore`. */
  getVersion(): number {
    return this.version;
  }

  add(definition: CommandDefinition | CommandDefinition[]): void {
    const list = Array.isArray(definition) ? definition : [definition];
    // Compile everything first: a bad definition should not leave half a batch
    // registered without a change notification.
    const entries: Entry[] = [];
    for (const command of list) {
      this.validate(command);
      entries.push({ command, phrases: command.phrases.map((phrase) => compilePhrase(phrase)) });
    }
    for (const entry of entries) this.entries.set(entry.command.id, entry);
    this.changed();
  }

  remove(id: string | string[]): void {
    const ids = Array.isArray(id) ? id : [id];
    let changed = false;
    for (const commandId of ids) changed = this.entries.delete(commandId) || changed;
    if (changed) this.changed();
  }

  has(id: string): boolean {
    return this.entries.has(id);
  }

  get(id: string): CommandDefinition | undefined {
    return this.entries.get(id)?.command;
  }

  all(): CommandDefinition[] {
    return [...this.entries.values()].map((entry) => entry.command);
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Everything the UI needs to render a "what can I say" list. */
  hints(): CommandHint[] {
    return this.all()
      .filter((command) => command.phrases.length > 0)
      .map((command) => ({
        id: command.id,
        label: command.label ?? command.phrases[0]!.replace(/\{[^}]*\}/g, "…"),
        description: command.description,
        group: command.group ?? "General",
        example: command.example ?? command.phrases[0]!.replace(/\{([^}:?]+)(?::[^}]+)?\??\}/g, "…"),
        phrases: command.phrases,
      }))
      .sort((left, right) => left.group.localeCompare(right.group) || left.label.localeCompare(right.label));
  }

  /**
   * Return the best command for `text`, or `null` when nothing is confident enough.
   * `alternatives` lists close runners-up so the UI can offer a correction.
   */
  match(text: string, context: CommandContext, threshold = DEFAULT_THRESHOLD): CommandMatch | null {
    const scored: Array<{ entry: Entry; phrase: string; slots: Record<string, string>; score: number }> = [];

    for (const entry of this.entries.values()) {
      const command = entry.command;
      if (command.when) {
        try {
          if (!command.when(context)) continue;
        } catch (error) {
          console.warn(`[lyra] when() for command "${command.id}" threw`, error);
          continue;
        }
      }
      let bestForCommand: { phrase: string; slots: Record<string, string>; score: number } | null = null;
      for (const phrase of entry.phrases) {
        const match = matchPhrase(text, phrase);
        if (!match) continue;
        if (!bestForCommand || match.score > bestForCommand.score) {
          bestForCommand = { phrase: phrase.source, slots: match.slots, score: match.score };
        }
      }
      if (bestForCommand) scored.push({ entry, ...bestForCommand });
    }

    if (!scored.length) return null;

    const ranked = scored
      .map((item) => ({
        ...item,
        score: Math.min(1, item.score + (item.entry.command.priority ?? 0) * 0.001),
      }))
      .sort(
        (left, right) =>
          right.score - left.score ||
          (right.entry.command.priority ?? 0) - (left.entry.command.priority ?? 0) ||
          right.phrase.length - left.phrase.length,
      );

    const winner = ranked[0]!;
    if (winner.score < threshold) return null;

    const alternatives: CommandAlternative[] = ranked
      .slice(1, 4)
      .filter((item) => item.score >= threshold - 0.12)
      .map((item) => ({ id: item.entry.command.id, score: round(item.score), phrase: item.phrase }));

    return {
      command: winner.entry.command,
      phrase: winner.phrase,
      slots: winner.slots,
      score: round(winner.score),
      alternatives,
    };
  }

  private validate(command: CommandDefinition): void {
    if (!command || typeof command.id !== "string" || !command.id.trim()) {
      throw new Error("[lyra] every command needs a non-empty id");
    }
    if (!Array.isArray(command.phrases) || command.phrases.length === 0) {
      throw new Error(`[lyra] command "${command.id}" needs at least one phrase`);
    }
    if (typeof command.run !== "function") {
      throw new Error(`[lyra] command "${command.id}" needs a run() function`);
    }
  }

  private changed(): void {
    this.version += 1;
    for (const listener of [...this.listeners]) {
      try {
        listener();
      } catch {
        // Notifications are best effort.
      }
    }
  }
}

function round(value: number): number {
  return Math.round(value * 1000) / 1000;
}

/** Identity helper that gives editors autocomplete for command definitions. */
export function defineCommands(commands: CommandDefinition[]): CommandDefinition[] {
  return commands;
}
