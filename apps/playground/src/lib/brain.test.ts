import { describe, expect, it, vi } from "vitest";
import type { AssistantContext, AssistantHandler, ChatTurn } from "@lyra/voice";
import {
  GUIDE_QUESTION,
  brainMessages,
  cleanBrainReply,
  cleanSpeechRepair,
  createBrainAssistant,
  createSpeechRepairer,
  createSuperlightBrain,
  guideMessages,
  guideRewriteMessages,
  repairMessages,
  validateGuideReply,
  type BrainEngine,
  type BrainMessage,
  type BrainPipeline,
  type BrainStatus,
} from "./brain";
import { prepareCommand, repairContext } from "./repairContext";

function context(partial: Partial<AssistantContext> = {}): AssistantContext {
  const history: ChatTurn[] = partial.history ?? [];
  return {
    transcript: "what does this do?",
    history,
    data: { code: "const total = 0;" },
    voice: {} as AssistantContext["voice"],
    signal: new AbortController().signal,
    ...partial,
  };
}

const CODE = [
  "function summarize(items) {",
  "  let total = 0;",
  "  for (const item of items) total += item;",
  "  return total / items.length;",
  "}",
].join("\n");

const SCORES = [
  "function summarize(items) {",
  "  return items.length;",
  "}",
  "const scores = [12, 8, 19, 4];",
  "console.log(summarize(scores));",
].join("\n");

async function collect(handler: AssistantHandler, input: AssistantContext): Promise<string> {
  const produced = await handler(input);
  if (typeof produced === "string") return produced;
  let text = "";
  for await (const chunk of produced) text += chunk;
  return text;
}

async function drain(brain: BrainEngine): Promise<string> {
  let text = "";
  for await (const chunk of brain.stream([], undefined)) text += chunk;
  return text;
}

function engineOf(chunks: string[], options: { failAt?: number } = {}): BrainEngine {
  return {
    name: "fake",
    async *stream(_messages, signal) {
      for (const [index, chunk] of chunks.entries()) {
        if (signal?.aborted) return;
        if (options.failAt === index) throw new Error("the brain died");
        yield chunk;
      }
    },
  };
}

class FakeStreamer {
  readonly callback: ((text: string) => void) | null;

  constructor(_tokenizer: unknown, options: { callback_function?: (text: string) => void }) {
    this.callback = options.callback_function ?? null;
  }
}

/** A pipeline that writes through the streamer, like Transformers.js does. */
function writingPipeline(tokens: string[], streamerFirst = true): BrainPipeline {
  return {
    tokenizer: {},
    Streamer: FakeStreamer as unknown as BrainPipeline["Streamer"],
    invoke: async (_messages, options) => {
      if (!streamerFirst) return [{ generated_text: tokens.join("") }];
      const streamer = options.streamer as FakeStreamer;
      for (const token of tokens) {
        streamer.callback?.(token);
        await Promise.resolve();
      }
      return [{ generated_text: tokens.join("") }];
    },
  };
}

describe("brain prompt", () => {
  it("puts the open file and the last turns in front of the question", () => {
    const messages = brainMessages(
      context({
        transcript: "what does it return?",
        history: [
          { role: "user", text: "hi" },
          { role: "assistant", text: "hey" },
        ],
        data: { code: "const total = 0;" },
      }),
    );

    expect(messages[0]!.role).toBe("system");
    expect(messages[0]!.content).toContain("No markdown");
    expect(messages[1]).toEqual({ role: "user", content: "hi" });
    expect(messages[2]).toEqual({ role: "assistant", content: "hey" });
    expect(messages.at(-1)!.role).toBe("user");
    expect(messages.at(-1)!.content).toContain("const total = 0;");
    expect(messages.at(-1)!.content).toContain("Question: what does it return?");
  });

  it("carries the selection, the last run and the last build into the question", () => {
    const messages = brainMessages(
      context({
        transcript: "why did it fail?",
        data: {
          code: CODE,
          selection: "const total = scores.reduce((sum, n) => sum + n, 0);",
          lastRun: { ok: false, error: "TypeError: total is undefined" },
          lastBuild: "reverse a string",
          line: 3,
        },
      }),
    );
    const content = messages.at(-1)!.content;

    expect(content).toContain("TypeError: total is undefined");
    expect(content).toContain("The user selected this code");
    expect(content).toContain("The most recent build request was: reverse a string");
    expect(content).toContain("Line 3 is:");
    expect(content).toContain("Question: why did it fail?");
  });

  it("answers a question about a named line even when the cursor is elsewhere", () => {
    const messages = brainMessages(
      context({ transcript: "what does line 2 do?", data: { code: CODE, line: 5 } }),
    );
    const content = messages.at(-1)!.content;

    expect(content).toContain("Line 2 is:");
    expect(content).not.toContain("Line 5 is:");
  });

  it("clips a huge file and keeps only the tail of the history", () => {
    const history: ChatTurn[] = Array.from({ length: 20 }, (_, index) => ({
      role: index % 2 === 0 ? "user" : "assistant",
      text: `turn ${index}`,
    }));
    const messages = brainMessages(
      context({ history, data: { code: "x".repeat(5_000) }, transcript: "explain" }),
    );

    expect(messages.at(-1)!.content).toContain("(truncated)");
    expect(messages.at(-1)!.content.length).toBeLessThan(2_200);
    expect(messages[1]!.content).toBe("turn 16");
    expect(messages).toHaveLength(2 + 4);
  });

});

describe("brain reply cleaning", () => {
  it("strips chat tokens and does not speak a continued dialogue", () => {
    expect(cleanBrainReply("Assistant: It adds the scores.<|im_end|>\nUser: and then?")).toBe(
      "It adds the scores.",
    );
    expect(cleanBrainReply("</s> [INST] It averages them. [/INST]")).toBe("It averages them.");
  });
});

describe("what's next", () => {
  it("asks for one concrete edit and puts the file in the question", () => {
    const messages = guideMessages(context({ transcript: GUIDE_QUESTION, data: { code: CODE } }));
    const system = messages[0]!.content;

    expect(system).toContain("exactly one short sentence");
    expect(system).toContain("edit verb");
    expect(system).toContain("never invent a method");
    expect(messages.at(-1)!.content).toContain(CODE);
    expect(messages.at(-1)!.content).toContain(GUIDE_QUESTION);
    expect(messages.at(-1)!.content).toContain("Names in this file:");
    expect(messages.at(-1)!.content).toContain("summarize");
    // No chat history: the guide is about the file in front of the person.
    expect(messages).toHaveLength(2);
  });

  it("rewrites its own suggestion into one edit and keeps the reason", () => {
    const messages = guideRewriteMessages(
      context({ data: { code: CODE } }),
      "Find the average by summing the scores, you could add a check.",
      "the reply did not start with an edit verb",
    );

    expect(messages[0]!.content).toContain("rejected because the reply did not start with an edit verb");
    expect(messages[1]!.content).toContain("Suggestion: Find the average by summing the scores");
    expect(messages[1]!.content).toContain("Names in this file:");
    expect(messages[1]!.content).toContain("summarize");
  });

  it("takes one concrete sentence that uses real APIs", () => {
    for (const text of [
      "Add a guard that returns zero when items is empty.",
      "Replace the manual loop with reduce.",
      "Use console.log(items) instead of the loop.",
      "Return zero when `items` is empty.",
    ]) {
      expect(validateGuideReply(text, CODE).ok, text).toBe(true);
    }
  });

  it("keeps the first sentence of a rambling answer and strips its advice lead-in", () => {
    expect(
      validateGuideReply(
        "One important next step would be to add a guard for empty items. For example, check the array first.",
        CODE,
      ),
    ).toMatchObject({ ok: true, text: "Add a guard for empty items." });
    expect(
      validateGuideReply("To add a guard for empty items, return zero first. This helps.", CODE),
    ).toMatchObject({ ok: true, text: "Add a guard for empty items." });
  });

  it("finds the edit inside a rambling answer", () => {
    expect(
      validateGuideReply(
        "Find out if the scores array is empty, you could add a check at the beginning of summarize like so:",
        CODE,
      ),
    ).toMatchObject({ ok: true, text: "Add a check at the beginning of summarize." });
    expect(
      validateGuideReply(
        "The function is fine, but it could be safer, so return zero when items is empty.",
        CODE,
      ),
    ).toMatchObject({ ok: true, text: "Return zero when items is empty." });
  });

  it("turns “suggest adding” into the edit itself", () => {
    expect(
      validateGuideReply(
        "Suggest adding a new function to summarize that handles empty items.",
        CODE,
      ),
    ).toMatchObject({ ok: true, text: "Add a new function to summarize that handles empty items." });
    expect(
      validateGuideReply("I would suggest using a for-loop to sum the items array.", CODE),
    ).toMatchObject({ ok: true, text: "Use a for-loop to sum the items array." });
  });

  it("keeps code punctuation inside a call out of the clause split", () => {
    for (const text of [
      "Use items.reduce((sum, score) => sum + score, 0) to total the scores.",
      "Use items.slice(0, 2) to show the first scores.",
      "Use items.map((item, index) => item * 2) to double the scores.",
      "Replace the body with { total: 0 } and return items.",
    ]) {
      const verdict = validateGuideReply(text, CODE);
      expect(verdict.ok, text).toBe(true);
      expect(verdict.text, text).toBe(text);
    }
  });

  it("keeps template literals and quoted punctuation intact", () => {
    for (const text of [
      "Use items.map((item, index) => `${index}: ${item}`) to label the items.",
      'Use items.filter(item => item !== "a. b") to drop the marker.',
      'Use items.filter(item => item !== "why?") to keep the items.',
    ]) {
      const verdict = validateGuideReply(text, CODE);
      expect(verdict.ok, text).toBe(true);
      expect(verdict.text, text).toBe(text);
    }
  });

  it("takes a later concrete edit when the first clause is vague", () => {
    expect(validateGuideReply("Add a guard, then return total.", CODE)).toMatchObject({
      ok: true,
      text: "Return total.",
    });
  });

  it("accepts newer standard methods", () => {
    for (const text of [
      "Use total.toLocaleString() to format the total.",
      "Use Number.isSafeInteger(total) to check the total.",
    ]) {
      expect(validateGuideReply(text, CODE).ok, text).toBe(true);
    }
  });

  it("accepts standard static methods", () => {
    for (const text of [
      "Use Array.from(items) to make a copy.",
      "Use Date.now() to timestamp items.",
      "Use Math.log(items.length) to scale the scores.",
      "Use Object.defineProperty(items, key, value) to pin the total.",
    ]) {
      expect(validateGuideReply(text, CODE).ok, text).toBe(true);
    }
  });

  it("refuses an invented method, not only an invented function", () => {
    expect(validateGuideReply("Add a check that uses items.last().", CODE).ok).toBe(false);
    expect(validateGuideReply("Use scores.average() to get the mean.", SCORES).ok).toBe(false);
  });

  it("refuses an invented property on a value from the file", () => {
    expect(validateGuideReply("Use items.last to read the final score.", CODE).ok).toBe(false);
    expect(validateGuideReply("Use scores.total to cap the result.", SCORES).ok).toBe(false);
  });

  it("accepts a real standard method call", () => {
    expect(validateGuideReply("Use items.map(Number) to convert the scores.", CODE).ok).toBe(true);
  });

  it("refuses a vague sentence built only on everyday words", () => {
    for (const text of [
      "Add a check to find the bug.",
      "Add a check for the length.",
      "Add some validation.",
    ]) {
      expect(validateGuideReply(text, CODE).ok, text).toBe(false);
    }
  });

  it("refuses a vague edit that names nothing in the file", () => {
    expect(validateGuideReply("Add error handling to make the function safer.", CODE).ok).toBe(false);
  });

  it("refuses explanation, rambling and invented APIs", () => {
    for (const text of [
      "Here is one idea: add a guard.",

      "Add a guard so the function is safer because division by zero is bad.",
      "This function could use a guard.",
      "Add a guard that logs console.print(items).",
      "Use summarizeAll(items) to compute the total.",
      "Add validation.",
      "Should I add a guard?",
      `Add a guard that returns zero when items is empty ${'and '.repeat(40)}logs it.`,
    ]) {
      expect(validateGuideReply(text, CODE).ok, text).toBe(false);
    }
  });
});

describe("speech repair", () => {
  it("asks the model for the corrected command without the file", () => {
    const messages = repairMessages("renaim to-tal too sum");

    expect(messages[0]!.content).toContain("rename total to sum");
    expect(messages.at(-1)!.content).toBe("Spoken command: renaim to-tal too sum");
    expect(messages.map((message) => message.content).join("\n")).not.toContain("return total;");
  });

  it("strips labels, fences and a continued dialogue", () => {
    expect(
      cleanSpeechRepair("Sure, here is the corrected line:\nCorrected: replace line 5 with let total = 100;"),
    ).toBe("replace line 5 with let total = 100;");
    expect(cleanSpeechRepair("```js\nfunction add(a, b) { return a + b; }\n```")).toBe(
      "function add(a, b) { return a + b; }",
    );
    expect(cleanSpeechRepair("Corrected: rename total to sum\nUser: thanks")).toBe(
      "rename total to sum",
    );
    expect(cleanSpeechRepair("“rename total and to sum.”")).toBe("rename total to sum");
  });

  it("uses deterministic decoding for a correction", async () => {
    const seen: unknown[] = [];
    const repairer = createSpeechRepairer({
      name: "fake",
      async *stream(_messages, _signal, options) {
        seen.push(options);
        yield "Corrected: rename total to sum";
      },
    });

    expect(await repairer.repair("renaim", "const total = 0;", 1)).toBe("rename total to sum");
    expect(seen[0]).toMatchObject({ doSample: false, maxNewTokens: 72 });
  });

  it("keeps the heard words when the model says nothing", async () => {
    const repairer = createSpeechRepairer({
      name: "fake",
      async *stream() {},
    });

    expect(await repairer.repair("make it faster", "const total = 0;", 1)).toBe("make it faster");
  });

  it("gives the repair the caret's line and the file's real names", () => {
    const context = repairContext(CODE, 4);
    const prepared = prepareCommand("renaim tottle too amount", context.identifiers);
    const messages = repairMessages(prepared, context);
    const system = messages[0]!.content;

    expect(system).toContain("line 4: return total / items.length;");
    expect(system).toContain("total, items");
    expect(system).toMatch(/use that name exactly; do not make up a different one/);
    // The model is asked about the file-resolved command, not the raw hearing.
    expect(messages.at(-1)!.content).toBe("Spoken command: rename total to amount");
  });

  it("forwards each call's file and caret into the prompt", async () => {
    const prompts: string[] = [];
    const repairer = createSpeechRepairer({
      name: "fake",
      async *stream(messages) {
        prompts.push(messages[0]!.content);
        yield "rename total to amount";
      },
    });

    expect(await repairer.repair("renaim tottle too amount", CODE, 4)).toBe(
      "rename total to amount",
    );
    await repairer.repair("renaim tottle too amount", CODE, 2);

    expect(prompts[0]).toContain("line 4");
    expect(prompts[0]).toContain("return total / items.length;");
    expect(prompts[1]).toContain("line 2: let total = 0;");
    // The context is rebuilt per call, not frozen at the first edit.
    expect(prompts[0]).not.toBe(prompts[1]);
  });

  it("resolves the file's names before the model is asked", async () => {
    const prompts: string[] = [];
    const repairer = createSpeechRepairer({
      name: "fake",
      async *stream(messages) {
        prompts.push(messages.at(-1)!.content);
        yield "rename scores to amount";
      },
    });

    expect(await repairer.repair("renaim scroes too amount", SCORES, 4)).toBe(
      "rename scores to amount",
    );
    expect(prompts[0]).toBe("Spoken command: rename scores to amount");
  });

  it("keeps the destination the speaker gave, whatever the model writes", async () => {
    const repairer = createSpeechRepairer({
      name: "fake",
      async *stream() {
        yield "rename scores to amounts";
      },
    });

    expect(await repairer.repair("renaim scroes too amount", SCORES, 4)).toBe(
      "rename scores to amount",
    );
  });

  it("falls back to the resolved command when the model chats instead", async () => {
    const repairer = createSpeechRepairer({
      name: "fake",
      async *stream() {
        yield "Scores is correct";
      },
    });

    expect(await repairer.repair("renaim scroes too amount", SCORES, 4)).toBe(
      "rename scores to amount",
    );
  });

  it("rejects a chatty answer even when no rename needs protecting", async () => {
    const repairer = createSpeechRepairer({
      name: "fake",
      async *stream() {
        yield "Sure, I can help with that";
      },
    });

    expect(await repairer.repair("delete the extra blank line", CODE, 4)).toBe(
      "delete the extra blank line",
    );
  });

  it("refuses a model fix to the destination on purpose", async () => {
    const repairer = createSpeechRepairer({
      name: "fake",
      async *stream() {
        yield "rename total to amount";
      },
    });

    // The speaker said “amont”; letting the model choose “amount” is how
    // invented destinations get in, so the prepared command wins.
    expect(await repairer.repair("rename total to amont", CODE, 4)).toBe("rename total to amont");
  });

  it("leaves a plain prompt when the caller has no editor context", () => {
    const messages = repairMessages("renaim tottle too amount");
    expect(messages[0]!.content).not.toContain("The cursor is on line");
    expect(messages[0]!.content).not.toContain("Names in this file");
  });
});

function scriptedEngine(...replies: string[]): BrainEngine & { prompts: BrainMessage[][] } {
  const prompts: BrainMessage[][] = [];
  let index = 0;
  return {
    name: "fake",
    prompts,
    async *stream(messages) {
      prompts.push(messages);
      const reply = replies[index] ?? "";
      index += 1;
      yield reply;
    },
  };
}

describe("brain assistant", () => {
  it("buffers “what's next”, retries a rambling answer, and speaks the edit", async () => {
    const engine = scriptedEngine(
      "I think the code is fine, but here is a long explanation of what it does.",
      "Add a guard that returns zero when items is empty.",
    );
    let ready = 0;
    const handler = createBrainAssistant({
      engine,
      fallback: () => "scripted reply",
      onReady: () => {
        ready += 1;
      },
    });

    expect(await collect(handler, context({ transcript: GUIDE_QUESTION, data: { code: CODE } }))).toBe(
      "Add a guard that returns zero when items is empty.",
    );
    expect(engine.prompts).toHaveLength(2);
    expect(engine.prompts[1]![0]!.content).toContain("rejected because");
    expect(engine.prompts[1]![1]!.content).toContain("Suggestion: I think the code is fine");
    expect(engine.prompts[1]![0]!.content).not.toBe(engine.prompts[0]![0]!.content);
    expect(ready).toBe(1);
  });

  it("speaks only the first sentence of a rambling next step", async () => {
    const engine = scriptedEngine(
      "One important next step would be to add a guard for empty items. For example, check the array first.",
    );
    const handler = createBrainAssistant({ engine, fallback: () => "scripted reply" });

    expect(await collect(handler, context({ transcript: GUIDE_QUESTION, data: { code: CODE } }))).toBe(
      "Add a guard for empty items.",
    );
    expect(engine.prompts).toHaveLength(1);
  });

  it("speaks a valid next step on the first try", async () => {
    const engine = scriptedEngine("Add a guard that returns zero when items is empty.");
    const handler = createBrainAssistant({ engine, fallback: () => "scripted reply" });

    expect(await collect(handler, context({ transcript: GUIDE_QUESTION, data: { code: CODE } }))).toBe(
      "Add a guard that returns zero when items is empty.",
    );
    expect(engine.prompts).toHaveLength(1);
  });

  it("stops after two refused next steps instead of falling back to prose", async () => {
    const engine = scriptedEngine("console.print(total) is how I would log it.", "Here is what I would do.");
    const fallback = vi.fn(() => "scripted reply");
    let ready = 0;
    const handler = createBrainAssistant({
      engine,
      fallback,
      onReady: () => {
        ready += 1;
      },
    });

    expect(await collect(handler, context({ transcript: GUIDE_QUESTION, data: { code: CODE } }))).toBe("");
    expect(engine.prompts).toHaveLength(2);
    expect(fallback).not.toHaveBeenCalled();
    expect(ready).toBe(0);
  });

  it("does not speak a next step buffered after the turn was aborted", async () => {
    const controller = new AbortController();
    const engine: BrainEngine = {
      name: "fake",
      async *stream() {
        yield "Add a guard that returns zero when items is empty.";
        controller.abort();
      },
    };
    const handler = createBrainAssistant({ engine, fallback: () => "scripted reply" });
    const turn = context({
      transcript: GUIDE_QUESTION,
      data: { code: CODE },
      signal: controller.signal,
    });

    expect(await collect(handler, turn)).toBe("");
  });

  it("stops the next step when the brain dies, without the scripted fallback", async () => {
    const errors: unknown[] = [];
    const fallback = vi.fn(() => "scripted reply");
    const handler = createBrainAssistant({
      engine: engineOf(["half a sentence"], { failAt: 0 }),
      fallback,
      onError: (error) => errors.push(error),
    });

    expect(await collect(handler, context({ transcript: GUIDE_QUESTION, data: { code: CODE } }))).toBe("");
    expect(errors).toHaveLength(1);
    expect(fallback).not.toHaveBeenCalled();
  });

  it("leaves ordinary chat unvalidated", async () => {
    const engine = scriptedEngine("Here is one idea: add a guard. It prevents zero.");
    const handler = createBrainAssistant({ engine, fallback: () => "scripted reply" });

    expect(await collect(handler, context({ transcript: "explain this" }))).toBe(
      "Here is one idea: add a guard. It prevents zero.",
    );
    expect(engine.prompts).toHaveLength(1);
  });

  it("streams the brain's tokens through to the turn", async () => {
    let ready = 0;
    const handler = createBrainAssistant({
      engine: engineOf(["It ", "adds ", "the scores."]),
      fallback: () => "scripted reply",
      onReady: () => {
        ready += 1;
      },
    });

    expect(await collect(handler, context())).toBe("It adds the scores.");
    expect(ready).toBe(1);
  });

  it("falls back to the scripted reply when the brain dies before speaking", async () => {
    const errors: unknown[] = [];
    const handler = createBrainAssistant({
      engine: engineOf(["", "It adds the scores."], { failAt: 0 }),
      fallback: () => "scripted reply",
      onError: (error) => errors.push(error),
    });

    expect(await collect(handler, context())).toBe("scripted reply");
    expect(errors).toHaveLength(1);
  });

  it("does not repeat the reply when the brain dies mid-sentence", async () => {
    let ready = 0;
    const handler = createBrainAssistant({
      engine: engineOf(["It ", "adds", " the scores."], { failAt: 2 }),
      fallback: () => "scripted reply",
      onReady: () => {
        ready += 1;
      },
    });

    expect(await collect(handler, context())).toBe("It adds");
    // A truncated answer is not a success; the picker must keep saying it failed.
    expect(ready).toBe(0);
  });

  it("falls back when the brain only says whitespace", async () => {
    const handler = createBrainAssistant({
      engine: engineOf([" ", "\n"]),
      fallback: () => "scripted reply",
    });

    expect(await collect(handler, context())).toBe("scripted reply");
  });

  it("stops when the turn is aborted, and does not fall back", async () => {
    const controller = new AbortController();
    const engine: BrainEngine = {
      name: "fake",
      async *stream() {
        yield "one ";
        controller.abort();
        yield "two";
      },
    };
    const handler = createBrainAssistant({ engine, fallback: () => "scripted reply" });

    expect(await collect(handler, context({ signal: controller.signal }))).toBe("one ");
  });
});

describe("superlight brain", () => {
  it("loads once and streams the model's tokens", async () => {
    const statuses: BrainStatus[] = [];
    const load = vi.fn(async () => writingPipeline(["It ", "works."]));
    const brain = createSuperlightBrain({ load, onStatus: (status) => statuses.push(status) });

    const chunks: string[] = [];
    for await (const chunk of brain.stream([], undefined)) chunks.push(chunk);

    expect(chunks.join("")).toBe("It works.");
    expect(load).toHaveBeenCalledTimes(1);
    expect(statuses.at(-1)).toEqual({ state: "ready" });
  });

  it("reuses the loaded weights across turns", async () => {
    const load = vi.fn(async () => writingPipeline(["ok"]));
    const brain = createSuperlightBrain({ load });

    await drain(brain);
    await drain(brain);

    expect(load).toHaveBeenCalledTimes(1);
  });

  it("uses the output when a pipeline doesn't write through its streamer", async () => {
    const brain = createSuperlightBrain({
      load: async () => writingPipeline(["Assistant: It adds.<|im_end|>"], false),
    });

    const chunks: string[] = [];
    for await (const chunk of brain.stream([], undefined)) chunks.push(chunk);

    expect(chunks.join("")).toBe("It adds.");
  });

  it("reports a failed load, then retries on the next turn", async () => {
    const statuses: BrainStatus[] = [];
    const load = vi
      .fn()
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce(writingPipeline(["back online"]));
    const brain = createSuperlightBrain({ load, onStatus: (status) => statuses.push(status) });

    await expect(drain(brain)).rejects.toThrow("offline");
    expect(statuses.at(-1)).toEqual({ state: "error", message: "offline" });

    expect(await drain(brain)).toBe("back online");
    expect(load).toHaveBeenCalledTimes(2);
    expect(statuses.at(-1)).toEqual({ state: "ready" });
  });

  it("stops streaming when the turn is aborted", async () => {
    const controller = new AbortController();
    const brain = createSuperlightBrain({
      load: async () => writingPipeline(["one ", "two ", "three"]),
    });

    const chunks: string[] = [];
    for await (const chunk of brain.stream([], controller.signal)) {
      chunks.push(chunk);
      if (chunks.length === 2) controller.abort();
    }

    expect(chunks).toEqual(["one ", "two "]);
  });

  it("returns promptly when a silent turn is aborted", async () => {
    const controller = new AbortController();
    const brain = createSuperlightBrain({
      load: async () => ({
        tokenizer: {},
        Streamer: FakeStreamer as unknown as BrainPipeline["Streamer"],
        invoke: () => new Promise(() => {}),
      }),
    });

    const waiting = brain.stream([], controller.signal)[Symbol.asyncIterator]().next();
    controller.abort();
    const result = await Promise.race([
      waiting,
      new Promise((resolve) => setTimeout(() => resolve("timeout"), 500)),
    ]);

    expect(result).toEqual({ done: true, value: undefined });
  });
});
