// @effect-diagnostics nodeBuiltinImport:off -- Uses a direct non-proxied Node HTTP loopback agent.
// @effect-diagnostics globalTimers:off -- Uses setTimeout for response header deadline on raw Node HTTP.
import * as NodeHttp from "node:http";
import { speechSegments } from "./speechText.ts";

export const ZONOS_SAMPLE_RATE = 44_100;
export const ZONOS_MODEL_LABEL = "Zyphra/ZONOS3-Mini (MLX)";
export const DEFAULT_ZONOS_SPEECH_ORIGIN = "http://127.0.0.1:8740";
const MAX_SPEAKERS_BYTES = 1024 * 1024;
const MAX_VOICE_ID_BYTES = 256;
// Five minutes of 44.1 kHz mono PCM16 audio (~26.5 MiB).
const MAX_SPEECH_AUDIO_BYTES = ZONOS_SAMPLE_RATE * 2 * 60 * 5;
const SPEAKERS_TIMEOUT_MS = 3_000;
const SEGMENT_HEADER_TIMEOUT_MS = 30_000;
const REQUEST_TOTAL_TIMEOUT_MS = 180_000;

// Private non-proxied agent: loopback TTS requests must never follow a system proxy.
const directAgent = new NodeHttp.Agent({ keepAlive: false });

export interface LocalSpeechVoice {
  readonly id: string;
  readonly label: string;
}

export interface LocalSpeechStatus {
  readonly available: boolean;
  readonly engine: "zonos3" | "none";
  readonly model: string | null;
  readonly voices: readonly LocalSpeechVoice[];
}

function isValidVoiceId(id: unknown): id is string {
  if (typeof id !== "string" || id.length === 0 || id.length > MAX_VOICE_ID_BYTES) {
    return false;
  }
  for (let i = 0; i < id.length; i++) {
    if (id.charCodeAt(i) < 0x20 || id.charCodeAt(i) === 0x7f) return false;
  }
  return true;
}

export function resolveLocalSpeechOrigin(explicitOrigin?: string | null): URL {
  const raw =
    explicitOrigin?.trim() ||
    process.env.BASE_SPEECH_ORIGIN?.trim() ||
    process.env.T3CODE_SPEECH_ORIGIN?.trim() ||
    DEFAULT_ZONOS_SPEECH_ORIGIN;
  const parsed = new URL(raw);
  if (parsed.protocol !== "http:") {
    throw new Error("Local speech origin must use http:// on loopback.");
  }
  const host = parsed.hostname.toLowerCase();
  if (host !== "127.0.0.1" && host !== "localhost" && host !== "::1" && host !== "[::1]") {
    throw new Error("Local speech origin must target loopback.");
  }
  return parsed;
}

/**
 * Converts little-endian float32 mono samples (length must be a multiple of 4)
 * into little-endian signed 16-bit PCM.
 */
export function float32ToPcm16(float32Bytes: Uint8Array): Uint8Array {
  const sampleCount = Math.floor(float32Bytes.byteLength / 4);
  const view = new DataView(float32Bytes.buffer, float32Bytes.byteOffset, sampleCount * 4);
  const out = new Uint8Array(sampleCount * 2);
  const outView = new DataView(out.buffer);
  for (let i = 0; i < sampleCount; i++) {
    let value = view.getFloat32(i * 4, true);
    if (!Number.isFinite(value)) value = 0;
    else if (value > 1) value = 1;
    else if (value < -1) value = -1;
    outView.setInt16(i * 2, Math.round(value * 32_767), true);
  }
  return out;
}

export async function fetchLocalSpeechVoices(options?: {
  readonly origin?: string | null;
  readonly signal?: AbortSignal;
}): Promise<readonly LocalSpeechVoice[]> {
  const origin = resolveLocalSpeechOrigin(options?.origin);
  options?.signal?.throwIfAborted();
  const timeout = AbortSignal.timeout(SPEAKERS_TIMEOUT_MS);
  const signal = options?.signal ? AbortSignal.any([options.signal, timeout]) : timeout;

  const { promise, resolve, reject } = Promise.withResolvers<readonly LocalSpeechVoice[]>();
  const req = NodeHttp.request(
    {
      agent: directAgent,
      hostname: origin.hostname,
      port: origin.port ? Number(origin.port) : 80,
      method: "GET",
      path: "/v2/speakers",
      signal,
    },
    (res) => {
      const chunks: Buffer[] = [];
      let total = 0;
      res.on("error", reject);
      res.on("data", (chunk: Buffer) => {
        total += chunk.length;
        if (total > MAX_SPEAKERS_BYTES) {
          res.destroy();
          reject(new Error("Speech server speaker listing exceeded size limit."));
          return;
        }
        chunks.push(chunk);
      });
      res.on("end", () => {
        if (res.statusCode !== 200) {
          reject(new Error(`Speech server returned HTTP ${res.statusCode ?? 0}.`));
          return;
        }
        try {
          const parsed = JSON.parse(Buffer.concat(chunks, total).toString("utf8")) as {
            speakers?: ReadonlyArray<{ id?: unknown; label?: unknown }>;
          };
          const voices: LocalSpeechVoice[] = [];
          for (const speaker of parsed.speakers ?? []) {
            if (!isValidVoiceId(speaker.id)) continue;
            const label =
              typeof speaker.label === "string" && speaker.label.trim().length > 0
                ? speaker.label.trim()
                : speaker.id;
            voices.push({ id: speaker.id, label });
          }
          resolve(voices);
        } catch {
          reject(new Error("Speech server returned invalid speaker JSON."));
        }
      });
    },
  );
  req.on("error", reject);
  req.end();
  return promise;
}

export async function getLocalSpeechStatus(options?: {
  readonly origin?: string | null;
  readonly signal?: AbortSignal;
}): Promise<LocalSpeechStatus> {
  try {
    const voices = await fetchLocalSpeechVoices(options);
    if (voices.length === 0) {
      return { available: false, engine: "none", model: null, voices: [] };
    }
    return {
      available: true,
      engine: "zonos3",
      model: ZONOS_MODEL_LABEL,
      voices,
    };
  } catch {
    return { available: false, engine: "none", model: null, voices: [] };
  }
}

function selectVoiceId(
  voices: readonly LocalSpeechVoice[],
  preferred?: string | null,
): string | null {
  if (voices.length === 0) return null;
  const trimmed = preferred?.trim();
  if (trimmed) {
    const exact = voices.find((v) => v.id === trimmed || v.label === trimmed);
    if (exact) return exact.id;
  }
  return voices[0]!.id;
}

function streamSegment(options: {
  readonly origin: URL;
  readonly text: string;
  readonly speakerId: string;
  readonly signal: AbortSignal;
  readonly remainingBytes: number;
  readonly onChunk: (pcm16: Uint8Array) => void;
}): Promise<number> {
  options.signal.throwIfAborted();
  const payload = Buffer.from(
    JSON.stringify({
      text: options.text,
      speaker_embedding_id: options.speakerId,
      stream: true,
    }),
    "utf8",
  );

  const { promise, resolve, reject } = Promise.withResolvers<number>();
  let written = 0;
  let settled = false;
  const finish = (err?: unknown) => {
    if (settled) return;
    settled = true;
    clearTimeout(headerTimer);
    if (err !== undefined) reject(err);
    else resolve(written);
  };

  const req = NodeHttp.request(
    {
      agent: directAgent,
      hostname: options.origin.hostname,
      port: options.origin.port ? Number(options.origin.port) : 80,
      method: "POST",
      path: "/v2/generate",
      headers: {
        "Content-Type": "application/json",
        "Content-Length": payload.byteLength,
      },
      signal: options.signal,
    },
    (res) => {
      clearTimeout(headerTimer);
      if (res.statusCode !== 200) {
        res.resume();
        finish(new Error(`Speech synthesis failed with HTTP ${res.statusCode ?? 0}.`));
        return;
      }
      let carry: Uint8Array<ArrayBufferLike> = new Uint8Array(0);
      res.on("error", (err) => finish(err));
      res.on("data", (chunk: Buffer) => {
        if (settled) return;
        let combined: Uint8Array<ArrayBufferLike>;
        if (carry.byteLength > 0) {
          combined = new Uint8Array(carry.byteLength + chunk.byteLength);
          combined.set(carry, 0);
          combined.set(chunk, carry.byteLength);
        } else {
          combined = chunk;
        }
        const alignedLength = combined.byteLength & ~3;
        carry =
          alignedLength < combined.byteLength ? combined.slice(alignedLength) : new Uint8Array(0);
        if (alignedLength === 0) return;

        let pcm16 = float32ToPcm16(combined.subarray(0, alignedLength));
        const budget = options.remainingBytes - written;
        if (budget <= 0) {
          res.destroy();
          finish();
          return;
        }
        if (pcm16.byteLength > budget) {
          pcm16 = pcm16.subarray(0, budget & ~1);
        }
        if (pcm16.byteLength > 0) {
          written += pcm16.byteLength;
          try {
            options.onChunk(pcm16);
          } catch (err) {
            res.destroy();
            finish(err);
            return;
          }
        }
        if (written >= options.remainingBytes) {
          res.destroy();
          finish();
        }
      });
      res.on("end", () => finish());
    },
  );

  const headerTimer = setTimeout(() => {
    req.destroy(new Error("Speech server timed out waiting for audio."));
  }, SEGMENT_HEADER_TIMEOUT_MS);

  req.on("error", (err) => finish(err));
  req.end(payload);
  return promise;
}

export async function synthesizeLocalSpeech(options: {
  readonly text: string;
  readonly voice?: string | null;
  readonly voices?: readonly LocalSpeechVoice[];
  readonly origin?: string | null;
  readonly signal: AbortSignal;
  readonly onChunk: (pcm16: Uint8Array, sampleRate: number) => void;
}): Promise<{ readonly spokenSegments: number; readonly totalBytes: number }> {
  const segments = speechSegments(options.text);
  if (segments.length === 0) {
    return { spokenSegments: 0, totalBytes: 0 };
  }

  const origin = resolveLocalSpeechOrigin(options.origin);
  const totalSignal = AbortSignal.any([
    options.signal,
    AbortSignal.timeout(REQUEST_TOTAL_TIMEOUT_MS),
  ]);

  const voices =
    options.voices && options.voices.length > 0
      ? options.voices
      : await fetchLocalSpeechVoices({ origin: origin.toString(), signal: totalSignal });
  const speakerId = selectVoiceId(voices, options.voice);
  if (!speakerId) {
    throw new Error("No speech voices are available on the local Zonos server.");
  }

  let totalBytes = 0;
  let spokenSegments = 0;
  for (const segment of segments) {
    totalSignal.throwIfAborted();
    const remaining = MAX_SPEECH_AUDIO_BYTES - totalBytes;
    if (remaining <= 0) break;
    const written = await streamSegment({
      origin,
      text: segment,
      speakerId,
      signal: totalSignal,
      remainingBytes: remaining,
      onChunk: (pcm16) => options.onChunk(pcm16, ZONOS_SAMPLE_RATE),
    });
    totalBytes += written;
    spokenSegments++;
  }
  return { spokenSegments, totalBytes };
}
