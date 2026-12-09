import {
  createEditorCommands,
  type CommandDefinition,
  type CommandRunArgs,
  type DictationConfig,
  type TextEditorBridge,
} from "@lyra/voice";
import { draftSelectorFromWord, type DraftSelector } from "./draftHistory";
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
  /** Clear the durable workspace and restore the starter file. */
  startFresh(): void;
  focusEditor(): void;
  /** Open the searchable command palette. */
  openCommands(): void;
  /** Ask the local model for the single most useful next step. */
  guide(): void;
  /** Ask the local model to write and run code for a request. */
  build(request: string): void;
  /** Abort a build that is still writing or repairing. */
  cancelBuild(): void;
  /** Explain the last sandbox failure in one spoken answer. */
  explainFailure(): void;
  /** Discard a failed build's draft and give the fix one more attempt. */
  fixFailure(hint?: string): void;
  /** Read the kept builds without opening the toolbox. */
  listBuilds(): void;
  /** Re-run the checks recorded for the active or current build. */
  proveBuild(id?: string): void | Promise<void>;
  /** Call the active build with typed arguments. */
  tryBuild(id: string | null, args: string): void | Promise<void>;
  /** Read a grounded walkthrough of the last build. */
  describeBuild(): void;
  /** Snapshot the buffer before a voiced mutation. Later calls are no-ops. */
  beginDraft(note?: string): void;
  applyDraft(): boolean;
  keepFirstChange(): boolean;
  keepWithoutLog(): boolean;
  discardDraft(): boolean;
  revertKeptDraft(): "reverted" | "none" | "changed" | "draft";
  describeDraft(): void;
  describeArchivedDraft(selector: DraftSelector): void;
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
      id: "playground.keepFirstChange",
      phrases: [
        "keep the first change",
        "keep the first hunk",
        "keep only the first change",
        "keep only the first hunk",
      ],
      label: "Keep the first change",
      description: "Keep only the first hunk of the open review.",
      group: "Draft",
      example: "keep the first change",
      run: ({ voice }) => {
        if (getApi()?.keepFirstChange()) void voice.speak("Kept the first change.");
        else void voice.speak("That first change could not be kept on its own.");
      },
    },
    {
      id: "playground.keepWithoutLog",
      phrases: [
        "drop the extra log",
        "drop the sample log",
        "remove the extra log",
        "remove the sample log",
        "keep it without the log",
      ],
      label: "Keep without the log",
      description: "Keep the draft but drop a separately added console.log.",
      group: "Draft",
      example: "drop the extra log",
      run: ({ voice }) => {
        if (getApi()?.keepWithoutLog()) void voice.speak("Kept the draft without the extra log.");
        else void voice.speak("I couldn't find a separate log to drop.");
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
        // The archive: by outcome (kept/discarded/reverted) or by position.
        // Position 1 is the newest row of the Drafts card.
        "what changed in the draft",
        "what changed in this draft",
        "read the draft",
        "read the draft aloud",
        "read the draft out loud",
        "read this draft aloud",
        "read this draft out loud",
        "what changed in the most recent draft",
        "describe the draft",
        "what changed in the {which:word} draft",
        "what changed in the last {which:word} draft",
        "what changed in the latest {which:word} draft",
        "what changed in the newest {which:word} draft",
        "what changed in draft {which:word}",
        "what changed in the {which:word} one",
        "read the {which:word} draft",
        "read the last {which:word} draft",
        "read the latest {which:word} draft",
        "read draft {which:word}",
        "read the {which:word} one",
        "read the {which:word} draft aloud",
        "describe the {which:word} draft",
        "show me the {which:word} draft",
      ],
      label: "Read draft changes",
      description: "Describe the staged diff, or an archived draft by outcome or position.",
      group: "Draft",
      example: "what changed",
      run: ({ slots, voice }) => {
        const api = getApi();
        if (!api) return;
        const which = slots.which?.trim().toLowerCase();
        if (!which) {
          // “what changed” and “read the draft” mean the review on screen.
          api.describeDraft();
          return;
        }
        const selector = draftSelectorFromWord(which);
        if (selector === "live") {
          api.describeDraft();
          return;
        }
        if (!selector) {
          void voice.speak(
            "I can read the kept, discarded, or reverted drafts, or a draft by position.",
          );
          return;
        }
        if (selector.kind === "position" && selector.position < 1) {
          void voice.speak("Draft positions start at one.");
          return;
        }
        api.describeArchivedDraft(selector);
      },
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
      id: "playground.startFresh",
      phrases: [
        "start fresh",
        "start a fresh workspace",
        "fresh workspace",
        "clear the workspace",
        "new workspace",
      ],
      label: "Start fresh",
      description: "Clear the kept builds and restore the starter file.",
      group: "Playground",
      example: "start fresh",
      reply: "Fresh workspace.",
      run: run((api) => api.startFresh()),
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
      phrases: ["help", "what can i say", "what can you do"],
      label: "Help",
      group: "Playground",
      example: "what can I say",
      reply:
        "Speak code to dictate it, or a surgical edit: replace line five, insert after line three, rename total to sum, delete lines six through eight. Say build, write, create, implement or generate to have a function written, run and staged as a draft. Once it is built, follow up naturally: make it async, handle empty arrays, or call it multiply. If its run failed, say why did it fail or fix it. Misheard wording is repaired by the local model. Edits land in a draft — say keep, discard, or what changed. You can also name an archived draft: what changed in the kept draft, or what changed in the second draft. Say what's next for the model's next step, or ask mode for questions. For the whole list, say show commands or press Control K.",
      run: () => undefined,
    },
    {
      id: "playground.commands",
      phrases: [
        "show commands",
        "show the commands",
        "open commands",
        "open the command palette",
        "command palette",
        "show me the commands",
        "list commands",
        "what commands are there",
      ],
      label: "Command palette",
      description: "Browse, search and run every command.",
      group: "Playground",
      example: "show commands",
      reply: "Here's everything I can do.",
      run: run((api) => api.openCommands()),
    },
    {
      id: "playground.build",
      phrases: [
        "build {request}",
        "implement {request}",
        "generate {request}",
        "code up {request}",
        "write code for {request}",
        "can you build {request}",
        "can you write code for {request}",
        "could you write code for {request}",
      ],
      label: "Write code",
      description: "Write, run and stage a function for a request.",
      group: "AI",
      example: "build a function that adds two numbers",
      run: ({ slots }) => {
        const request = slots.request?.trim();
        // Start the build without holding the voice turn open: the Build card
        // reports progress, and "stop" stays routable while it runs.
        if (request) void getApi()?.build(request);
      },
    },
    {
      id: "playground.revise",
      phrases: [
        "rename it to {name:word}",
        "call it {name:word}",
        "name it {name:word}",
        "make it {request}",
        "make the function {request}",
        "change it to {request}",
        "update it to {request}",
        "turn it into {request}",
        "can you make it {request}",
        "can you change it to {request}",
      ],
      label: "Revise the build",
      description: "Follow up on the function the last build wrote.",
      group: "AI",
      example: "make it async",
      // Only a follow-up when there is a build to refer back to; otherwise the
      // words keep their normal dictation/edit meaning.
      when: ({ data }) => Boolean(data.lastBuild),
      run: ({ transcript }) => {
        const request = transcript.trim();
        if (request) void getApi()?.build(request);
      },
      // “rename it to flip” is also a plausible editor phrase; the follow-up is
      // more specific and wins the tie when a build exists.
      priority: 10,
    },
    {
      id: "playground.whyFailure",
      phrases: [
        "why did it fail",
        "why did that fail",
        "why did the run fail",
        "what went wrong",
        "what was the error",
        "why is it failing",
      ],
      label: "Explain failure",
      description: "Name the last sandbox error and what to check.",
      group: "AI",
      example: "why did it fail",
      run: run((api) => api.explainFailure()),
    },
    {
      id: "playground.fixFailure",
      phrases: ["fix it", "fix that", "fix the error", "fix the last error", "fix the last function"],
      label: "Fix the error",
      description: "Try one more fix for the last failed run.",
      group: "AI",
      example: "fix it",
      run: run((api) => api.fixFailure()),
    },
    {
      id: "playground.fixWithHint",
      phrases: [
        "fix it with {hint:rest}",
        "fix that with {hint:rest}",
        "fix the error with {hint:rest}",
        "try a fix with {hint:rest}",
      ],
      label: "Fix with a hint",
      description: "Retry the failed build with your instruction in context.",
      group: "AI",
      example: "fix it with a loop",
      priority: 20,
      run: ({ slots }) => run((api) => api.fixFailure(slots.hint ?? ""))(),
    },
    {
      id: "playground.proveBuild",
      phrases: [
        "prove it",
        "prove the build",
        "prove the function",
        "run the checks",
        "verify it",
        "test the build",
      ],
      label: "Prove the build",
      description: "Re-run the checks recorded for the active build.",
      group: "AI",
      example: "prove it",
      when: ({ data }) => Boolean(data.buildReady || data.activeBuild),
      run: run((api) => void api.proveBuild()),
    },
    {
      id: "playground.tryBuild",
      phrases: [
        "try it with {args:rest}",
        "test it with {args:rest}",
        "run it with {args:rest}",
        "try {args:rest}",
      ],
      label: "Try the build",
      description: "Call the built function with the values you name.",
      group: "AI",
      example: "try it with 5",
      when: ({ data }) => Boolean(data.lastBuild || data.activeBuild),
      run: ({ slots }) => void getApi()?.tryBuild(null, slots.args ?? ""),
    },
    {
      id: "playground.askReturn",
      phrases: [
        "what does it return for {args:rest}",
        "what would it return for {args:rest}",
        "what does it return with {args:rest}",
        "what is the result for {args:rest}",
      ],
      label: "Ask what it returns",
      description: "Run the built function with the values you name and report the result.",
      group: "AI",
      example: "what does it return for an empty list?",
      when: ({ data }) => Boolean(data.lastBuild || data.activeBuild),
      run: ({ slots }) => void getApi()?.tryBuild(null, slots.args ?? ""),
    },
    {
      id: "playground.walkthrough",
      phrases: [
        "walk me through it",
        "walk me through the build",
        "walk me through this",
        "what did you change",
        "review the build",
        "review this draft",
        "review it",
        "describe the build",
      ],
      label: "Build walkthrough",
      description: "Explain what was written, what ran, and what is next.",
      group: "AI",
      example: "walk me through it",
      when: ({ data }) => Boolean(data.buildReady || data.activeBuild),
      run: run((api) => api.describeBuild()),
    },
    {
      id: "playground.listBuilds",
      phrases: [
        "what have you built",
        "what have i built",
        "what did you build",
        "list the builds",
        "list my builds",
        "show the builds",
      ],
      label: "List builds",
      description: "Read the kept functions in this workspace.",
      group: "AI",
      example: "what have you built?",
      run: run((api) => api.listBuilds()),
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
      run: ({ voice }) => {
        getApi()?.cancelBuild();
        voice.stopSpeaking();
      },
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
