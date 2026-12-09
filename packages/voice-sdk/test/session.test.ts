import { afterEach, describe, expect, it } from "vitest";
import { createVoice, type VoiceSession } from "../src/core/session";
import { createMockRecognition, createMockSynthesis } from "../src/testing/mock";
import type { CommandDefinition, RecognitionAdapter, VoiceConfig, VoiceError } from "../src/types";

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

const sessions: VoiceSession[] = [];

function harness(config: Partial<VoiceConfig> = {}) {
  const recognition = createMockRecognition();
  // Return the mock the session actually uses, not a second, unused one.
  const synthesis =
    config.synthesis && typeof config.synthesis === "object"
      ? (config.synthesis as ReturnType<typeof createMockSynthesis>)
      : createMockSynthesis();
  const calls: string[] = [];
  const commands: CommandDefinition[] = [
    {
      id: "go",
      phrases: ["go to line {line:number}"],
      run: ({ slots }) => {
        calls.push(`go:${slots.line}`);
      },
    },
    {
      id: "run",
      phrases: ["run", "run the code"],
      run: () => {
        calls.push("run");
      },
    },
    {
      id: "stop",
      phrases: ["stop", "stop talking"],
      run: () => {
        calls.push("stop");
      },
    },
    {
      id: "clear",
      phrases: ["clear console"],
      run: () => {
        calls.push("clear");
      },
    },
  ];

  const voice = createVoice({
    recognition,
    synthesis,
    vad: false,
    storage: false,
    autoSubmitMs: 10,
    commands,
    ...config,
  });
  sessions.push(voice);
  return { voice, recognition, synthesis, calls };
}

afterEach(() => {
  for (const session of sessions.splice(0)) session.dispose();
});

describe("routing", () => {
  it("runs commands with slot values", async () => {
    const { voice, calls } = harness();
    const result = await voice.dispatch("go to line twelve");
    expect(result).toMatchObject({ kind: "command", commandId: "go", slots: { line: "12" } });
    expect(calls).toEqual(["go:12"]);
  });

  it("previews the command it would run and respects when gates", () => {
    const gate = { ready: false };
    const { voice } = harness({
      data: () => gate,
      commands: [
        {
          id: "revise",
          phrases: ["make it async"],
          when: ({ data }) => Boolean(data.ready),
          run: () => {},
        },
      ],
    });

    expect(voice.match("make it async")).toBeNull();
    gate.ready = true;
    expect(voice.match("make it async")).toMatchObject({ id: "revise", phrase: "make it async" });
    expect(voice.match("unrelated")).toBeNull();
    expect(voice.match("   ")).toBeNull();
  });

  it("prefers the specific command", async () => {
    const { voice, calls } = harness();
    await voice.dispatch("run the code");
    expect(calls).toEqual(["run"]);
  });

  it("asks the assistant directly instead of routing a command", async () => {
    const { voice, calls } = harness({ assistant: async () => "Guard the empty array first." });

    const result = await voice.ask("run the code");

    expect(result).toMatchObject({ kind: "assistant", text: "Guard the empty array first." });
    expect(calls).toEqual([]);
  });

  it("emits the command event with alternatives", async () => {
    const { voice } = harness();
    const seen: string[] = [];
    voice.on("command", (event) => seen.push(event.id));
    await voice.dispatch("run the code");
    expect(seen).toEqual(["run"]);
  });

  it("commandsOnly never falls through to dictation", async () => {
    const { voice } = harness();
    const dictated: string[] = [];
    voice.on("dictation", (event) => dictated.push(event.text));

    const missed = await voice.dispatch("hello world", { commandsOnly: true });
    expect(missed).toMatchObject({ kind: "ignored", reason: "no matching command" });
    expect(dictated).toEqual([]);

    const hit = await voice.dispatch("run", { commandsOnly: true });
    expect(hit).toMatchObject({ kind: "command", commandId: "run" });
  });

  it("falls back to formatted dictation", async () => {
    const { voice } = harness();
    const dictated: string[] = [];
    const sources: string[] = [];
    voice.on("dictation", (event) => {
      dictated.push(event.text);
      sources.push(event.source);
    });
    const result = await voice.dispatch("hello world period");
    expect(result).toMatchObject({ kind: "dictation", text: "Hello world." });
    expect(dictated).toEqual(["Hello world."]);
    expect(sources).toEqual(["voice"]);
  });

  it("ignores empty input", async () => {
    const { voice } = harness();
    await expect(voice.dispatch("   ")).resolves.toMatchObject({ kind: "ignored" });
  });

  it("speaks a command's reply", async () => {
    const { voice, synthesis } = harness({
      commands: [
        {
          id: "hello",
          phrases: ["say hello"],
          reply: "Hello back.",
          run: () => undefined,
        },
      ],
    });
    await voice.dispatch("say hello");
    await sleep(10);
    expect(synthesis.spoken).toContain("Hello back.");
  });
});

describe("assistant", () => {
  it("answers with a string and speaks it", async () => {
    const { voice, synthesis } = harness({ assistant: async () => "A short answer." });
    const result = await voice.dispatch("explain this");
    expect(result).toMatchObject({ kind: "assistant", text: "A short answer." });
    await sleep(10);
    expect(synthesis.spoken).toContain("A short answer.");
  });

  it("streams chunks into ordered speech", async () => {
    const { voice, synthesis } = harness({
      assistant: async function* () {
        yield "First sentence. ";
        yield "Second sentence. ";
        yield "Third one.";
      },
    });

    const replies: string[] = [];
    voice.on("reply", (event) => {
      if (event.final) replies.push(event.text);
    });

    await voice.dispatch("tell me about this");
    await sleep(20);

    expect(replies).toEqual(["First sentence. Second sentence. Third one."]);
    expect(synthesis.spoken).toEqual(["First sentence.", "Second sentence.", "Third one."]);
  });

  it("keeps history for follow-up turns", async () => {
    const seen: Array<number> = [];
    const { voice } = harness({
      assistant: async (context) => {
        seen.push(context.history.length);
        return `you said ${context.transcript}`;
      },
    });
    await voice.dispatch("first");
    await voice.dispatch("second");
    expect(seen).toEqual([0, 2]);
    expect(voice.getHistory()).toHaveLength(4);
  });

  it("dictation mode wins over the assistant", async () => {
    const { voice } = harness({ assistant: async () => "should not run" });
    voice.updateSettings({ dictationMode: true });
    const result = await voice.dispatch("hello world period");
    expect(result.kind).toBe("dictation");
  });
});

describe("microphone lifecycle", () => {
  it("moves through listening and idle", () => {
    const { voice } = harness();
    const states: string[] = [];
    voice.on("state", (event) => states.push(event.state));

    voice.start();
    expect(voice.listening).toBe(true);
    expect(states).toEqual(["listening"]);

    voice.stop();
    expect(voice.listening).toBe(false);
    expect(states).toEqual(["listening", "idle"]);
  });

  it("waits for an asynchronous microphone before claiming to listen", async () => {
    let release!: () => void;
    const opened = new Promise<void>((resolve) => {
      release = resolve;
    });
    const adapter: RecognitionAdapter = {
      name: "test",
      available: true,
      start: () => opened,
      stop: () => undefined,
      abort: () => undefined,
      onResult: () => () => undefined,
      onError: () => () => undefined,
      onEnd: () => () => undefined,
    };
    const { voice } = harness({ recognition: adapter });
    const states: string[] = [];
    voice.on("state", (event) => states.push(event.state));

    voice.start();
    expect(voice.getState()).toBe("idle");
    expect(states).not.toContain("listening");

    release();
    await Promise.resolve();
    await Promise.resolve();

    expect(voice.getState()).toBe("listening");
    expect(states).toContain("listening");
    voice.stop();
  });

  it("ignores a stale start after stop and restart", async () => {
    const gates: Array<() => void> = [];
    const adapter: RecognitionAdapter = {
      name: "test",
      available: true,
      start: () =>
        new Promise<void>((resolve) => {
          gates.push(resolve);
        }),
      stop: () => undefined,
      abort: () => undefined,
      onResult: () => () => undefined,
      onError: () => () => undefined,
      onEnd: () => () => undefined,
    };
    const { voice } = harness({ recognition: adapter });

    voice.start();
    voice.stop();
    voice.start();
    expect(gates).toHaveLength(2);
    expect(voice.getState()).toBe("idle");

    gates[0]!();
    await Promise.resolve();
    await Promise.resolve();
    expect(voice.getState()).toBe("idle");

    gates[1]!();
    await Promise.resolve();
    await Promise.resolve();
    expect(voice.getState()).toBe("listening");
    voice.stop();
  });

  it("does not paint listening over a synchronous start error", () => {
    let fail: ((error: VoiceError) => void) | null = null;
    const adapter: RecognitionAdapter = {
      name: "test",
      available: true,
      start: () => {
        fail?.({ code: "provider", message: "load failed" });
      },
      stop: () => undefined,
      abort: () => undefined,
      onResult: () => () => undefined,
      onError: (handler) => {
        fail = handler;
        return () => undefined;
      },
      onEnd: () => () => undefined,
    };
    const { voice } = harness({ recognition: adapter });
    const errors: string[] = [];
    voice.on("error", (error) => errors.push(error.code));

    voice.start();

    expect(errors).toEqual(["provider"]);
    expect(voice.getState()).toBe("error");
    expect(voice.listening).toBe(false);
  });

  it("sends an utterance after a pause", async () => {
    const { voice, recognition, calls } = harness();
    voice.start();
    recognition.emit("run the", { final: true });
    recognition.emit("code", { final: true });
    await sleep(40);
    expect(calls).toEqual(["run"]);
  });

  it("supports push-to-talk", async () => {
    const { voice, recognition, calls } = harness({ mode: "hold" });
    voice.press();
    expect(voice.listening).toBe(true);
    recognition.emit("run the code", { final: true });
    voice.release();
    await sleep(30);
    expect(calls).toEqual(["run"]);
    expect(voice.listening).toBe(false);
  });

  it("stops listening when permission is denied", () => {
    const { voice, recognition } = harness();
    const errors: string[] = [];
    voice.on("error", (event) => errors.push(event.code));
    // Listeners read `listening` while rendering the error state; it must already
    // be false, or the orb and the status pill say the mic is still on.
    const listeningAtError: boolean[] = [];
    voice.on("state", (event) => {
      if (event.state === "error") listeningAtError.push(voice.listening);
    });

    voice.start();
    recognition.fail({ code: "permission-denied", message: "blocked" });

    expect(errors).toEqual(["permission-denied"]);
    expect(listeningAtError).toEqual([false]);
    expect(voice.listening).toBe(false);
    expect(voice.getState()).toBe("error");
  });

  it("does not treat silence as an error", () => {
    const { voice, recognition } = harness();
    const errors: string[] = [];
    voice.on("error", (event) => errors.push(event.code));
    voice.start();
    recognition.fail({ code: "no-speech", message: "silence" });
    expect(errors).toEqual([]);
  });

  it("ignores results that arrive after stop", async () => {
    const { voice, recognition, calls } = harness();
    voice.start();
    voice.stop();
    recognition.emit("run the code", { final: true });
    await sleep(40);
    expect(calls).toEqual([]);
  });
});

describe("wake word", () => {
  it("requires the wake phrase before a command", async () => {
    const { voice, recognition, calls } = harness({ wakeWord: "hey lyra", mode: "wake" });
    const wakes: string[] = [];
    voice.on("wake", (event) => wakes.push(event.phrase));
    voice.start();

    recognition.emit("run the code", { final: true });
    await sleep(30);
    expect(calls).toEqual([]);

    recognition.emit("hey lyra run the code", { final: true });
    await sleep(40);
    expect(wakes).toEqual(["hey lyra"]);
    expect(calls).toEqual(["run"]);
  });

  it("handles the wake phrase arriving in an interim result", async () => {
    const { voice, recognition, calls } = harness({ wakeWord: "hey lyra", mode: "wake" });
    voice.start();
    recognition.emit("hey lyra run the code", { final: false });
    recognition.emit("hey lyra run the code", { final: true });
    await sleep(40);
    expect(calls).toEqual(["run"]);
  });

  it("re-arms after a turn", async () => {
    const { voice, recognition, calls } = harness({ wakeWord: "hey lyra", mode: "wake" });
    voice.start();
    recognition.emit("hey lyra run the code", { final: true });
    await sleep(40);
    recognition.emit("clear console", { final: true });
    await sleep(30);
    expect(calls).toEqual(["run"]);

    recognition.emit("hey lyra clear console", { final: true });
    await sleep(40);
    expect(calls).toEqual(["run", "clear"]);
  });
});

describe("barge-in", () => {
  it("runs one assistant turn at a time", async () => {
    const { voice } = harness({
      assistant: async function* (context) {
        for (let index = 0; index < 8; index += 1) {
          await sleep(10);
          yield `${context.transcript}${index}. `;
        }
      },
    });

    const replies: Array<{ text: string; final: boolean }> = [];
    voice.on("reply", (event) => replies.push(event));

    const first = voice.dispatch("first");
    await sleep(15);
    const second = voice.dispatch("second");
    await Promise.all([first, second]);

    const finals = replies.filter((event) => event.final);
    expect(finals).toHaveLength(1);
    expect(finals[0]?.text).toContain("second");
    expect(replies.at(-1)?.text).toContain("second");
  });

  it("stops speaking and handles the interruption", async () => {
    const { voice, recognition, calls } = harness({
      synthesis: createMockSynthesis({ delayMs: 400 }),
      assistant: async function* () {
        for (let index = 0; index < 12; index += 1) {
          await sleep(15);
          yield `Sentence ${index} keeps talking for a while. `;
        }
      },
    });

    voice.start();
    recognition.emit("explain this", { final: true });
    await sleep(90);

    recognition.emit("stop", { final: true });
    await sleep(200);

    expect(calls).toContain("stop");
  });

  it("does not turn the assistant's own words into a new turn", async () => {
    let assistantCalls = 0;
    const { voice, recognition, synthesis } = harness({
      synthesis: createMockSynthesis({ delayMs: 90 }),
      assistant: async function* () {
        assistantCalls += 1;
        yield "I heard: “run the code”. ";
        await sleep(5);
        yield "I only know the demo responder's tricks. ";
        await sleep(5);
        yield "Try another command. ";
      },
    });

    voice.start();
    recognition.emit("hello there", { final: true });
    await sleep(140);
    recognition.emit("I heard", { final: true });
    await sleep(300);

    expect(assistantCalls).toBe(1);
    expect(synthesis.spoken.filter((text) => text.startsWith("I heard"))).toHaveLength(1);
  });

  it("ignores a late echo after the assistant stops", async () => {
    let assistantCalls = 0;
    const { voice, recognition } = harness({
      synthesis: createMockSynthesis({ delayMs: 40 }),
      assistant: async function* () {
        assistantCalls += 1;
        yield "I heard: “hello there”. ";
        await sleep(5);
        yield "Try another command. ";
      },
    });

    voice.start();
    recognition.emit("hello there", { final: true });
    await sleep(320);
    recognition.emit("I heard", { final: true });
    await sleep(200);

    expect(assistantCalls).toBe(1);
  });

  it("runs duplicate finals once", async () => {
    const { voice, recognition, calls } = harness();
    voice.start();
    recognition.emit("run the code", { final: true });
    recognition.emit("run the code", { final: true });
    await sleep(40);

    expect(calls).toEqual(["run"]);
  });

  it("still runs a genuine command while the assistant speaks", async () => {
    const { voice, recognition, calls } = harness({
      synthesis: createMockSynthesis({ delayMs: 250 }),
      assistant: async function* () {
        yield "Working on that. ";
        await sleep(5);
        yield "This will take a moment. ";
      },
    });

    voice.start();
    recognition.emit("explain this", { final: true });
    await sleep(120);
    recognition.emit("run the code", { final: true });
    await sleep(120);

    expect(calls).toContain("run");
  });

  it("does not run a command echoed from the reply", async () => {
    const { voice, recognition, calls } = harness({
      synthesis: createMockSynthesis({ delayMs: 250 }),
      assistant: async function* () {
        yield "I can run the code for you. ";
        await sleep(5);
        yield "Give me a second. ";
      },
    });

    voice.start();
    recognition.emit("explain this", { final: true });
    await sleep(120);
    recognition.emit("run the code", { final: true });
    await sleep(200);

    expect(calls).not.toContain("run");
  });

  it("accepts a command the assistant suggested after it stops", async () => {
    const { voice, recognition, calls } = harness({
      synthesis: createMockSynthesis({ delayMs: 40 }),
      assistant: async function* () {
        yield "Say run the code when you're ready. ";
        await sleep(5);
        yield "I'll wait. ";
      },
    });

    voice.start();
    recognition.emit("explain this", { final: true });
    await sleep(300);
    recognition.emit("run the code", { final: true });
    await sleep(80);

    expect(calls).toContain("run");
  });

  it("lets a bare interrupt phrase stop speech without a turn", async () => {
    let assistantCalls = 0;
    const { voice, recognition, synthesis } = harness({
      synthesis: createMockSynthesis({ delayMs: 250 }),
      interruptPhrases: ["halt"],
      assistant: async function* () {
        assistantCalls += 1;
        yield "This answer is long enough to interrupt. ";
        await sleep(5);
        yield "It keeps going for a while. ";
      },
    });

    voice.start();
    recognition.emit("explain this", { final: true });
    await sleep(120);
    recognition.emit("halt", { final: true });
    await sleep(150);

    expect(assistantCalls).toBe(1);
    expect(synthesis.speaking).toBe(false);
    expect(voice.getState()).not.toBe("speaking");
  });
});

describe("speech", () => {
  it("speaks arbitrary text and resolves", async () => {
    const { voice, synthesis } = harness();
    await voice.speak("Hello **there**, friend.");
    expect(synthesis.spoken).toEqual(["Hello there, friend."]);
  });

  it("cancels speech", async () => {
    const { voice, synthesis } = harness({ synthesis: createMockSynthesis({ delayMs: 300 }) });
    const speaking = voice.speak("this will be cut off");
    await sleep(20);
    voice.stopSpeaking();
    await speaking;
    expect(synthesis.speaking).toBe(false);
  });

  it("stops a streaming assistant, not just the current sentence", async () => {
    const { voice, recognition, synthesis } = harness({
      synthesis: createMockSynthesis({ delayMs: 120 }),
      assistant: async function* () {
        for (let index = 0; index < 40; index += 1) {
          await sleep(8);
          yield `Sentence ${index}. `;
        }
      },
    });

    voice.start();
    recognition.emit("explain this", { final: true });
    await sleep(50);

    voice.stopSpeaking();
    await sleep(25);
    const captured = synthesis.spoken.length;
    await sleep(140);

    expect(synthesis.spoken.length).toBe(captured);
  });
});

describe("settings", () => {
  it("clamps values and notifies listeners", () => {
    const { voice } = harness();
    const rates: number[] = [];
    voice.on("settings", (event) => rates.push(event.settings.rate));
    voice.updateSettings({ rate: 99, sensitivity: -1 });
    expect(voice.settings.rate).toBe(3);
    expect(voice.settings.sensitivity).toBe(0);
    expect(rates).toEqual([3]);
  });

  it("persists settings between sessions", () => {
    const store = new Map<string, string>();
    const storage = {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => void store.set(key, value),
    };

    const first = createVoice({ recognition: createMockRecognition(), vad: false, storage });
    first.updateSettings({ rate: 1.4 });
    first.dispose();

    const second = createVoice({ recognition: createMockRecognition(), vad: false, storage });
    sessions.push(second);
    expect(second.settings.rate).toBe(1.4);
  });
});

describe("history", () => {
  it("clears history when historyLimit is zero", async () => {
    const { voice } = harness({ historyLimit: 0, assistant: async () => "hi" });
    await voice.dispatch("explain this");
    expect(voice.getHistory()).toEqual([]);
  });

  it("does not record a reply that was interrupted", async () => {
    const { voice, recognition } = harness({
      synthesis: createMockSynthesis({ delayMs: 300 }),
      assistant: async function* () {
        for (;;) {
          await sleep(10);
          yield "chatter. ";
        }
      },
    });
    voice.start();
    recognition.emit("explain this", { final: true });
    await sleep(45);
    voice.stopSpeaking();
    await sleep(45);
    expect(voice.getHistory().some((turn) => turn.role === "assistant")).toBe(false);
  });
});

describe("synthesis-disabled mode", () => {
  it("still routes commands without a voice", async () => {
    const { voice, calls } = harness({ synthesis: false });
    const result = await voice.dispatch("run");
    expect(result.kind).toBe("command");
    expect(calls).toEqual(["run"]);
  });
});
