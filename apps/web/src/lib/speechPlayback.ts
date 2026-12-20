import type {
  DesktopSpeechEvent,
  DesktopSpeechStatus,
  DesktopSpeechVoice,
} from "@t3tools/contracts";
import { speechSegments } from "@t3tools/shared/speechText";
import { useSyncExternalStore } from "react";
import { readDesktopPrimaryBearerToken } from "../environments/primary/desktopAuth";
import { resolvePrimaryEnvironmentHttpUrl } from "../environments/primary/target";
import { getSpeechPreferences } from "./speechPreferences";

export type SpeechPlaybackPhase = "idle" | "loading" | "speaking";
export type SpeechEngineKind = "zonos3-desktop" | "zonos3-server" | "browser" | null;

export interface SpeechPlaybackSnapshot {
  readonly phase: SpeechPlaybackPhase;
  readonly engine: SpeechEngineKind;
  readonly messageId: string | null;
  readonly error: string | null;
}

export interface SpeechProviderStatus {
  readonly available: boolean;
  readonly engine: "zonos3-desktop" | "zonos3-server" | "browser" | "none";
  readonly model: string | null;
  readonly voices: readonly DesktopSpeechVoice[];
}

const DEFAULT_SAMPLE_RATE = 44_100;
const STATUS_CACHE_MS = 15_000;

let snapshot: SpeechPlaybackSnapshot = {
  phase: "idle",
  engine: null,
  messageId: null,
  error: null,
};

const listeners = new Set<() => void>();

function emitSnapshot(next: SpeechPlaybackSnapshot): void {
  if (
    snapshot.phase === next.phase &&
    snapshot.engine === next.engine &&
    snapshot.messageId === next.messageId &&
    snapshot.error === next.error
  ) {
    return;
  }
  snapshot = next;
  for (const listener of listeners) listener();
}

function subscribePlayback(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getSpeechPlaybackSnapshot(): SpeechPlaybackSnapshot {
  return snapshot;
}

export function useSpeechPlayback(): SpeechPlaybackSnapshot {
  return useSyncExternalStore(
    subscribePlayback,
    getSpeechPlaybackSnapshot,
    getSpeechPlaybackSnapshot,
  );
}

// Active playback session state.
let generation = 0;
let activeAbort: AbortController | null = null;
let activeDesktopRequestId: string | null = null;
let activeDesktopUnsubscribe: (() => void) | null = null;
let activeAudioContext: AudioContext | null = null;
let activeSources = new Set<AudioBufferSourceNode>();
let escapeDetach: (() => void) | null = null;

// Cached desktop status so rapid speaks don't stall on /v2/speakers probes.
let cachedDesktopStatus: { status: DesktopSpeechStatus; fetchedAt: number } | null = null;

function detachEscapeListener(): void {
  escapeDetach?.();
  escapeDetach = null;
}

function attachEscapeListener(): void {
  if (typeof window === "undefined" || escapeDetach !== null) return;
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== "Escape" || event.isComposing) return;
    if (snapshot.phase === "idle") return;
    event.preventDefault();
    stopSpeechPlayback();
  };
  window.addEventListener("keydown", onKeyDown, { capture: true });
  escapeDetach = () => window.removeEventListener("keydown", onKeyDown, { capture: true });
}

function stopAudioNodes(): void {
  for (const source of activeSources) {
    source.onended = null;
    try {
      source.stop();
    } catch {
      // Already stopped.
    }
    try {
      source.disconnect();
    } catch {
      // Ignore disconnect errors.
    }
  }
  activeSources.clear();
  if (activeAudioContext) {
    const ctx = activeAudioContext;
    activeAudioContext = null;
    if (ctx.state !== "closed") {
      void ctx.close().catch(() => undefined);
    }
  }
}

export function stopSpeechPlayback(): void {
  generation += 1;
  detachEscapeListener();
  if (activeAbort) {
    activeAbort.abort();
    activeAbort = null;
  }
  if (activeDesktopUnsubscribe) {
    activeDesktopUnsubscribe();
    activeDesktopUnsubscribe = null;
  }
  if (activeDesktopRequestId !== null) {
    const id = activeDesktopRequestId;
    activeDesktopRequestId = null;
    void window.desktopBridge?.speech?.stop(id).catch(() => undefined);
  }
  stopAudioNodes();
  if (typeof window !== "undefined" && "speechSynthesis" in window) {
    try {
      window.speechSynthesis.cancel();
    } catch {
      // Ignore synthesis cancel errors.
    }
  }
  emitSnapshot({
    phase: "idle",
    engine: null,
    messageId: null,
    error: null,
  });
}

class Pcm16StreamPlayer {
  private context: AudioContext | null = null;
  private nextStartTime = 0;
  private streamDone = false;
  private scheduledAny = false;
  private carryByte: number | null = null;
  private readonly myGeneration: number;
  private readonly engine: "zonos3-desktop" | "zonos3-server";
  private readonly messageId: string | null;

  constructor(
    myGeneration: number,
    engine: "zonos3-desktop" | "zonos3-server",
    messageId: string | null,
  ) {
    this.myGeneration = myGeneration;
    this.engine = engine;
    this.messageId = messageId;
  }

  get hasPlayedAudio(): boolean {
    return this.scheduledAny;
  }

  private ensureContext(sampleRate: number): AudioContext {
    if (this.context && this.context.state !== "closed") {
      return this.context;
    }
    const Ctor =
      typeof window !== "undefined"
        ? (window.AudioContext ??
          (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext)
        : undefined;
    if (!Ctor) {
      throw new Error("Web Audio is unavailable in this environment.");
    }
    const ctx = new Ctor({ sampleRate });
    this.context = ctx;
    activeAudioContext = ctx;
    this.nextStartTime = ctx.currentTime + 0.02;
    if (ctx.state === "suspended") {
      void ctx.resume().catch(() => undefined);
    }
    return ctx;
  }

  enqueuePcm16(bytes: Uint8Array, sampleRate = DEFAULT_SAMPLE_RATE): void {
    if (this.myGeneration !== generation || bytes.byteLength === 0) return;

    let aligned: Uint8Array;
    if (this.carryByte !== null) {
      aligned = new Uint8Array(bytes.byteLength + 1);
      aligned[0] = this.carryByte;
      aligned.set(bytes, 1);
      this.carryByte = null;
    } else {
      aligned = bytes;
    }

    let usableBytes = aligned.byteLength;
    if (usableBytes % 2 === 1) {
      this.carryByte = aligned[usableBytes - 1]!;
      usableBytes -= 1;
    }
    const sampleCount = usableBytes / 2;
    if (sampleCount === 0) return;

    const ctx = this.ensureContext(sampleRate);
    if (ctx.state === "suspended") {
      void ctx.resume().catch(() => undefined);
    }

    const buffer = ctx.createBuffer(1, sampleCount, sampleRate);
    const channel = buffer.getChannelData(0);
    const view = new DataView(aligned.buffer, aligned.byteOffset, usableBytes);
    for (let i = 0; i < sampleCount; i++) {
      channel[i] = view.getInt16(i * 2, true) / 32_768;
    }

    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.connect(ctx.destination);

    const startAt = Math.max(ctx.currentTime + 0.015, this.nextStartTime);
    this.nextStartTime = startAt + buffer.duration;
    this.scheduledAny = true;

    activeSources.add(source);
    if (snapshot.phase !== "speaking" && this.myGeneration === generation) {
      emitSnapshot({
        phase: "speaking",
        engine: this.engine,
        messageId: this.messageId,
        error: null,
      });
    }

    source.onended = () => {
      activeSources.delete(source);
      if (this.myGeneration !== generation) return;
      if (this.streamDone && activeSources.size === 0) {
        this.finish();
      }
    };

    source.start(startAt);
  }

  markStreamDone(): void {
    if (this.myGeneration !== generation) return;
    this.streamDone = true;
    if (activeSources.size === 0) {
      this.finish();
    }
  }

  private finish(): void {
    if (this.myGeneration !== generation) return;
    detachEscapeListener();
    stopAudioNodes();
    emitSnapshot({
      phase: "idle",
      engine: null,
      messageId: null,
      error: null,
    });
  }
}

async function getDesktopSpeechStatusCached(
  forceRefresh = false,
): Promise<DesktopSpeechStatus | null> {
  const bridge = typeof window !== "undefined" ? window.desktopBridge?.speech : undefined;
  if (!bridge) return null;
  if (
    !forceRefresh &&
    cachedDesktopStatus &&
    Date.now() - cachedDesktopStatus.fetchedAt < STATUS_CACHE_MS
  ) {
    return cachedDesktopStatus.status;
  }
  try {
    const status = await bridge.getStatus();
    cachedDesktopStatus = { status, fetchedAt: Date.now() };
    return status;
  } catch {
    return null;
  }
}

async function buildPrimaryServerSpeechHeaders(): Promise<{
  url: (path: string) => string;
  headers: Record<string, string>;
  credentials: RequestCredentials;
} | null> {
  try {
    const baseUrl = resolvePrimaryEnvironmentHttpUrl("/");
    const parsedBase = new URL(baseUrl);
    const sameOriginBrowser =
      typeof window !== "undefined" &&
      window.desktopBridge === undefined &&
      window.location.origin.startsWith("http") &&
      parsedBase.origin === window.location.origin;

    const headers: Record<string, string> = {};
    if (!sameOriginBrowser) {
      const token = await readDesktopPrimaryBearerToken();
      if (token) {
        headers.authorization = `Bearer ${token}`;
      }
    }
    return {
      url: (path: string) => resolvePrimaryEnvironmentHttpUrl(path),
      headers,
      credentials: sameOriginBrowser ? "include" : "omit",
    };
  } catch {
    return null;
  }
}

async function fetchServerSpeechStatus(): Promise<DesktopSpeechStatus | null> {
  const target = await buildPrimaryServerSpeechHeaders();
  if (!target) return null;
  try {
    const response = await fetch(target.url("/api/speech/status"), {
      method: "GET",
      headers: target.headers,
      credentials: target.credentials,
      signal: AbortSignal.timeout(3_000),
    });
    if (!response.ok) return null;
    const json = (await response.json()) as Partial<DesktopSpeechStatus>;
    if (typeof json.available !== "boolean") return null;
    return {
      available: json.available,
      engine: json.engine === "zonos3" ? "zonos3" : "none",
      model: typeof json.model === "string" ? json.model : null,
      voices: Array.isArray(json.voices) ? json.voices : [],
    };
  } catch {
    return null;
  }
}

export async function probeSpeechStatus(forceRefresh = false): Promise<SpeechProviderStatus> {
  const desktopStatus = await getDesktopSpeechStatusCached(forceRefresh);
  if (desktopStatus?.available) {
    return {
      available: true,
      engine: "zonos3-desktop",
      model: desktopStatus.model,
      voices: desktopStatus.voices,
    };
  }

  const serverStatus = await fetchServerSpeechStatus();
  if (serverStatus?.available) {
    return {
      available: true,
      engine: "zonos3-server",
      model: serverStatus.model,
      voices: serverStatus.voices,
    };
  }

  if (typeof window !== "undefined" && "speechSynthesis" in window) {
    const browserVoices = window.speechSynthesis
      .getVoices()
      .slice(0, 20)
      .map((voice) => ({ id: voice.name, label: `${voice.name} (${voice.lang})` }));
    return {
      available: true,
      engine: "browser",
      model: "System Speech Synthesis",
      voices: browserVoices,
    };
  }

  return {
    available: false,
    engine: "none",
    model: null,
    voices: [],
  };
}

async function speakViaDesktopBridge(
  myGeneration: number,
  text: string,
  voice: string | null,
  messageId: string | null,
): Promise<boolean> {
  const bridge = typeof window !== "undefined" ? window.desktopBridge?.speech : undefined;
  if (!bridge) return false;
  const status = await getDesktopSpeechStatusCached(false);
  if (myGeneration !== generation) return true;
  if (!status?.available) return false;

  const requestId =
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? // @effect-diagnostics-next-line cryptoRandomUUID:off
        crypto.randomUUID()
      : `speech-${Date.now()}-${myGeneration}`;
  activeDesktopRequestId = requestId;

  const player = new Pcm16StreamPlayer(myGeneration, "zonos3-desktop", messageId);

  return new Promise<boolean>((resolve) => {
    let settled = false;
    const finish = (handled: boolean) => {
      if (settled) return;
      settled = true;
      if (activeDesktopUnsubscribe) {
        activeDesktopUnsubscribe();
        activeDesktopUnsubscribe = null;
      }
      if (activeDesktopRequestId === requestId) {
        activeDesktopRequestId = null;
      }
      resolve(handled);
    };

    const unsubscribe = bridge.onEvent((event: DesktopSpeechEvent) => {
      if (event.requestId !== requestId || myGeneration !== generation) return;
      if (event.type === "chunk") {
        const bytes =
          event.pcm instanceof Uint8Array
            ? event.pcm
            : new Uint8Array(event.pcm as ArrayBufferLike);
        player.enqueuePcm16(bytes, event.sampleRate);
      } else if (event.type === "done") {
        player.markStreamDone();
        finish(true);
      } else if (event.type === "error") {
        cachedDesktopStatus = null;
        if (player.hasPlayedAudio) {
          player.markStreamDone();
          finish(true);
        } else {
          finish(false);
        }
      }
    });
    activeDesktopUnsubscribe = unsubscribe;

    void bridge.speak({ requestId, text, voice }).catch(() => {
      cachedDesktopStatus = null;
      finish(false);
    });
  });
}

async function speakViaServerHttp(
  myGeneration: number,
  text: string,
  voice: string | null,
  messageId: string | null,
  signal: AbortSignal,
): Promise<boolean> {
  const target = await buildPrimaryServerSpeechHeaders();
  if (!target || myGeneration !== generation) return false;

  let response: Response;
  try {
    response = await fetch(target.url("/api/speech/speak"), {
      method: "POST",
      headers: {
        ...target.headers,
        "content-type": "application/json",
      },
      credentials: target.credentials,
      body: JSON.stringify({ text, voice }),
      signal,
    });
  } catch {
    return false;
  }

  if (myGeneration !== generation) return true;
  if (response.status === 204) {
    emitSnapshot({ phase: "idle", engine: null, messageId: null, error: null });
    detachEscapeListener();
    return true;
  }
  if (!response.ok || !response.body) {
    return false;
  }

  const parsedRate = Number(response.headers.get("x-speech-sample-rate"));
  const sampleRate =
    Number.isFinite(parsedRate) && parsedRate > 0 ? parsedRate : DEFAULT_SAMPLE_RATE;
  const player = new Pcm16StreamPlayer(myGeneration, "zonos3-server", messageId);
  const reader = response.body.getReader();

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (myGeneration !== generation) {
        await reader.cancel().catch(() => undefined);
        return true;
      }
      if (done) break;
      if (value && value.byteLength > 0) {
        player.enqueuePcm16(value, sampleRate);
      }
    }
    player.markStreamDone();
    return true;
  } catch {
    if (myGeneration !== generation) return true;
    if (player.hasPlayedAudio) {
      player.markStreamDone();
      return true;
    }
    return false;
  }
}

async function speakViaBrowserSynthesis(
  myGeneration: number,
  segments: readonly string[],
  voice: string | null,
  messageId: string | null,
): Promise<boolean> {
  if (typeof window === "undefined" || !("speechSynthesis" in window)) {
    return false;
  }
  const synth = window.speechSynthesis;
  const voices = synth.getVoices();
  const preferredVoice = voice
    ? (voices.find((candidate) => candidate.name === voice) ?? null)
    : null;

  for (const segment of segments) {
    if (myGeneration !== generation) return true;
    await new Promise<void>((resolve) => {
      const utterance = new SpeechSynthesisUtterance(segment);
      if (preferredVoice) utterance.voice = preferredVoice;
      utterance.onstart = () => {
        if (myGeneration === generation) {
          emitSnapshot({
            phase: "speaking",
            engine: "browser",
            messageId,
            error: null,
          });
        }
      };
      utterance.onend = () => resolve();
      utterance.onerror = () => resolve();
      synth.speak(utterance);
    });
  }

  if (myGeneration === generation) {
    detachEscapeListener();
    emitSnapshot({ phase: "idle", engine: null, messageId: null, error: null });
  }
  return true;
}

export async function speakText(
  text: string,
  options?: {
    readonly messageId?: string | null;
    readonly voice?: string | null;
  },
): Promise<boolean> {
  const segments = speechSegments(text);
  if (segments.length === 0) return false;

  stopSpeechPlayback();
  const myGeneration = generation;
  const messageId = options?.messageId ?? null;
  const preferredVoice =
    options?.voice !== undefined ? options.voice : getSpeechPreferences().voice;

  const controller = new AbortController();
  activeAbort = controller;
  attachEscapeListener();
  emitSnapshot({
    phase: "loading",
    engine: null,
    messageId,
    error: null,
  });

  // Tier 1: Local desktop Zonos 3 Mini over Electron IPC.
  if (await speakViaDesktopBridge(myGeneration, text, preferredVoice, messageId)) {
    return true;
  }
  if (myGeneration !== generation) return false;

  // Tier 2: Connected server Zonos 3 Mini over authenticated HTTP stream.
  if (await speakViaServerHttp(myGeneration, text, preferredVoice, messageId, controller.signal)) {
    return true;
  }
  if (myGeneration !== generation) return false;

  // Tier 3: Browser / OS speechSynthesis fallback.
  if (await speakViaBrowserSynthesis(myGeneration, segments, preferredVoice, messageId)) {
    return true;
  }

  if (myGeneration === generation) {
    detachEscapeListener();
    emitSnapshot({
      phase: "idle",
      engine: null,
      messageId: null,
      error: "No text-to-speech engine is available.",
    });
  }
  return false;
}

export function __resetSpeechPlaybackForTests(): void {
  stopSpeechPlayback();
  cachedDesktopStatus = null;
}
