// @vitest-environment jsdom

import type { DesktopSpeechEvent } from "@t3tools/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import {
  __resetSpeechPlaybackForTests,
  getSpeechPlaybackSnapshot,
  probeSpeechStatus,
  speakText,
  stopSpeechPlayback,
} from "./speechPlayback";

function mockWebAudio() {
  const startedSources: Array<{
    startAt: number;
    duration: number;
    samples: Float32Array;
    stopped: boolean;
    triggerEnded: () => void;
  }> = [];

  vi.stubGlobal(
    "AudioContext",
    class {
      state = "running";
      currentTime = 0;
      destination = {};
      resume = async () => undefined;
      close = async () => {
        this.state = "closed";
      };
      createBuffer(_channels: number, length: number, sampleRate: number) {
        const data = new Float32Array(length);
        return {
          duration: length / sampleRate,
          getChannelData: () => data,
          _data: data,
        };
      }
      createBufferSource() {
        const source = {
          buffer: null as { duration: number; _data: Float32Array<ArrayBuffer> } | null,
          onended: null as (() => void) | null,
          connect: vi.fn(),
          disconnect: vi.fn(),
          stop: vi.fn(() => {
            entry.stopped = true;
          }),
          start: vi.fn((when = 0) => {
            entry.startAt = when;
            entry.duration = source.buffer?.duration ?? 0;
            entry.samples = source.buffer?._data ?? new Float32Array(0);
          }),
        };
        const entry = {
          startAt: 0,
          duration: 0,
          samples: new Float32Array(0),
          stopped: false,
          triggerEnded: () => source.onended?.(),
        };
        startedSources.push(entry);
        return source;
      }
    },
  );
  return { startedSources };
}

beforeEach(() => {
  __resetSpeechPlaybackForTests();
  window.localStorage.clear();
});

afterEach(() => {
  __resetSpeechPlaybackForTests();
  delete (window as { desktopBridge?: unknown }).desktopBridge;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("speechPlayback", () => {
  it("streams PCM16 chunks from desktopBridge.speech gaplessly and returns to idle when ended", async () => {
    const { startedSources } = mockWebAudio();
    let emitEvent: ((event: DesktopSpeechEvent) => void) | null = null;
    const stopSpy = vi.fn(async () => undefined);
    const speakSpy = vi.fn(async ({ requestId }: { requestId: string }) => {
      const pcm = new Int16Array([16384, -16384, 0, 32767]);
      queueMicrotask(() => {
        emitEvent?.({
          requestId,
          type: "chunk",
          pcm: new Uint8Array(pcm.buffer),
          sampleRate: 44_100,
        });
        emitEvent?.({
          requestId,
          type: "done",
          spokenSegments: 1,
        });
      });
    });

    (window as { desktopBridge?: unknown }).desktopBridge = {
      speech: {
        getStatus: async () => ({
          available: true,
          engine: "zonos3",
          model: "Zyphra/ZONOS3-Mini (MLX)",
          voices: [{ id: "spk_1", label: "AmericanFemale" }],
        }),
        speak: speakSpy,
        stop: stopSpy,
        onEvent: (listener: (event: DesktopSpeechEvent) => void) => {
          emitEvent = listener;
          return () => {
            emitEvent = null;
          };
        },
      },
    };

    const status = await probeSpeechStatus(true);
    expect(status.available).toBe(true);
    expect(status.engine).toBe("zonos3-desktop");

    const ok = await speakText("Hello **world**!", { messageId: "msg-1" });
    expect(ok).toBe(true);
    expect(startedSources).toHaveLength(1);
    expect(startedSources[0]!.samples[0]).toBeCloseTo(0.5, 3);
    expect(startedSources[0]!.samples[1]).toBeCloseTo(-0.5, 3);
    expect(getSpeechPlaybackSnapshot()).toMatchObject({
      phase: "speaking",
      engine: "zonos3-desktop",
      messageId: "msg-1",
    });

    startedSources[0]!.triggerEnded();
    expect(getSpeechPlaybackSnapshot().phase).toBe("idle");
  });

  it("stops playback immediately on Escape key and notifies desktopBridge.speech.stop", async () => {
    const { startedSources } = mockWebAudio();
    let emitEvent: ((event: DesktopSpeechEvent) => void) | null = null;
    const stopSpy = vi.fn(async () => undefined);
    const speakSpy = vi.fn(async ({ requestId }: { requestId: string }) => {
      const pcm = new Int16Array(4410);
      queueMicrotask(() => {
        emitEvent?.({
          requestId,
          type: "chunk",
          pcm: new Uint8Array(pcm.buffer),
          sampleRate: 44_100,
        });
      });
    });

    (window as { desktopBridge?: unknown }).desktopBridge = {
      speech: {
        getStatus: async () => ({
          available: true,
          engine: "zonos3",
          model: "Zyphra/ZONOS3-Mini (MLX)",
          voices: [],
        }),
        speak: speakSpy,
        stop: stopSpy,
        onEvent: (listener: (event: DesktopSpeechEvent) => void) => {
          emitEvent = listener;
          return () => {
            emitEvent = null;
          };
        },
      },
    };

    void speakText("Long spoken response.", { messageId: "msg-2" });
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(getSpeechPlaybackSnapshot().phase).toBe("speaking");
    expect(startedSources).toHaveLength(1);

    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(getSpeechPlaybackSnapshot().phase).toBe("idle");
    expect(startedSources[0]!.stopped).toBe(true);
    expect(stopSpy).toHaveBeenCalledOnce();
  });

  it("falls back to browser speechSynthesis when desktop and server Zonos are unavailable", async () => {
    const spoken: string[] = [];
    const cancelSpy = vi.fn();
    vi.stubGlobal(
      "SpeechSynthesisUtterance",
      class {
        text: string;
        voice: unknown = null;
        onstart: (() => void) | null = null;
        onend: (() => void) | null = null;
        onerror: (() => void) | null = null;
        constructor(text: string) {
          this.text = text;
        }
      },
    );
    vi.stubGlobal("speechSynthesis", {
      getVoices: () => [],
      cancel: cancelSpy,
      speak: (u: { text: string; onstart: (() => void) | null; onend: (() => void) | null }) => {
        spoken.push(u.text);
        u.onstart?.();
        u.onend?.();
      },
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("Unavailable", { status: 503 })),
    );

    const ok = await speakText("All tests pass!\n```ts\nconsole.log('skip');\n```");
    expect(ok).toBe(true);
    expect(spoken).toEqual(["All tests pass!"]);
    expect(getSpeechPlaybackSnapshot().phase).toBe("idle");
  });

  it("does not play anything when Markdown has no speakable text", async () => {
    const ok = await speakText("```bash\nnpm test\n```");
    expect(ok).toBe(false);
    expect(getSpeechPlaybackSnapshot().phase).toBe("idle");
    stopSpeechPlayback();
  });
});
