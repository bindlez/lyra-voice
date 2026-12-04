import type { ListeningMode, StorageLike, VoiceSettings } from "../types";

export const DEFAULT_SETTINGS: VoiceSettings = {
  mode: "hands-free",
  lang: "en-US",
  rate: 1,
  pitch: 1,
  volume: 1,
  voiceId: "",
  speakReplies: true,
  bargeIn: true,
  sensitivity: 0.55,
  dictationMode: false,
};

const MODES: ListeningMode[] = ["hold", "hands-free", "wake"];
const STORAGE_KEY = "lyra-voice:settings";

export interface SettingsStore {
  /** The current (cached) settings object. Identity changes on every update. */
  all(): VoiceSettings;
  get<K extends keyof VoiceSettings>(key: K): VoiceSettings[K];
  set<K extends keyof VoiceSettings>(key: K, value: VoiceSettings[K]): void;
  update(patch: Partial<VoiceSettings>): void;
  reset(): void;
  subscribe(listener: () => void): () => void;
  readonly version: number;
}

function resolveStorage(storage: StorageLike | null | undefined): StorageLike | null {
  if (storage === null) return null;
  if (storage) return storage;
  try {
    if (typeof localStorage !== "undefined") return localStorage;
  } catch {
    // Private mode / blocked storage.
  }
  return null;
}

function clamp(value: number, min: number, max: number, fallback: number): number {
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.min(max, Math.max(min, number));
}

function sanitize(candidate: Partial<VoiceSettings>, base: VoiceSettings): VoiceSettings {
  const mode = MODES.includes(candidate.mode as ListeningMode) ? (candidate.mode as ListeningMode) : base.mode;
  return {
    mode,
    lang: typeof candidate.lang === "string" && candidate.lang ? candidate.lang : base.lang,
    rate: clamp(candidate.rate ?? base.rate, 0.5, 3, base.rate),
    pitch: clamp(candidate.pitch ?? base.pitch, 0, 2, base.pitch),
    volume: clamp(candidate.volume ?? base.volume, 0, 1, base.volume),
    voiceId: typeof candidate.voiceId === "string" ? candidate.voiceId : base.voiceId,
    speakReplies: typeof candidate.speakReplies === "boolean" ? candidate.speakReplies : base.speakReplies,
    bargeIn: typeof candidate.bargeIn === "boolean" ? candidate.bargeIn : base.bargeIn,
    sensitivity: clamp(candidate.sensitivity ?? base.sensitivity, 0, 1, base.sensitivity),
    dictationMode:
      typeof candidate.dictationMode === "boolean" ? candidate.dictationMode : base.dictationMode,
  };
}

/**
 * Persisted preferences. Values are validated and clamped on the way in, so a
 * corrupted localStorage entry can't put the session into a weird state.
 */
export function createSettingsStore(
  options: { key?: string; defaults?: Partial<VoiceSettings>; storage?: StorageLike | null } = {},
): SettingsStore {
  const key = options.key ?? STORAGE_KEY;
  const storage = resolveStorage(options.storage);
  const base: VoiceSettings = sanitize({ ...DEFAULT_SETTINGS, ...options.defaults }, DEFAULT_SETTINGS);

  let snapshot: VoiceSettings = base;
  if (storage) {
    try {
      const stored = storage.getItem(key);
      if (stored) snapshot = sanitize({ ...base, ...(JSON.parse(stored) as Partial<VoiceSettings>) }, base);
    } catch {
      // Ignore corrupt settings.
    }
  }

  let version = 0;
  const listeners = new Set<() => void>();

  const persist = () => {
    if (!storage) return;
    try {
      storage.setItem(key, JSON.stringify(snapshot));
    } catch {
      // Quota or private mode: settings still work for this session.
    }
  };

  const commit = (next: VoiceSettings) => {
    snapshot = next;
    version += 1;
    persist();
    for (const listener of [...listeners]) {
      try {
        listener();
      } catch {
        // A broken subscriber shouldn't break settings.
      }
    }
  };

  return {
    all: () => snapshot,
    get: (settingKey) => snapshot[settingKey],
    set(settingKey, value) {
      if (snapshot[settingKey] === value) return;
      commit(sanitize({ ...snapshot, [settingKey]: value }, snapshot));
    },
    update(patch) {
      commit(sanitize({ ...snapshot, ...patch }, snapshot));
    },
    reset() {
      commit(base);
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    get version() {
      return version;
    },
  };
}
