import * as NodeEvents from "node:events";
import { it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import { expect, vi } from "vite-plus/test";

import { DesktopEnvironment } from "../../app/DesktopEnvironment.ts";
import { getDesktopUrl } from "../../electron/ElectronProtocol.ts";
import { ElectronWindow } from "../../electron/ElectronWindow.ts";
import { checkScribeReady, transcribeScribeAudio } from "../../scribe/LocalScribe.ts";
import { cancel, checkReady, transcribe } from "./scribe.ts";

vi.mock("../../scribe/LocalScribe.ts", () => ({
  transcribeScribeAudio: vi.fn(),
  checkScribeReady: vi.fn(),
}));

it.live("only cancels the matching dictation and returns a readable failure to the composer", () =>
  Effect.gen(function* () {
    const frame = { url: getDesktopUrl(false, "base") } as Electron.WebFrameMain;
    const sender = Object.assign(new NodeEvents.EventEmitter(), { mainFrame: frame, id: 17 });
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
    const started = Promise.withResolvers<AbortSignal>();
    vi.mocked(transcribeScribeAudio).mockImplementationOnce(async (_, signal) => {
      started.resolve(signal);
      const stopped = Promise.withResolvers<string>();
      signal.addEventListener("abort", () => stopped.reject(new Error("Dictation cancelled.")), {
        once: true,
      });
      return stopped.promise;
    });
    const request = { pcm: new ArrayBuffer(9_600), requestId: "current" };
    const pendingFiber = yield* Effect.forkChild(
      transcribe.handler(request, event).pipe(Effect.provide(layer)),
    );
    const signal = yield* Effect.promise(() => started.promise);
    yield* cancel.handler("previous", event).pipe(Effect.provide(layer));
    expect(signal.aborted).toBe(false);
    yield* cancel.handler("current", event).pipe(Effect.provide(layer));
    expect(yield* Fiber.join(pendingFiber)).toEqual({ error: "Dictation cancelled." });
    expect(signal.aborted).toBe(true);

    vi.mocked(transcribeScribeAudio).mockResolvedValueOnce("Next dictation.");
    expect(yield* transcribe.handler(request, event).pipe(Effect.provide(layer))).toBe(
      "Next dictation.",
    );
  }),
);

it.live("aborts in-flight transcription and readiness check when the renderer navigates", () =>
  Effect.gen(function* () {
    const frame = { url: getDesktopUrl(false, "base") } as Electron.WebFrameMain;
    const sender = Object.assign(new NodeEvents.EventEmitter(), { mainFrame: frame, id: 17 });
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

    // 1. Readiness check aborts on did-start-navigation.
    const readyStarted = Promise.withResolvers<AbortSignal>();
    vi.mocked(checkScribeReady).mockImplementationOnce(async (signal) => {
      readyStarted.resolve(signal!);
      const stopped = Promise.withResolvers<void>();
      signal!.addEventListener("abort", () => stopped.reject(new Error("Navigated away.")), {
        once: true,
      });
      return stopped.promise;
    });
    const readyFiber = yield* Effect.forkChild(
      checkReady.handler(undefined, event).pipe(Effect.provide(layer)),
    );
    const readySignal = yield* Effect.promise(() => readyStarted.promise);
    sender.emit("did-start-navigation");
    expect(readySignal.aborted).toBe(true);
    expect(yield* Fiber.join(readyFiber)).toEqual({ error: "Navigated away." });

    // 2. Active transcription aborts and releases the lock on did-start-navigation.
    const txStarted = Promise.withResolvers<AbortSignal>();
    vi.mocked(transcribeScribeAudio).mockImplementationOnce(async (_, signal) => {
      txStarted.resolve(signal);
      const stopped = Promise.withResolvers<string>();
      signal.addEventListener("abort", () => stopped.reject(new Error("Navigated away.")), {
        once: true,
      });
      return stopped.promise;
    });
    const request = { pcm: new ArrayBuffer(9_600), requestId: "nav-req" };
    const txFiber = yield* Effect.forkChild(
      transcribe.handler(request, event).pipe(Effect.provide(layer)),
    );
    const txSignal = yield* Effect.promise(() => txStarted.promise);
    sender.emit("did-start-navigation");
    expect(txSignal.aborted).toBe(true);
    expect(yield* Fiber.join(txFiber)).toEqual({ error: "Navigated away." });

    // Subsequent dictation must not hit "Another dictation is being transcribed."
    vi.mocked(transcribeScribeAudio).mockResolvedValueOnce("After reload.");
    expect(yield* transcribe.handler(request, event).pipe(Effect.provide(layer))).toBe(
      "After reload.",
    );
  }),
);

it.live("authorizes dictation from a secondary tracked workspace window", () =>
  Effect.gen(function* () {
    const primaryFrame = { url: getDesktopUrl(false, "base") } as Electron.WebFrameMain;
    const secondaryFrame = { url: getDesktopUrl(false, "base") } as Electron.WebFrameMain;
    const primarySender = Object.assign(new NodeEvents.EventEmitter(), {
      mainFrame: primaryFrame,
      id: 17,
    });
    const secondarySender = Object.assign(new NodeEvents.EventEmitter(), {
      mainFrame: secondaryFrame,
      id: 29,
    });
    const primaryWindow = { webContents: primarySender } as unknown as Electron.BrowserWindow;
    const secondaryWindow = { webContents: secondarySender } as unknown as Electron.BrowserWindow;
    const layer = Layer.mergeAll(
      Layer.succeed(DesktopEnvironment, {
        isDevelopment: false,
        productProfile: "base",
      } as DesktopEnvironment["Service"]),
      Layer.mock(ElectronWindow, {
        main: Effect.succeedSome(primaryWindow),
        workspaceWindows: Effect.succeed([primaryWindow, secondaryWindow]),
      }),
    );

    vi.mocked(transcribeScribeAudio).mockResolvedValueOnce("From secondary window.");
    const request = { pcm: new ArrayBuffer(9_600), requestId: "secondary-req" };
    expect(
      yield* transcribe
        .handler(request, { sender: secondarySender, senderFrame: secondaryFrame })
        .pipe(Effect.provide(layer)),
    ).toBe("From secondary window.");

    const untrustedSender = Object.assign(new NodeEvents.EventEmitter(), {
      mainFrame: secondaryFrame,
      id: 99,
    });
    const exit = yield* Effect.exit(
      transcribe
        .handler(request, { sender: untrustedSender, senderFrame: secondaryFrame })
        .pipe(Effect.provide(layer)),
    );
    expect(exit._tag).toBe("Failure");
  }),
);
