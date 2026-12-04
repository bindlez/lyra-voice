# Lyra

**Drop-in voice for your app.** Push-to-talk, wake word, command routing, code-aware
dictation and streaming speech — in one small SDK with a headless core and a React UI
you can theme in a few lines of CSS.

Most apps that "add voice" end up with a microphone button and a text box. Lyra is the
other 80%: the turn-taking, the fuzzy command matching, the spoken punctuation, the
barge-in, the sentence-by-sentence speech while a model is still writing.

```ts
import { createVoice } from "@lyra/voice";

const voice = createVoice({
  commands: [
    { id: "run", phrases: ["run", "run the code"], run: () => runCode() },
    { id: "goto", phrases: ["go to line {line:number}"], run: ({ slots }) => goTo(Number(slots.line)) },
  ],
});

voice.on("dictation", ({ text }) => insertAtCursor(text));
voice.start();
```

That's a working voice layer. Commands route before text is ever inserted, "go to line
forty two" works, and anything unmatched becomes formatted dictation you can place
wherever you like.

---

## What's inside

| | |
| --- | --- |
| **Three listening modes** | `hold` (walkie-talkie), `hands-free` (tap once, pauses end turns), `wake` ("hey lyra" then a command). |
| **Command routing** | A phrase template DSL with fuzzy matching, merged-token tolerance (`goto` = `go to`), spoken numbers, priorities, context gating and "did you mean" alternatives. |
| **Code-aware dictation** | "open paren", "triple equals", "camel case user profile" → real syntax. Plus vocabulary, filler removal and sentence casing. |
| **Streaming speech** | Assistant text is chunked into sentences and spoken while the model is still generating. Commands and stop words interrupt it; echoes are ignored. |
| **Pluggable everything** | Recognition and synthesis are small interfaces. Web Speech and on-device Whisper come built in; bring Deepgram, OpenAI, ElevenLabs, or anything else. |
| **VAD + levels** | Microphone loudness for your orb, plus speech start/end detection. Nothing is recorded by the SDK. |
| **An editor kit** | Ready-made commands (`go to line`, `comment this line`, `duplicate line`, `insert …`) against a tiny `TextEditorBridge` — a textarea works, so do Monaco and CodeMirror. |
| **A React drop-in** | `<VoiceDock />` is a complete panel. Every part is also exported for composition, and the core is 100% headless. |
| **Settings that persist** | Rate, voice, sensitivity, barge-in, dictation mode — validated, clamped, stored in `localStorage`, and overridable. |
| **Zero runtime dependencies** | Only a React peer dependency for `@lyra/voice/react`. |

## The demo

`apps/playground` is a coding playground driven entirely by voice: a real editor with
syntax highlighting, a sandboxed runner, a console, and a live log of every turn and the
command it matched.

```bash
bun install
bun run dev        # http://127.0.0.1:5183
```

Try:

- **"replace line five with let total = 100;"** → the edit applies live and lands in a
  **voice draft** with an exact line diff. Say **"keep"**, **"discard"**, or
  **"what changed"**.
- **"insert a line after line three console.log(total);"**, **"rename total to sum"**,
  **"delete lines six through eight"**, or just speak a code line. Renames are whole-word
  and skip comments, string text, regex literals and object keys; template expressions are
  renamed with the variable.
- **"keep and run"** → accepts the draft and executes the file.
- **"run the code"** → executes in a sandboxed iframe and prints to the console.
- **"go to line 9"**, **"comment this line"**, **"duplicate line"**, **"undo"**.
- **"insert const answer equals forty two"** → inserts `const answer = 42;`.
- **"explain this"** → the local 360M model answers in its own words, then names one concrete next edit.
- **"what's next"** → the same model reads the file and speaks the single most useful next code change.
- **"make a function that adds two numbers"** → the model turns the intent into code; the draft shows it before you keep it.
- **Check the mic** → the Microphone panel shows permission, input, live level and engine state; **Test mic** listens to the real input and reports “Heard you” (with a peak) or exactly what to fix; with several inputs, pick one in the panel.
- **"read the code"** → speaks the file with code-aware pronunciation.
- Switch to **Wake word** and say **"hey lyra, run the code"**.

Hold <kbd>Right Ctrl</kbd> anywhere to push-to-talk. <kbd>Esc</kbd> stops. There is a
typed command bar in the voice panel, so the whole demo works without a microphone.
Typed code is literal: write `=`, `;` and quotes yourself; spoken shorthand is for the mic.

### Writing code by voice

**Edit** in the editor header (the default) treats unmatched speech as code or an edit.
Say a line, a range, or an instruction:

| Say | It does |
| --- | --- |
| `replace line five with let total = 100;` | Replaces one line, keeping its indentation. |
| `replace lines five through seven with return total;` | Replaces a range. |
| `insert after line three console.log(total);` | Inserts a line with the right indentation. |
| `delete lines six through eight` | Removes the range and its trailing newline. |
| `rename total to sum in summarize` | Whole-word rename, scoped to a declaration, ignoring comments, string text, regexes and object keys. |
| `select lines four through six` | Selects the range without editing. |
| `append console.log("done");` | Adds to the end of the file. |

Every voiced mutation is applied live but treated as an **uncommitted draft**: the code
gutter marks the changed lines and a card shows the exact line diff. **Keep** commits,
**Discard** restores the snapshot taken before the first edit, and **Read diff** speaks a
summary. Each completed review — kept, discarded, or undone — lands in the **Drafts**
card with its counts and time; open a row to reopen the exact diff, have it read aloud,
and **Restore version** to stage that version as a fresh draft. **Undo** in the editor
header reverses the last keep for as long as the file has not moved past it. The typed command bar goes through the same router, so typed code and spoken
dictation share the same review step; typed text is kept literal (leading/trailing
whitespace is trimmed), so `const api = 1;` stays code. Write symbols in typed code —
spoken “equals” and “semicolon” are expanded by the microphone path, not the typed one.
Voice is the only path the model repairs: if the recogniser hears “renaim to-tal too
sum”, the local model turns it into “rename total to sum” before the surgical parser
runs. Typed text is never rewritten. Switch to **Ask** (or say
“ask mode”) for questions; say “edit mode” to come back. The mode is remembered after you
switch. The formatter preserves literal punctuation (`=`, `;`, quotes, brackets) as well
as expanding spoken “equals”, “semicolon” and friends.

The **Engine** switch in the header chooses the recogniser: Whisper tiny (~40 MB),
Whisper base (~90 MB, the default), or the browser's own (no download). The choice is
remembered, and it takes effect immediately — even with the microphone open. The
playground deliberately does not offer Whisper small, whose download passes 500 MB.

The assistant is a local **SmolLM2 360M** model (through Transformers.js, the same
runtime as Whisper). It downloads once (~275 MB) on the first question, ambiguous voice
edit or “what's next”, then runs on-device with no key. It interprets misheard coding
words into code before the surgical parser executes the edit, answers questions, and
names the next step. The parser still applies exact offsets — the model never has to be
trusted with them. If the model can't load, a scripted responder keeps voice working.
It is a 360M model: fine for short reviews and corrections, fallible on arithmetic and
details. No built-in download is over 500 MB.

> The demo transcribes on-device with Whisper, so it works in Firefox too. The first press
> downloads the model once (tens of MB); if it can't be fetched, switch the **Engine** to
> Browser. Everything also works typed.

## Install

```bash
npm install @lyra/voice
```

React is an optional peer (`>=18`). Import the stylesheet only if you use the React UI:

```ts
import "@lyra/voice/styles.css";
```

## Two quickstarts

### React — the drop-in

```tsx
import { VoiceProvider, VoiceDock } from "@lyra/voice/react";
import "@lyra/voice/styles.css";
import { commands } from "./voice/commands";

const config = {
  commands,
  assistant: async ({ transcript }) => `You said: ${transcript}`,
  wakeWord: "hey lyra",
};

export function App() {
  return (
    <VoiceProvider config={config}>
      <YourApp />
      <VoiceDock />
    </VoiceProvider>
  );
}
```

`config` is read once when the provider mounts; keep it stable (module scope or
`useMemo`) — changing it later does not rewire the running session. With no `recognition`
set, the session listens with on-device Whisper; `whisper: false` uses the browser's
recogniser instead.

### Core — any framework, or none

```ts
import { createVoice } from "@lyra/voice";

const voice = createVoice({
  mode: "hands-free",
  commands: [
    {
      id: "search",
      phrases: ["search for {query}", "find {query}"],
      run: ({ slots }) => search(slots.query ?? ""),
    },
  ],
  assistant: async function* ({ transcript }) {
    for await (const token of myModel(transcript)) yield token;
  },
});

voice.on("state", ({ state }) => renderState(state));   // idle | listening | processing | speaking | error
voice.on("partial", ({ text }) => renderLive(text));
voice.on("command", ({ id, slots, score }) => track(id, score));

voice.start();
```

## Three levels of customization

1. **Drop-in** — `<VoiceDock />` renders the orb, modes, transcript, command hints,
   settings and a typed fallback. Theme it with CSS variables.
2. **Compose** — `<VoiceOrb />`, `<CommandHints />`, `<VoiceTranscript />`,
   `<VoiceSettingsPanel />`, `<MicButton />`, `useVoice()`, `useVoiceLevel()`,
   `useVoiceLive()`, `useVoiceEvent()`, `useVoiceCommands()`. Build the layout you want
   from the pieces.
3. **Headless** — `createVoice()` and your own UI. The SDK owns zero markup in this mode.

The same layering applies to behavior: commands, dictation, assistant, adapters and
settings are all individually replaceable.

## How it works

```
 microphone ──► RecognitionAdapter ──► VoiceSession ──► command?   ──► run()
                                        │      │        ├── assistant? ──► stream ──► SentenceStream ──► SynthesisAdapter
                                        │      │        └── dictation? ──► formatDictation() ──► your event
                                        │      └── debounce finals, barge-in, wake word, state machine
                                        └── MicrophoneVAD (levels, speech start/end)
```

A turn is: listen → final results are debounced → route → run / stream / format → settle
back to listening or idle.

The phrase matcher compiles templates into literal/slot parts and aligns tokens. Every
literal must match in order and every spoken token must be consumed, which is why
"run" never fires the "run the code" command by accident. Per-token similarity tolerates
recogniser noise; merged tokens handle "newline"/"new line"; `{number}` slots parse
"forty two".

## Repository layout

```
packages/voice-sdk/       the SDK: core, commands, dictation, adapters, React
  src/core/               session, settings, wake word
  src/commands/           phrase compiler + matcher, registry, editor kit
  src/input/              Web Speech, on-device Whisper, upload, VAD
  src/output/             browser TTS, URL TTS, speech text, sentence chunking
  src/react/              provider, hooks, components, styles.css
  test/                   unit tests (matcher, dictation, session, editor, …)
apps/playground/          the demo coding playground
docs/recipes.md           real provider wiring, custom UIs, editor bridges
```

## Development

```bash
bun install
bun run dev          # the playground
bun run test         # SDK + playground tests
bun run test:e2e     # real-model browser test (system Edge on Windows)
bun run typecheck    # both packages
bun run build        # SDK dist + playground build
```

## Status

`0.5.0`. The core, React layer, editor kit and demo are complete and tested. The library
ships ESM that loads in Node and in bundlers; a CommonJS build and a published package are
future work. Voice input runs on-device with Whisper by default, with Web Speech as the
fallback. See [`docs/recipes.md`](docs/recipes.md) for server-side STT/TTS if you need a
larger model or every language.

MIT licensed.
