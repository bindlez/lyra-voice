<!-- Launch note: publish this post only after @lyra/voice@1.0.0 is on npm and the
     GitHub repository is public. The live site already serves the social card and
     screenshots. -->

# The 80% of voice a microphone button misses

**Why Lyra is a voice layer, not another voice widget.**

![The Lyra playground: workflow strip, code editor, and voice dock](https://lyra-aj0b28.freebuff.site/shots/hero.png)

*The playground: request, review, run.*

December 2026 · 9 min read · [Live demo](https://lyra-aj0b28.freebuff.site) ·
[Source](https://github.com/bindlez/lyra-voice)

Most voice features start the same way. You add a microphone button. The browser
recognises a sentence. The sentence appears in a text box. It takes ten minutes, and it
feels like magic.

Then the product ships, and the problems arrive.

The recogniser sends three versions of the same sentence. A natural pause ends the turn
too early. Someone says "run" and the app types the word instead of running the code.
Spoken punctuation arrives as the words "open paren". The assistant keeps talking over
the person who interrupted it. The microphone hears the speaker. A misheard word deletes
a line.

None of those are recognition problems. They are product problems. They live in the
layer between the microphone and the action.

Lyra is that layer. Version 1.0 is ready: an ESM package for the web, with a headless
core, an optional React UI, and a coding playground that shows the whole flow.

## What a voice turn actually needs

A turn is not a string. It is a small conversation with the app.

1. The microphone opens, and the app shows that it is listening.
2. Speech starts. The interface reacts to the level.
3. The user pauses. The app waits long enough to know the thought is complete.
4. The final transcript arrives. Is it a command, a question, or dictation?
5. If it is a command, it runs. If it is a question, the assistant answers. If it is
   text, it is formatted and inserted where the cursor is.
6. The answer is spoken, sentence by sentence, while the model is still writing.
7. The user interrupts. The speech stops, and the new turn begins.
8. The app returns to listening, or to idle.

Every step has an edge case. The recogniser may send the same final twice. The user may
speak while the app is speaking. The microphone may pick up the app's own voice. The
user may change their mind in the middle of a sentence.

Lyra makes those decisions in one place. The host app supplies commands, an assistant, a
writer, an editor, and a runner. It does not rebuild turn-taking for every screen.

## Five rules

The SDK follows five rules. They explain most of the API.

**1. Route before you dictate.** A command is not text with extra steps. Lyra checks the
command registry before it formats anything. That is why "run" can mean run, and "run
the code" can be a different command with a different priority. Phrase templates compile
into literal parts and typed slots:

```ts
const voice = createVoice({
  commands: [
    {
      id: "goto",
      phrases: ["go to line {line:number}", "jump to {line:number}"],
      run: ({ slots }) => editor.goToLine(Number(slots.line)),
    },
  ],
});
```

The matcher tolerates small recognition errors, merged tokens such as "newline" and
"new line", and spoken numbers such as "forty two". It does not let a short command
steal a longer one. Commands can be gated by context, so a row only appears when it can
actually run.

**2. The turn is the unit.** A session has three modes. `hold` is push-to-talk.
`hands-free` opens the microphone once and uses pauses to end turns. `wake` waits for a
phrase such as "hey lyra" and can take the command in the same breath. The session
debounces final results, handles barge-in, suppresses its own echo, and reports one
state at a time: idle, listening, processing, speaking, or error.

**3. Speech is part of the turn.** A reply is not spoken after it is finished. It is
split into sentences and played while the model is still generating. Commands interrupt
it. So do stop words. The app can speak through the browser, a URL, or an adapter you
write. The text is cleaned before it reaches the voice, so code and Markdown do not turn
into noise.

**4. Keep the user in control.** Voice is fast, but it is also uncertain. A model edit
never lands without review. Builds and surgical edits become drafts with an exact line
diff, and the file on disk is untouched until the user keeps them. Dictation still
inserts at the cursor, with undo one step away. If the recogniser is wrong, the cost is
a discard, not a broken file.

![A build draft with its diff and Keep draft action](https://lyra-aj0b28.freebuff.site/shots/review.png)

*A model edit is a draft until you keep it.*

**5. Local-first, not local-only.** The default recogniser runs Whisper on the device.
The playground's assistant is a local SmolLM2 360M model. There is no account, no key,
and no server. That is the right default for privacy and cost. It is not a religion.
Recognition and synthesis are small interfaces, so a team can bring a hosted service
when it needs a larger model or another language.

## Why a coding playground

A voice demo can hide a lot of mistakes. A chat box forgives a wrong word. Code does not.

The Lyra playground is a real editor with a sandboxed runner, a console, and a review
step. You can say:

- "replace line five with let total = 100;"
- "insert a line after line three console.log(total);"
- "rename total to sum"
- "build a function that adds two numbers"
- "make it async"
- "why did it fail?"
- "fix it"

Each request exercises a different part of the layer. Surgical edits need exact
offsets. Dictation needs spoken punctuation. Builds need a writer, a runner, a review,
and one repair after a failed run. Follow-ups need memory of the last function. The
demo is the integration test.

The build flow is deliberately conservative. A build writes code, checks that it
parses, stages it as a draft, runs it in a sandbox, and hands it back. If the run throws,
the writer gets one repair attempt with the real error. If the user keeps the draft, it
becomes the workspace. If not, it disappears. The model is never trusted with an edit
the person did not ask for.

![The Build card after a failed check, with Why? and Fix it](https://lyra-aj0b28.freebuff.site/shots/build.png)

*A failed check is visible. Why? explains it; Fix it retries once.*

That is the voice-coder seam, and it is in the SDK, not only the demo. A host app passes
its own editor, review card, and runner. The controller enforces the order and the
safety rules: the file must not move while the model writes, an open review blocks a new
build, and a repair may only replace the same untouched draft.

## The honest trade-offs

On-device models are small. The demo's Whisper base model is about 90 MB. The assistant
is about 275 MB. Both download once, on first use, and then run in the browser. The
first turn is slow on a thin connection. The assistant is good at short reviews and
corrections, and it can be wrong at arithmetic or detail. That is why the draft exists.

The command layer is English-first in v1. Whisper can transcribe other languages with a
multilingual model, but the built-in phrases, spoken numbers, and editor commands are
English. Locale packs are not in v1; they are future work.

Wake mode is a phrase detector on the transcript, not a dedicated audio wake-word model.
It works, but it transcribes more audio than a true wake word would. A smaller
always-on detector is also on the list.

These limits are in the README and in the demo. They are not hidden. A voice feature
that pretends to be perfect is worse than one that shows its confidence and lets the
user correct it.

## What v1 is not

Lyra 1.0 is not a hosted voice platform. It has no accounts, no telemetry, no backend,
and no per-minute billing. With the default on-device Whisper path, microphone audio
stays in the browser; the SDK does not record or upload it. A recogniser you choose may
have its own policy. It is ESM only; a CommonJS build is not included. The SDK ships no
language model of its own. It gives you adapters and a seam, and the demo supplies local
models to prove the path.

Those are choices, not missing pieces. The package is small, the privacy story is
simple, and the host app keeps control of its data.

## What we learned

**Show what was heard.** A transcript is not decoration. It is how the user knows the
app heard "sum" and not "some". Every voice surface needs a visible result.

**The undo path is part of the feature.** A command that cannot be reversed is a command
people will not use.

**Latency is a design material.** A pause that is too short cuts people off. A pause
that is too long feels broken. The right value changes with the task. The SDK makes it
configurable because there is no single right answer.

**Typed input is not a fallback.** It is a permanent path. Some people cannot use a
microphone. Some rooms are too loud. Some commands are easier to type. Every voice
action in the demo has a typed equivalent, and that made the product better.

**A small model with a review step beats a large model with blind trust.** The review
card is the feature that makes local code generation usable.

## Try it

The playground is live at **[lyra-aj0b28.freebuff.site](https://lyra-aj0b28.freebuff.site)**.
It works typed, so you can try it without a microphone.

Three things to try:

1. Type **"build a function that reverses a string"** in the workflow field. Review the
   draft, keep it, and run it.
2. Press **Ctrl K** and run **"run the code"**. The palette searches the live command
   registry.
3. Type **"replace line five with let total = 100;"**. The change appears as a draft with
   an exact diff. Say or type **"keep"**.

The SDK is `@lyra/voice` 1.0.0, MIT licensed, with no runtime dependencies and React as
an optional peer. [Read the quickstart](https://github.com/bindlez/lyra-voice#two-quickstarts),
install it, and start with the layer — not another microphone button.

- [README](https://github.com/bindlez/lyra-voice/blob/main/README.md)
- [How Lyra was built](https://github.com/bindlez/lyra-voice/blob/main/docs/creation.md)
- [Live demo](https://lyra-aj0b28.freebuff.site)
- [Source](https://github.com/bindlez/lyra-voice)
