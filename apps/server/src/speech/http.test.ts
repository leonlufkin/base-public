import { expect, it } from "@effect/vitest";
import { describe, vi } from "vite-plus/test";
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import { AuthOrchestrationReadScope } from "@t3tools/contracts";
import {
  getLocalSpeechStatus,
  synthesizeLocalSpeech,
  ZONOS_SAMPLE_RATE,
} from "@t3tools/shared/localZonosSpeech";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { HttpClient, HttpClientRequest, HttpRouter } from "effect/http";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import { layerSpeechRoutes, SPEECH_SPEAK_PATH, SPEECH_STATUS_PATH } from "./http.ts";

vi.mock("@t3tools/shared/localZonosSpeech", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@t3tools/shared/localZonosSpeech")>();
  return {
    ...actual,
    getLocalSpeechStatus: vi.fn(),
    synthesizeLocalSpeech: vi.fn(),
  };
});

const mockAuthLayer = Layer.succeed(EnvironmentAuth.EnvironmentAuth, {
  authenticateHttpRequest: () =>
    Effect.succeed({
      scopes: [AuthOrchestrationReadScope],
    }),
} as unknown as EnvironmentAuth.EnvironmentAuth["Service"]);

describe("speech HTTP routes", () => {
  it.effect("returns speech status JSON and streams PCM16 audio on /api/speech/speak", () =>
    Effect.gen(function* () {
      vi.mocked(getLocalSpeechStatus).mockResolvedValue({
        available: true,
        engine: "zonos3",
        model: "Zyphra/ZONOS3-Mini (MLX)",
        voices: [{ id: "spk_1", label: "AmericanFemale" }],
      });
      vi.mocked(synthesizeLocalSpeech).mockImplementationOnce(async ({ onChunk }) => {
        onChunk(new Uint8Array([10, 20, 30, 40]), ZONOS_SAMPLE_RATE);
        return { spokenSegments: 1, totalBytes: 4 };
      });

      const services = yield* Layer.build(
        HttpRouter.serve(layerSpeechRoutes, { disableListenLog: true }).pipe(
          Layer.provide(mockAuthLayer),
          Layer.provideMerge(NodeHttpServer.layerTest),
        ),
      );
      const client = Context.get(services, HttpClient.HttpClient);

      const statusRes = yield* client.get(SPEECH_STATUS_PATH);
      expect(statusRes.status).toBe(200);
      expect(yield* statusRes.json).toEqual({
        available: true,
        engine: "zonos3",
        model: "Zyphra/ZONOS3-Mini (MLX)",
        voices: [{ id: "spk_1", label: "AmericanFemale" }],
      });

      const speakReq = yield* HttpClientRequest.post(SPEECH_SPEAK_PATH).pipe(
        HttpClientRequest.bodyJson({ text: "Hello from server!", voice: "AmericanFemale" }),
      );
      const speakRes = yield* client.execute(speakReq);
      expect(speakRes.status).toBe(200);
      expect(speakRes.headers["content-type"]).toContain("audio/L16");
      expect(speakRes.headers["x-speech-sample-rate"]).toBe(String(ZONOS_SAMPLE_RATE));
      const bytes = new Uint8Array(yield* speakRes.arrayBuffer);
      expect(Array.from(bytes)).toEqual([10, 20, 30, 40]);

      // Code-only Markdown returns 204 No Content without synthesizing.
      const emptyReq = yield* HttpClientRequest.post(SPEECH_SPEAK_PATH).pipe(
        HttpClientRequest.bodyJson({ text: "```ts\nconst x = 1;\n```" }),
      );
      const emptyRes = yield* client.execute(emptyReq);
      expect(emptyRes.status).toBe(204);

      // Unavailable Zonos returns 503.
      vi.mocked(getLocalSpeechStatus).mockResolvedValueOnce({
        available: false,
        engine: "none",
        model: null,
        voices: [],
      });
      const offlineReq = yield* HttpClientRequest.post(SPEECH_SPEAK_PATH).pipe(
        HttpClientRequest.bodyJson({ text: "Hello?" }),
      );
      const offlineRes = yield* client.execute(offlineReq);
      expect(offlineRes.status).toBe(503);
    }),
  );
});
