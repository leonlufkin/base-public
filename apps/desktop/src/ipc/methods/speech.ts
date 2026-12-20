import type { DesktopSpeechEvent, DesktopSpeechStatus } from "@t3tools/contracts";
import { getLocalSpeechStatus, synthesizeLocalSpeech } from "@t3tools/shared/localZonosSpeech";
import type * as Electron from "electron";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { DesktopEnvironment } from "../../app/DesktopEnvironment.ts";
import { getDesktopUrl } from "../../electron/ElectronProtocol.ts";
import {
  ElectronWindow,
  findTrustedWorkspaceWindowBySenderId,
} from "../../electron/ElectronWindow.ts";
import { isSameOriginRendererNavigation } from "../../window/DesktopWindow.ts";
import * as IpcChannels from "../channels.ts";
import * as DesktopIpc from "../DesktopIpc.ts";

class SpeechRequestError extends Schema.TaggedError<SpeechRequestError>()("SpeechRequestError", {
  message: Schema.String,
}) {}

const requestIdSchema = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(64));

const speechVoiceSchema = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
});

const speechStatusSchema = Schema.Struct({
  available: Schema.Boolean,
  engine: Schema.Literals(["zonos3", "none"]),
  model: Schema.NullOr(Schema.String),
  voices: Schema.Array(speechVoiceSchema),
});

interface ActiveSpeechSession {
  readonly requestId: string;
  readonly controller: AbortController;
}

const activeBySenderId = new Map<number, ActiveSpeechSession>();

const authorize = Effect.fn("desktop.ipc.speech.authorize")(function* (
  event?: DesktopIpc.DesktopIpcInvokeEvent,
) {
  const electronWindow = yield* ElectronWindow;
  const window = yield* findTrustedWorkspaceWindowBySenderId(electronWindow, event?.sender.id);
  const environment = yield* DesktopEnvironment;
  if (
    !event?.senderFrame ||
    Option.isNone(window) ||
    event.senderFrame !== window.value.webContents.mainFrame ||
    !isSameOriginRendererNavigation({
      applicationUrl: getDesktopUrl(environment.isDevelopment, environment.productProfile),
      navigationUrl: event.senderFrame.url,
    })
  ) {
    return yield* new SpeechRequestError({
      message: "Speech requests must come from the Code window.",
    });
  }
  return window.value.webContents;
});

function sendSpeechEvent(sender: Electron.WebContents, event: DesktopSpeechEvent): void {
  if (typeof sender.isDestroyed === "function" && sender.isDestroyed()) return;
  try {
    sender.send(IpcChannels.SPEECH_EVENT_CHANNEL, event);
  } catch {
    // Renderer may have closed between checks.
  }
}

function attachSenderAbort(sender: Electron.WebContents, onAbort: () => void): () => void {
  sender.once("destroyed", onAbort);
  sender.once("render-process-gone", onAbort);
  sender.once("did-start-navigation", onAbort);
  return () => {
    sender.off("destroyed", onAbort);
    sender.off("render-process-gone", onAbort);
    sender.off("did-start-navigation", onAbort);
  };
}

export const getStatus = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.SPEECH_GET_STATUS_CHANNEL,
  payload: Schema.Void,
  result: speechStatusSchema,
  handler: Effect.fn("desktop.ipc.speech.getStatus")(function* (_, event) {
    yield* authorize(event);
    const status = yield* Effect.tryPromise({
      try: () => getLocalSpeechStatus(),
      catch: () =>
        ({
          available: false,
          engine: "none",
          model: null,
          voices: [],
        }) satisfies DesktopSpeechStatus,
    }).pipe(Effect.catch(Effect.succeed));
    return {
      available: status.available,
      engine: status.engine,
      model: status.model,
      voices: [...status.voices],
    };
  }),
});

export const speak = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.SPEECH_SPEAK_CHANNEL,
  payload: Schema.Struct({
    requestId: requestIdSchema,
    text: Schema.String.check(Schema.isMaxLength(100_000)),
    voice: Schema.optionalKey(Schema.NullOr(Schema.String.check(Schema.isMaxLength(256)))),
  }),
  result: Schema.Void,
  handler: Effect.fn("desktop.ipc.speech.speak")(function* ({ requestId, text, voice }, event) {
    const sender = yield* authorize(event);
    const previous = activeBySenderId.get(sender.id);
    if (previous) {
      previous.controller.abort();
      activeBySenderId.delete(sender.id);
    }

    const controller = new AbortController();
    const session: ActiveSpeechSession = { requestId, controller };
    activeBySenderId.set(sender.id, session);
    const detach = attachSenderAbort(sender, () => controller.abort());

    void synthesizeLocalSpeech({
      text,
      voice: voice ?? null,
      signal: controller.signal,
      onChunk: (pcm, sampleRate) => {
        if (controller.signal.aborted) return;
        sendSpeechEvent(sender, {
          requestId,
          type: "chunk",
          pcm,
          sampleRate,
        });
      },
    })
      .then((result) => {
        if (controller.signal.aborted) return;
        sendSpeechEvent(sender, {
          requestId,
          type: "done",
          spokenSegments: result.spokenSegments,
        });
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        sendSpeechEvent(sender, {
          requestId,
          type: "error",
          message: error instanceof Error ? error.message : "Local speech synthesis failed.",
        });
      })
      .finally(() => {
        detach();
        if (activeBySenderId.get(sender.id)?.controller === controller) {
          activeBySenderId.delete(sender.id);
        }
      });
  }),
});

export const stop = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.SPEECH_STOP_CHANNEL,
  payload: Schema.NullOr(requestIdSchema),
  result: Schema.Void,
  handler: Effect.fn("desktop.ipc.speech.stop")(function* (requestId, event) {
    const sender = yield* authorize(event);
    const current = activeBySenderId.get(sender.id);
    if (!current) return;
    if (requestId === null || current.requestId === requestId) {
      current.controller.abort();
      activeBySenderId.delete(sender.id);
    }
  }),
});
