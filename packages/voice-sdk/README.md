# @lyra/voice

The voice layer for your app: push-to-talk, wake word, command routing, code-aware
dictation and streaming speech. Headless core, optional React UI, zero runtime
dependencies.

- [Install](#install)
- [Quickstart](#quickstart)
- [Concepts](#concepts)
- [Configuration](#configuration)
- [Events](#events)
- [Commands](#commands)
- [Dictation](#dictation)
- [Assistant](#assistant)
- [Voice coder](#voice-coder)
- [Speech output](#speech-output)
- [Microphone diagnostics](#microphone-diagnostics)
- [Adapters](#adapters)
- [Settings](#settings)
- [React](#react)
- [Accessibility](#accessibility)
- [Browser support](#browser-support)
- [Testing](#testing)
- [See it](#see-it)
- [License](#license)

## Install

```bash
npm install @lyra/voice
```

React is an optional peer dependency (`>=18`) used only by `@lyra/voice/react`.

## Quickstart

```ts
import { createVoice } from "@lyra/voice";

const voice = createVoice({
  commands: [
    { id: "run", phrases: ["run", "run the code"], run: () => runCode() },
    {
      id: "goto",
      phrases: ["go to line {line:number}"],
      run: ({ slots }) => editor.goToLine(Number(slots.line)),
    },
  ],
});

voice.on("dictation", ({ text }) => editor.insert(text));
voice.start();
```

`createVoice()` returns a `VoiceSession`. With no adapters supplied it transcribes with
on-device Whisper (the model loads on first use) and speaks through `speechSynthesis`.
Pass `whisper: false` for the browser's Web Speech API, or `recognition: false` for typed
input only.

## Concepts

### States

| State | Meaning |
| --- | --- |
| `idle` | Microphone off. |
| `listening` | Microphone open, waiting for speech. |
| `processing` | A turn is being routed or the assistant is generating. |
| `speaking` | Text-to-speech is playing. |
| `error` | Something failed; see the `error` event. |

`state` is emitted on every transition with `{ state, previous }`.

### Modes

| Mode | Behavior |
| --- | --- |
| `hands-free` | `start()` opens the mic; finals are debounced and each utterance becomes a turn. Stays listening. |
| `hold` | Push-to-talk. `press()` opens the mic, `release()` flushes the final and sends the turn. |
| `wake` | Always listening, but speech is ignored until the wake phrase is heard. The phrase and the command can arrive in one breath. |

The active mode lives in settings and can be changed with `voice.setMode(mode)` or
`voice.updateSettings({ mode })`.

### Turns

Recognition finals accumulate until a short silence (`autoSubmitMs`, default 420 ms) so a
sentence broken up by the recogniser still becomes one command. Each turn is routed in
this order:

1. **Command** — the registry looks for a match above `commandThreshold`.
2. **Dictation mode** — if `dictationMode` is on, unmatched speech is formatted and emitted.
3. **Assistant** — if one is configured (and the fallback allows it), the transcript becomes
   an assistant turn: streamed, spoken, added to history.
4. **Dictation** — otherwise (or with `fallback: "dictate"`).

## Configuration

```ts
interface VoiceConfig {
  recognition?: RecognitionAdapter | false | null;
  whisper?: WhisperOptions | false;
  synthesis?: SynthesisAdapter | false | null;
  vad?: boolean | { sensitivity?: number; minSpeechMs?: number; silenceMs?: number };
  commands?: CommandDefinition[];
  assistant?: AssistantHandler;
  dictation?: DictationConfig | boolean;
  wakeWord?: string | string[];
  fallback?: "auto" | "assistant" | "dictate" | "none";
  mode?: ListeningMode;
  lang?: string;
  speakReplies?: boolean;
  bargeIn?: boolean;
  interruptPhrases?: string[];
  autoSubmitMs?: number;
  commandThreshold?: number;
  historyLimit?: number;
  settings?: Partial<VoiceSettings>;
  storage?: StorageLike | false | null;
  data?: () => Record<string, unknown>;
  on?: VoiceEventHandlers;
}
```

| Key | Default | Notes |
| --- | --- | --- |
| `recognition` | on-device Whisper | Pass an adapter to replace it, or `false` to disable voice input (dispatch still works). |
| `whisper` | `{}` | Options for the default Whisper adapter (`model`, `device`, `onStatus`, timing). `false` switches to Web Speech. |
| `synthesis` | `speechSynthesis` adapter | `false` keeps replies silent but still emits `reply`. |
| `vad` | `true` | Level meter + speech detection. Silently disabled where `getUserMedia` is unavailable. |
| `assistant` | none | See [Assistant](#assistant). |
| `dictation` | `{ punctuation: true, code: false }` | `true` enables code-friendly formatting. |
| `wakeWord` | none | Enables the `wake` mode. |
| `fallback` | `"auto"` | `auto` = assistant if configured, else dictation. `none` drops unmatched speech. |
| `bargeIn` | `true` | Speech stops when a command or interrupt phrase cuts in. |
| `interruptPhrases` | `stop`, `stop talking`, `cancel`, `quiet`, `be quiet`, `never mind` | Stop words that interrupt even when they echo the reply. |
| `autoSubmitMs` | `420` | Silence after the last final before the turn is sent. |
| `commandThreshold` | `0.72` | Minimum matcher confidence, 0–1. Lower for more recall. |
| `historyLimit` | `12` | Assistant turns kept (each turn is two messages). |
| `storage` | `localStorage` | Where settings persist. `false` disables persistence. |
| `data` | none | Context passed to `when()` and the assistant. |

Config is fixed for the life of the session; user-facing preferences are **settings** and
change at runtime.

## Events

```ts
const off = voice.on("command", ({ id, slots, score }) => {});
voice.once("wake", ({ phrase }) => {});
off(); // unsubscribe
```

| Event | Payload |
| --- | --- |
| `state` | `{ state, previous }` |
| `mode` | `{ mode }` |
| `level` | `{ level: 0..1, speaking }` — loudness and voice-activity detection, ~30–60/sec. In React use `useVoiceLevel()` so meters don't re-render your app. |
| `partial` | `{ text }` — live, non-final text; `""` clears |
| `transcript` | `{ text, confidence }` — a final utterance, before routing |
| `recognition` | `{ status, message? }` — engine progress (`idle`, `loading`, `ready`, `listening`, `transcribing`, `error`). The default `<VoiceDock>` shows the model loading and failures from it. |
| `command` | `{ id, phrase, transcript, slots, score, alternatives }` |
| `dictation` | `{ text, raw, source }` — `source` is `"voice"` or `"typed"` |
| `reply` | `{ text, final }` — assistant text, growing while it streams |
| `turn` | `{ result }` — every routed turn, useful for logging |
| `wake` | `{ phrase, transcript }` |
| `error` | `{ code, message, cause? }` |
| `settings` | `{ settings }` |

`config.on` accepts the same handlers, which is handy outside React:

```ts
createVoice({
  commands,
  on: {
    command: ({ id }) => console.log("ran", id),
    error: ({ message }) => toast(message),
  },
});
```

### Errors

`code` is one of `not-supported`, `permission-denied`, `no-speech`, `network`, `aborted`,
`recognition`, `synthesis`, `microphone`, `provider`, `language`, `unknown`.

`language` means the configured `lang` and the recogniser disagree — for example a
non-English `lang` on the default English-only Whisper model. `start()` refuses to
open the microphone and the message says how to fix it.

`no-speech` and `aborted` are normal in hands-free use and are not emitted as failures.

### Methods

```ts
voice.start(mode?);        // open the microphone
voice.stop();              // close it (pending speech is discarded)
voice.toggle();
voice.press();             // push-to-talk down
voice.release();           // push-to-talk up: flush, commit, close
voice.cancel();            // abort the current utterance and any speech
voice.speak(text);         // enqueue speech, resolves when idle
voice.stopSpeaking();
voice.dispatch(text);      // run text through the exact voice pipeline
voice.ask(text);           // force an assistant turn, bypassing commands and dictation
voice.setMode(mode);
voice.updateSettings(patch);
voice.resetSettings();
voice.voices();            // available synthesis voices
voice.getState();
voice.getMode();
voice.getHistory();
voice.dispose();

// properties
voice.settings;
voice.listening;
voice.recognitionStatus;     // { status, message? } — engine progress, e.g. model loading
voice.supported;           // recognition available?
voice.synthesisSupported;
voice.commands;            // CommandRegistry
```

`dispatch()` is the same router used by speech, so it is the right way to wire a
"type a command" input, tests, or a keyboard shortcut. Pass `{ source: "typed" }` for a
keyboard input: it still routes commands, but unmatched text is emitted literally instead
of being run through speech formatting (`api` stays `api`, `one` stays an identifier).

## Commands

```ts
{
  id: "goto",                         // required, unique; adding the same id replaces
  phrases: [                          // required
    "go to line {line:number}",
    "jump to line {line:number}",
  ],
  label: "Go to line",                 // for the hint UI
  description: "Move the cursor.",
  group: "Editor",                     // hint grouping
  example: "go to line 12",            // a runnable example for chips
  priority: 0,                         // tie-breaker, higher wins
  when: ({ mode, data }) => mode !== "wake",
  reply: "On it.",                     // optional spoken confirmation
  async run({ slots, transcript, voice, command, phrase, score }) {},
}
```

### Slots

| Syntax | Meaning |
| --- | --- |
| `{name}` | The rest of the utterance. Must be last; at most one per phrase. |
| `{name:word}` | Exactly one word. |
| `{name:number}` | Digits or spoken numbers ("forty two" → `"42"`). |
| `{name?}` | Optional; `slots.name` may be `""`. |

Slot values are strings, preserving the speaker's original words. `number` slots are
normalised to digits.

### Matching

- Literals are compared token by token with Levenshtein similarity, so "commant this line"
  still finds "comment this line".
- Multiple words spoken as one are handled: "newline" matches `new line`, "goto" matches
  `go to`.
- **All** input words must be consumed and **all** literals matched, in order. That is why
  "run" never fires `run the code`.
- Long phrases beat short ones, and `priority` breaks ties.
- Close runners-up are returned in `alternatives` so you can offer a correction.
- If nothing clears the threshold, the turn falls through to the assistant or dictation.

Phrase templates are compiled once when added; invalid templates throw with a helpful
message.

### The editor kit

```ts
import { createEditorCommands, createTextareaBridge, formatDictation } from "@lyra/voice";

const bridge = createTextareaBridge(() => document.querySelector("textarea"));

const voice = createVoice({
  commands: createEditorCommands(bridge, {
    // "insert const answer equals forty two" -> `const answer = 42`
    formatInsert: (text) => formatDictation(text, { code: true }),
  }),
});
```

That is the whole setup — `createVoice()` already listens with Whisper, so the only
app-specific part is the bridge. Commands included: `insert`, `new line`, `go to line`, `select all`, `select line`,
`delete line`, `duplicate line`, `comment`, `uncomment`, `indent`, `outdent`,
`move line up`, `move line down`, `undo`, `redo`.

`createTextareaBridge` uses `execCommand("insertText")` when available so the browser's
native undo stack keeps working. For another editor, implement the bridge:

```ts
interface TextEditorBridge {
  getText(): string;
  getSelection(): { start: number; end: number };
  setSelection(start: number, end?: number): void;
  replaceRange(start: number, end: number, text: string): void;
  focus?(): void;
  undo?(): void;
  redo?(): void;
  lineComment?: string;   // default "//"
  indentUnit?: string;    // default two spaces
}
```

`comment` and `indent` in the options override the bridge's `lineComment`/`indentUnit`,
which is how a Python or CSS bridge gets the right tokens. Pass `formatInsert` to run
dictated text through the dictation formatter before insertion:

```ts
createEditorCommands(bridge, { formatInsert: (text) => formatDictation(text, { code: true }) });
```

The playground layers a reviewable **voice draft** over this kit: every voiced mutation
is applied live, the app snapshots the buffer before the first edit, and Keep/Discard
control the commit from an exact line diff. Its **Drafts** card keeps the review trail and
can restore an earlier version as a new draft. The parser for that layer lives in
`apps/playground/src/lib/surgical.ts`; it is app-specific, not part of the SDK surface.

### Dynamic commands

```ts
const { voice } = useVoice();
useEffect(() => {
  voice.commands.add({ id: "panel.open", phrases: ["open the panel"], run: () => setOpen(true) });
  return () => voice.commands.remove("panel.open");
}, []);
```

Or, in React, `useVoiceCommands(commands)` for the lifetime of a component. `commands.all()`
and `commands.subscribe()` drive the hint UI; `useVoice().commands` is already reactive.

## Dictation

```ts
formatDictation("const answer equals forty two semicolon", { code: true });
// "const answer = 42;"

formatDictation("hello comma new line world period");
// "Hello,\nWorld."
```

| Option | Default | |
| --- | --- | --- |
| `punctuation` | `true` | Spoken punctuation and symbols. |
| `code` | `false` | Code symbols, code spacing, spoken numbers as digits, no auto-capitalisation. |
| `capitalize` | `!code` | Capitalise sentence starts. |
| `removeFillers` | `false` | Drop "um", "uh", "erm", "ah", "hmm". |
| `dictionary` | none | Object or `{ from, to }[]`, multi-word keys supported. |
| `symbols` | none | Extra spoken phrases, merged over the built-ins. |

With `code: true`:

- Punctuation: `period comma question mark exclamation mark colon semicolon`
- Structure: `new line newline line break new paragraph tab`
- Brackets: `open paren close paren open brace close brace open bracket close bracket`
- Symbols: `equals plus minus asterisk slash backslash underscore arrow triple equals double equals not equals and-and or-or greater-than less-than`
- Identifiers: `camel case user profile` → `userProfile`; `snake case`, `kebab case`,
  `pascal case`, `constant case`
- Spoken numbers become digits: `equals zero` → `= 0`
- Literal punctuation is preserved: typed or recognized `=`, `;`, quotes, brackets and
  parentheses stay where they are. Only the spoken names (`equals`, `semicolon`, …) are
  expanded, so a typed instruction like `let total = 100;` survives the formatter.

Quotes are stateful ("open quote … close quote"), spacing follows code conventions
(`foo(1, 2)`, `a.b`, `{}`), and lines never keep trailing spaces.

A dictionary is the fastest way to teach it your product's vocabulary:

```ts
dictation: {
  code: true,
  dictionary: {
    "type script": "TypeScript",
    "java script": "JavaScript",
    "post gres": "Postgres",
  },
}
```

## Assistant

```ts
type AssistantHandler = (context: {
  transcript: string;
  history: { role: "user" | "assistant"; text: string }[];
  data: Record<string, unknown>;
  voice: VoiceFacade;
  signal: AbortSignal;
}) => string | AsyncIterable<string> | Promise<string | AsyncIterable<string>>;
```

Return a string, or yield text chunks. Chunks are collected into sentences by
`SentenceStream` and spoken as they complete, so the voice starts before the model is
finished:

```ts
assistant: async function* ({ transcript, data, signal }) {
  const response = await fetch("/api/chat", {
    method: "POST",
    body: JSON.stringify({ transcript, code: data.code }),
    signal,
  });
  for await (const chunk of streamText(response)) yield chunk;
}
```

Behavior:

- The reply is accumulated and emitted as `reply` events (`final: true` at the end).
- All sentences are queued to speech in order. Markdown is stripped, code blocks are
  announced rather than read.
- The last `historyLimit` turns are kept and passed to the next call.
- Barge-in is **command-gated**: while it speaks, only a recognized command or an
  `interruptPhrases` stop word can cut in. A bare stop word silences it without starting
  a turn; other speech is treated as echo or background noise and ignored.
- Speech that matches what the assistant just said is ignored for a short tail after it
  stops, so late echoes of the last sentence can't become a new turn.
- `speakReplies: false` makes it silent but still streamed and logged.

On speakers the microphone hears the assistant. The echo guard and command-gated
barge-in keep that from looping; headphones remove the problem entirely. The React
`<VoiceTranscript />` also shows a “Stop speaking” button while it talks.

The SDK ships no language model of its own. `assistant` is the seam: a hosted API, your
own backend, or a local model (the demo runs one on-device) all plug in here.

The demo's assistant is a local SmolLM2 360M through Transformers.js — the same runtime
Whisper already uses — so the answer is still local, still keyless, and costs one
~275 MB download. The model also repairs misheard voice edits and answers “what's next”.
A scripted responder (`apps/playground/src/lib/assistant.ts`) is only the fallback when
the model cannot load.

## Voice coder

`createVoiceCoder()` turns a voice coder from an app-specific flow into an SDK seam.
The SDK owns the orchestration — write, stage a review, run, repair once — and the host
owns everything app-specific: the model, the editor, the review card and the runner.

```ts
import { createVoiceCoder, type CodeWriter } from "@lyra/voice";

const writer: CodeWriter = {
  async write(file, request, signal, context) {
    const code = await myModel(request, { file, context, signal });
    return { ok: true, code, attempts: 1 };
    // On failure: { ok: false, code: "", attempts: 1, reason: "…" }
  },
  // Optional. Runs once, only after the file failed to run.
  async repair(file, code, error, signal) {
    return myModel(`Fix this: ${error}`, { file, code, signal }); // string | null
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
  // Include `previous` only when the new request actually refers back to it.
  context: (request) => ({
    ...(refersToLastBuild(request) ? { previous: lastBuild } : {}),
    lastRun: lastRunResult,
  }),
  merge: (file, code, context) => mergeCode(file, code, context),
  label: (request) => `Draft: ${request}`,       // default: “AI: <request>”
  onState: (state) => statusCard.render(state),
});

const off = coder.subscribe((state) => console.log(state.phase, state.message));

await coder.build("a function that adds two numbers");
// writing → running → done | failed
// repairing sits between a failed run and the second run.

coder.state();    // the latest BuildState
coder.cancel();   // true if something was running
coder.build("…"); // a newer build supersedes the old one silently
off();
```

```ts
interface VoiceCoderOptions {
  writer: CodeWriter;                                // required
  ports: VoiceCoderPorts;                            // required
  merge(file: string, code: string, context?: BuildContext): string; // required
  context?(request: string): BuildContext | null;    // last build, run, selection
  synthesize?(request: string, context?: BuildContext): string | null;
  label?(request: string): string;                   // default: “AI: <request>”
  onState?(state: BuildState): void;                 // every transition
}

interface BuildContext {
  previous?: { request: string; code: string };      // only for a follow-up
  lastRun?: { ok: boolean; error?: string; code?: string };
  selection?: string;
  line?: number;
  data?: Record<string, unknown>;                    // host-owned extras
}

interface VoiceCoderPorts {
  getFile(): string;
  beginReview(note: string): boolean | void;
  replaceFile(next: string): void;
  getReview(): { before: string } | null;
  run(code: string): Promise<{ error?: string }>;
}

interface VoiceCoder {
  build(request: string): Promise<BuildState>;
  cancel(): boolean;
  state(): BuildState;
  subscribe(listener: (state: BuildState) => void): () => void; // called once now
}
```

### Phases

`BuildState` is `{ phase, request, message, error?, failure?, followUp? }`; `error` is
set only when the phase is `failed`, `failure` says whether the write, the run, the
review or the file stopped it, and `followUp` carries the earlier request when the host
supplied `previous` context. Offer **Fix it** only for a `run` failure: a build that
stopped before running has no run error to repair.

| Phase | Meaning |
| --- | --- |
| `idle` | Nothing has been built yet, or the host dismissed the card. |
| `writing` | `synthesize` or `writer.write` is working. |
| `running` | The new code was placed and `run` is executing it. |
| `repairing` | The run failed; `writer.repair` is making its one attempt. |
| `done` | The file ran without an error. It does **not** mean the review was kept. |
| `failed` | The write, the run, the fix, the review or the file stopped it; the file may hold unreviewed code. |
| `cancelled` | `cancel()` stopped the build, or its review was kept/discarded while a run or repair was in flight. |

The order is fixed: `getFile` → write (or `synthesize`) → `merge` → `beginReview` →
`replaceFile` → `run` → one `repair` → `run`. `merge` runs before the review opens,
so it must be pure: a review that refuses leaves the file untouched and the merged
text is discarded. The safety rules are worth knowing because they are the parts a
host usually forgets:

- The file must be byte-for-byte the snapshot from `getFile` before anything is
  edited; if it moved while the model was writing, the build fails without touching it.
- A review that is already open blocks the build (`beginReview` returns `false`); the
  existing draft is never overwritten.
- A repair may only replace the same live review, untouched. If the user kept or
  discarded it while a run or repair was in flight, the fix is dropped and the build
  settles as `cancelled` rather than reporting a stale `done`.
- A cancelled or timed-out write is not retried — start a new build instead.
- `context(request)` is read once, after the file snapshot. It is optional and a
  throwing host callback cannot fail the build. Include `previous` only when the new
  request refers back to the last build and that code is still in the file; the
  controller then marks every phase with `followUp` and passes the context to
  `synthesize`, `writer.write` and `merge`. A request for a new function must not
  inherit the old one.
- `synthesize` is called first with the same context: return code for a common ask or
  a deterministic follow-up (the playground renames a function without the model) and
  the model is never invoked; return `null` and `writer.write` handles it. `merge`
  decides whether new code is appended or replaces the file; Keep versus Discard stays
  with the host's review UI.

### Follow-ups and failure help

A follow-up is only as good as its context. The host decides what the new request
refers to, and passes it as `previous`; the controller never guesses from the text. A
writer can then ask for a revised function, and `merge` can replace the previous block
instead of appending a duplicate. The playground does exactly that:

- `apps/playground/src/lib/coder.ts` recognizes referential requests ("make it async",
  "rename it to flip") and refuses to treat them as new recipes.
- A rename is deterministic: the function and its calls change, while `.reverse()` on a
  string stays a string method.
- A model follow-up gets the previous function, the file, any selection and the last
  run error in its prompt.
- The Build card shows `BuildState.followUp`, so the person can see what is being
  revised.

`lastRun` is independent of follow-ups. A host can pass it on every build, so a fix
request knows the exact error and the code that produced it; the playground's
**Why?**/**Fix it** actions use it, and the SDK does not require a build to have
succeeded for a context to be useful.

The controller trusts `writer.write()` to return code that parses; extraction and
validation belong there. `createVoiceCoder()` never throws for a failed build — read the
returned `BuildState`. The playground wires it up in
`apps/playground/src/lib/usePlayground.ts`; `BuildStatus` is a small reference for
your own status card.

## Speech output

### `toSpeakable(text, { code?, maxChars? })`

Markdown → plain speech (headings, lists, emphasis, links, HTML, code fences). With
`code: true`, source becomes words: identifiers are split, `=>` is "arrow", `.` is "dot",
`()`/`{}` are dropped, `;` becomes a pause.

```ts
toSpeakable("## Done\n- added `retry()`");       // "Done. added retry()"
toSpeakable("const total = 1;", { code: true }); // "const total equals 1."
```

### `SentenceStream`

`push(chunk)` returns completed sentences; `flush()` returns the rest. It will not split
decimals, holds a streaming code fence until it closes, and splits long sentences at word
boundaries. `splitIntoChunks(text)` is the non-streaming convenience.

## Microphone diagnostics

Getting no words back is usually a permission, routing or muted-input problem, not a
recognition problem. Two functions make it visible:

```ts
import { checkMicrophone, probeMicrophone } from "@lyra/voice";

const probe = await probeMicrophone();
// { supported, permission: "prompt" | "granted" | "denied" | "unknown", devices }

const check = await checkMicrophone({
  durationMs: 3500,
  onPhase: (phase) => show(phase),    // "opening" | "measuring"
  onLevel: (level) => drawBar(level), // 0..1, about 20 times a second
});
check.message; // "Heard you — peak 62%." or "…open but sending silence…"
```

`probeMicrophone()` never prompts. `checkMicrophone()` opens the same shared microphone
stream the session uses (a ref-counted lease, so the device is not opened twice), listens
for a few seconds, and closes again. Nothing is recorded and no audio leaves the page.

- A permission the browser already reports as **blocked** fails immediately with the fix,
instead of leaving a `getUserMedia` request pending with no prompt to answer.
- A device that delivers exact silence is reported as such, so a muted input isn't
mistaken for a working microphone.
- `permission` and `devices` carry the browser's answer; device labels appear once the
permission is granted. `describeMicPermission()` and `describeMicFailure()` turn those
into short labels and instructions for your UI.

Use it for a “test your microphone” button. For the meter while someone talks, the live
session events are still the right source (`useVoiceLevel()` / `useVoiceActivity()`).

`setMicrophoneDevice(deviceId)` chooses the input for new microphone leases (`""` restores
the system default; the ids are the ones `probeMicrophone().devices` returns). It applies
when the next stream opens — a stream that is already open keeps its device until every
lease is released, so a picker that switches while listening should stop and restart the
session (the demo's panel does exactly that). A saved device that is no longer present
falls back to the default instead of leaving the app without a microphone.

## Adapters

### Recognition

```ts
interface RecognitionAdapter {
  readonly name: string;
  readonly available: boolean;
  start(options: { continuous: boolean; lang?: string }): void;
  stop(): void;   // flush the final result
  abort(): void;  // discard
  dispose?(): void;
  onResult(handler: (result: { transcript: string; isFinal: boolean; confidence: number }) => void): () => void;
  onError(handler: (error: VoiceError) => void): () => void;
  onEnd(handler: () => void): () => void;
  // Optional: the voice panel shows model loading and failures from these.
  onStatus?(handler: (status: RecognitionStatus, message?: string) => void): () => void;
  setSensitivity?(value: number): void;   // follow the settings slider live
}
```

Built in:

| Factory | Use |
| --- | --- |
| `createWhisperRecognition({ ... })` | OpenAI Whisper on the device, through Transformers.js. Default. |
| `webSpeechRecognition()` | Browser Web Speech API — no model download. |
| `createUploadRecognition({ transcribe })` | Record then send audio to your Whisper/AssemblyAI/Deepgram endpoint. Push-to-talk only. |

`stop()` is expected to flush a final result, then emit `end`. The session restarts the
adapter after `end` while the mic is on, so adapters do not need restart logic.

#### On-device Whisper

`createWhisperRecognition()` is the default recogniser: Whisper runs locally, with no
server, no API key, and no audio leaving the machine. It downloads the model once into the browser cache (tens of MB) and
then works offline. The demo uses it as its recogniser.

```ts
import { createVoice, createWhisperRecognition } from "@lyra/voice";

const voice = createVoice({
  recognition: createWhisperRecognition({
    model: "onnx-community/whisper-base.en",
    onStatus: (status, message) => setStatus(message ?? status),
  }),
});
```

- Audio is captured at 16 kHz (the browser resamples the device) and transcribed
  locally. Live text arrives every `partialMs` (900 ms); an utterance closes after
  `silenceMs` (900 ms) of quiet or at `maxUtteranceMs` (18 s).
- Capture runs in an `AudioWorklet`, which copies frames on the audio thread. A cold
  model load or a live partial can block the page's main thread for seconds without
  dropping microphone audio; the queued blocks keep their real spacing. The worklet's
  unposted tail is flushed on `stop()`, so push-to-talk does not clip the last word.
- Capture asks for a 16 kHz `AudioContext` so the browser resamples once and Whisper
  gets continuous 16 kHz audio. If `AudioWorklet` or its blob module is blocked (a
  strict CSP, for example), capture falls back to a `ScriptProcessor` at 16 kHz and
  live partials are disabled: inferring them on the main thread could drop the same
  capture blocks. The final transcript still arrives. Resampling carries its phase
  across chunks, so a chunk boundary is never a discontinuity (that measured 29.4%
  WER on LibriSpeech; the continuous path matches the one-pass 5.9%).
- The first press downloads the model. `<VoiceDock>` shows that download and any load
  failure in its own panel (`voice.recognitionStatus` / the `recognition` event), and the
  status message counts megabytes so a long first load doesn't look stuck. Outside React,
  use `onStatus` or call `recognition.preload()` before the first press.
- `device: "auto"` prefers WebGPU and falls back to WebAssembly. If the model can't
  load at all, `onStatus` reports `error`, a `provider` error is emitted, and capture
  stops — offer another recogniser (the demo's engine picker is one answer).
- Because it runs locally, it also works in Firefox, unlike Web Speech.
- The default `whisper-base.en` model is English-only. For another language, pass a
  multilingual model and a language: `whisper: { model: "onnx-community/whisper-base", language: "french" }`.
  A non-English `lang` without one is not silently ignored: `start()` emits a `language`
  error and leaves the microphone off. `whisper: false` uses the browser's recogniser instead.
- The sensitivity setting is applied live (`setSensitivity`), so the panel's slider
  changes the gate without stopping the microphone.
- The microphone is shared with the level meter: both read one `getUserMedia` stream,
  instead of opening the device twice (which comes back silent on some machines).
- Once the capture graph is running, three seconds with no audio frames emits a
  `microphone` error. A permission prompt that never answers fails after thirty seconds.
  Both are broken input, not a quiet room, and beat listening to nothing forever.
- Browsers do not run audio until the page has a user gesture. Starting from code (for
  example `autoStart`) connects the microphone immediately, warms the model, and
  resumes the graph on the first click or key press; the status says “Tap anywhere to
  start the microphone” until it is actually running.
- Transformers.js is imported from a pinned jsDelivr build so the SDK stays
  dependency-free. For a strict CSP or a fully offline install, self-host it:

```ts
recognition: createWhisperRecognition({
  load: async () => {
    const { pipeline } = await import("@huggingface/transformers");
    return pipeline("automatic-speech-recognition", "onnx-community/whisper-base.en", {
      device: "wasm",
      dtype: "q8",
    });
  },
});
```

| Option | Default | |
| --- | --- | --- |
| `model` | `onnx-community/whisper-base.en` | `whisper-tiny.en` is faster; `whisper-base.en` is the demo default. The playground deliberately omits `whisper-small.en`, whose download passes 500 MB. |
| `device` | `"auto"` | `"webgpu"` or `"wasm"` forces a backend. |
| `language` | none | For multilingual models, e.g. `"french"`. |
| `partialMs` | `900` | Live text interval while talking. |
| `silenceMs` | `900` | Quiet that ends an utterance. |
| `maxUtteranceMs` | `18000` | Hard cap, so long monologues still transcribe. |
| `load` | pinned CDN | Bring your own pipeline or self-hosted Transformers.js build. |
| `onStatus` | none | `loading`, `ready`, `listening`, `transcribing`, `error`. |

### Synthesis

```ts
interface SynthesisAdapter {
  readonly name: string;
  readonly available: boolean;
  speak(text: string, options?: SpeakOptions): Promise<void>; // resolves when finished
  cancel(): void;                                              // resolves pending speak
  voices(): { id, name, lang, default? }[];
  dispose?(): void;
}
```

Built in:

| Factory | Use |
| --- | --- |
| `browserSynthesis()` | `speechSynthesis`. Default; handles Chrome's long-utterance watchdog. |
| `createUrlSynthesis({ synthesize })` | Play returned audio (ElevenLabs, OpenAI, your TTS server). |

`cancel()` **must** resolve the pending `speak` promise, or the speech queue stalls.

Every adapter is a plain object; testing does not need a browser.

## Settings

Runtime preferences, persisted and validated:

```ts
interface VoiceSettings {
  mode: ListeningMode;
  lang: string;
  rate: number;        // 0.5–3
  pitch: number;       // 0–2
  volume: number;      // 0–1
  voiceId: string;
  speakReplies: boolean;
  bargeIn: boolean;
  sensitivity: number; // 0–1
  dictationMode: boolean;
}
```

```ts
voice.updateSettings({ rate: 1.15, speakReplies: false });
voice.resetSettings();
```

Stored under `lyra-voice:settings`. Corrupt or out-of-range values are repaired on load.
`storage: false` keeps everything in memory. Initial values come from
`{ ...config defaults, ...config.settings }`, but stored values win.

## React

```bash
# className / CSS: import "@lyra/voice/styles.css"
```

### Provider

```tsx
<VoiceProvider config={config} autoStart={false}>
  <App />
</VoiceProvider>
```

`config` must be stable. The provider owns one session, subscribes to all events and
exposes them through context. It calls `stop()` on unmount.

### Hooks

```ts
const {
  voice, state, mode, listening, error,
  settings, commands, voices, wakeWords, supported,
  start, stop, toggle, press, release, cancel,
  speak, stopSpeaking, dispatch,
  setSetting, updateSettings, resetSettings, clearError,
} = useVoice();

// High-frequency text and levels have their own contexts, so only the
// components that show them re-render while the assistant writes.
const { partial, transcript, reply, replyFinal } = useVoiceLive();
const level = useVoiceLevel();
const { speaking } = useVoiceActivity(); // voice-activity gate
const { label, hint } = useVoiceStatus();
useVoiceEvent("command", ({ id }) => track(id));
useVoiceCommands(memoizedCommands);
```

### Components

| Component | |
| --- | --- |
| `<VoiceDock />` | The complete panel: orb, mode switch, live transcript, command chips, typed fallback, settings. Props: `title`, `subtitle`, `hints`, `typedInput`, `typedPlaceholder`, `settings`, `compact`, `footer`, `className`, `assistantName`, `onDispatch`. |
| `<VoiceOrb size="sm" \| "md" \| "lg" />` | Mode-aware button. In `hold` mode it is press-and-hold (pointer, Space, or Enter). Drives the CSS from `useVoiceLevel()`. |
| `<VoiceTranscript />` | Partial, last transcript, reply and error banner. `assistantName`, `empty`. |
| `<CommandHints limitPerGroup />` | Chips generated from the live registry. Runnable examples execute on click. |
| `<VoiceSettingsPanel />` | Rate, sensitivity, voice, speak/barge-in/dictation switches, reset. |
| `<MicButton />` | A compact inline toggle for custom layouts. |

### Theming

Override the variables on `.lv-dock` (or any ancestor):

```css
.lv-dock {
  --lv-accent: #10b981;
  --lv-accent-2: #34d399;
  --lv-bg: #07110c;
  --lv-surface: rgba(255, 255, 255, 0.05);
  --lv-border: rgba(255, 255, 255, 0.1);
  --lv-text: #ecfdf5;
  --lv-muted: #86a094;
  --lv-radius: 16px;
  --lv-font: "Inter", system-ui, sans-serif;
  --lv-mono: ui-monospace, monospace;
}
```

The orb also reads `--lv-level` (0–1) inline; states are exposed as `data-state` and
`data-listening` attributes, so custom CSS can hook every state.

### Headless React

```tsx
function MyOrb() {
  const { state, toggle, listening } = useVoice();
  const level = useVoiceLevel();
  return (
    <button onClick={toggle} aria-pressed={listening} style={{ scale: 1 + level * 0.1 }}>
      {state}
    </button>
  );
}
```

## Accessibility

- The orb is a real `<button>` with `aria-pressed` and a descriptive label; hold mode also
  responds to Space press/release.
- Transcripts and replies live in an `aria-live="polite"` region.
- Errors are visible text with a dismiss button, not only a sound.
- Every voice action in the demo has a typed equivalent. Provide one in your app: speech
  recognition is unavailable in some browsers and unreliable in loud rooms.
- Respect `prefers-reduced-motion`; the bundled CSS already disables animation.
- Don't autoplay speech on page load, and always give a way to stop it (`Esc` in the demo).

## Browser support

| | |
| --- | --- |
| Recognition (Whisper) | Any modern browser with Web Audio + `getUserMedia`; WebGPU is used when available. Model downloads once, then runs offline. |
| Recognition (Web Speech) | Chrome, Edge, Safari. Firefox: no. Chrome sends audio to Google's service, so it needs a network connection. |
| Synthesis | All modern browsers; voice lists vary by OS. |
| VAD | Any browser with Web Audio + `getUserMedia`. |
| React UI | React 18+. |
| Build | ESM that runs in Node and bundles cleanly (Vite, Next, webpack). A CommonJS build is not included. |

Known limits: Whisper's first load is a model download and its accuracy is tied to the
model you pick; Web Speech relies on the browser vendor and needs a network; iOS Safari
pauses recognition when the screen locks; microphone permission must be granted from a
user gesture. For production-deterministic STT/TTS, plug in a server-backed adapter — see
[`docs/recipes.md`](../../docs/recipes.md).

## Testing

```ts
import { createVoice } from "@lyra/voice";
import { createMockRecognition, createMockSynthesis } from "@lyra/voice/testing";

const recognition = createMockRecognition();
const synthesis = createMockSynthesis();
const voice = createVoice({ recognition, synthesis, vad: false, storage: false, commands });

voice.start();
recognition.emit("go to line 42", { final: true });
// ...advance timers / wait for autoSubmitMs
expect(ran).toHaveBeenCalledWith("42");
expect(synthesis.spoken).toEqual(["On it."]);
```

Mocks expose `emit`, `fail`, `end`, `startCount`, `spoken`, `speaking`. Tests never need a
microphone, DOM or network.

## See it

- [Live playground](https://lyra-aj0b28.freebuff.site)
- [Launch post](https://github.com/bindlez/lyra-voice/blob/main/BLOG.md)
- [How Lyra was built](https://github.com/bindlez/lyra-voice/blob/main/docs/creation.md)
- [Source](https://github.com/bindlez/lyra-voice)

## License

MIT
