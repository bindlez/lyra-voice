/**
 * Contextual hints are offers, not autopilot: each one is a short next move
 * that fits the current draft, failure, selection or finished build.
 */

export interface Hint {
  id: string;
  label: string;
  kind: "command" | "build" | "try";
  /** The command or request the hint sends. */
  text: string;
}

export function hintsFor(input: {
  draft: boolean;
  failed: boolean;
  runnable: boolean;
  hasSelection: boolean;
  activeName?: string | null;
}): Hint[] {
  if (input.draft) {
    return [
      { id: "keep", label: "Keep it", kind: "command", text: "keep it" },
      { id: "discard", label: "Discard it", kind: "command", text: "discard it" },
      { id: "changed", label: "What changed?", kind: "command", text: "what changed?" },
    ];
  }

  if (input.failed) {
    return [
      { id: "why", label: "Why did it fail?", kind: "command", text: "why did it fail?" },
      { id: "fix", label: "Fix it", kind: "command", text: "fix it" },
      {
        id: "hint",
        label: "Fix with a hint",
        kind: "build",
        text: "Fix the failed function — keep it simple and log the input",
      },
    ];
  }

  if (input.runnable) {
    return [
      { id: "prove", label: "Prove it", kind: "command", text: "prove it" },
      { id: "walk", label: "Walk me through it", kind: "command", text: "walk me through it" },
      {
        id: "try",
        label: input.activeName ? `Try ${input.activeName}` : "Try it",
        kind: "try",
        text: "try it with",
      },
    ];
  }

  if (input.hasSelection) {
    return [
      { id: "change", label: "Change this", kind: "build", text: "change this to uppercase" },
      { id: "explain", label: "Explain selection", kind: "command", text: "explain this" },
    ];
  }

  return [
    {
      id: "reverse",
      label: "Build a reverse function",
      kind: "build",
      text: "make a function that reverses a string",
    },
    { id: "run", label: "Run the code", kind: "command", text: "run the code" },
    { id: "explain", label: "Explain the code", kind: "command", text: "explain the code" },
  ];
}
