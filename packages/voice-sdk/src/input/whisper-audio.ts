/**
 * The maths behind the Whisper adapter, kept free of browser APIs so it can be
 * unit-tested in Node: resampling to the 16 kHz Whisper wants, splitting a live
 * stream into utterances, and cleaning the model's output.
 */

/** Whisper always expects mono float audio at 16 kHz. */
export const WHISPER_SAMPLE_RATE = 16_000;

/**
 * Resample mono float audio to 16 kHz with linear interpolation.
 *
 * The microphone hands back whatever rate the audio device uses (usually 44.1 or
 * 48 kHz); Whisper's feature extractor expects 16 kHz. Use this for a complete
 * clip; for a live stream use `StreamResampler`, which keeps the boundary state
 * that made separately-resampled chunks sound like a click every 85 ms.
 *
 * This helper itself is one push of a fresh `StreamResampler`; calling it once
 * per live chunk still restarts the interpolation. That is the distinction, not
 * a second resampling implementation.
 */
export function resampleTo16k(input: Float32Array, sampleRate: number): Float32Array {
  if (sampleRate === WHISPER_SAMPLE_RATE || input.length === 0 || !Number.isFinite(sampleRate) || sampleRate <= 0) {
    return input;
  }
  const output = new StreamResampler(sampleRate).push(input);
  // A finite clip shorter than one output step keeps its first sample rather
  // than disappearing; a live stream gets it from the following chunk.
  return output.length === 0 ? new Float32Array([input[0]!]) : output;
}

/**
 * Continuous 16 kHz resampler for a live stream.
 *
 * Feeding each live chunk through a fresh one-shot resampler restarts its
 * interpolation. A microphone delivers 4096-frame chunks, so restarting sends
 * Whisper a small discontinuity ~12 times a second. On a real LibriSpeech clip
 * that measured 29.4% WER through the adapter versus 5.9% for the same audio
 * resampled in one pass; carrying one sample and the fractional phase across
 * calls here brought the adapter back to 5.9%.
 *
 * `push` returns only whole 16 kHz samples. The next output sample that would
 * need a sample from the following chunk is deferred, so no chunk boundary is
 * ever interpolated against the last sample of the wrong chunk. A finite stream
 * therefore leaves its final fractional sample (or two at 8 kHz) for a next
 * chunk that never comes; live microphone audio is unaffected.
 */
export class StreamResampler {
  private readonly step: number;
  private previous = 0;
  private phase = 0;
  private primed = false;

  constructor(readonly sourceRate: number) {
    this.step = sourceRate > 0 ? sourceRate / WHISPER_SAMPLE_RATE : 1;
  }

  push(chunk: Float32Array): Float32Array {
    if (
      chunk.length === 0 ||
      this.sourceRate === WHISPER_SAMPLE_RATE ||
      !Number.isFinite(this.sourceRate) ||
      this.sourceRate <= 0
    ) {
      return chunk;
    }

    if (!this.primed) {
      this.primed = true;
      // The first output is the chunk's first sample; treating it as the sample
      // before the chunk keeps the phase arithmetic the same for every call.
      this.previous = chunk[0]!;
      this.phase = 1;
    }

    const segment = new Float32Array(chunk.length + 1);
    segment[0] = this.previous;
    segment.set(chunk, 1);

    const count = this.phase < chunk.length ? Math.ceil((chunk.length - this.phase) / this.step) : 0;
    const output = new Float32Array(count);
    let local = this.phase;
    for (let index = 0; index < count; index += 1) {
      const lower = Math.floor(local);
      const fraction = local - lower;
      const first = segment[lower] ?? 0;
      const second = segment[lower + 1] ?? first;
      output[index] = first + (second - first) * fraction;
      local += this.step;
    }

    this.phase = local - chunk.length;
    this.previous = chunk[chunk.length - 1]!;
    return output;
  }
}

/** Whisper can emit control tokens (and a leading space); neither belongs in a command. */
export function cleanWhisperText(text: string): string {
  return text
    .replace(/<\|[^|]*\|>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export interface SegmenterOptions {
  /** Silence after the last voiced frame that closes an utterance. Default 900 ms. */
  silenceMs?: number;
  /** How often live text is produced while someone is talking. Default 900 ms. */
  partialMs?: number;
  /** Hard cap on one utterance, so a monologue still gets transcribed. Default 18 s. */
  maxUtteranceMs?: number;
  /** Audio kept from before speech starts, so the first word isn't clipped. Default 400 ms. */
  prerollMs?: number;
}

export interface SegmenterOutput {
  /** Audio for a live, still-changeable transcript. */
  partial?: Float32Array;
  /** Audio for a finished utterance; the buffer has been reset. */
  final?: Float32Array;
}

/**
 * Turns a stream of small audio frames into "transcribe this" decisions.
 *
 * While nobody is talking it only keeps a short pre-roll, then a voiced frame opens
 * an utterance. The utterance is snapshotted every `partialMs` for live text and
 * closed by `silenceMs` of quiet (or the hard cap).
 */
export class UtteranceSegmenter {
  private readonly silenceMs: number;
  private partialMs: number;
  private readonly maxUtteranceMs: number;
  private readonly prerollSamples: number;

  private chunks: Float32Array[] = [];
  private length = 0;
  private startedAt: number | null = null;
  private voicedAt = 0;
  private partialAt = 0;

  constructor(
    private readonly sampleRate: number = WHISPER_SAMPLE_RATE,
    options: SegmenterOptions = {},
  ) {
    this.silenceMs = options.silenceMs ?? 900;
    this.partialMs = options.partialMs ?? 900;
    this.maxUtteranceMs = options.maxUtteranceMs ?? 18_000;
    this.prerollSamples = Math.round((options.prerollMs ?? 400) / 1000 * sampleRate);
  }

  /** How much audio is buffered, in milliseconds. */
  get pendingMs(): number {
    return this.sampleRate > 0 ? (this.length / this.sampleRate) * 1000 : 0;
  }

  /**
   * Turn live text on or off after the segmenter exists. The adapter only knows
   * whether capture is a lossless worklet after `start` resolves; `Infinity`
   * disables partials on the ScriptProcessor fallback, where inference can drop
   * capture blocks.
   */
  setPartialInterval(partialMs: number): void {
    this.partialMs = partialMs;
    this.partialAt = this.voicedAt;
  }

  push(chunk: Float32Array, now: number, voiced: boolean): SegmenterOutput | null {
    if (chunk.length) {
      this.chunks.push(chunk);
      this.length += chunk.length;
    }

    if (voiced) {
      this.voicedAt = now;
      if (this.startedAt === null) {
        this.startedAt = now;
        this.partialAt = now;
      }
    }

    if (this.startedAt === null) {
      this.trimPreroll();
      return null;
    }

    if (now - this.voicedAt >= this.silenceMs || now - this.startedAt >= this.maxUtteranceMs) {
      return { final: this.take() };
    }

    if (now - this.partialAt >= this.partialMs && this.pendingMs >= 320) {
      this.partialAt = now;
      return { partial: this.snapshot() };
    }

    return null;
  }

  /**
   * Close whatever is buffered. Returns null when there is not enough audio to be
   * speech (a stray click, or a press with no talking).
   */
  flush(): Float32Array | null {
    const enough = this.startedAt !== null || this.pendingMs >= 400;
    const audio = enough ? this.snapshot() : null;
    this.reset();
    return audio;
  }

  reset(): void {
    this.chunks = [];
    this.length = 0;
    this.startedAt = null;
    this.voicedAt = 0;
    this.partialAt = 0;
  }

  private trimPreroll(): void {
    while (this.chunks.length > 1 && this.length - this.chunks[0]!.length >= this.prerollSamples) {
      this.length -= this.chunks.shift()!.length;
    }
  }

  private snapshot(): Float32Array {
    const audio = new Float32Array(this.length);
    let offset = 0;
    for (const chunk of this.chunks) {
      audio.set(chunk, offset);
      offset += chunk.length;
    }
    return audio;
  }

  private take(): Float32Array {
    const audio = this.snapshot();
    this.reset();
    return audio;
  }
}
