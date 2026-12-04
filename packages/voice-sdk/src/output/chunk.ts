/**
 * Streaming text -> speakable sentences.
 *
 * Assistants stream tokens; speech needs whole sentences. This buffers the stream
 * and releases each sentence as soon as it is complete, so the voice starts
 * talking while the model is still writing.
 */

const MAX_LENGTH = 240;

function countOccurrences(text: string, needle: string): number {
  let count = 0;
  let index = 0;
  for (;;) {
    const found = text.indexOf(needle, index);
    if (found === -1) return count;
    count += 1;
    index = found + needle.length;
  }
}

/** Split a long sentence at word boundaries. */
export function splitLong(text: string, maxLength = MAX_LENGTH): string[] {
  const trimmed = text.trim();
  if (!trimmed) return [];
  if (trimmed.length <= maxLength) return [trimmed];

  const words = trimmed.split(/\s+/);
  const chunks: string[] = [];
  let current = "";
  for (const word of words) {
    if (current && current.length + 1 + word.length > maxLength) {
      chunks.push(current);
      current = word;
    } else {
      current = current ? `${current} ${word}` : word;
    }
  }
  if (current) chunks.push(current);
  return chunks;
}

export class SentenceStream {
  private buffer = "";
  private heldFence = "";

  constructor(private maxLength = MAX_LENGTH) {}

  push(chunk: string): string[] {
    this.buffer += this.heldFence + chunk;
    this.heldFence = "";

    // A complete fenced code block is announced, not recited.
    this.buffer = this.buffer.replace(/```[\s\S]*?```/g, " code block. ");

    // Never speak half a code block while it is still streaming.
    const fences = countOccurrences(this.buffer, "```");
    if (fences % 2 === 1) {
      const at = this.buffer.lastIndexOf("```");
      this.heldFence = this.buffer.slice(at);
      this.buffer = this.buffer.slice(0, at);
    }

    const out: string[] = [];
    for (;;) {
      const cut = this.findCut();
      if (cut <= 0) break;
      const sentence = this.buffer.slice(0, cut).trim();
      this.buffer = this.buffer.slice(cut).replace(/^\s+/, "");
      if (sentence) out.push(sentence);
    }
    return out;
  }

  flush(): string[] {
    if (this.heldFence) {
      this.buffer += ` ${this.heldFence}`;
      this.heldFence = "";
    }
    const rest = this.buffer.trim();
    this.buffer = "";
    return splitLong(rest, this.maxLength);
  }

  private findCut(): number {
    if (!this.buffer) return -1;

    if (this.buffer.length > this.maxLength) {
      const window = this.buffer.slice(0, this.maxLength);
      const lastSpace = window.lastIndexOf(" ");
      if (lastSpace > 0) return lastSpace;
      return this.maxLength;
    }

    for (let index = 0; index < this.buffer.length; index += 1) {
      const character = this.buffer[index]!;
      const next = this.buffer[index + 1];

      if (character === "\n") return index + 1;
      if (character !== "." && character !== "!" && character !== "?" && character !== "\u2026") continue;
      if (next !== undefined && !/\s/.test(next)) continue;
      // Don't split decimals ("3.14") or abbreviations with a trailing digit.
      if (character === "." && /\d/.test(this.buffer[index - 1] ?? "") && /\d/.test(next ?? "")) continue;
      return index + 1;
    }
    return -1;
  }
}

/** Whole-string convenience wrapper. */
export function splitIntoChunks(text: string, maxLength = MAX_LENGTH): string[] {
  const stream = new SentenceStream(maxLength);
  return [...stream.push(text), ...stream.flush()];
}
