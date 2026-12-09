import { describe, expect, it } from "vitest";
import { transcribeWhisperClip } from "../src/input/whisper";

describe("clip transcription", () => {
  it("sends 16 kHz audio through the pipeline and cleans the text", async () => {
    const calls: { audio: Float32Array; options?: Record<string, unknown> }[] = [];
    const text = await transcribeWhisperClip(new Float32Array(16_000), {
      model: "onnx-community/whisper-tiny.en",
      load: async () => async (audio, options) => {
        calls.push({ audio, options });
        return { text: "  <|startoftranscript|> rename total to amount " };
      },
    });

    expect(text).toBe("rename total to amount");
    expect(calls).toHaveLength(1);
    expect(calls[0]!.options).toEqual({ return_timestamps: false });
  });

  it("asks a multilingual model for the requested language", async () => {
    let seen: Record<string, unknown> | undefined;
    await transcribeWhisperClip(new Float32Array(8), {
      model: "onnx-community/whisper-base",
      language: "english",
      load: async () => async (_audio, options) => {
        seen = options;
        return { text: "rename total to amount" };
      },
    });

    expect(seen).toEqual({ return_timestamps: false, task: "transcribe", language: "english" });
  });

  it("does not load a model for an empty clip", async () => {
    let loaded = false;
    const text = await transcribeWhisperClip(new Float32Array(0), {
      load: async () => {
        loaded = true;
        return async () => ({ text: "never" });
      },
    });

    expect(text).toBe("");
    expect(loaded).toBe(false);
  });
});
