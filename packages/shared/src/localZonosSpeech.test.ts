// @effect-diagnostics nodeBuiltinImport:off -- Uses node:http for loopback mock TTS server.
import * as NodeHttp from "node:http";
import { afterEach, describe, expect, it } from "vite-plus/test";
import {
  float32ToPcm16,
  getLocalSpeechStatus,
  synthesizeLocalSpeech,
  ZONOS_SAMPLE_RATE,
} from "./localZonosSpeech.ts";

let activeServer: NodeHttp.Server | undefined;

async function startMockZonos(
  handler: (req: NodeHttp.IncomingMessage, res: NodeHttp.ServerResponse) => void,
): Promise<string> {
  const server = NodeHttp.createServer(handler);
  activeServer = server;
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Failed to bind mock server.");
  return `http://127.0.0.1:${address.port}`;
}

afterEach(async () => {
  if (activeServer) {
    await new Promise<void>((resolve) => activeServer!.close(() => resolve()));
    activeServer = undefined;
  }
});

describe("localZonosSpeech", () => {
  it("converts float32 samples to clamped little-endian PCM16", () => {
    const f32 = new Float32Array([-1.5, -1, 0, 0.5, 1, 2, Number.NaN]);
    const pcm = float32ToPcm16(new Uint8Array(f32.buffer));
    const out = new Int16Array(pcm.buffer);
    expect(Array.from(out)).toEqual([-32767, -32767, 0, 16384, 32767, 32767, 0]);
  });

  it("reports available status and voices from /v2/speakers", async () => {
    const origin = await startMockZonos((req, res) => {
      if (req.url === "/v2/speakers") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            speakers: [
              { id: "spk_1", label: "AmericanFemale" },
              { id: "spk_2", label: "AmericanMale" },
            ],
          }),
        );
        return;
      }
      res.writeHead(404).end();
    });

    const status = await getLocalSpeechStatus({ origin });
    expect(status.available).toBe(true);
    expect(status.engine).toBe("zonos3");
    expect(status.voices).toEqual([
      { id: "spk_1", label: "AmericanFemale" },
      { id: "spk_2", label: "AmericanMale" },
    ]);
  });

  it("handles split float32 bytes across streamed chunks and selects preferred voice by label", async () => {
    const requests: Array<{ text: string; speaker_embedding_id: string; stream: boolean }> = [];
    const origin = await startMockZonos((req, res) => {
      if (req.url === "/v2/speakers") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            speakers: [
              { id: "spk_1", label: "AmericanFemale" },
              { id: "spk_2", label: "AmericanMale" },
            ],
          }),
        );
        return;
      }
      if (req.url === "/v2/generate" && req.method === "POST") {
        const body: Buffer[] = [];
        req.on("data", (chunk: Buffer) => body.push(chunk));
        req.on("end", () => {
          requests.push(JSON.parse(Buffer.concat(body).toString("utf8")));
          res.writeHead(200, { "Content-Type": "application/octet-stream" });
          const samples = new Float32Array([0.5, -0.5, 1.0]);
          const raw = Buffer.from(samples.buffer);
          // Split across odd byte boundaries (5 bytes + 7 bytes = 12 bytes = 3 float32 samples).
          res.write(raw.subarray(0, 5));
          res.end(raw.subarray(5));
        });
        return;
      }
      res.writeHead(404).end();
    });

    const chunks: Uint8Array[] = [];
    const sampleRates: number[] = [];
    const result = await synthesizeLocalSpeech({
      text: "Hello **world**!\n```js\nignored()\n```",
      voice: "AmericanMale",
      origin,
      signal: new AbortController().signal,
      onChunk: (pcm16, sampleRate) => {
        chunks.push(pcm16);
        sampleRates.push(sampleRate);
      },
    });

    expect(requests).toEqual([
      { text: "Hello world!", speaker_embedding_id: "spk_2", stream: true },
    ]);
    expect(result.spokenSegments).toBe(1);
    expect(result.totalBytes).toBe(6);
    expect(sampleRates.every((r) => r === ZONOS_SAMPLE_RATE)).toBe(true);
    const merged = Buffer.concat(chunks);
    const pcm = new Int16Array(merged.buffer, merged.byteOffset, merged.byteLength / 2);
    expect(Array.from(pcm)).toEqual([16384, -16383, 32767]);
  });

  it("skips synthesis completely when Markdown contains no speakable text", async () => {
    const origin = await startMockZonos((_req, res) => {
      res.writeHead(500).end("should not be called");
    });

    const result = await synthesizeLocalSpeech({
      text: "```ts\nconst x = 1;\n```",
      origin,
      signal: new AbortController().signal,
      onChunk: () => {
        throw new Error("should not emit audio");
      },
    });
    expect(result).toEqual({ spokenSegments: 0, totalBytes: 0 });
  });
});
