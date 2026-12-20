import type { DesktopScribeExternalEvent } from "@t3tools/contracts";
import * as Electron from "electron";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { DesktopEnvironment } from "../../app/DesktopEnvironment.ts";
import { getDesktopUrl } from "../../electron/ElectronProtocol.ts";
import {
  ElectronWindow,
  findTrustedWorkspaceWindowBySenderId,
} from "../../electron/ElectronWindow.ts";
import { checkScribeReady, transcribeScribeAudio } from "../../scribe/LocalScribe.ts";
import { isSameOriginRendererNavigation } from "../../window/DesktopWindow.ts";
import * as IpcChannels from "../channels.ts";
import * as DesktopIpc from "../DesktopIpc.ts";

class ScribeRequestError extends Schema.TaggedError<ScribeRequestError>()("ScribeRequestError", {
  message: Schema.String,
}) {}

// Return expected failures as data: Electron prepends internal channel names to thrown errors.
const failure = Schema.Struct({ error: Schema.String });
const requestError = (cause: unknown) => ({
  error: cause instanceof Error ? cause.message : "Scribe could not complete the request.",
});

const requestIdSchema = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(64));
let active: { id: string; controller: AbortController } | undefined;

const SCRIBE_NOTIFICATION_BEGAN = "com.leonlufkin.scribe.dictation-began";
const SCRIBE_NOTIFICATION_ENDED = "com.leonlufkin.scribe.dictation-ended";
const SCRIBE_NOTIFICATION_INSERTED = "com.leonlufkin.scribe.dictation-inserted";

async function ensureMacMicrophonePermission(): Promise<void> {
  const prefs = Electron.systemPreferences;
  if (!prefs || typeof prefs.getMediaAccessStatus !== "function") return;
  const status = prefs.getMediaAccessStatus("microphone");
  if (status === "granted") return;
  if (status === "not-determined" && typeof prefs.askForMediaAccess === "function") {
    const granted = await prefs.askForMediaAccess("microphone");
    if (granted) return;
  }
  throw new Error(
    "Microphone access is blocked for Base. Enable Base in System Settings → Privacy & Security → Microphone.",
  );
}

const authorize = Effect.fn("desktop.ipc.scribe.authorize")(function* (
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
    return yield* new ScribeRequestError({
      message: "Scribe requests must come from the Code window.",
    });
  }
  return window.value.webContents;
});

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

export const checkReady = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.SCRIBE_CHECK_READY_CHANNEL,
  payload: Schema.Void,
  result: Schema.Union([failure, Schema.Undefined]),
  handler: Effect.fn("desktop.ipc.scribe.checkReady")(function* (_, event) {
    const sender = yield* authorize(event);
    const controller = new AbortController();
    const detach = attachSenderAbort(sender, () => controller.abort());
    try {
      return yield* Effect.tryPromise({
        try: async () => {
          await ensureMacMicrophonePermission();
          await checkScribeReady(controller.signal);
        },
        catch: requestError,
      }).pipe(Effect.catch(Effect.succeed));
    } finally {
      detach();
    }
  }),
});

export const transcribe = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.SCRIBE_TRANSCRIBE_CHANNEL,
  payload: Schema.Struct({ requestId: requestIdSchema, pcm: Schema.Unknown }),
  result: Schema.Union([Schema.String, failure]),
  handler: Effect.fn("desktop.ipc.scribe.transcribe")(function* ({ pcm, requestId }, event) {
    const sender = yield* authorize(event);
    if (active) return { error: "Another dictation is being transcribed." };
    const controller = new AbortController();
    active = { id: requestId, controller };
    const detach = attachSenderAbort(sender, () => controller.abort());
    try {
      return yield* Effect.tryPromise({
        try: () => transcribeScribeAudio(pcm, controller.signal),
        catch: requestError,
      }).pipe(Effect.catch(Effect.succeed));
    } finally {
      detach();
      if (active?.controller === controller) active = undefined;
    }
  }),
});

export const cancel = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.SCRIBE_CANCEL_CHANNEL,
  payload: requestIdSchema,
  result: Schema.Void,
  handler: Effect.fn("desktop.ipc.scribe.cancel")(function* (requestId, event) {
    yield* authorize(event);
    if (active?.id === requestId) {
      active.controller.abort();
      active = undefined;
    }
  }),
});

/**
 * Forwards Scribe's macOS NSDistributedNotificationCenter dictation lifecycle
 * announcements (`fn` hotkey dictation) to live Base windows so Base can:
 * - barge-in / stop TTS playback as soon as dictation begins, and
 * - enable automatic TTS replies when Scribe inserts dictated text into Base.
 */
export const installScribeAnnouncementForwarding = Effect.fn(
  "desktop.ipc.scribe.installAnnouncementForwarding",
)(function* () {
  const prefs = Electron.systemPreferences;
  if (!prefs || typeof prefs.subscribeNotification !== "function") {
    return;
  }
  const currentBundleId = process.env.__CFBundleIdentifier?.trim() || null;

  const broadcast = (payload: DesktopScribeExternalEvent, targetFocusedOnly: boolean) => {
    try {
      if (targetFocusedOnly) {
        const focused = Electron.BrowserWindow?.getFocusedWindow?.();
        if (focused && !focused.isDestroyed()) {
          focused.webContents.send(IpcChannels.SCRIBE_EXTERNAL_EVENT_CHANNEL, payload);
          return;
        }
      }
      for (const win of Electron.BrowserWindow?.getAllWindows?.() ?? []) {
        if (!win.isDestroyed()) {
          win.webContents.send(IpcChannels.SCRIBE_EXTERNAL_EVENT_CHANNEL, payload);
        }
      }
    } catch {
      // Best-effort notification bridge.
    }
  };

  const ids: number[] = [];
  ids.push(
    prefs.subscribeNotification(SCRIBE_NOTIFICATION_BEGAN, () => {
      broadcast({ type: "began" }, false);
    }),
  );
  ids.push(
    prefs.subscribeNotification(SCRIBE_NOTIFICATION_ENDED, () => {
      broadcast({ type: "ended" }, false);
    }),
  );
  ids.push(
    prefs.subscribeNotification(SCRIBE_NOTIFICATION_INSERTED, (_event, _userInfo, object) => {
      const targetBundle = typeof object === "string" ? object.trim() : "";
      if (targetBundle && currentBundleId && targetBundle !== currentBundleId) {
        return;
      }
      const focused = Electron.BrowserWindow?.getFocusedWindow?.();
      if (!focused && (!targetBundle || targetBundle !== currentBundleId)) {
        return;
      }
      broadcast({ type: "inserted" }, true);
    }),
  );

  yield* Effect.addFinalizer(() =>
    Effect.sync(() => {
      for (const id of ids) {
        try {
          prefs.unsubscribeNotification?.(id);
        } catch {
          // Ignore teardown errors.
        }
      }
    }),
  );
});
