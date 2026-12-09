/**
 * Development-only: decode a recorded clip in the browser and push what Whisper
 * hears through the real dictation path.
 *
 * The E2E suites that call `insertDictation` with a string still assume the
 * recogniser got the words right. This closes that gap: the fixture is real
 * audio, decoded by the browser, resampled and transcribed by the same pinned
 * Whisper build the engine picker ships, and only then handed to the gate.
 */

import { resampleTo16k, transcribeWhisperClip } from "@lyra/voice";

export interface FixtureDictation {
  /** What Whisper actually heard — reported by the test that calls this. */
  transcript: string;
  /** True when the gate asked the repair model before applying anything. */
  repaired: boolean;
}

function decodeBase64(base64: string): ArrayBuffer {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes.buffer;
}

/** Whisper wants mono; a stereo fixture would otherwise only use one channel. */
function mixdown(buffer: AudioBuffer): Float32Array {
  if (buffer.numberOfChannels === 1) return buffer.getChannelData(0).slice();
  const mixed = new Float32Array(buffer.length);
  for (let channel = 0; channel < buffer.numberOfChannels; channel += 1) {
    const data = buffer.getChannelData(channel);
    for (let index = 0; index < data.length; index += 1) {
      mixed[index] += data[index]! / buffer.numberOfChannels;
    }
  }
  return mixed;
}

export async function transcribeClip(base64: string): Promise<string> {
  const context = new AudioContext();
  try {
    const decoded = await context.decodeAudioData(decodeBase64(base64));
    const audio = resampleTo16k(mixdown(decoded), decoded.sampleRate);
    return await transcribeWhisperClip(audio);
  } finally {
    void context.close();
  }
}

/**
 * Transcribe the clip, then let the app decide exactly as it does for a
 * microphone turn: gate, repair model if it asks for one, surgical parser.
 */
export async function dictateRecordedClip(
  base64: string,
  dictate: (text: string) => Promise<void>,
  brainState: () => string,
): Promise<FixtureDictation> {
  const transcript = await transcribeClip(base64);
  if (!transcript.trim()) return { transcript, repaired: false };
  const before = brainState();
  await dictate(transcript);
  return { transcript, repaired: brainState() !== before };
}
