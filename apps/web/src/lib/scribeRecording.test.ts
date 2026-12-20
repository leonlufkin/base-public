import * as NodeVM from "node:vm";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { getScribeMicrophone } from "./scribeMicrophonePreference";
import { startScribeRecording } from "./scribeRecording";
import workletSource from "./scribeRecording.worklet.js?raw";

vi.mock("./scribeMicrophonePreference", () => ({ getScribeMicrophone: vi.fn(() => null) }));

type Processor = { process(inputs: Float32Array[][]): boolean };

// Run the shipped worklet against synthetic mono input and a pair of asynchronous ports.
function microphone(hardwareSampleRate = 16_000) {
  const track = Object.assign(new EventTarget(), {
    label: "USB Headset",
    readyState: "live",
    stop: vi.fn(),
  });
  const stream = { getAudioTracks: () => [track], getTracks: () => [track] };
  const getUserMedia = vi.fn(async () => stream);
  const close = vi.fn(async (): Promise<void> => undefined);
  const addModule = vi.fn(async (): Promise<void> => undefined);
  const source = { connect: vi.fn(), disconnect: vi.fn() };
  const recorderPort = {
    onmessage: null as (() => void) | null,
    postMessage(data: number | ArrayBuffer) {
      queueMicrotask(() => node.port.onmessage?.({ data }));
    },
  };
  const node = {
    port: {
      onmessage: null as ((event: { data: number | ArrayBuffer }) => void) | null,
      postMessage: () => queueMicrotask(() => recorderPort.onmessage?.()),
      close: vi.fn(),
    },
    onprocessorerror: null as (() => void) | null,
    connect: vi.fn(),
    disconnect: vi.fn(),
  };
  let processor: Processor;
  vi.stubGlobal("navigator", { mediaDevices: { getUserMedia } });
  vi.stubGlobal(
    "AudioContext",
    class {
      state = "running";
      sampleRate = hardwareSampleRate;
      audioWorklet = { addModule };
      resume = async () => undefined;
      createMediaStreamSource = () => source;
      destination = {};
      close = close;
    },
  );
  vi.stubGlobal(
    "AudioWorkletNode",
    function AudioWorkletNode(_context: unknown, name: string, options: AudioWorkletNodeOptions) {
      NodeVM.runInNewContext(workletSource, {
        ArrayBuffer,
        DataView,
        AudioWorkletProcessor: class {
          port = recorderPort;
        },
        registerProcessor(id: string, ctor: new (opts: AudioWorkletNodeOptions) => Processor) {
          expect(id).toBe(name);
          processor = new ctor(options);
        },
      });
      return node;
    },
  );
  const controller = new AbortController();
  const onLimit = vi.fn();
  const onLevel = vi.fn<(level: number) => void>();
  const onMicrophone = vi.fn<(label: string) => void>();
  return {
    start: () => startScribeRecording(controller.signal, onLimit, onLevel, onMicrophone),
    render: (samples: Float32Array) => processor.process([[samples]]),
    getUserMedia,
    addModule,
    close,
    node,
    controller,
    onLimit,
    onLevel,
    onMicrophone,
    stream,
    track,
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("Scribe microphone capture", () => {
  it("reads the current input selection for each capture and reports the granted track", async () => {
    const first = microphone();
    await first.start();
    expect(first.getUserMedia).toHaveBeenCalledExactlyOnceWith({
      audio: {
        echoCancellation: false,
        noiseSuppression: true,
        autoGainControl: true,
      },
    });
    first.controller.abort();

    vi.mocked(getScribeMicrophone).mockReturnValueOnce({ deviceId: "usb-1", label: "Old label" });
    const second = microphone();
    await second.start();
    expect(second.getUserMedia).toHaveBeenCalledExactlyOnceWith({
      audio: {
        echoCancellation: false,
        noiseSuppression: true,
        autoGainControl: true,
        deviceId: { exact: "usb-1" },
      },
    });
    expect(second.onMicrophone).toHaveBeenCalledExactlyOnceWith(second.track.label);
    second.controller.abort();
  });

  it("downsamples 48 kHz hardware audio cleanly to 16 kHz mono PCM16", async () => {
    const mic = microphone(48_000);
    const recording = await mic.start();
    // 14,400 samples at 48 kHz = 0.3 seconds -> exactly 4,800 samples at 16 kHz.
    const input = new Float32Array(14_400);
    input.fill(0.5);
    // Feed in realistic 128-sample Web Audio render quanta.
    for (let i = 0; i < input.length; i += 128) {
      mic.render(input.subarray(i, Math.min(i + 128, input.length)));
    }
    const pcm = new Int16Array(await recording.finish());
    expect(pcm.length).toBe(4_800);
    expect(pcm[0]).toBe(16384);
    expect(pcm[pcm.length - 1]).toBe(16384);
  });

  it("downsamples 44.1 kHz hardware audio cleanly to 16 kHz mono PCM16", async () => {
    const mic = microphone(44_100);
    const recording = await mic.start();
    // 22,050 samples at 44.1 kHz = 0.5 seconds -> ~8,000 samples at 16 kHz.
    const input = new Float32Array(22_050);
    for (let i = 0; i < input.length; i++) {
      input[i] = 0.25 * Math.sin((2 * Math.PI * 440 * i) / 44_100);
    }
    for (let i = 0; i < input.length; i += 128) {
      mic.render(input.subarray(i, Math.min(i + 128, input.length)));
    }
    const pcm = new Int16Array(await recording.finish());
    expect(pcm.length).toBeGreaterThanOrEqual(7_998);
    expect(pcm.length).toBeLessThanOrEqual(8_001);
    const peak = pcm.reduce((acc, sample) => Math.max(acc, Math.abs(sample)), 0);
    expect(peak).toBeGreaterThan(7_500);
    expect(peak).toBeLessThan(8_500);
  });

  it.each(["NotFoundError", "OverconstrainedError"])(
    "explains how to replace an unavailable selected mic without retrying (%s)",
    async (name) => {
      vi.mocked(getScribeMicrophone).mockReturnValueOnce({ deviceId: "usb-1", label: "Desk Mic" });
      const mic = microphone();
      mic.getUserMedia.mockRejectedValueOnce(new DOMException("Unavailable", name));
      await expect(mic.start()).rejects.toThrow(/Desk Mic.*Settings → General → Dictation/);
      expect(mic.getUserMedia).toHaveBeenCalledOnce();
      expect(mic.onMicrophone).not.toHaveBeenCalled();
    },
  );

  it("keeps the permission guidance for a named microphone", async () => {
    vi.mocked(getScribeMicrophone).mockReturnValueOnce({ deviceId: "usb-1", label: "Desk Mic" });
    const mic = microphone();
    mic.getUserMedia.mockRejectedValueOnce(new DOMException("Denied", "NotAllowedError"));
    await expect(mic.start()).rejects.toThrow(/System Settings → Privacy & Security → Microphone/);
    expect(mic.getUserMedia).toHaveBeenCalledOnce();
  });

  it("returns only the recorded samples as clipped, signed little-endian PCM16", async () => {
    const mic = microphone();
    const recording = await mic.start();
    expect(mic.onMicrophone).toHaveBeenCalledExactlyOnceWith(mic.track.label);
    const samples = new Float32Array(4_800);
    samples.set([-2, -0.5, 0, 0.5, 2]);
    mic.render(samples);
    const pcm = new Uint8Array(await recording.finish());
    expect(pcm.byteLength).toBe(9_600);
    expect([...pcm.subarray(0, 10)]).toEqual([0, 128, 0, 192, 0, 0, 0, 64, 255, 127]);
    expect(mic.track.stop).toHaveBeenCalledOnce();
    expect(mic.close).toHaveBeenCalledOnce();
    expect(mic.onLimit).not.toHaveBeenCalled();
  });

  it("meters bounded PCM in windows, with immediate attack and a gradual return to silence", async () => {
    const mic = microphone();
    const recording = await mic.start();
    const quantum = new Float32Array(128);
    for (const amplitude of [0, 0.003, 0.03, 2, 0]) {
      quantum.fill(amplitude);
      // 16 kHz / (5 * 128 samples) = 25 meter messages per second.
      for (let i = 0; i < 5; i++) mic.render(quantum);
    }
    await Promise.resolve();
    expect(mic.onLevel).toHaveBeenCalledTimes(5);
    const levels = mic.onLevel.mock.calls.map(([level]) => level);
    expect(levels[0]).toBe(0);
    expect(levels[1]).toBeGreaterThan(0);
    expect(levels[2]).toBeGreaterThan(levels[1]!);
    expect(levels[2]).toBeLessThan(1);
    expect(levels[3]).toBe(1);
    expect(levels[4]).toBeCloseTo(0.72);
    for (let i = 0; i < 30 * 5; i++) mic.render(quantum);
    await Promise.resolve();
    expect(mic.onLevel.mock.lastCall?.[0]).toBeLessThan(0.001);
    // A queued reading is not delivered after Finish, and no new readings are generated.
    mic.render(new Float32Array(640).fill(0.1));
    mic.onLevel.mockClear();
    await recording.finish();
    expect(mic.render(quantum)).toBe(false);
    expect(mic.onLevel).not.toHaveBeenCalled();
  });

  it("stops at the exact sample cap even if the renderer handles the limit late", async () => {
    const mic = microphone();
    const recording = await mic.start();
    expect(mic.render(new Float32Array(1_440_000 - 1))).toBe(true);
    expect(mic.render(Float32Array.of(1, -1))).toBe(false);
    expect(mic.render(Float32Array.of(-1))).toBe(false);
    await Promise.resolve();
    expect(mic.track.stop).toHaveBeenCalledOnce();
    expect(mic.onLimit).toHaveBeenCalledOnce();
    const pcm = new DataView(await recording.finish());
    expect(pcm.byteLength).toBe(2_880_000);
    expect(pcm.getInt16(pcm.byteLength - 2, true)).toBe(32767);
  });

  it("releases the mic at the wall-clock deadline when the device never supplies samples", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const mic = microphone();
    const recording = await mic.start();
    await vi.advanceTimersByTimeAsync(90_000);
    expect(mic.onLimit).toHaveBeenCalledOnce();
    expect(mic.track.stop).toHaveBeenCalledOnce();
    await expect(recording.finish()).rejects.toThrow(/too short/);
  });

  it("rejects short audio without asking for automatic submission", async () => {
    const mic = microphone();
    const recording = await mic.start();
    mic.render(new Float32Array(4_799));
    await expect(recording.finish()).rejects.toThrow(/too short/);
    expect(mic.track.stop).toHaveBeenCalledOnce();
    expect(mic.onLimit).not.toHaveBeenCalled();
  });

  it("cancels before permission resolves and stops a late microphone grant", async () => {
    const mic = microphone();
    const permission = Promise.withResolvers<typeof mic.stream>();
    mic.getUserMedia.mockReturnValue(permission.promise);
    const pending = mic.start();
    mic.controller.abort();
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    permission.resolve(mic.stream);
    await Promise.resolve();
    expect(mic.track.stop).toHaveBeenCalledOnce();
    expect(mic.onMicrophone).not.toHaveBeenCalled();
    expect(mic.addModule).not.toHaveBeenCalled();
    expect(mic.onLimit).not.toHaveBeenCalled();
  });

  it("releases the stream when cancelled while loading the worklet", async () => {
    const mic = microphone();
    const loading = Promise.withResolvers<void>();
    mic.addModule.mockReturnValue(loading.promise);
    const pending = mic.start();
    await Promise.resolve();
    mic.controller.abort();
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    expect(mic.track.stop).toHaveBeenCalledOnce();
    expect(mic.close).toHaveBeenCalledOnce();
    loading.resolve();
  });

  it("discards pending audio when aborted during finish", async () => {
    const mic = microphone();
    const recording = await mic.start();
    mic.render(new Float32Array(4_800));
    const pending = recording.finish();
    mic.controller.abort();
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    expect(mic.track.stop).toHaveBeenCalledOnce();
    expect(mic.onLimit).not.toHaveBeenCalled();
    expect(mic.onLevel).not.toHaveBeenCalled();
  });

  it("releases a disconnected microphone and surfaces the failure through finish", async () => {
    const mic = microphone();
    const recording = await mic.start();
    mic.track.dispatchEvent(new Event("ended"));
    expect(mic.track.stop).toHaveBeenCalledOnce();
    expect(mic.onLimit).toHaveBeenCalledOnce();
    await expect(recording.finish()).rejects.toThrow(/disconnected/);
  });

  it("rejects non-finite samples rather than silently sending damaged audio", async () => {
    const mic = microphone();
    const recording = await mic.start();
    expect(() => mic.render(Float32Array.of(Number.NaN))).toThrow(/Invalid microphone sample/);
    mic.node.onprocessorerror?.(); // Chromium reports an exception in process() on the owning node.
    expect(mic.onLimit).toHaveBeenCalledOnce();
    await expect(recording.finish()).rejects.toThrow(/process microphone audio/);
  });
});
