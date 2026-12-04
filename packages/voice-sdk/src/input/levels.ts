/**
 * Loudness maths shared by the level meter and the Whisper gate.
 *
 * Both used to carry their own copy of this, which let the two drift apart: the
 * orb could move while the recogniser still refused to open an utterance.
 */

export function clampSensitivity(value: number): number {
  return Math.min(1, Math.max(0, value));
}

/** Loudness on a 0..1 scale read from RMS dBFS (-55 dB .. -5 dB). */
export function levelOf(chunk: Float32Array): number {
  if (!chunk.length) return 0;
  let sum = 0;
  for (let index = 0; index < chunk.length; index += 1) sum += chunk[index]! * chunk[index]!;
  const rms = Math.sqrt(sum / chunk.length);
  const decibels = 20 * Math.log10(rms + 1e-8);
  return Math.min(1, Math.max(0, (decibels + 55) / 50));
}

/**
 * Quietest level that counts as speech, given the room and the sensitivity setting.
 *
 * The floor matters more than the margin: a quiet microphone still has to open the
 * gate. Sensitivity nudges the margin rather than moving the whole threshold by a
 * third of the scale, which is what kept quiet speakers unheard.
 */
export function voicedThreshold(noiseFloor: number, sensitivity: number): number {
  const margin = 0.05 + (1 - clampSensitivity(sensitivity)) * 0.08;
  return Math.min(0.85, Math.max(0.09, noiseFloor + margin));
}
