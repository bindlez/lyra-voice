import {
  createEditorCommands,
  type CommandDefinition,
  type CommandRunArgs,
  type DictationConfig,
  type TextEditorBridge,
} from "@lyra/voice";
export const PLAYGROUND_DICTATION: DictationConfig = {
  punctuation: true,
  code: true,
  capitalize: false,
  dictionary: {
    "type script": "TypeScript",
    "javascript": "JavaScript",
    "java script": "JavaScript",
    "api": "API",
    "html": "HTML",
    "css": "CSS",
    "json": "JSON",
    "lyra": "Lyra",
    "react": "React",
  },
};

export interface PlaygroundApi {
  bridge(): TextEditorBridge | null;
  run(): Promise<void>;
  clearOutput(): void;
  readCode(): void;
  reset(): void;
  focusEditor(): void;
  /** Ask the local model for the single most useful next step. */
  guide(): void;
  /** Snapshot the buffer before a voiced mutation. Later calls are no-ops. */
  beginDraft(note?: string): void;
  applyDraft(): boolean;
  discardDraft(): boolean;
  revertKeptDraft(): "reverted" | "none" | "changed" | "draft";
  describeDraft(): void;
}

const MUTATING_EDITOR_COMMANDS = new Set([
  "editor.newLine",
  "editor.deleteLine",
  "editor.duplicateLine",
  "editor.comment",
  "editor.uncomment",
  "editor.indent",
  "editor.outdent",
  "editor.moveLineUp",
  "editor.moveLineDown",
]);

/**
 * The playground's voice surface: the SDK's editor kit plus a handful of app-specific
 * commands. The editor commands get the bridge lazily, so they're safe before mount.
 */
export function createPlaygroundCommands(getApi: () => PlaygroundApi | null): CommandDefinition[] {
  const run = (fn: (api: PlaygroundApi) => void) => () => {
    const api = getApi();
    if (api) fn(api);
  };

  // The broad `editor.insert` command is deliberately removed: unmatched speech
  // now goes to the surgical parser, which can tell "insert a line after 5" from
  // plain code and keep the whole thing in one reviewable draft.
  const editorCommands = createEditorCommands(() => getApi()?.bridge() ?? null)
    .filter((command) => command.id !== "editor.insert")
    .map((command) => {
      if (!MUTATING_EDITOR_COMMANDS.has(command.id)) return command;
      return {
        ...command,
        run: (args: CommandRunArgs) => {
          // Label the draft before the command touches the buffer; the bridge
          // wrapper would otherwise call it a generic voice edit.
          getApi()?.beginDraft(command.label ?? "Voice edit");
          return command.run(args);
        },
      };
    });

  return [
    ...editorCommands,

    {
      id: "playground.keepDraft",
      phrases: [
        "keep",
        "keep it",
        "keep the draft",
        "keep this draft",
        "apply",
        "apply it",
        "apply the draft",
        "apply the edit",
        "apply the changes",
        "commit the draft",
        "ship it",
      ],
      label: "Keep draft",
      description: "Accept the staged voice edit.",
      group: "Draft",
      example: "keep the draft",
      run: ({ voice }) => {
        if (getApi()?.applyDraft()) void voice.speak("Draft kept.");
        else void voice.speak("There's no draft to keep.");
      },
    },
    {
      id: "playground.revertKept",
      phrases: [
        "undo the keep",
        "undo that keep",
        "revert the kept draft",
        "revert that keep",
        "undo the kept edit",
      ],
      label: "Undo the kept draft",
      description: "Put the file back before the last keep.",
      group: "Draft",
      example: "undo the keep",
      run: ({ voice }) => {
        const result = getApi()?.revertKeptDraft();
        if (result === "reverted") void voice.speak("Kept draft undone.");
        else if (result === "changed")
          void voice.speak("The file changed since that keep, so I can't undo it.");
        else if (result === "draft")
          void voice.speak("Finish or discard the current draft first.");
        else void voice.speak("There's no kept draft to undo.");
      },
    },
    {
      id: "playground.discardDraft",
      phrases: [
        "discard",
        "discard it",
        "discard the draft",
        "discard the edit",
        "scrap it",
        "scrap the draft",
        "revert",
        "revert the draft",
        "undo the draft",
        "throw it away",
      ],
      label: "Discard draft",
      description: "Restore the file to the moment before the voice edit.",
      group: "Draft",
      example: "discard the draft",
      run: ({ voice }) => {
        if (getApi()?.discardDraft()) void voice.speak("Draft discarded. The file is back.");
        else void voice.speak("There's no draft to discard.");
      },
    },
    {
      id: "playground.describeDraft",
      phrases: [
        "what changed",
        "what did you change",
        "read the diff",
        "read the changes",
        "show me the diff",
        "review the draft",
        "review the changes",
        "tell me what changed",
      ],
      label: "Read draft changes",
      description: "Describe the staged diff out loud.",
      group: "Draft",
      example: "what changed",
      run: () => getApi()?.describeDraft(),
    },
    {
      id: "playground.keepAndRun",
      phrases: [
        "keep and run",
        "apply and run",
        "run the draft",
        "keep it and run",
        "ship it and run",
      ],
      label: "Keep draft and run",
      description: "Accept the staged edit, then execute the file.",
      group: "Draft",
      example: "keep and run",
      run: ({ voice }) => {
        const api = getApi();
        if (!api) return;
        if (!api.applyDraft()) {
          void voice.speak("There's no draft to run.");
          return;
        }
        void voice.speak("Kept. Running.");
        void api.run();
      },
    },
    {
      id: "playground.editMode",
      phrases: ["edit mode", "coding mode", "surgical mode", "switch to edit", "start editing", "let me code"],
      label: "Edit mode",
      description: "Turn speech into code and surgical edits instead of questions.",
      group: "Mode",
      example: "edit mode",
      reply: "Edit mode. Speak code or a surgical edit; I'll stage it in a draft.",
      run: ({ voice }) => voice.updateSettings({ dictationMode: true }),
    },
    {
      id: "playground.askMode",
      phrases: ["ask mode", "question mode", "switch to ask", "stop editing", "stop coding"],
      label: "Ask mode",
      description: "Answer questions instead of treating speech as code.",
      group: "Mode",
      example: "ask mode",
      reply: "Ask mode. I'll answer instead of editing. Say edit mode to come back.",
      run: ({ voice }) => voice.updateSettings({ dictationMode: false }),
    },

    {
      id: "playground.run",
      phrases: ["run", "run the code", "run it", "run this", "execute", "execute the code"],
      label: "Run code",
      description: "Execute the editor contents in a sandbox.",
      group: "Playground",
      example: "run the code",
      run: () => {
        const api = getApi();
        if (api) void api.run();
      },
    },
    {
      id: "playground.clearConsole",
      phrases: ["clear console", "clear the console", "clear output", "clear the output"],
      label: "Clear console",
      group: "Playground",
      example: "clear console",
      run: run((api) => api.clearOutput()),
    },
    {
      id: "playground.readCode",
      phrases: ["read the code", "read this code", "read this out loud", "read the file"],
      label: "Read code aloud",
      description: "Speaks the editor contents with code-aware pronunciation.",
      group: "Playground",
      example: "read the code",
      run: run((api) => api.readCode()),
    },
    {
      id: "playground.reset",
      phrases: ["reset the code", "reset code", "start over", "restore the sample"],
      label: "Reset code",
      group: "Playground",
      example: "reset the code",
      reply: "Reset to the starter file.",
      run: run((api) => api.reset()),
    },
    {
      id: "playground.dictationOn",
      phrases: ["turn on dictation", "enable dictation", "dictation on", "dictation mode on"],
      label: "Dictation on",
      description: "Unmatched speech is formatted and inserted at the cursor.",
      group: "Playground",
      example: "turn on dictation",
      reply: "Dictation on. Anything that isn't a command lands at your cursor.",
      run: ({ voice }) => voice.updateSettings({ dictationMode: true }),
    },
    {
      id: "playground.dictationOff",
      phrases: ["turn off dictation", "disable dictation", "dictation off", "dictation mode off"],
      label: "Dictation off",
      group: "Playground",
      example: "turn off dictation",
      reply: "Dictation off.",
      run: ({ voice }) => voice.updateSettings({ dictationMode: false }),
    },
    {
      id: "playground.focusEditor",
      phrases: ["focus the editor", "go to the editor", "back to the editor"],
      label: "Focus editor",
      group: "Playground",
      example: "focus the editor",
      run: run((api) => api.focusEditor()),
    },
    {
      id: "playground.help",
      phrases: ["help", "what can i say", "show commands", "what can you do"],
      label: "Help",
      group: "Playground",
      example: "what can I say",
      reply:
        "Speak code to dictate it, or a surgical edit: replace line five, insert after line three, rename total to sum, delete lines six through eight. Misheard wording is repaired by the local model. Edits land in a draft — say keep, discard, or what changed. Say what's next for the model's next step, or ask mode for questions.",
      run: () => undefined,
    },
    {
      id: "playground.guide",
      phrases: [
        "guide me",
        "what's next",
        "what next",
        "what should i do next",
        "next step",
        "where do i go next",
        "how should i continue",
      ],
      label: "Next step",
      description: "Ask the local model for the single next code change.",
      group: "AI",
      example: "what's next",
      run: run((api) => api.guide()),
    },
    {
      id: "playground.stop",
      phrases: ["stop", "stop talking", "be quiet", "silence"],
      label: "Stop talking",
      group: "Playground",
      example: "stop talking",
      run: ({ voice }) => voice.stopSpeaking(),
    },
    {
      id: "playground.micOff",
      phrases: ["stop listening", "turn off the mic", "close the mic", "mic off"],
      label: "Mic off",
      group: "Playground",
      example: "stop listening",
      run: ({ voice }) => voice.stop(),
    },
  ];
}
