import { useEffect, useMemo, useRef } from "react";
import {
  VoiceDock,
  VoiceProvider,
  useVoice,
  useVoiceEvent,
  useVoiceStatus,
} from "@lyra/voice/react";
import { CodeEditor } from "./editor/CodeEditor";
import { ConsolePanel } from "./components/ConsolePanel";
import { MicPanel } from "./components/MicPanel";
import { PatchReview } from "./components/PatchReview";
import { BuildStatus } from "./components/BuildStatus";
import { ClarifyCard } from "./components/ClarifyCard";
import { CommandPalette } from "./components/CommandPalette";
import { Diagnostics } from "./components/Diagnostics";
import { Hints } from "./components/Hints";
import { Toolbox } from "./components/Toolbox";
import { WalkthroughCard } from "./components/WalkthroughCard";
import { DraftHistory } from "./components/DraftHistory";
import { VoiceLog } from "./components/VoiceLog";
import { WorkflowBar } from "./components/WorkflowBar";
import { diffCode, reviewHunks } from "./lib/surgical";
import { installTestBridge } from "./lib/testBridge";
import { usePlayground, type Playground } from "./lib/usePlayground";

export default function App() {
  const playground = usePlayground();

  return (
    <VoiceProvider config={playground.config}>
      <PlaygroundView playground={playground} />
    </VoiceProvider>
  );
}

function PlaygroundView({ playground }: { playground: Playground }) {
  const voice = useVoice();
  const status = useVoiceStatus();
  const playgroundRef = useRef(playground);
  playgroundRef.current = playground;

  useEffect(() => {
    if (!import.meta.env.DEV) return;
    return installTestBridge(() => playgroundRef.current);
  }, []);

  useEffect(() => {
    playground.voiceRef.current = voice.voice;
    return () => {
      playground.voiceRef.current = null;
    };
  }, [voice.voice, playground.voiceRef]);

  // The starter instruction is an edit. Existing visitors may have an old
  // persisted Ask choice from before this workflow existed; open in Edit once,
  // then let a deliberate Ask choice stick.
  useEffect(() => {
    const key = "lyra-playground:edit-mode-v1";
    try {
      if (window.localStorage.getItem(key)) return;
      window.localStorage.setItem(key, "1");
      voice.setSetting("dictationMode", true);
    } catch {
      // Storage can be blocked; the voice config already starts in Edit.
    }
  }, [voice]);

  useVoiceEvent("turn", (event) => playground.addTurn(event.result));
  useVoiceEvent("dictation", (event) => {
    void playground.insertDictation(event.text, event.source);
  });
  useVoiceEvent("wake", (event) => playground.addWake(event.phrase));

  const lineCount = playground.code.split("\n").length;
  const characters = playground.code.length;
  const editing = voice.settings.dictationMode;
  const draft = playground.draft;
  const draftDiff = useMemo(
    () => (draft ? diffCode(draft.before, playground.code) : null),
    [draft, playground.code],
  );
  const draftHunks = useMemo(
    () => (draft ? reviewHunks(draft.before, playground.code) : []),
    [draft, playground.code],
  );

  // The review card is the only owner of keep/discard; the workflow strip just
  // takes you there, so an unchecked hunk can never be committed behind it.
  const reviewDraft = () => {
    const review = document.getElementById("draft-review");
    if (!review) return;
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    review.scrollIntoView({ behavior: reduce ? "auto" : "smooth", block: "center" });
    requestAnimationFrame(() =>
      review.querySelector<HTMLElement>(".patch__keep")?.focus({ preventScroll: true }),
    );
  };

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">
          <span className="brand__mark" aria-hidden="true" />
          <div>
            <h1>
              Lyra <span>playground</span>
            </h1>
            <p>drop-in voice for your app · SDK demo</p>
          </div>
        </div>
        <div className="spacer" />
        <div className="engine-picker" role="group" aria-label="Voice engine">
          <span className="engine-picker__label">Engine</span>
          {playground.engines.map((option) => (
            <button
              key={option.id}
              type="button"
              className="engine-picker__option"
              aria-pressed={playground.engine === option.id}
              title={option.hint}
              onClick={() => playground.selectEngine(option.id)}
            >
              {option.label}
            </button>
          ))}
        </div>
        <div
          className="brain-pill"
          data-state={playground.brainStatus.state}
          role="status"
          aria-live="polite"
          title={
            playground.brainStatus.message ??
            "SmolLM2 360M runs on this device. It loads on first use — no key, no server."
          }
        >
          <span className="brain-pill__dot" aria-hidden="true" />
          {playground.brainStatus.state === "loading"
            ? "AI loading…"
            : playground.brainStatus.state === "error"
              ? "AI retry"
              : "AI 360M"}
        </div>
        <div className="state-pill" data-state={voice.state}>
          <span className="state-pill__dot" aria-hidden="true" />
          {voice.state === "speaking"
            ? "Speaking"
            : voice.state === "processing"
              ? "Thinking"
              : voice.listening
                ? "Listening"
                : status.label}
        </div>
        <button
          type="button"
          className="commands-button"
          onClick={playground.openCommands}
          title="Search every command and spoken example (Ctrl K)"
        >
          <svg className="commands-button__glyph" viewBox="0 0 24 24" aria-hidden="true">
            <circle cx="11" cy="11" r="6.5" />
            <path d="m16.2 16.2 4 4" />
          </svg>
          <span>Commands</span>
          <kbd className="kbd">Ctrl K</kbd>
        </button>
      </header>

      <WorkflowBar
        draft={draft}
        build={playground.buildState}
        running={playground.running}
        onBuild={(request) => void playground.build(request)}
        onOpenCommands={playground.openCommands}
        onRun={() => void playground.run()}
        onReview={reviewDraft}
        onStop={playground.cancelBuild}
        onFix={() => playground.fixFailure()}
        onWhy={playground.explainFailure}
      />

      {voice.supported ? null : (
        <div className="notice" role="status">
          This browser doesn't expose speech recognition. Everything still works — type a command in the
          voice panel instead of talking.
        </div>
      )}

      <main className="layout">
        <div className="stage">
          <section
            className="panel panel--editor"
            aria-label="Code editor"
            data-draft={draft ? "true" : undefined}
          >
            <header className="panel__head">
              <span className="dots" aria-hidden="true">
                <span className="dot dot--red" />
                <span className="dot dot--amber" />
                <span className="dot dot--green" />
              </span>
              <span className="tab">playground.js</span>
              <span className="panel__meta panel__meta--count">
                {lineCount} lines · {characters} chars
              </span>
              <div className="voice-mode" role="group" aria-label="Voice behavior">
                <button
                  type="button"
                  className="voice-mode__option"
                  aria-pressed={editing}
                  title="Speak code or a surgical edit; review it in a draft."
                  onClick={() => voice.setSetting("dictationMode", true)}
                >
                  Edit
                </button>
                <button
                  type="button"
                  className="voice-mode__option"
                  aria-pressed={!editing}
                  title="Ask questions about the code instead of editing it."
                  onClick={() => voice.setSetting("dictationMode", false)}
                >
                  Ask
                </button>
              </div>
              <span
                className={["panel__meta", "panel__meta--hint", playground.notice ? "is-notice" : ""]
                  .filter(Boolean)
                  .join(" ")}
                data-tone={playground.notice?.tone}
                title={playground.notice?.text}
                role="status"
                aria-live="polite"
              >
                {playground.notice?.text ??
                  (draft
                    ? "draft · say “keep” or “discard”"
                    : editing
                      ? "speak or edit"
                      : "ask a question")}
              </span>
              {playground.canUndoKeep ? (
                <button
                  type="button"
                  className="panel__undo"
                  onClick={() => playground.revertKeptDraft()}
                  title="Undo the last keep"
                >
                  Undo keep
                </button>
              ) : null}
              {playground.draftHistory.length ? (
                <a
                  className="panel__trail"
                  href="#drafts"
                  aria-label={`Open Drafts, ${playground.draftHistory.length} recent`}
                >
                  Drafts <span>{playground.draftHistory.length}</span>
                </a>
              ) : null}
            </header>
            <CodeEditor
              value={playground.code}
              onChange={playground.setCode}
              onReady={playground.onEditorReady}
              changedLines={draftDiff?.addedLines}
            />
            {draft && draftDiff?.changed ? (
              <PatchReview
                id="draft-review"
                note={draft.note}
                diff={draftDiff}
                hunks={draftHunks}
                before={draft.before}
                onKeep={(selection) => playground.applyDraft(selection)}
                onKeepWithoutLog={playground.keepWithoutLog}
                onSelectionChange={playground.setReviewSelection}
                onDiscard={playground.discardDraft}
                onRead={playground.describeDraft}
              />
            ) : null}
          </section>

          <ConsolePanel
            lines={playground.output}
            running={playground.running}
            onClear={playground.clearOutput}
          />
        </div>

        <aside className="rail">
          <VoiceDock
            assistantName="Lyra"
            hints={false}
            typedPlaceholder={
              editing ? "Type code or a surgical command…" : "Type a command instead…"
            }
          />

          <BuildStatus
            state={playground.buildState}
            fixHint={playground.fixHint}
            onCancel={playground.cancelBuild}
            onDismiss={playground.dismissBuild}
            onExplain={playground.explainFailure}
            onFix={(hint) => playground.fixFailure(hint)}
          />

          {playground.clarification ? (
            <ClarifyCard
              clarification={playground.clarification}
              onAnswer={playground.answerClarification}
              onDismiss={playground.dismissClarification}
            />
          ) : null}

          {playground.walkthrough ? (
            <WalkthroughCard
              walkthrough={playground.walkthrough}
              onRead={playground.describeBuild}
              onDismiss={playground.dismissWalkthrough}
            />
          ) : null}

          {draft ? null : <Hints hints={playground.hints} onUse={playground.useHint} />}

          <Toolbox
            records={playground.workspace}
            code={playground.code}
            activeId={playground.activeBuildId}
            onSelect={playground.selectBuild}
            onProve={(id) => void playground.proveBuild(id)}
            onTry={(id, args) => void playground.tryBuild(id, args)}
            onFresh={playground.startFresh}
          />

          <DraftHistory
            entries={playground.draftHistory}
            currentCode={playground.code}
            hasDraft={Boolean(draft)}
            onRestore={playground.restoreDraftFromHistory}
            onRead={playground.describeDraftHistory}
            onClear={playground.clearDraftHistory}
          />

          <Diagnostics turns={playground.log.length}>
            <MicPanel engine={playground.engine} onReloadEngine={playground.reloadEngine} />
            <VoiceLog entries={playground.log} onClear={playground.clearLog} />
          </Diagnostics>
        </aside>
      </main>

      <footer className="footer">
        <span>
          <kbd className="kbd">Right Ctrl</kbd> hold to talk
        </span>
        <span>
          <kbd className="kbd">Esc</kbd> stop
        </span>
        <span>
          <kbd className="kbd">Ctrl K</kbd> commands
        </span>
        <span>
          <kbd className="kbd">Ctrl ↵</kbd> run
        </span>
        <span>
          say <kbd className="kbd">keep</kbd> or <kbd className="kbd">discard</kbd> for a draft
        </span>
        <span className="footer__note">
          Speech and the 360M model run on-device; the model is ~275 MB and downloads once. Chrome or Edge
          gives it the GPU.
        </span>
      </footer>

      <CommandPalette
        open={playground.commandsOpen}
        onOpen={playground.openCommands}
        onClose={playground.closeCommands}
        onBuild={(request) => void playground.build(request)}
      />
    </div>
  );
}
