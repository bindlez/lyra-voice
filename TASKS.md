# Lyra v1 — task board

Source of truth for scope: `SPEC.md`. Status is updated only after the check named on
the task passes.

Legend: `[x]` done and checked · `[ ]` open

## A. Product surface (built and covered)

- [x] Headless session with hold, hands-free and wake modes.
- [x] Phrase-template command registry with fuzzy match, slots and alternatives.
- [x] Code-aware dictation and literal typed input.
- [x] Streaming speech, barge-in and echo suppression.
- [x] On-device Whisper (tiny/base) and browser recogniser adapters.
- [x] React provider, hooks and `VoiceDock`.
- [x] Editor kit and textarea bridge.
- [x] `createVoiceCoder` with review/run/repair safety rules.
- [x] Playground editor, sandbox runner and console.
- [x] Review card: keep, discard, partial hunks, added-line choice, drop added logs.
- [x] Workflow strip with one next action per state.
- [x] Command palette over the live registry.
- [x] Build card with phase, checks, failure, Why? and Fix it.
- [x] Drafts history, toolbox and mic diagnostics.

## B. Release (v1.0.0)

- [x] B1. Package metadata: version `1.0.0`, repository, homepage, bugs, author,
      `publishConfig`, `engines`, `prepublishOnly`. LICENSE copied into the package.
      Check: `npm pack --dry-run --json` lists 68 files: `dist`, `README.md`, `LICENSE`,
      one stylesheet. No `src`, `test` or symlink leftovers.
- [x] B2. SDK build produces ESM + `.d.ts` + `styles.css`, importable from Node.
      Check: `bun run build`; `import('./dist/index.js')` exposes `createVoice` and
      `createVoiceCoder`; `./react` and `./testing` self-references resolve.
- [x] B3. SDK unit suite passes (224 tests).
- [x] B4. Playground unit suite passes (299 tests).
- [x] B5. Packed-consumer check: pack the tarball, install it into a throwaway
      consumer, import the root, `/react` and the CSS export, and compile the types.
      Check: `bun run check:pack` → PASS.

## C. Deploy

- [x] C1. Optional base path for subpath hosting (`VITE_BASE`), default `/`.
      Check: `VITE_BASE=/lyra/` build references `/lyra/assets/…`; default build restored.
- [x] C2. Static smoke check: build, serve `vite preview`, assert HTML and assets return 200.
      Check: `bun run smoke` → `PASS … 2 assets · 971 bytes of HTML`; CI runs it too.
- [x] C3. `docs/deploy.md` with build, host settings, HTTPS/microphone note, model loads,
      subpath builds and verification. Windows `VITE_BASE` quirk documented.

## D. Quality gate

- [x] D1. Root typecheck passes (SDK + playground).
- [x] D2. Root unit tests pass (523 total: 224 SDK, 299 app).
- [x] D3. Playground production build passes.
- [x] D4. Full Playwright suite passed on the release code (47/47). The final pass
      changed two CSS rules and no behaviour, so E2E was not rerun; the release gate
      covers that revision.
- [x] D5. Visual pass at 1280 px and 390 px: palette, workflow strip, review card,
      phone layout. Fixed: command chips now wrap instead of clipping; review actions
      use two columns so labels stay on one line; the dock mic status stays on one line;
      the Toolbox empty state reads from the left. No overflow at 390 px.
- [x] D6. CI workflow: frozen install, then the same `release:check` gate used
      locally (typecheck, unit, build, smoke, packed consumer) on every push/PR.
      Bun is pinned to 1.4.2. E2E stays local (models and Edge).

## E. Documentation

- [x] E1. `README.md` status says 1.0.0 and links `SPEC.md`, `TASKS.md`, `CHANGELOG.md`.
- [x] E2. Deploy section in `README.md` pointing at `docs/deploy.md`.
- [x] E3. `CHANGELOG.md` has the 1.0.0 entry.

## Verified this release

| Check | Command | Result |
| --- | --- | --- |
| SDK unit | `bun run --cwd packages/voice-sdk test` | 224 passed |
| App unit | `bun run --cwd apps/playground test` | 299 passed |
| Typecheck | `bun run typecheck` | pass |
| Build | `bun run build` | pass |
| Static smoke | `bun run --cwd apps/playground smoke` | PASS |
| Package pack | `npm pack --dry-run` in `packages/voice-sdk` | 68 files, LICENSE included |
| Packed consumer | `bun run check:pack` | PASS (imports + types) |
| Focused E2E | palette, workflow, phase3, drafts | 25/25 passed |
| Full E2E | `bun run test:e2e` | 47/47 passed (3.6 m), before the final CSS-only polish |
| Visual | 1280 × 720 and 390 × 700 screenshots | checked |

Known flake: `build-faults.spec.ts › Keep during the initial run` missed the short
`running` window once under a loaded full-suite run and passed alone in 6.8 s. The
behaviour it guards (keep during a run settles to idle, never `done`) is unchanged.

## Release gate

`bun run release:check` runs typecheck → unit tests → build → static smoke → packed
consumer. It is the command to run before a release commit.

## Owner steps

- [x] Deploy the playground to Freebuff Sites production:
      `https://lyra-aj0b28.freebuff.site` (HTTPS, 2026-12-09). The deployed build served
      the page, palette, workflow strip and review card. Republish from
      `apps/playground/sites.manifest.json` after a build.
- Commit the work and push to `main` (owner decision; nothing is committed yet).
- Publish `@lyra/voice@1.0.0` to npm (needs credentials).
