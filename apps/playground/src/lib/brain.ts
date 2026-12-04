/**
 * The playground's local brain: SmolLM2 135M through Transformers.js.
 *
 * It is the only assistant. The model interprets ambiguous speech ("renaim to-tal
 * too sum"), reviews the file, and names the next step. The deterministic surgical
 * parser stays as the execution layer, so the model never has to be trusted with
 * raw offsets.
 *
 * Loading is lazy: the first question, ambiguous edit or guide turn downloads the
 * quantised weights. A dead brain falls back to the scripted responder so it never
 * takes the voice down with it.
 */

import type { AssistantContext, AssistantHandler } from "@lyra/voice";

/** About 110–130 MB quantised. The instruct sibling of the 360M model, 2.7× smaller. */
export const DEFAULT_BRAIN_MODEL = "HuggingFaceTB/SmolLM2-135M-Instruct";

/** Pinned: a CDN release should never change under a shipped app. */
const TRANSFORMERS_VERSION = "3.7.6";
const TRANSFORMERS_CDN = `https://cdn.jsdelivr.net/npm/@huggingface/transformers@${TRANSFORMERS_VERSION}`;
const TRANSFORMERS_ASSETS = `${TRANSFORMERS_CDN}/dist/`;

export type BrainState = "idle" | "loading" | "ready" | "error";

export interface BrainStatus {
  state: BrainState;
  message?: string;
}

export interface BrainMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

/** Bound the prompt: short context is both faster and easier for a 135M model. */
const MAX_CODE_CHARS = 1_200;
const MAX_HISTORY_TURNS = 4;

export function brainMessages(context: AssistantContext): BrainMessage[] {
  const code = typeof context.data.code === "string" ? context.data.code.trim() : "";
  const clipped = code.length > MAX_CODE_CHARS ? `${code.slice(0, MAX_CODE_CHARS)}\n… (truncated)` : code;

  // A tiny model attends to the current turn far better than to a long system
  // message, so the file travels with the question rather than above it.
  const messages: BrainMessage[] = [
    {
      role: "system",
      content: [
        "You are Lyra, the coding lead inside a JavaScript code playground.",
        "Answer in at most two spoken sentences.",
        "Say what the code does and name one concrete next edit.",
        "No markdown, lists or code blocks.",
        "Use only the file and the conversation; if the answer isn't there, say so.",
      ].join(" "),
    },
  ];
  for (const turn of context.history.slice(-MAX_HISTORY_TURNS)) {
    if (turn.text) messages.push({ role: turn.role, content: turn.text });
  }
  messages.push({
    role: "user",
    content: clipped
      ? `The file in the editor is:\n\n${clipped}\n\nQuestion: ${context.transcript}`
      : context.transcript,
  });
  return messages;
}

/** Chat tokens, markdown labels and a continued dialogue are never spoken. */
export function cleanBrainReply(text: string): string {
  return text
    .replace(/<\|[^|]*\|>/g, " ")
    .replace(/<\/?s>/g, " ")
    .replace(/\[\/?INST\]/g, " ")
    .split(/\n\s*(?:user|human)\s*[:：]/i)[0]!
    .split(/\n\s*(?:assistant|lyra)\s*[:：]/i)[0]!
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^(?:assistant|lyra)\s*[:：]\s*/i, "");
}

/** A small window around the caret: enough context to repair a line, not the file. */
export function nearbyCode(code: string, line: number, radius = 12): string {
  const lines = code.split("\n");
  if (!lines.length) return "";
  const safeLine = Math.max(1, Math.min(lines.length, Math.round(line)));
  const start = Math.max(0, safeLine - 1 - radius);
  const end = Math.min(lines.length, safeLine + radius);
  return lines
    .slice(start, end)
    .map((text, index) => `${start + index + 1}| ${text}`)
    .join("\n");
}

/**
 * Speech-to-text is the weak link, not the intent. Give the model the words it
 * heard and a little surrounding code, and ask for the corrected code or edit.
 * Examples are deliberate: a 135M model learns the output shape from them.
 */
export function repairMessages(transcript: string, code: string, line: number): BrainMessage[] {
  const nearby = nearbyCode(code, line);
  return [
    {
      role: "system",
      content: [
        "You fix speech-to-text mistakes for a JavaScript editor.",
        "Return only the corrected code or editor instruction, with no explanation.",
        "Fix coding words by sound: con -> const; faction -> function; council -> console;",
        "lawg -> log; prentices -> parentheses; equals -> =; semicolon -> ;.",
        "Heard: replace line five with let total equals one hundred semicolon",
        "Corrected: replace line 5 with let total = 100;",
        "Heard: renaim to-tal too sum",
        "Corrected: rename total to sum",
        "Heard: make a function that adds two numbers",
        "Corrected: function add(a, b) { return a + b; }",
      ].join("\n"),
    },
    {
      role: "user",
      content: `Near line ${line}:\n${nearby || "(empty file)"}\n\nHeard: “${transcript}”\nCorrected:`,
    },
  ];
}

/** Strip labels, fences and a continued dialogue from a repair response. */
export function cleanSpeechRepair(text: string): string {
  let cleaned = text
    .replace(/<\|[^|]*\|>/g, " ")
    .replace(/<\/?s>/g, " ")
    .replace(/\[\/?INST\]/g, " ")
    .replace(/\r/g, "")
    .trim();

  let previous = "";
  while (previous !== cleaned) {
    previous = cleaned;
    cleaned = cleaned
      .replace(/^[\s\S]*?\bcorrected(?:\s+(?:code|instruction|line))?\s*[:：]\s*/i, "")
      .trim();
  }
  cleaned = cleaned.replace(/^```[^\n]*\n?/i, "").replace(/\n?```\s*$/i, "");
  cleaned = cleaned.replace(/^(?:sure|okay|ok|here(?:'s| is)[^\n:]*)[,:]\s*/i, "");
  cleaned = cleaned.split(/\n\s*(?:user|human|assistant|lyra)\s*[:：]/i)[0]!.trim();

  const quote = cleaned[0];
  if ((quote === '"' || quote === "'") && cleaned.endsWith(quote)) {
    cleaned = cleaned.slice(1, -1).trim();
  }
  return cleaned.slice(0, 600).trim();
}

export interface BrainPipeline {
  tokenizer: unknown;
  invoke: (messages: BrainMessage[], options: Record<string, unknown>) => Promise<unknown>;
  Streamer: new (
    tokenizer: unknown,
    options: {
      skip_prompt?: boolean;
      skip_special_tokens?: boolean;
      callback_function?: (text: string) => void;
    },
  ) => unknown;
}

/** Injectable so the engine can be tested without the model download. */
export type BrainLoader = () => Promise<BrainPipeline>;

export interface BrainStreamOptions {
  /** Cap the answer. Repairs need far fewer tokens than a spoken review. */
  maxNewTokens?: number;
  doSample?: boolean;
  temperature?: number;
}

export interface BrainEngine {
  readonly name: string;
  /** Yield text as the model writes it; aborting `signal` stops the turn. */
  stream(
    messages: BrainMessage[],
    signal?: AbortSignal,
    options?: BrainStreamOptions,
  ): AsyncIterable<string>;
}

export interface SpeechRepairer {
  /** Correct a spoken edit against the nearby code; falls back to the input. */
  repair(transcript: string, code: string, line: number, signal?: AbortSignal): Promise<string>;
}

/** Deterministic decoding: a repair should not get creative with identifiers. */
export function createSpeechRepairer(engine: BrainEngine): SpeechRepairer {
  return {
    async repair(transcript, code, line, signal) {
      let output = "";
      for await (const chunk of engine.stream(repairMessages(transcript, code, line), signal, {
        maxNewTokens: 72,
        doSample: false,
        temperature: 0,
      })) {
        output += chunk;
      }
      return cleanSpeechRepair(output) || transcript;
    },
  };
}

interface TransformersModule {
  pipeline?: (task: string, model: string, options?: Record<string, unknown>) => Promise<unknown>;
  TextStreamer?: new (tokenizer: unknown, options: Record<string, unknown>) => unknown;
  env?: {
    backends?: {
      onnx?: { wasm?: { wasmPaths?: string | Record<string, string> } };
    };
  };
}

interface ProgressEventLike {
  status?: string;
}

async function pickDevice(): Promise<"webgpu" | "wasm"> {
  if (typeof navigator === "undefined") return "wasm";
  const gpu = (navigator as Navigator & { gpu?: { requestAdapter(): Promise<unknown | null> } }).gpu;
  if (!gpu) return "wasm";
  try {
    return (await gpu.requestAdapter()) ? "webgpu" : "wasm";
  } catch {
    return "wasm";
  }
}

function generatedText(output: unknown): string {
  const first = Array.isArray(output) ? output[0] : output;
  if (!first || typeof first !== "object") return "";
  const text = (first as { generated_text?: unknown }).generated_text;
  if (typeof text === "string") return text;
  if (Array.isArray(text)) {
    const last = text[text.length - 1] as { content?: unknown } | undefined;
    if (last && typeof last.content === "string") return last.content;
  }
  return "";
}

async function loadFromCdn(
  model: string,
  onStatus: (status: BrainStatus) => void,
): Promise<BrainPipeline> {
  const module = (await import(/* @vite-ignore */ TRANSFORMERS_CDN)) as TransformersModule;
  const build = module.pipeline;
  const Streamer = module.TextStreamer;
  if (typeof build !== "function" || typeof Streamer !== "function") {
    throw new Error("Transformers.js loaded, but it did not export text generation.");
  }
  // The browser bundle asks for its runtime next to itself; the .wasm files ship
  // in dist/. Point at them explicitly rather than trusting the bundle path.
  if (module.env?.backends?.onnx?.wasm) {
    module.env.backends.onnx.wasm.wasmPaths = TRANSFORMERS_ASSETS;
  }

  // Several files download in sequence and each reports its own percentage, so a
  // number would jump between them. Say it once instead.
  let announced = false;
  const device = await pickDevice();
  const create = (target: "webgpu" | "wasm") =>
    build("text-generation", model, {
      device: target,
      // WebGPU runs fp16 activations, so 4-bit weights stay small on a tiny GPU.
      // WASM uses the uint8 ONNX file: ~131 MB, versus ~262 MB for q8.
      dtype: target === "webgpu" ? "q4f16" : "uint8",
      progress_callback: (event: ProgressEventLike) => {
        if (event.status !== "progress" || announced) return;
        announced = true;
        onStatus({
          state: "loading",
          message: `Downloading the local model (~${target === "webgpu" ? "110" : "130"} MB) — first run only…`,
        });
      },
    });

  let pipe: { tokenizer?: unknown };
  try {
    pipe = (await create(device)) as { tokenizer?: unknown };
  } catch (error) {
    // WebGPU is uneven across drivers; a slow brain beats no brain.
    if (device !== "webgpu") throw error;
    pipe = (await create("wasm")) as { tokenizer?: unknown };
  }

  const invoke = pipe as unknown as (messages: BrainMessage[], options: Record<string, unknown>) => Promise<unknown>;
  return { tokenizer: pipe.tokenizer, invoke, Streamer: Streamer as BrainPipeline["Streamer"] };
}

export interface SuperlightBrainOptions {
  /** Hugging Face model id. Default `HuggingFaceTB/SmolLM2-135M-Instruct`. */
  model?: string;
  /** Injectable loader — return a text-generation pipeline from your own bundle. */
  load?: BrainLoader;
  /** Loading progress, for the local-AI status pill. */
  onStatus?: (status: BrainStatus) => void;
}

export function createSuperlightBrain(options: SuperlightBrainOptions = {}): BrainEngine {
  const model = options.model ?? DEFAULT_BRAIN_MODEL;
  let completion: BrainPipeline | null = null;
  let loading: Promise<BrainPipeline> | null = null;

  const report = (status: BrainStatus) => options.onStatus?.(status);
  const load = options.load ?? (() => loadFromCdn(model, report));

  const ready = (): Promise<BrainPipeline> => {
    if (completion) return Promise.resolve(completion);
    if (loading) return loading;
    report({ state: "loading", message: "Loading the brain…" });
    loading = Promise.resolve()
      .then(load)
      .then((loaded) => {
        completion = loaded;
        loading = null;
        report({ state: "ready" });
        return loaded;
      })
      .catch((error: unknown) => {
        const reason = error instanceof Error ? error : new Error(String(error));
        loading = null;
        report({ state: "error", message: reason.message });
        throw reason;
      });
    return loading;
  };

  return {
    name: "smollm",
    async *stream(messages, signal, streamOptions) {
      const brain = await ready();
      const queue: string[] = [];
      let wake: (() => void) | null = null;
      let done = false;
      let failed: unknown = null;
      let sawText = false;

      const streamer = new brain.Streamer(brain.tokenizer, {
        skip_prompt: true,
        skip_special_tokens: true,
        callback_function: (text: string) => {
          if (!text) return;
          if (text.trim()) sawText = true;
          queue.push(text);
          wake?.();
          wake = null;
        },
      });

      const running = brain
        .invoke(messages, {
          max_new_tokens: streamOptions?.maxNewTokens ?? 72,
          do_sample: streamOptions?.doSample ?? true,
          // A tiny model drifts into one-word or looping answers at high heat.
          temperature: streamOptions?.temperature ?? 0.4,
          top_p: 0.9,
          repetition_penalty: 1.15,
          no_repeat_ngram_size: 3,
          streamer,
          return_full_text: false,
        })
        .catch((error: unknown) => {
          failed = error;
        })
        .finally(() => {
          done = true;
          wake?.();
          wake = null;
        });

      while (!done || queue.length) {
        if (!queue.length) {
          await new Promise<void>((resolve) => {
            wake = resolve;
          });
          continue;
        }
        if (signal?.aborted) return;
        yield queue.shift()!;
      }

      if (failed) throw failed;
      const output = await running;
      // Some pipelines write through their streamer; if this one didn't, the text
      // is still in the output.
      if (!sawText) {
        const text = cleanBrainReply(generatedText(output));
        if (text) yield text;
      }
    },
  };
}

async function* delegate(fallback: AssistantHandler, context: AssistantContext): AsyncGenerator<string> {
  const produced = await fallback(context);
  if (typeof produced === "string") {
    yield produced;
    return;
  }
  for await (const chunk of produced) {
    if (context.signal.aborted) return;
    yield chunk;
  }
}

export function createBrainAssistant({
  engine,
  fallback,
  onError,
  onReady,
}: {
  engine: BrainEngine;
  fallback: AssistantHandler;
  onError?: (error: unknown) => void;
  /** The brain answered, so a previous failure is no longer the current state. */
  onReady?: () => void;
}): AssistantHandler {
  return async function* (context) {
    let spoke = false;
    let failed = false;
    try {
      for await (const chunk of engine.stream(brainMessages(context), context.signal)) {
        if (context.signal.aborted) return;
        if (!chunk.trim()) {
          // A leading space is not an answer; keep only spacing between words.
          if (spoke) yield chunk;
          continue;
        }
        spoke = true;
        yield chunk;
      }
    } catch (error) {
      // A dead brain shouldn't take the turn with it, but the picker should say so.
      failed = true;
      onError?.(error);
    }
    if (!spoke && !context.signal.aborted) yield* delegate(fallback, context);
    else if (spoke && !failed) onReady?.();
  };
}

