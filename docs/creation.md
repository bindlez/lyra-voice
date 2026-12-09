# How Lyra was built

Lyra is a voice layer for web apps and a coding playground that proves the layer on a
real task. This is the build log: the design rules, the parts that were hard, the parts
that were cut, and the decisions behind the 1.0 release.

The short version: the session came first, the playground came second, and the voice
coder came last. Each one made the previous one more honest.

## 1. Start with a session, not a widget

A voice UI is easy to draw: an orb, a transcript, a few buttons. The interesting work is
under it. A session has to know whether the microphone is open, whether a turn is being
processed, whether the app is speaking, and what to do when the user interrupts.

The first shape was a small state machine:

```
idle ──start──► listening ──final──► processing ──► speaking ──► listening
  ▲                │                    │              │
  └────stop────────┴────────error───────┴──────────────┘
```

That diagram hides the edge cases:

- A recogniser can send the same final result twice.
- A final result can arrive after the user has already started a new turn.
- A pause can be a thought, not the end of a thought.
- The app's own speech can reach the microphone.
- A command can start a new turn while the old one is still settling.

The session owns those cases. It debounces finals, ignores late results, keeps one
state, and exposes events instead of DOM. The React layer is a consumer of that state,
not the place where turn-taking lives.

Three modes share the same session:

- `hold` is push-to-talk. Press opens the microphone, release flushes the final.
- `hands-free` opens once and uses pauses to end turns.
- `wake` listens for a phrase, then accepts the command in the same breath or the next.

The mode is a setting, not a separate implementation. That kept the behavior consistent
and made the playground's mode switch a one-line change.

## 2. Routing is a compiler problem

The second decision was to treat commands as a language, not a list of strings.

Each phrase template compiles into literal parts and typed slots. The matcher aligns the
spoken tokens with the template, scores each token, and requires every literal to match
in order and every spoken token to be consumed. That last rule is why "run" does not
fire "run the code" by accident.

The matcher also handles the messy parts of speech:

- small recognition errors, through per-token similarity;
- merged tokens, so "newline" and "new line" can match the same phrase;
- spoken numbers, so "go to line forty two" becomes line 42;
- priorities, so a specific command wins over a general one;
- context gates, so a command that cannot run is not offered;
- alternatives, so a near miss can become a useful "did you mean" row.

The registry is the source of truth for the palette, the hints, and the voice matcher.
That was important: a command that appears in the UI must be a command the router can
actually run.

## 3. Dictation is formatting, not recognition

Dictation looks like a transcript event. In practice it is a text-formatting problem.

The formatter turns spoken punctuation and symbols into real syntax: "open paren",
"triple equals", "camel case user profile", "semicolon". It removes fillers, applies
sentence casing, respects a vocabulary, and keeps literal typed text literal. Typed code
is never expanded; spoken shorthand is for the microphone path.

Code-aware dictation was the first feature that made the SDK feel different from a
generic speech-to-text wrapper. It is also the feature with the most tests, because every
small rule changes the output.

## 4. Speech is a queue, not a final step

A reply can be long. Waiting for the whole reply before speaking adds seconds of silence
and makes the assistant feel slower than it is.

The speech path splits text into sentences, cleans it for pronunciation, and plays one
chunk at a time while the model is still writing. The queue can be stopped by a command,
a stop word, or a new turn. Echo suppression stops the app from transcribing its own
voice.

This is the part that makes barge-in feel natural. The user does not wait for the app to
finish. The app stops, listens, and handles the new turn.

## 5. The host owns the product

The SDK does not own the editor, the model, the review card, or the runner. It owns the
seam between them.

That is why the playground can be a full product without the SDK knowing what a
"playground" is. The host supplies:

- a `TextEditorBridge` for the editor;
- commands for the app's actions;
- an assistant for questions;
- a `CodeWriter` and ports for the voice coder;
- a review UI and a runner.

The SDK supplies the turn-taking, matching, dictation, speech, settings, diagnostics,
and the safety rules around a review.

## 6. The playground is a test bench

A chat demo can pass with a weak integration. Code cannot.

The playground was built to exercise the hard paths:

- **Exact edits.** Replace a line, insert after a line, delete a range, rename a symbol.
  A wrong offset is visible immediately.
- **Uncommitted drafts.** Every edit is applied live but treated as a proposal. The
  review card shows the exact line diff. Keep commits it; Discard restores the snapshot.
- **Review selection.** Hunks and individual added lines can be chosen. The assembled
  subset must parse. A review that keeps nothing must not mutate the file.
- **A sandboxed runner.** The file runs in an iframe, with a console. A failed run feeds
  the error back into the fix path.
- **A local builder.** Forty-five common requests are deterministic recipes with a
  sample call and a `console.log`. Anything else goes to the local 360M model, is
  reduced to code, syntax-checked, and retried once with the problem.
- **A conversation.** The coder remembers the last build, so "make it async" or "rename
  it to flip" revises the function it just wrote instead of appending a duplicate.
- **A recovery path.** Why? explains the real error. Fix it reverts the untouched failed
  draft and makes one more attempt. It refuses if the user edited the failed draft.

The playground also forced the SDK to be honest about typed input. Every voice action has
a typed path. That is an accessibility requirement, and it is also the best way to test
the router without a microphone.

## 7. The voice coder

`createVoiceCoder` is the reusable version of the playground's build loop. It has a fixed
order:

```
getFile → write (or synthesize) → merge → beginReview → replaceFile → run → one repair → run
```

The safety rules are the valuable part:

- The file must be byte-for-byte the snapshot from `getFile` before anything is edited.
- An open review blocks a new build.
- A repair may only replace the same live review, untouched.
- A cancelled write is not retried.
- `done` means the file ran without an error. It does not mean the review was kept.

Those rules came from watching the demo fail in small ways. A model that writes into a
file while the user is editing is not a feature. A repair that overwrites a kept draft
is a data-loss bug. The controller makes those states impossible, and the host still
owns the review decision.

## 8. Local-first, with a way out

The demo runs Whisper and a 360M assistant in the browser. That choice gives it three
properties that are hard to buy:

- no account and no key;
- no audio uploaded to a server on the default Whisper path;
- no per-request cost.

It also sets a ceiling. The models are small. The first load is tens or hundreds of
megabytes. The assistant can be wrong. The command layer is English-first.

The SDK keeps the default but does not trap the host. Recognition and synthesis are
interfaces. A team can use Web Speech, a hosted speech-to-text service, or a larger
model without rewriting the session. The demo documents the local path; the recipes
document the hosted path.

## 9. Packaging and release

The package is ESM with type declarations and a CSS export. It has no runtime
dependencies. React is an optional peer. The build adds `.js` extensions to relative
imports so the output runs in Node as well as in a bundler.

The release gate is one command:

```bash
bun run release:check
```

It runs the typecheck, both unit suites, the SDK and playground builds, the static
smoke test, and a packed-consumer check. The packed check is the important one: it runs
`npm pack`, extracts the tarball, imports the root, the React entry, and the stylesheet,
and compiles a TypeScript consumer. A repo build can pass while the published package is
broken; this check closes that gap.

The playground deploys as a static site. There is no server, no secret, and no runtime
environment variable. The on-device models download from a public host on first use.
The Freebuff Sites Worker serves the build, returns 404 for a missing asset, and caches
fingerprinted files for a year.

## 10. What was cut

The cuts were as important as the features:

- **CommonJS.** v1 is ESM only. A second output would double the packaging surface for
  little gain in 2026.
- **A hosted backend.** The demo is static. Accounts, telemetry, and a database would
  make the privacy story worse and the deploy heavier.
- **Hosted speech by default.** Local-first is the differentiator. Hosted providers are
  adapters, not the core.
- **A larger local model.** A 1B+ model would improve some answers and make the first
  load unacceptable for a demo.
- **More playground surfaces.** The demo already has an editor, console, palette,
  review, toolbox, drafts, diagnostics, and a build card. More panels would not prove
  more of the SDK.
- **A marketing site.** The playground is the demo. The README, blog, and marketing kit
  carry the story.

## 11. Lessons

1. **The turn is the product.** Users notice a cut-off pause before they notice a fancy
   animation.
2. **A proposal beats a command.** Drafts make an uncertain model safe to use.
3. **The typed path is not a fallback.** It is a permanent part of the interface.
4. **Small models need strong guardrails.** A review step and a syntax check do more for
   trust than a bigger download.
5. **The package is the product.** A passing app build is not proof that the published
   package works. Pack it and consume it.
6. **Show the seam.** Hosts will replace the model, the editor, and the runner. The SDK
   should make that easy, not hide it.

## Facts

- Version: 1.0.0, December 2026.
- License: MIT. Created by [bindlez](https://github.com/bindlez).
- Stack: TypeScript, React 19, Vite 7, Transformers.js, Whisper, SmolLM2 360M.
- Tests: 523 unit tests and a 47-test Playwright suite.
- Package: 68 files, about 102 KB, no runtime dependencies.
- Demo: [lyra-aj0b28.freebuff.site](https://lyra-aj0b28.freebuff.site).
- Source: [github.com/bindlez/lyra-voice](https://github.com/bindlez/lyra-voice).

Next: [the launch post](../BLOG.md), [the marketing kit](../MARKETING.md), and
[the product spec](../SPEC.md).
