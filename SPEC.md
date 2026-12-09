# Lyra v1 — product specification

Status: release candidate for `@lyra/voice@1.0.0`
Last reviewed: 2026-12-09

This replaces the previous scattered notes in `README.md` and `docs/recipes.md`. Those
stay as user documentation; this file is the single source of truth for what v1 is,
what it is not, and when it is done.

## 1. What v1 is

Lyra is a drop-in voice layer for web apps, plus a reference coding playground that
proves the layer on a real task.

v1 ships three things:

1. **`@lyra/voice` 1.0.0** — the headless SDK: push-to-talk, hands-free and wake-word
   sessions, a phrase-template command router, code-aware dictation, streaming speech,
   settings, microphone diagnostics, on-device Whisper and browser recognisers, a
   text editor kit, and the reusable voice-coder controller.
2. **`@lyra/voice/react`** — the React provider, hooks and the `VoiceDock` UI with a
   themeable stylesheet.
3. **`apps/playground`** — a static, deployable demo that drives an editor, sandboxed
   runner, review card and local assistant by voice or by typing.

## 2. Who it is for

- **App developers** who want voice input, commands and speech output without
  rebuilding turn-taking or writing their own matcher. They install one package and
  pass a config.
- **Demo visitors** who open the playground, speak or type a request, review the
  change, keep it, and run it. No account, no key, no server.

## 3. In scope for v1

Each item is a behaviour a user can observe, not an internal claim.

### SDK

| Area | v1 behaviour |
| --- | --- |
| Modes | `hold`, `hands-free`, `wake` with a configurable wake word. |
| Routing | Phrase templates with typed slots (`{name}`, `{line:number}`, `{request}…`), fuzzy token match, merged-token tolerance, priorities, context gating and alternatives. |
| Dictation | Spoken punctuation and symbols, vocabulary, filler removal, sentence casing, literal typed text. |
| Speech | Sentence-chunked streaming speech, barge-in, stop words, echo suppression. |
| Adapters | Web Speech, on-device Whisper (tiny/base), browser synthesis, URL synthesis, upload recognition, VAD, microphone device selection and diagnostics. |
| Settings | Rate, voice, sensitivity, barge-in and dictation mode; validated, clamped and persisted. |
| Editor kit | `go to line`, comment, duplicate, insert and selection commands against a small `TextEditorBridge`. |
| Voice coder | `createVoiceCoder` runs write → merge → review → run → one repair with explicit safety rules, host-supplied ports and cancellable state. |
| Packaging | ESM only, typed declarations, CSS export, no runtime dependencies, React as an optional peer. |

### Playground

| Area | v1 behaviour |
| --- | --- |
| Editing | A real code editor with syntax highlighting and a sandboxed runner; every voiced mutation is a draft first. |
| Review | One review card owns Keep/Discard; hunks and added lines can be selected; added logs can be dropped; the assembled subset must parse; spoken keep follows the selection; the last keep can be undone while the file has not moved past it. |
| Workflow | One strip names Request → Review → Run, offers exactly one next action per state, and has its own build field. |
| Commands | `Ctrl`/`⌘`+`K` palette over the live command registry with search, groups, recents, locked rows, keyboard navigation and Shift+Enter build. |
| Builds | 45 deterministic recipes plus a local SmolLM2 360M fallback; a build card shows phase, target, follow-up, checks, preview and failure, with Stop, Why? and Fix it. |
| Feedback | Console under the editor; drafts history with restore; kept builds in a toolbox; mic diagnostics folded into the rail. |
| Input | Works typed as well as spoken; Edit and Ask modes; engine switch; everything works without a microphone. |
| Responsive | Desktop, tablet and 390 px phone layouts without horizontal page overflow; the palette and review card stay usable at 390 px. |
| Static deploy | `vite build` output is a self-contained static site: no server, no secret, no environment variable required. |

## 4. Out of scope for v1

These are deliberate exclusions, not missing work:

- CommonJS build and dual-package exports. v1 is ESM only.
- Publishing to npm. The package is publish-ready; the release itself needs credentials
  and a human decision.
- Hosted recognition or synthesis. The playground uses on-device models; server-side
  STT/TTS stays a recipe (`docs/recipes.md`).
- Accounts, telemetry, analytics, payments or a backend of any kind.
- Uploading microphone audio anywhere. Nothing is recorded by the SDK or the demo.
- Custom domains and DNS. The static output deploys anywhere; the domain is the owner's
  choice.

## 5. Quality bar

v1 is done only when all of these are true on the release commit:

1. `bun run typecheck` passes for the SDK and the playground.
2. `bun run test` passes for both packages (unit).
3. `bun run build` produces the SDK `dist` and the playground static bundle.
4. The full Playwright suite passes against a fresh dev server.
5. `@lyra/voice@1.0.0` packs with the expected files: `dist`, `README.md`, `LICENSE`,
   and no test or source files.
6. The built playground serves from `vite preview` and renders the editor, workflow
   strip and palette.
7. The four key surfaces are checked by eye at 1280 px and 390 px: command palette,
   workflow strip, review card, and the phone layout.
8. `README.md`, `SPEC.md`, `TASKS.md` and `CHANGELOG.md` describe the shipped version.

## 6. Architecture and release shape

```
packages/voice-sdk/    ESM library, dist + styles.css + types
apps/playground/       Vite + React static demo, dist/
docs/                  recipes and deploy notes
```

The SDK has no runtime dependencies. React is an optional peer. The playground consumes
the SDK through Vite aliases in development and from `node_modules` in a packed install.
The playground needs a secure context (`https://` or `localhost`) for the microphone; it
still works typed without one.

## 7. Deploy

The playground is a static site. Build it, then serve `apps/playground/dist` from any
static host with SPA fallback to `index.html` and HTTPS. The demo downloads its models on
first use, so there is no server component and no key to configure. Full steps:
`docs/deploy.md`.

## 8. Known limits

- The 360M assistant is small. It is good at short reviews and corrections, and it can
  be wrong on arithmetic or detail. The draft/review step exists for that reason.
- First use downloads ~90 MB (Whisper base) and ~275 MB (assistant) on demand. The demo
  works typed while they download.
- Recognition quality depends on the browser, the microphone and the language. The
  built-in path is English-first.
- ESM-only means an older CommonJS host cannot `require()` the package.

## 9. Definition of done

- [x] Every acceptance item in section 5 is verified and recorded in `TASKS.md`.
- [x] No known blocker, dead control or broken layout in the four key surfaces.
- [x] The version is `1.0.0` in the package and the docs.
- [x] A deploy can be made from a clean checkout with the documented commands. Commit,
      npm publish and the host choice are owner decisions, tracked in `TASKS.md`.
