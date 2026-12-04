import { afterEach, describe, expect, it } from "vitest";
import {
  createEditorCommands,
  formatDictation,
  type TextEditorBridge,
} from "../src/index";
import { createVoice, type VoiceSession } from "../src/core/session";
import { createMockRecognition } from "../src/testing/mock";
import type { VoiceConfig } from "../src/types";

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const sessions: VoiceSession[] = [];

afterEach(() => {
  for (const session of sessions.splice(0)) session.dispose();
});

/**
 * Whisper writes sentences: capitals, commas and a full stop. Web Speech rarely
 * does. These tests pin the routing behaviour for the transcripts people will
 * actually get from the default engine.
 */
function typingSurface(initial = "alpha\nbeta\ngamma") {
  let value = initial;
  let selection = { start: 0, end: 0 };
  const bridge: TextEditorBridge = {
    getText: () => value,
    getSelection: () => ({ ...selection }),
    setSelection: (start, end = start) => {
      selection = { start, end };
    },
    replaceRange: (start, end, insert) => {
      value = value.slice(0, start) + insert + value.slice(end);
    },
    lineComment: "//",
    indentUnit: "  ",
  };
  return { bridge, value: () => value, selection: () => selection };
}

function voiceFor(bridge: TextEditorBridge, config: Partial<VoiceConfig> = {}): VoiceSession {
  const voice = createVoice({
    recognition: createMockRecognition(),
    synthesis: false,
    vad: false,
    storage: false,
    commands: createEditorCommands(bridge, {
      formatInsert: (text) => formatDictation(text, { code: true, punctuation: true, capitalize: false }),
    }),
    ...config,
  });
  sessions.push(voice);
  return voice;
}

describe("punctuated transcripts", () => {
  it("routes a capitalised command with a full stop", async () => {
    const editor = typingSurface();
    const voice = voiceFor(editor.bridge);

    const result = await voice.dispatch("Go to line 3.");

    expect(result).toMatchObject({ kind: "command", commandId: "editor.goToLine", slots: { line: "3" } });
    expect(editor.selection().start).toBe("alpha\nbeta\n".length);
  });

  it("comments the current line despite the sentence punctuation", async () => {
    const editor = typingSurface();
    const voice = voiceFor(editor.bridge);

    await voice.dispatch("Comment this line.");

    expect(editor.value()).toBe("// alpha\nbeta\ngamma");
  });

  it("keeps the full stop out of dictated code", async () => {
    const editor = typingSurface();
    const voice = voiceFor(editor.bridge);

    await voice.dispatch("Insert const answer equals forty two.");

    expect(editor.value()).toBe("const answer = 42 alpha\nbeta\ngamma");
  });

  it("dictates ordinary speech with its punctuation intact", async () => {
    const voice = voiceFor(typingSurface().bridge);

    const result = await voice.dispatch("The build is green, ship it.");

    expect(result).toMatchObject({ kind: "dictation" });
    expect(result.text).toBe("The build is green, ship it.");
  });

  it("keeps typed code literal instead of applying speech cleanup", async () => {
    const voice = voiceFor(typingSurface().bridge);
    const sources: string[] = [];
    voice.on("dictation", (event) => sources.push(event.source));

    const result = await voice.dispatch("const api = 1; let one = 2;", { source: "typed" });

    expect(result).toMatchObject({ kind: "dictation", text: "const api = 1; let one = 2;" });
    expect(sources).toEqual(["typed"]);
  });

  it("handles a wake phrase with commas", async () => {
    const runs: string[] = [];
    const recognition = createMockRecognition();
    const voice = createVoice({
      recognition,
      synthesis: false,
      vad: false,
      storage: false,
      mode: "wake",
      wakeWord: "hey lyra",
      autoSubmitMs: 5,
      commands: [{ id: "run", phrases: ["run the code"], run: () => runs.push("run") }],
    });
    sessions.push(voice);

    voice.start();
    recognition.emit("Hey Lyra, run the code.", { final: true });
    await sleep(40);

    expect(runs).toEqual(["run"]);
  });
});
