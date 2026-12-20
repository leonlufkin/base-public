import { useSyncExternalStore } from "react";

const STORAGE_KEY = "t3code:speech-preferences:v1";
const CHANGE_EVENT = "t3code:speech-preferences-changed";

export interface SpeechPreferences {
  readonly autoSpeakOnDictation: boolean;
  readonly voice: string | null;
}

const DEFAULT_PREFERENCES: SpeechPreferences = {
  autoSpeakOnDictation: true,
  voice: null,
};

let cachedRaw: string | null | undefined;
let cachedValue: SpeechPreferences = DEFAULT_PREFERENCES;

function parsePreferences(raw: string | null): SpeechPreferences {
  if (!raw) return DEFAULT_PREFERENCES;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (typeof parsed !== "object" || parsed === null) return DEFAULT_PREFERENCES;
    const record = parsed as Record<string, unknown>;
    const autoSpeakOnDictation =
      typeof record.autoSpeakOnDictation === "boolean"
        ? record.autoSpeakOnDictation
        : DEFAULT_PREFERENCES.autoSpeakOnDictation;
    const voice =
      typeof record.voice === "string" && record.voice.trim().length > 0
        ? record.voice.trim()
        : null;
    return { autoSpeakOnDictation, voice };
  } catch {
    return DEFAULT_PREFERENCES;
  }
}

export function getSpeechPreferences(): SpeechPreferences {
  if (typeof window === "undefined") return DEFAULT_PREFERENCES;
  let raw: string | null = null;
  try {
    raw = window.localStorage.getItem(STORAGE_KEY);
  } catch {
    return DEFAULT_PREFERENCES;
  }
  if (raw === cachedRaw) return cachedValue;
  cachedRaw = raw;
  cachedValue = parsePreferences(raw);
  return cachedValue;
}

export function setSpeechPreferences(patch: Partial<SpeechPreferences>): SpeechPreferences {
  const current = getSpeechPreferences();
  const next: SpeechPreferences = {
    autoSpeakOnDictation: patch.autoSpeakOnDictation ?? current.autoSpeakOnDictation,
    voice: patch.voice !== undefined ? patch.voice?.trim() || null : current.voice,
  };
  if (typeof window !== "undefined") {
    const serialized = JSON.stringify(next);
    cachedRaw = serialized;
    cachedValue = next;
    try {
      window.localStorage.setItem(STORAGE_KEY, serialized);
    } catch {
      // Ignore storage quota / privacy mode errors.
    }
    window.dispatchEvent(new Event(CHANGE_EVENT));
  }
  return next;
}

function subscribe(listener: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  const onStorage = (event: StorageEvent) => {
    if (event.key === null || event.key === STORAGE_KEY) {
      listener();
    }
  };
  window.addEventListener(CHANGE_EVENT, listener);
  window.addEventListener("storage", onStorage);
  return () => {
    window.removeEventListener(CHANGE_EVENT, listener);
    window.removeEventListener("storage", onStorage);
  };
}

export function useSpeechPreferences(): readonly [
  SpeechPreferences,
  (patch: Partial<SpeechPreferences>) => void,
] {
  const preferences = useSyncExternalStore(
    subscribe,
    getSpeechPreferences,
    () => DEFAULT_PREFERENCES,
  );
  return [preferences, (patch) => void setSpeechPreferences(patch)] as const;
}
