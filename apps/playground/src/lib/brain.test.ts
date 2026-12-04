import { describe, expect, it, vi } from "vitest";
import type { AssistantContext, AssistantHandler, ChatTurn } from "@lyra/voice";
import {
  brainMessages,
  cleanBrainReply,
  cleanSpeechRepair,
  createBrainAssistant,
  createSpeechRepairer,
  createSuperlightBrain,
  repairMessages,
  type BrainEngine,
  type BrainPipeline,
  type BrainStatus,
} from "./brain";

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
});

describe("brain assistant", () => {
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
});
