# Lyra — marketing kit

Everything needed to launch Lyra 1.0: positioning, copy, demo script, metadata, press
facts, and a launch checklist.

**Live demo:** https://lyra-aj0b28.freebuff.site
**Launch post:** [BLOG.md](BLOG.md)
**How it was built:** [docs/creation.md](docs/creation.md)

## 0. Read this before you post

The live playground is public. Launch is not. Three things stand between this kit and a
clean launch:

1. `@lyra/voice@1.0.0` is not published to npm. The npm links below are ready, but they
   will 404 until you publish.
2. The GitHub repository is private. Links to the source and the package metadata will
   not open for other people until you make it public or change the links.
3. The launch content is not committed, and the live site does not serve the new social
   card, screenshots or meta tags yet. The build is ready; the final deploy is pending.

Do not claim user numbers, testimonials, benchmarks, or mobile certification. None of
those exist for v1. The product is strong enough without invented proof.

## 1. Positioning

### Category

A voice layer for web apps: the turn-taking, command routing, dictation and speech
between the microphone and the action.

### One line

Drop-in voice for your app: commands, dictation, streaming speech and a review-first
voice coder, with on-device Whisper and an optional React UI.

### 25 words

Lyra is a voice layer for web apps. It handles turn-taking, command routing, code-aware
dictation and streaming speech, with a headless core and optional React UI.

### 50 words

Most voice features are a microphone button and a text box. Lyra handles the other 80%:
turn-taking, fuzzy command matching, spoken punctuation, barge-in and sentence-by-sentence
speech. One ESM package, zero runtime dependencies, on-device Whisper by default, and an
optional React drop-in.

### 100 words

Lyra is a voice layer for web apps. Instead of another microphone widget, it gives you a
session that knows when a turn ends, a command router that understands phrases such as
"go to line forty two", code-aware dictation, and speech that streams while the model is
still writing. The core is headless; React is an optional peer. On-device Whisper is the
default: no account, no key, and no audio upload on that path. The live demo is a coding
playground: ask for a function, review the draft, run it. MIT licensed, ESM, and built
for the layer a microphone button misses.

### What it is

- A headless voice session with hold, hands-free and wake modes.
- A phrase-template command router with slots, priorities and context gates.
- Code-aware dictation with spoken punctuation and vocabulary.
- Streaming speech with barge-in and echo suppression.
- A small editor kit and a review-first voice-coder controller.
- An optional React provider, hooks and `VoiceDock`.
- A static coding playground that proves the whole path.

### What it is not

- Not a hosted voice platform.
- Not an account, a dashboard, or a per-minute service.
- Not a speech model. It ships adapters and a seam; the demo supplies local models.
- Not a replacement for a large hosted model when accuracy is the only goal.
- Not CommonJS. v1 is ESM only.
- Not mobile-certified yet. The browser suite runs on desktop Edge; mobile hardening is a
  v1.1 priority.

### Audience

1. **Product teams** adding voice to an existing web app.
2. **AI coding tools** that need review-first edits and a runner seam.
3. **Accessibility teams** that need spoken input and output with a typed path.
4. **Agencies and prototypers** who need a credible voice demo in days, not months.
5. **Open-source developers** who want a small, readable layer they can adapt.

### Pain to outcome

| The pain | The outcome with Lyra |
| --- | --- |
| A microphone button produces text, not actions. | Commands route before dictation. |
| Voice turns cut people off or wait too long. | One session owns pauses, finals, barge-in and echo. |
| Spoken code arrives as words. | Code-aware dictation turns speech into syntax. |
| The app speaks only after the model finishes. | Replies stream by sentence and can be interrupted. |
| A model edit can destroy work. | Every edit is a draft; the user keeps or discards it. |
| Hosted voice means keys, cost and audio upload. | On-device Whisper is the default; hosted services are adapters. |
| The UI is locked to React. | The core is headless; React is optional. |

### Proof points

- Three listening modes in one session.
- 523 unit tests and a 47-test browser suite.
- A packed-consumer check that imports the real tarball and compiles a TypeScript user.
- 68 files in the package; no runtime dependencies; React is an optional peer.
- On-device Whisper and a local 360M assistant in the demo.
- 45 deterministic build recipes plus a review, run and repair path.
- A static deploy with no backend, no key and no account.
- MIT licensed.

## 2. Messaging

### Taglines

1. Voice is more than a microphone button.
2. The 80% of voice a mic button misses.
3. Drop-in voice for your app.
4. One package. Three modes. Zero runtime dependencies.
5. Your app, hands-free.
6. Voice that respects the turn.
7. Commands, dictation and speech in one layer.
8. Speak. Route. Review. Run.
9. Local-first voice for the web.
10. Push-to-talk to production.

### Objections

| Question | Answer |
| --- | --- |
| Why not just use the Web Speech API? | You still need turn-taking, routing, formatting, speech, errors and browser differences. Lyra is that layer. |
| We already use a hosted speech service. | Keep it. Recognition is an interface; pass your adapter. The session, router, dictation and speech still apply. |
| Do we have to use React? | No. The core is headless. React is an optional peer for the drop-in UI. |
| Do we have to download a 275 MB model? | No. That is the demo's local assistant. The SDK ships no model. Choose Whisper, Web Speech, or a hosted provider. |
| We need other languages. | Whisper supports multilingual models. The built-in command phrases are English in v1; locale packs are future work. |
| Is it free? | The SDK is MIT. Local models are free to run. A hosted provider you choose may charge. |
| Does it record audio? | No. The SDK does not record or upload audio. The browser recogniser you choose may have its own policy. |
| Can we use it in production? | v1 is stable for the documented scope. Test your browsers and devices. Mobile hardening and a voice debugger are the next priorities. |
| Why ESM only? | Modern bundlers and Node 18+ handle ESM. A CommonJS build is not in v1. |
| Is the demo using a big model? | No. It uses Whisper base and SmolLM2 360M. Drafts and checks make the small model safe to use. |

### Words to use

layer, turn, draft, review, local-first, typed path, on-device, adapter, command, intent,
stream, interrupt, undo.

### Words to avoid

revolutionary, seamless, magic, flawless, production-grade for every app, 100% accurate,
works everywhere, replaces your speech provider, GPT-class.

## 3. Launch copy

### X thread

**1/8**
Most apps that add voice end up with a microphone button and a text box.

The hard part is the other 80%: turn-taking, routing, spoken punctuation, barge-in, and
speech that streams while the model writes.

Today we're shipping Lyra 1.0.

**2/8**
Lyra is a voice layer for web apps.

One package. Three modes: hold, hands-free, wake word.

Commands route before text is inserted. Anything unmatched becomes code-aware dictation
you place yourself.

**3/8**
Commands are templates:

"go to line {line:number}"

The matcher tolerates recognition noise, merged tokens, spoken numbers, priorities and
context.

"run" never fires "run the code" by accident.

**4/8**
Dictation understands code.

"open paren" → (
"triple equals" → ===
"camel case user profile" → userProfile

Typed input stays literal. Spoken shorthand is for the mic.

**5/8**
Speech is not a final step.

Replies are split by sentence and spoken while the model is still writing. Commands and
stop words interrupt it. The app ignores its own echo.

**6/8**
Local-first by default.

Whisper runs on the device. No account, no key, no server to run.

React is optional. Runtime dependencies: zero. Bring a hosted provider when you need one.

**7/8**
The demo is a coding playground.

"build a function that adds two numbers" → it writes, runs, stages a review, and waits.
Keep or discard. The model never edits without a draft.

**8/8**
Live demo: https://lyra-aj0b28.freebuff.site
Code: https://github.com/bindlez/lyra-voice
Package: https://www.npmjs.com/package/@lyra/voice

MIT. ESM. Built for the 80% a mic button misses.

### LinkedIn

Most "voice features" are a microphone button and a text box. The hard part is what
happens between them.

Lyra is a voice layer for web apps. It handles:

- hold, hands-free and wake-word sessions
- fuzzy command routing before dictation
- code-aware dictation
- sentence-by-sentence speech with barge-in
- microphone diagnostics, settings and a React UI

The default speech path runs Whisper on the device. No account, no key, no audio upload
on that path. React is optional, and the core has zero runtime dependencies.

The demo is a coding playground: ask for a function, review the generated draft, keep
it, and run it. It is the hardest test we could give the layer.

Try it: https://lyra-aj0b28.freebuff.site
Source: https://github.com/bindlez/lyra-voice

#webdev #javascript #opensource #voice

### Product Hunt

**Name:** Lyra

**Tagline:** Drop-in voice for your app, not just a mic button

**Description:** Lyra is a voice layer for web apps. Add push-to-talk, wake word, command
routing, code-aware dictation and streaming speech in one ESM package. Headless core,
optional React UI, on-device Whisper, zero runtime dependencies. The demo is a coding
playground.

**Topics:** Developer Tools, Open Source, Artificial Intelligence, Web Development

**First comment:**

Hi Product Hunt. Most voice demos stop at transcription. Lyra is the layer around it:
when a turn ends, whether speech is a command or text, how to format spoken code, how to
interrupt a reply, and how to keep a model from editing a file without review.

The SDK has a headless session, a phrase-template router, code-aware dictation,
streaming speech, an editor kit, and a review-first voice coder. React is optional. The
demo is a coding playground, because code is the least forgiving test we could find.

It runs on-device by default: no account, no key, no audio upload on that path. It is MIT
licensed.

I would love feedback on the command matcher, the review flow, and what is missing for
your app. Thank you.

### Show HN

**Title:** Show HN: Lyra – Drop-in voice commands, dictation and speech for web apps

**Body:**

Hi HN,

I built Lyra because adding voice to a web app usually stops at transcription. The hard
part is the layer around it: when a turn ends, whether the words are a command or text,
how to format spoken code, how to interrupt speech, and how to keep a model from editing
a file without review.

Lyra is an ESM package with a headless session, a phrase-template router, dictation,
streaming speech, a small editor kit, and a React UI. On-device Whisper is the default.
The demo is a coding playground: build a function, review the diff, run it. The local
360M model is deliberately small; the draft review is what makes it safe.

No backend, no account, no telemetry. On-device Whisper is the default, so audio stays
local on that path. MIT.

Live demo: https://lyra-aj0b28.freebuff.site
Source: https://github.com/bindlez/lyra-voice

I would like feedback on the command matcher, the review flow, and what a real app would
need before adopting it.

### Reddit (r/webdev or r/javascript)

**Title:** I built a voice layer for web apps because a mic button is the easy part

**Body:**

A voice demo is easy: mic button, transcript, text box. A voice product is not. You need
to know when a turn ends, separate commands from dictation, format spoken punctuation,
interrupt speech, and stop the app from hearing itself.

Lyra is my attempt at that layer. It is an ESM package with hold, hands-free and wake
modes, a phrase-template router, code-aware dictation, streaming speech, and an optional
React UI. The default recogniser is on-device Whisper. No account or key.

The demo is a coding playground. Ask for a function, review the diff, keep it, run it.
The local model is small, so the review step is not decoration.

Live demo: https://lyra-aj0b28.freebuff.site
Source: https://github.com/bindlez/lyra-voice

I would appreciate feedback on the API and the command matcher. Please check the
subreddit rules before posting this; some communities restrict self-promotion.

### dev.to / Hashnode intro

**Title:** The 80% of voice a microphone button misses

Most voice features stop at transcription. The interesting work is the layer around it:
turn-taking, routing, formatting, speech and review. This post explains the design behind
Lyra 1.0, a voice layer for web apps, and the coding playground that tests it.

Read the full post: <your published post URL>.
Try the demo: https://lyra-aj0b28.freebuff.site

### Email to early users

**Subject:** Lyra 1.0 is live

Hi,

Lyra 1.0 is live. It is a voice layer for web apps: hold, hands-free and wake modes, a
phrase-template command router, code-aware dictation, streaming speech, and a
review-first voice coder. The core is headless; React is optional.

The demo is a coding playground. Ask for a function, review the draft, keep it, and run
it. It works typed, so you can try it without a microphone.

Live demo: https://lyra-aj0b28.freebuff.site

If you build voice into an app, I would like to know what is missing. Reply to this
email or open an issue.

— bindlez

## 4. Demo and visuals

### 60-second demo script

| Time | Action | Say |
| --- | --- | --- |
| 0:00 | Open the live playground | "This is Lyra: voice for a web app, not just a transcript." |
| 0:08 | Point at the workflow strip | "A request becomes a draft, then a review, then a run." |
| 0:15 | Type "build a function that adds two numbers" and press Build | "It writes the function, checks it, and runs it in a sandbox." |
| 0:25 | Scroll to the review card | "Nothing is kept yet. Every added line is visible." |
| 0:33 | Click Keep draft, then Run | "Keep commits it. The console shows the result." |
| 0:42 | Press Ctrl K, search "run code" | "The palette searches the same command registry the voice router uses." |
| 0:50 | Type "replace line five with let total = 100;" | "A surgical edit. It lands as a draft with the exact diff." |
| 0:57 | Hold on the end card | "One ESM package. React is optional. On-device by default." |

Use the typed path for the recording. It is deterministic and works without a
microphone. Record one real voice turn separately if the audio is clean.

### 90-second video outline

1. **Hook (0:00–0:08).** A mic button appears; text lands in a box. Cut to the workflow
   strip. "That is the easy part."
2. **Build (0:08–0:28).** Ask for a function. Show the build card, the checks, and the
   review diff.
3. **Review (0:28–0:42).** Keep the draft. Run it. Show the console.
4. **Palette (0:42–0:55).** Open Ctrl K. Search and run a command.
5. **Dictation and edit (0:55–1:15).** Show a surgical edit and a diff.
6. **End card (1:15–1:30).** "Lyra 1.0. Drop-in voice for your app." Live URL, npm,
   GitHub, MIT.

Pre-load the models before recording. Cut dead time. Use captions for every spoken line.

### Screenshot list

1. **Hero, 1280 × 800.** Starter file, workflow strip, voice dock, live status.
   `apps/playground/public/shots/hero.png`.
2. **Command palette.** Search "run code", two matches, group filters.
   `apps/playground/public/shots/command-palette.png`.
3. **Review card.** Diff with added lines, keep/discard, the check result.
   `apps/playground/public/shots/review.png`.
4. **Build card.** Phase, checks, the failure, Why? and Fix it.
   `apps/playground/public/shots/build.png`.
5. **Phone, 390 × 780.** Workflow strip, editor, and the page layout; the voice dock
   follows below the fold. `apps/playground/public/shots/phone.png`.
6. **Social card.** 1200 × 630, dark, orb, tagline, URL.

The five playground shots are in `apps/playground/public/shots`. Regenerate them with
the dev server running:

```bash
bun run --cwd apps/playground dev -- --host 127.0.0.1 --port 5183
bun run --cwd apps/playground shots
```

### Social card

The file is `apps/playground/public/og.png` (1200 × 630). It shows the orb, the name, the
tagline "Drop-in voice for your app", the feature line, and the live URL.

Regenerate it after a brand or URL change:

```bash
bun run --cwd apps/playground og
```

## 5. SEO and metadata

Use these on the demo page and in launch posts.

| Field | Copy |
| --- | --- |
| Page title | Lyra — drop-in voice for your app |
| Meta description | Add push-to-talk, wake word, command routing, code-aware dictation and streaming speech to your web app. Headless SDK, optional React UI, on-device Whisper. |
| OG title | Lyra — drop-in voice for your app |
| OG description | The voice layer for web apps: commands, dictation, streaming speech and a review-first voice coder. Try the live coding playground. |
| Twitter card | summary_large_image |
| Canonical | https://lyra-aj0b28.freebuff.site/ |
| Social image | https://lyra-aj0b28.freebuff.site/og.png |

**Keywords:** voice SDK, speech recognition, voice commands, dictation, wake word,
text-to-speech, Web Speech API, Whisper, React voice UI, on-device speech.

Do not add analytics or tracking to the app. The host already provides request counts.
If you need launch metrics, use npm downloads, GitHub stars, and replies.

## 6. Press kit

### Boilerplate (short)

Lyra is a drop-in voice layer for web apps: commands, dictation, streaming speech and a
review-first voice coder, with on-device Whisper and an optional React UI.

### Boilerplate (long)

Lyra is an open-source voice layer for web apps. It handles push-to-talk, hands-free and
wake-word sessions, a phrase-template command router, code-aware dictation, streaming
speech with barge-in, a small editor kit, and a review-first voice coder. The core is
headless and has no runtime dependencies; React is an optional peer. On-device Whisper
is the default, so the SDK needs no account, key or server. The live demo is a coding
playground that writes, reviews, runs and repairs code. Lyra 1.0 is MIT licensed and
ESM-only.

### Facts

| | |
| --- | --- |
| Name | Lyra |
| Version | 1.0.0 |
| Release target | December 2026 |
| Creator | [bindlez](https://github.com/bindlez) |
| License | MIT |
| Package | `@lyra/voice` (publish pending) |
| Demo | https://lyra-aj0b28.freebuff.site |
| Source | https://github.com/bindlez/lyra-voice (currently private) |
| Stack | TypeScript, React 19, Vite 7, Transformers.js, Whisper, SmolLM2 360M |
| Package size | 68 files, about 102 KB |
| Tests | 523 unit tests, 47 browser tests |
| Runtime dependencies | None; React is an optional peer |
| Models in the demo | Whisper tiny ~40 MB, base ~90 MB; assistant ~275 MB |
| Data | No audio recorded or uploaded by the SDK; no accounts, no telemetry |
| Build | ESM, Node 18+, modern bundlers |

### Creator

Lyra is built by [bindlez](https://github.com/bindlez). More work:
[github.com/bindlez](https://github.com/bindlez).

### Links

- Live demo: https://lyra-aj0b28.freebuff.site
- npm: https://www.npmjs.com/package/@lyra/voice
- Source: https://github.com/bindlez/lyra-voice
- Blog: [BLOG.md](BLOG.md)
- Creation notes: [docs/creation.md](docs/creation.md)
- Product spec: [SPEC.md](SPEC.md)
- Changelog: [CHANGELOG.md](CHANGELOG.md)

## 7. Launch checklist

### Before launch

- [ ] Commit and push the launch content to `main` (owner approval).
- [ ] Run `bun run release:check` on that commit.
- [ ] Make the GitHub repository public, or change every source link.
- [ ] Publish `@lyra/voice@1.0.0` to npm.
- [ ] Build and deploy the final site. Confirm the live URL, HTTPS, `/og.png`,
      `/shots/hero.png` and the meta tags are live.
- [ ] Check the social card with a link preview tool.
- [x] Take the five playground screenshots (`apps/playground/public/shots`).
- [ ] Record the 60-second demo.
- [ ] Pre-load the models before recording.
- [ ] If the domain or version changed, update every copy: `README.md`, `BLOG.md`,
      `MARKETING.md`, `apps/playground/index.html`, `make-og.mjs`, the SDK README,
      `docs/creation.md` and `docs/deploy.md`.
- [ ] Read the copy once for claims that are not true.

### Launch day

- [ ] Publish the blog post.
- [ ] Post the X thread.
- [ ] Post LinkedIn.
- [ ] Submit to Product Hunt.
- [ ] Post Show HN.
- [ ] Post to one relevant subreddit, if the rules allow it.
- [ ] Reply to every question for the first four hours.
- [ ] Pin the launch post.

### First week

- [ ] Turn repeated questions into README or FAQ edits.
- [ ] Fix any install problem the same day.
- [ ] Post one short demo clip with a single feature.
- [ ] Write a follow-up: what people asked for, and what is next.
- [ ] Do not add a feature just because one person asked. Group the requests.

## 8. Claim guardrails

Do say:

- "On-device by default" (for Whisper).
- "No audio recorded by the SDK."
- "One ESM package with no runtime dependencies."
- "React is optional."
- "523 unit tests and a 47-test browser suite."
- "MIT licensed."
- "Built for the layer a microphone button misses."

Do not say:

- "Works everywhere" or "all browsers."
- "100% accurate" or "never mishears."
- "Faster than every hosted service."
- "Production-ready for every app."
- "Tested on mobile" (it is not, in v1).
- "Replaces your speech provider."
- "GPT-class" or any claim about the 360M model that it cannot support.
- Any user count, testimonial or benchmark that does not exist.

The honest version is stronger: a small layer, clear limits, a draft before any edit, and
a demo you can try in the browser.
