// @effect-diagnostics nodeBuiltinImport:off -- Uses node:stream PassThrough to bridge loopback TTS chunks into HttpServerResponse.stream.
import * as NodeStream from "node:stream";
import { AuthOrchestrationReadScope } from "@t3tools/contracts";
import {
  getLocalSpeechStatus,
  synthesizeLocalSpeech,
  ZONOS_SAMPLE_RATE,
} from "@t3tools/shared/localZonosSpeech";
import { speechSegments } from "@t3tools/shared/speechText";
import * as EffectNodeStream from "@effect/platform-node/NodeStream";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";

import { authenticateRawRouteWithScope } from "../http.ts";

export const SPEECH_STATUS_PATH = "/api/speech/status";
export const SPEECH_SPEAK_PATH = "/api/speech/speak";

const MAX_CONCURRENT_SPEECH_STREAMS = 2;
const MAX_SPEECH_BUFFER_BYTES = 2 * 1024 * 1024;

let activeSpeechStreams = 0;

const SpeakRequestSchema = Schema.Struct({
  text: Schema.String.check(Schema.isMaxLength(100_000)),
  voice: Schema.optionalKey(Schema.NullOr(Schema.String.check(Schema.isMaxLength(256)))),
});

const decodeSpeakRequest = Schema.decodeUnknownEffect(SpeakRequestSchema);

export const layerSpeechStatusRoute = HttpRouter.add(
  "GET",
  SPEECH_STATUS_PATH,
  Effect.gen(function* () {
    yield* authenticateRawRouteWithScope(AuthOrchestrationReadScope);
    const status = yield* Effect.tryPromise({
      try: () => getLocalSpeechStatus(),
      catch: () => ({
        available: false,
        engine: "none" as const,
        model: null,
        voices: [],
      }),
    }).pipe(Effect.catch(Effect.succeed));

    return HttpServerResponse.jsonUnsafe(status, {
      status: 200,
      headers: { "cache-control": "no-store" },
    });
  }),
);

export const layerSpeechSpeakRoute = HttpRouter.add(
  "POST",
  SPEECH_SPEAK_PATH,
  Effect.gen(function* () {
    yield* authenticateRawRouteWithScope(AuthOrchestrationReadScope);
    const request = yield* HttpServerRequest.HttpServerRequest;
    const rawBody = yield* request.json.pipe(Effect.orElseSucceed(() => null));
    const parsed = yield* decodeSpeakRequest(rawBody).pipe(Effect.orElseSucceed(() => null));
    if (!parsed) {
      return HttpServerResponse.text("Invalid speech request body.", { status: 400 });
    }
    if (speechSegments(parsed.text).length === 0) {
      return HttpServerResponse.empty({ status: 204 });
    }

    if (activeSpeechStreams >= MAX_CONCURRENT_SPEECH_STREAMS) {
      return HttpServerResponse.text("Too many concurrent speech synthesis requests.", {
        status: 429,
        headers: { "retry-after": "5" },
      });
    }

    const status = yield* Effect.tryPromise({
      try: () => getLocalSpeechStatus(),
      catch: () => ({ available: false, engine: "none" as const, model: null, voices: [] }),
    }).pipe(Effect.catch(Effect.succeed));

    if (!status.available) {
      return HttpServerResponse.text("Local speech service is unavailable.", { status: 503 });
    }

    if (activeSpeechStreams >= MAX_CONCURRENT_SPEECH_STREAMS) {
      return HttpServerResponse.text("Too many concurrent speech synthesis requests.", {
        status: 429,
        headers: { "retry-after": "5" },
      });
    }

    activeSpeechStreams += 1;
    let released = false;
    const releaseSlot = () => {
      if (released) return;
      released = true;
      activeSpeechStreams = Math.max(0, activeSpeechStreams - 1);
    };

    // @effect-diagnostics-next-line abortControllerInEffect:off -- Aborted when the downstream Node PassThrough stream closes after the HTTP handler returns.
    const controller = new AbortController();
    const output = new NodeStream.PassThrough({ highWaterMark: 128 * 1024 });
    output.on("close", () => {
      controller.abort();
      releaseSlot();
    });

    void synthesizeLocalSpeech({
      text: parsed.text,
      voice: parsed.voice ?? null,
      voices: status.voices,
      signal: controller.signal,
      onChunk: (pcm) => {
        if (output.destroyed || controller.signal.aborted) {
          return;
        }
        if (output.writableLength + pcm.byteLength > MAX_SPEECH_BUFFER_BYTES) {
          controller.abort();
          output.destroy(new Error("Speech client fell behind stream buffer limit."));
          return;
        }
        output.write(pcm);
      },
    })
      .then(() => {
        if (!output.destroyed) output.end();
      })
      .catch((error: unknown) => {
        if (!output.destroyed) {
          output.destroy(
            error instanceof Error ? error : new Error("Local speech synthesis failed."),
          );
        }
      })
      .finally(releaseSlot);

    const bodyStream = EffectNodeStream.fromReadable<Uint8Array>({
      evaluate: () => output,
    });

    return HttpServerResponse.stream(bodyStream, {
      status: 200,
      contentType: `audio/L16; rate=${ZONOS_SAMPLE_RATE}; channels=1`,
      headers: {
        "cache-control": "no-store, no-transform",
        "x-speech-sample-rate": String(ZONOS_SAMPLE_RATE),
      },
    });
  }),
);

export const layerSpeechRoutes = Layer.mergeAll(layerSpeechStatusRoute, layerSpeechSpeakRoute);
