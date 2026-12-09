# Lyra

**Drop-in voice for your app.** Push-to-talk, wake word, command routing, code-aware
dictation and streaming speech — in one small SDK with a headless core and a React UI
you can theme in a few lines of CSS.

Most apps that "add voice" end up with a microphone button and a text box. Lyra is the
other 80%: the turn-taking, the fuzzy command matching, the spoken punctuation, the
barge-in, the sentence-by-sentence speech while a model is still writing.

![Lyra — drop-in voice for your app](apps/playground/public/og.png)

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

**Live demo:** [lyra-aj0b28.freebuff.site](https://lyra-aj0b28.freebuff.site) ·
**Launch post:** [BLOG.md](BLOG.md) · **How it was built:** [docs/creation.md](docs/creation.md)

- [Why Lyra](#why-lyra)
- [Who it is for](#who-it-is-for)
- [What's inside](#whats-inside)
- [The demo](#the-demo)
- [How it compares](#how-it-compares)
- [Install](#install)
- [Two quickstarts](#two-quickstarts)
- [The voice coder seam](#the-voice-coder-seam)
- [Three levels of customization](#three-levels-of-customization)
- [How it works](#how-it-works)
- [Repository layout](#repository-layout)
- [FAQ](#faq)
- [Development](#development)
- [Deploy](#deploy)
- [Status](#status)
- [Project docs](#project-docs)

## Why Lyra

A microphone button is easy. The rest is not.

A real voice turn has to decide when the user stopped talking, whether the words are a
command or text, how to format “open paren”, whether a reply should interrupt the
speaker, and what to do when the recogniser hears “run” instead of “run the code”. Lyra
owns those decisions, so your app can own the product.

Five rules shape the SDK:

1. **Route before you dictate.** A command is not text with extra steps.
2. **The turn is the unit.** Debounce finals, handle pauses, barge-in and echo.
3. **Speech is part of the turn.** Stream replies by sentence and let commands stop them.
4. **Keep the user in control.** Show what was heard, review before commit, keep a typed
   path.
5. **Local-first, not local-only.** On-device by default; adapters for hosted services.

## Who it is for

| You are building | Lyra gives you |
| --- | --- |
| A voice-first web app | Turn-taking, commands, dictation and speech in one layer. |
| An AI coding tool | Review-first edits, a sandbox runner seam and a reusable voice coder. |
| A hands-free dashboard | Hold, hands-free or wake mode, with live levels and mic diagnostics. |
| An accessible interface | Spoken input and output, with events for a typed fallback. |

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
| **A context-aware voice coder** | `createVoiceCoder` runs the demo's write → review → run → repair flow against your writer, editor, review UI and runner. It can carry the last build, selection and run into the next request, so “make it async” revises what it just wrote. The playground wires it to 45 spoken recipes plus a local model. |
| **A React drop-in** | `<VoiceDock />` is a complete panel. Every part is also exported for composition, and the core is 100% headless. |
| **Settings that persist** | Rate, voice, sensitivity, barge-in, dictation mode — validated, clamped, stored in `localStorage`, and overridable. |
| **Zero runtime dependencies** | Only a React peer dependency for `@lyra/voice/react`. |

## The demo

Live demo: **https://lyra-aj0b28.freebuff.site** — HTTPS, no account and no key.

`apps/playground` is a coding playground driven entirely by voice: a real editor with
syntax highlighting, a sandboxed runner, a console, and a live log of every turn and the
command it matched.

![The Lyra playground: workflow strip, code editor, and voice dock](apps/playground/public/shots/hero.png)

*The playground: describe a change, review the draft, run the code.*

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
- **"explain this"** → the local 360M model answers in its own words. With text selected it explains the selection; a question about “line 12” gets that line, and “why did it fail?” gets the actual run error.
- **"what's next"** → the same model reads the file and speaks one concrete next edit in a single sentence; a rambling answer or one naming an API the file does not have is retried once, then dropped.
- **"build a function that adds two numbers and logs the result"** → writes the function and a sample `console.log`, runs it in the sandbox against a reviewable draft, and hands it back for review. If that run throws, one repair attempt runs first. Say **"keep"** or **"discard"**. 45 common asks (add, average, reverse, sort, count, factorial, fibonacci, palindrome, title case, prime, leap year, Celsius → Fahrenheit and more) are generated directly with a sample call and `console.log`; anything else goes to the local model, is reduced to code, syntax-checked, and retried once with the problem. A **Build** card in the rail tracks the phase, with **Stop building** while it works and **Dismiss** after.
- **"rename it to flip"**, **"make it async"**, or **"make it handle empty arrays"** → a follow-up on the function that was just built. The Build card says what it is following up on, a rename is deterministic (and does not touch `.reverse()` on a string), and a deeper change sends the previous function to the local model instead of appending a duplicate. A genuinely new request is still a new build.
- **"why did it fail?"** and **"fix it"** → the failure is explained from the actual sandbox error, not guessed. Fix it archives the failed draft and gives the fix one more attempt with the error and the code that failed; nothing broken is committed.
- **Check the mic** → the Microphone panel shows permission, input, live level and engine state; **Test mic** listens to the real input and reports “Heard you” (with a peak) or exactly what to fix; with several inputs, pick one in the panel.
- **"read the code"** → speaks the file with code-aware pronunciation.
- Switch to **Wake word** and say **"hey lyra, run the code"**.

Hold <kbd>Right Ctrl</kbd> anywhere to push-to-talk. <kbd>Esc</kbd> stops. There is a
typed command bar in the voice panel, so the whole demo works without a microphone.
Typed code is literal: write `=`, `;` and quotes yourself; spoken shorthand is for the mic.

Press <kbd>Ctrl</kbd> + <kbd>K</kbd> (or click **Commands**) to search the whole command
surface by name, description or spoken example. Recent commands stay one click away,
groups can be filtered, arrow keys move, Enter runs, and anything that is not a command
can be sent to Lyra as a build with <kbd>Shift</kbd> + <kbd>Enter</kbd>. Commands that
need a build are visibly unavailable instead of quietly turning into dictation. The
workflow strip above the editor names the current step — Request, Review, Run — and has
its own build field, so a change never starts in a search box. Once a draft is staged,
**Review changes** hands you to the review card, which stays the only place that keeps or
discards it. The console sits under the editor, and microphone diagnostics fold into the
bottom of the rail until they are needed.

![The command palette with two matches for "run code"](apps/playground/public/shots/command-palette.png)

*Ctrl K searches the same command registry the voice router uses.*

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

Spoken **build** requests are different: say “build”, “write”, “create”, “implement”
or “generate” followed by what you want (“build a function that reverses a string”).
The assistant writes the code, checks that it parses, stages it as a draft, and runs
it; if the run throws, it makes one repair before handing the draft back. 45 common
asks are written directly, so they work instantly and the code is identical every
time, with a sample call and `console.log` (42 functions; average, largest and
smallest each handle both a two-number and an array form):

- **Numbers** — add two, sum an array, average, largest, smallest, factorial,
  fibonacci, multiply, divide, subtract, double, square, even, odd, prime, clamp,
  countdown, a range from 1 to 5, leap year, Celsius → Fahrenheit.
- **Text** — count characters, count words, string length, count vowels, count
  items, reverse a string, capitalize, title case, slugify, trim, remove
  whitespace, truncate, palindrome, valid email, greet, hello world.
- **Collections** — reverse a list, sort numbers, sort words, unique, flatten,
  shuffle.

Anything else is the local model's job: its answer is reduced to code,
syntax-checked, and asked for again once with the exact problem when it is not
usable. A reply that calls `prompt` or `alert` (which cannot run in the sandbox) is
retried too. Open-ended model code is staged for review and may be a partial
implementation; the draft is there so you can judge it before keeping it. The
**Build** card in the rail tracks the phase and keeps a failure's error visible;
**Stop building**, saying **“stop”**, or <kbd>Esc</kbd> cancels a build that is still
working. The draft is not kept until you say so, and the model is never trusted with
an edit you did not ask for.

A build is also the start of a short conversation. The coder remembers the request
and the exact function it placed, so **“make it async”**, **“handle empty arrays”**,
**“rename it to flip”** or **“call it multiply”** revise that function rather than
appending a second one. The memory is committed when the draft is **kept** and is
dropped when that exact block is no longer in the file; if a kept edit changes the
function, memory follows the edited declaration rather than pointing at an older
function, and starts fresh only when the block cannot be identified. The Build
card shows **Following up on “…”**; a rename is done without the model, while a real
change gets the previous function as context. A request for a new function (including
“make a component” or “make an async function”) is never mistaken for a follow-up. If a run fails, the
card offers **Why?** and **Fix it**: Why? explains the actual error in one sentence,
and Fix it reverts the untouched failed draft (archived in Drafts) and makes one more
attempt with the failure in hand. If you edited the failed draft, Fix it refuses rather
than throwing that work away; a successful manual run clears the failed card. Keeping
the failed code unchanged keeps Fix it available; discarding it, or keeping it after
edits, clears the failure rather than appending a second function. A failed follow-up is
fixed in place, replacing the function it revised. Both have voice equivalents: **“why did it fail”** and
**“fix it”**, and the review is labelled “Fix the failed function”, not with the raw
error.

Ask mode is grounded too. The local assistant gets the current selection, the cursor
line, the last run result and the last build request. Select a function and say
“explain this” to hear about that instead of the whole file, ask “what does line 12
do?”, or say “why did it fail?” after a manual run. Those facts are in the prompt and
in the scripted fallback, so an answer about “it” has something concrete to point at
even before the model downloads.

Every voiced mutation is applied live but treated as an **uncommitted draft**: the code
gutter marks the changed lines and a card shows the exact line diff. **Keep** commits,
**Discard** restores the snapshot taken before the first edit, and **Read diff** speaks a
summary. Each completed review — kept, discarded, or undone — lands in the **Drafts**
card with its counts and time; open a row to reopen the exact diff, have it read aloud,
and **Restore version** to stage that version as a fresh draft. The archive is voice
addressable too: **“what changed in the kept draft”**, **“what changed in the last
discarded draft”**, or **“what changed in the second draft”** (position 1 is the newest
row; say “last” for the newest review with that outcome). **Undo** in the editor
header reverses the last keep for as long as the file has not moved past it. The typed command bar goes through the same router, so typed code and spoken
dictation share the same review step; typed text is kept literal (leading/trailing
whitespace is trimmed), so `const api = 1;` stays code. Write symbols in typed code —
spoken “equals” and “semicolon” are expanded by the microphone path, not the typed one.
Voice is the only path the model repairs: if the recogniser hears “renaim to-tal too
sum”, the repair path turns it into “rename total to sum” before the surgical parser
runs. Misheard names are resolved against the file first — a word one typo from a real
name becomes that name, and a rename keeps the destination the speaker gave — while the
prompt carries the caret's line and the nearest real names, so an identifier lands on
one that exists instead of an invented one. The cost of that is literal: an English word
one typo from a name in the file (“date” against “data”) is read as the name. Code you
dictate after “replace this with” or “insert” is a payload and is never re-spelled.
Typed text is never rewritten. Switch to **Ask** (or say
“ask mode”) for questions; say “edit mode” to come back. The mode is remembered after you
switch. The formatter preserves literal punctuation (`=`, `;`, quotes, brackets) as well
as expanding spoken “equals”, “semicolon” and friends.

![A build draft with its diff, check result, and Keep draft action](apps/playground/public/shots/review.png)

*Nothing is kept until you choose Keep draft.*

The **Engine** switch in the header chooses the recogniser: Whisper tiny (~40 MB),
Whisper base (~90 MB, the default), or the browser's own (no download). The choice is
remembered, and it takes effect immediately — even with the microphone open. The
playground deliberately does not offer Whisper small, whose download passes 500 MB.

The assistant is a local **SmolLM2 360M** model (through Transformers.js, the same
runtime as Whisper). It downloads once (~275 MB) on the first question, ambiguous voice
edit or “what's next”, then runs on-device with no key. It interprets misheard coding
words into code before the surgical parser executes the edit, answers questions, and
names the next step. Whole-function requests use the purpose-built writer described
above, with the model as the fallback for shapes it does not know. The parser still applies exact offsets — the model never has to be
trusted with them. If the model can't load, a scripted responder keeps voice working.
It is a 360M model: fine for short reviews and corrections, fallible on arithmetic and
details. No built-in download is over 500 MB.

> The demo transcribes on-device with Whisper, so it works in Firefox too. The first press
> downloads the model once (tens of MB); if it can't be fetched, switch the **Engine** to
> Browser. Everything also works typed.

![The workflow and editor at 390 pixels wide](apps/playground/public/shots/phone.png)

*The same workflow at 390 px.*

## How it compares

| Approach | You still build | Trade-off |
| --- | --- | --- |
| Raw Web Speech API | Turn-taking, routing, dictation, speech, errors, browser differences | Full control, many edge cases |
| A hosted voice platform | An account, keys, per-minute cost, vendor lock-in | Strong models, network required |
| An in-house layer | All of the above, plus tests and maintenance | Fits the app exactly, costs more time |
| **Lyra** | Your commands and your UI | One package, local-first defaults, adapters when you need them |

## Install

```bash
npm install @lyra/voice
```

<!-- Remove this note after npm publish. -->
> Publish pending: the package is not on npm yet. Until it is, run the playground from
> this repo (see [Development](#development)) or use the live demo.

React is an optional peer (`>=18`). Import the stylesheet only if you use the React UI:

```ts
import "@lyra/voice/styles.css";
```

With TypeScript, include your bundler's CSS types (for Vite, add `vite/client` to
`types` or a `vite-env.d.ts`) so the stylesheet import type-checks.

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

## The voice coder seam

`createVoiceCoder` packages the flow behind the demo's build command: write code for
a spoken request, stage it as a review, run it once, and make one repair if the run
throws. It does not own a model, an editor, a review card or a runner — you pass those
in. That is the seam a host app uses to add a voice coder without copying the
playground.

```ts
import { createVoiceCoder, type CodeWriter } from "@lyra/voice";

const writer: CodeWriter = {
  async write(file, request, signal, context) {
    const code = await myModel(request, { file, context, signal });
    return { ok: true, code, attempts: 1 };
  },
  // Optional. One attempt, only after the file failed to run.
  async repair(file, code, error, signal) {
    return myModel(`Fix this: ${error}`, { file, code, signal });
  },
};

const coder = createVoiceCoder({
  writer,
  ports: {
    getFile: () => editor.getText(),
    beginReview: (note) => review.begin(note),   // false refuses: a draft is open
    replaceFile: (next) => editor.replaceAll(next),
    getReview: () => review.current,             // { before: string } | null
    run: (code) => runner.run(code),             // { error?: string }
  },
  // Include `previous` only when the request refers back to the last build.
  context: (request) =>
    refersToLastBuild(request) ? { previous: lastBuild, lastRun } : { lastRun },
  merge: (file, code, context) => mergeCode(file, code, context),
  label: (request) => `Draft: ${request}`,       // default: “AI: <request>”
  onState: (state) => statusCard.render(state),
});

coder.subscribe((state) => console.log(state.phase, state.message));
const result = await coder.build("a function that adds two numbers");
// phases: writing → running → done | failed;
// repairing sits between a failed run and the second run.
// coder.cancel() stops it; coder.state() reads the latest state.
// coder.subscribe(listener) is called once immediately, then on every phase.
```

`writer`, `ports` and `merge` are required; `editor`, `review`, `runner` and
`statusCard` stand in for your app's pieces. The full API — every type, port and phase —
is documented in [`packages/voice-sdk/README.md`](packages/voice-sdk/README.md#voice-coder).

The controller trusts `writer.write()` to return code that parses; extraction and
validation belong there, which is what the playground's writer does. `synthesize` is
an optional fast path: return code for a common ask or a deterministic follow-up and
the model is never called; return `null` and the writer handles it. The playground
uses it for its 45 recipes and for renaming the function it just built. `context` is
how a host hands over the last build, selection and run without the SDK guessing;
`merge` decides whether new code is appended or replaces the file, and the host's
review card still decides **Keep** versus **Discard**.

The order is fixed: `getFile` → write (or `synthesize`) → `merge` → `beginReview` →
`replaceFile` → `run` → one `repair` → `run`. `merge` runs before the review opens and
must be pure; if the review refuses, its result is discarded and the file is untouched.
The safety rules are worth knowing because they are the parts a host usually forgets:

- The file must be byte-for-byte the snapshot from `getFile` before anything is
  edited; if it moved while the model was writing, the build fails without touching it.
- A review that is already open blocks the build (`beginReview` returns `false`); the
  existing draft is never overwritten.
- A repair may only replace the same live review, untouched. If the user kept or
  discarded it while a run or repair was in flight, the fix is dropped and the build
  settles as `cancelled` rather than reporting a stale `done`.
- A cancelled write is not retried — start a new build instead.
- `done` means the file ran without an error (or the repaired file did). It does not
  mean the review was kept.

The playground's `usePlayground` wires its editor bridge, draft snapshot and sandbox
runner into these ports; `BuildStatus` is a small reference for your own status card.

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
  src/coder/              the reusable voice-coder controller
  src/input/              Web Speech, on-device Whisper, upload, VAD
  src/output/             browser TTS, URL TTS, speech text, sentence chunking
  src/react/              provider, hooks, components, styles.css
  test/                   unit tests (matcher, dictation, session, editor, …)
apps/playground/          the demo coding playground
docs/recipes.md           provider wiring, custom UIs, editor bridges, the voice coder
docs/creation.md          the design and build notes
BLOG.md                   the launch post
MARKETING.md              positioning, launch copy and press facts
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

## Deploy

`apps/playground` is a static site. Run `bun run build`, then upload
`apps/playground/dist` to any static host. Use HTTPS: the microphone needs a secure
context. There is no server, key or environment variable to configure, and the on-device
models download at runtime. Root and subpath hosting, host settings and the pre-deploy
check are in [`docs/deploy.md`](docs/deploy.md).

## FAQ

**Does Lyra record audio?** No. The SDK does not record or upload microphone audio. A
recogniser you choose may have its own policy; the built-in Whisper path runs in the
browser.

**Does it work offline?** With Whisper, after the model has downloaded, yes. Web Speech
and hosted adapters need a network.

**Does it work in Firefox?** Yes with Whisper. Firefox does not support the Web Speech
recognition API.

**Do I need React?** No. The core is headless. React is an optional peer used only by
`@lyra/voice/react`.

**Can I use my own speech provider?** Yes. Recognition and synthesis are small
interfaces; pass an adapter. [`docs/recipes.md`](docs/recipes.md) has starting points.

**Is there a backend?** No. The SDK and the demo are static. There are no accounts, keys,
telemetry or database.

**Why is v1 ESM only?** Modern bundlers and Node 18+ handle ESM. A CommonJS build is not
included.

**How big are the models?** The SDK ships none. The demo downloads Whisper tiny (~40 MB)
or base (~90 MB) and the local assistant (~275 MB) on first use.

**Is it ready for production?** v1 is stable for the documented scope. Test your
browsers, microphones and languages. Mobile hardening and a voice debugger are the main
v1.1 priorities. Locale packs are future work.

**Why a coding playground?** Code is the least forgiving test: exact offsets, destructive
edits, a real run, and a clear reason to review before commit.

## Status

`1.0.0`. The core, React layer, editor kit, context-aware voice-coder seam and demo are
complete and tested. The live demo is
[lyra-aj0b28.freebuff.site](https://lyra-aj0b28.freebuff.site). v1 ships ESM that loads in
Node and in bundlers; a CommonJS build is not included. The package is publish-ready, but
it is not on npm yet. Voice input runs on-device with Whisper by default, with Web Speech
as the fallback.

## Project docs

- [Launch post](BLOG.md)
- [How Lyra was built](docs/creation.md)
- [Marketing kit](MARKETING.md)
- [Product specification](SPEC.md)
- [Task board](TASKS.md)
- [Changelog](CHANGELOG.md)
- [Recipes](docs/recipes.md)
- [Deploy notes](docs/deploy.md)

MIT licensed.
