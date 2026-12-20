import * as NodeEvents from "node:events";
import { it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { expect, vi } from "vite-plus/test";
import { getLocalSpeechStatus, synthesizeLocalSpeech } from "@t3tools/shared/localZonosSpeech";

import { DesktopEnvironment } from "../../app/DesktopEnvironment.ts";
import { getDesktopUrl } from "../../electron/ElectronProtocol.ts";
import { ElectronWindow } from "../../electron/ElectronWindow.ts";
import { SPEECH_EVENT_CHANNEL } from "../channels.ts";
import { getStatus, speak, stop } from "./speech.ts";

vi.mock("@t3tools/shared/localZonosSpeech", () => ({
  getLocalSpeechStatus: vi.fn(),
  synthesizeLocalSpeech: vi.fn(),
}));

function makeTestEnv() {
  const frame = { url: getDesktopUrl(false, "base") } as Electron.WebFrameMain;
  const sent: Array<{ channel: string; payload: unknown }> = [];
  const sender = Object.assign(new NodeEvents.EventEmitter(), {
    mainFrame: frame,
    id: 42,
    isDestroyed: () => false,
    send: (channel: string, payload: unknown) => {
      sent.push({ channel, payload });
    },
  });
  const event = { sender, senderFrame: frame };
  const layer = Layer.mergeAll(
    Layer.succeed(DesktopEnvironment, {
      isDevelopment: false,
      productProfile: "base",
    } as DesktopEnvironment["Service"]),
    Layer.mock(ElectronWindow, {
      main: Effect.succeedSome({ webContents: sender } as unknown as Electron.BrowserWindow),
    }),
  );
  return { sender, event, layer, sent };
}

it.live("streams PCM chunks and completion events over SPEECH_EVENT_CHANNEL", () =>
  Effect.gen(function* () {
    const { event, layer, sent } = makeTestEnv();
    vi.mocked(getLocalSpeechStatus).mockResolvedValueOnce({
      available: true,
      engine: "zonos3",
      model: "Zyphra/ZONOS3-Mini (MLX)",
      voices: [{ id: "spk_1", label: "AmericanFemale" }],
    });

    const status = yield* getStatus.handler(undefined, event).pipe(Effect.provide(layer));
    expect(status).toEqual({
      available: true,
      engine: "zonos3",
      model: "Zyphra/ZONOS3-Mini (MLX)",
      voices: [{ id: "spk_1", label: "AmericanFemale" }],
    });

    const finished = Promise.withResolvers<void>();
    vi.mocked(synthesizeLocalSpeech).mockImplementationOnce(async ({ onChunk }) => {
      onChunk(new Uint8Array([1, 2, 3, 4]), 44_100);
      queueMicrotask(() => finished.resolve());
      return { spokenSegments: 1, totalBytes: 4 };
    });

    yield* speak
      .handler({ requestId: "req-1", text: "Hello world.", voice: "AmericanFemale" }, event)
      .pipe(Effect.provide(layer));
    yield* Effect.promise(() => finished.promise);
    yield* Effect.sleep("10 millis");

    expect(sent).toEqual([
      {
        channel: SPEECH_EVENT_CHANNEL,
        payload: {
          requestId: "req-1",
          type: "chunk",
          pcm: new Uint8Array([1, 2, 3, 4]),
          sampleRate: 44_100,
        },
      },
      {
        channel: SPEECH_EVENT_CHANNEL,
        payload: {
          requestId: "req-1",
          type: "done",
          spokenSegments: 1,
        },
      },
    ]);
  }),
);

it.live("aborts in-flight speech on stop and rejects untrusted senders", () =>
  Effect.gen(function* () {
    const { event, layer, sent } = makeTestEnv();
    const started = Promise.withResolvers<AbortSignal>();
    vi.mocked(synthesizeLocalSpeech).mockImplementationOnce(async ({ signal }) => {
      started.resolve(signal);
      const never = Promise.withResolvers<{ spokenSegments: number; totalBytes: number }>();
      signal.addEventListener("abort", () => never.reject(new Error("aborted")), { once: true });
      return never.promise;
    });

    yield* speak
      .handler({ requestId: "req-stop", text: "Long text." }, event)
      .pipe(Effect.provide(layer));
    const signal = yield* Effect.promise(() => started.promise);
    expect(signal.aborted).toBe(false);

    yield* stop.handler("req-stop", event).pipe(Effect.provide(layer));
    expect(signal.aborted).toBe(true);
    yield* Effect.sleep("10 millis");
    expect(sent).toEqual([]);

    const untrustedSender = Object.assign(new NodeEvents.EventEmitter(), {
      mainFrame: event.senderFrame,
      id: 999,
    });
    const exit = yield* Effect.exit(
      getStatus
        .handler(undefined, { sender: untrustedSender, senderFrame: event.senderFrame })
        .pipe(Effect.provide(layer)),
    );
    expect(exit._tag).toBe("Failure");
  }),
);
