# Changelog

All notable changes to Lyra are recorded here. The format follows Keep a Changelog, and
the project uses semantic versioning once it reaches 1.0.0.

## [1.0.0] — unreleased

First stable release. The voice layer, the React UI and the playground are complete.

### Added

- Command palette (`Ctrl`/`⌘`+`K`) over the live command registry: fuzzy search across
  names, descriptions and spoken examples, group filters, recents, keyboard navigation,
  locked rows for commands that need a build, and `Shift`+`Enter` to send any text to
  the build workflow.
- Workflow strip above the editor: Request → Review → Run, one next action per state,
  its own build field, elapsed time, Stop, Try a fix and Explain.
- Review selection: choose hunks and individual added lines, drop added logs from a
  mixed change, keep all, and refuse a selection that does not parse. The review card
  is the only place that keeps or discards.
- Build card with follow-up and target context, checks, live preview, failure reason,
  Why?, Fix it with an optional hint, and Dismiss.
- `match()` on the session and `commandsOnly` dispatch, so a host can check availability
  before running a command and stale palette rows can never become dictation.
- Deploy notes for the static playground.

### Changed

- The playground console now sits under the editor, and microphone diagnostics fold into
  the bottom of the rail.
- The editor header opens in Edit mode once, then remembers a deliberate Ask choice.
- Build phase, label, headline, next action and elapsed time now come from one shared
  presenter (`buildPhase.ts`), used by both the workflow strip and the build card.
- A fix is offered only for run and check failures with a real error, matching what the
  host can actually retry.

### Fixed

- Keeping with no selected change no longer mutates the file.
- A palette row that goes stale between open and click cannot dictate into the file.
- The review hand-off cannot keep an unchecked hunk behind the card.
- Command chips wrap instead of clipping at 390 px.
- Review actions use two columns at 390 px so labels stay on one line.
- The voice dock keeps “Mic off” and the Dictation badge on one line at 1280 px.
- The Toolbox empty-state message reads from the left instead of hugging the right edge.

## [0.6.0] — previous

Context-aware voice coder, error-driven repair, check summaries, spoken follow-ups,
the build card, drafts history, local assistant and the full playground.
