/// <reference lib="es2024.promise" />

import { APP_BASE_NAME } from "../branding";
import { getScribeMicrophone } from "./scribeMicrophonePreference";
import workletUrl from "./scribeRecording.worklet.js?url&no-inline";

const sampleRate = 16_000;
const minSamples = 4_800;
const maxSeconds = 90;
const maxSamples = maxSeconds * sampleRate;

function unavailableMicrophone(label: string | undefined, fallback: string) {
  if (label === undefined) return new Error(fallback);
  const name = label ? ` “${label}”` : "";
  return new Error(
    `The selected microphone${name} is unavailable. Reconnect it or choose another microphone in Settings → General → Dictation.`,
  );
}

function microphoneError(error: unknown, label: string | undefined) {
  if (error instanceof DOMException) {
    switch (error.name) {
      case "NotAllowedError":
      case "SecurityError":
        return new Error(
          `Allow ${APP_BASE_NAME} to use the microphone in System Settings → Privacy & Security → Microphone.`,
        );
      case "NotFoundError":
      case "OverconstrainedError":
        return unavailableMicrophone(
          label,
          "No microphone found. Connect a microphone and try again.",
        );
      case "NotReadableError":
        return new Error(
          `${APP_BASE_NAME} couldn’t open the microphone. Check your audio input and try again.`,
        );
    }
  }
  return error instanceof Error ? error : new Error("Couldn’t start the microphone. Try again.");
}

function stopTracks(stream: MediaStream) {
  for (const track of stream.getTracks()) track.stop();
}

/**
 * At the limit or on capture failure, the mic is released and onLimit signals the caller to
 * call finish(). That promise returns bounded raw PCM or rejects with the capture failure.
 * Aborting releases the mic without notifying onLimit or returning any audio.
 */
export async function startScribeRecording(
  signal: AbortSignal,
  onLimit: () => void,
  onLevel: (level: number) => void,
  onMicrophone: (label: string) => void,
): Promise<{ finish(): Promise<ArrayBuffer> }> {
  signal.throwIfAborted();
  const selected = getScribeMicrophone();
  let stream: MediaStream | undefined;
  let context: AudioContext | undefined;
  let node: AudioWorkletNode | undefined;
  let source: MediaStreamAudioSourceNode | undefined;
  let released = false;
  let started = false;
  let finishing = false;
  let deadline: ReturnType<typeof setTimeout> | undefined;
  const audio = Promise.withResolvers<ArrayBuffer>();

  function release() {
    released = true;
    clearTimeout(deadline);
    signal.removeEventListener("abort", onAbort);
    if (stream) {
      for (const track of stream.getAudioTracks()) track.removeEventListener("ended", onEnded);
      stopTracks(stream);
      stream = undefined;
    }
    if (node) {
      node.onprocessorerror = null;
      node.port.onmessage = null;
      node.port.close();
      node.disconnect();
      node = undefined;
    }
    source?.disconnect();
    source = undefined;
    if (context) {
      context.onstatechange = null;
      if (context.state !== "closed") void context.close().catch(() => undefined);
      context = undefined;
    }
  }

  function fail(reason: unknown) {
    if (released) return;
    release();
    audio.reject(reason);
    if (started && !finishing && !signal.aborted) onLimit();
  }

  function onAbort() {
    fail(signal.reason);
  }

  function onEnded() {
    fail(
      unavailableMicrophone(
        selected?.label,
        "The microphone disconnected. Check your audio input and try again.",
      ),
    );
  }

  async function setup() {
    if (!navigator.mediaDevices?.getUserMedia)
      throw new Error("Microphone capture is unavailable.");
    // Disable WebRTC echoCancellation: on macOS it activates VoiceProcessingIO,
    // which aggressively gates speech and introduces zero-sample dropouts on
    // built-in and Bluetooth microphones.
    const audioConstraints: MediaTrackConstraints = {
      echoCancellation: false,
      noiseSuppression: true,
      autoGainControl: true,
      ...(selected ? { deviceId: { exact: selected.deviceId } } : {}),
    };
    const granted = await navigator.mediaDevices.getUserMedia({
      audio: audioConstraints,
    });
    // Chromium's permission prompt cannot be cancelled. Never adopt a late grant.
    if (released) {
      stopTracks(granted);
      return;
    }
    stream = granted;
    const tracks = stream.getAudioTracks();
    if (!tracks.length || tracks.some((track) => track.readyState === "ended")) {
      throw unavailableMicrophone(
        selected?.label,
        "No active microphone found. Check your audio input and try again.",
      );
    }
    // Report the granted track, not a saved label that may have changed.
    onMicrophone(tracks[0]!.label.trim());
    for (const track of tracks) track.addEventListener("ended", onEnded);

    // Open at the hardware's native sample rate and resample cleanly to 16 kHz inside
    // the AudioWorklet, avoiding CoreAudio sample-rate lock failures and dropouts.
    context = new AudioContext();
    await Promise.all([context.audioWorklet.addModule(workletUrl), context.resume()]);
    if (released) return;
    if (
      context.state !== "running" ||
      !Number.isFinite(context.sampleRate) ||
      context.sampleRate <= 0
    ) {
      throw new Error(
        "Couldn’t start microphone audio capture. Check your audio input and try again.",
      );
    }
    const ctx = context;
    ctx.onstatechange = () => {
      if (ctx.state !== "running")
        fail(new Error("Microphone capture was interrupted. Try again."));
    };
    node = new AudioWorkletNode(ctx, "scribe-recorder", {
      channelCount: 1,
      channelCountMode: "explicit",
      channelInterpretation: "speakers",
      outputChannelCount: [1],
      processorOptions: {
        maxSamples,
        meterWindowSamples: sampleRate / 25,
        inputSampleRate: ctx.sampleRate,
        outputSampleRate: sampleRate,
      },
    });
    node.onprocessorerror = () =>
      fail(new Error("Couldn’t process microphone audio. Try recording again."));
    node.port.onmessage = ({ data }: MessageEvent<unknown>) => {
      if (released) return;
      if (typeof data === "number" && data >= 0 && data <= 1) {
        if (!finishing) onLevel(data);
        return;
      }
      if (
        !(data instanceof ArrayBuffer) ||
        data.byteLength % 2 !== 0 ||
        data.byteLength > maxSamples * 2
      ) {
        fail(new Error("The microphone returned invalid audio. Try recording again."));
      } else if (data.byteLength < minSamples * 2) {
        fail(
          new Error("The recording is too short. Speak for at least 0.3 seconds and try again."),
        );
      } else {
        release();
        audio.resolve(data);
        if (!finishing) onLimit();
      }
    };
    source = ctx.createMediaStreamSource(stream);
    source.connect(node);
    node.connect(ctx.destination); // Only the worklet's silent output reaches the speakers.
    // A device delivering no frames must not leave the mic open indefinitely. The worklet
    // enforces the sample limit independently, even if renderer timers are throttled.
    deadline = setTimeout(() => node?.port.postMessage("finish"), maxSeconds * 1_000);
  }

  signal.addEventListener("abort", onAbort, { once: true });
  try {
    // Audio can reject before setup completes (abort during permission/resume or a lost track).
    await Promise.race([setup(), audio.promise]);
    signal.throwIfAborted();
  } catch (error) {
    if (!released) release();
    signal.throwIfAborted();
    throw microphoneError(error, selected?.label);
  }
  started = true;
  return {
    async finish() {
      signal.throwIfAborted();
      if (node && !finishing) {
        finishing = true;
        node.port.postMessage("finish");
      }
      const bytes = await audio.promise;
      signal.throwIfAborted();
      return bytes;
    },
  };
}
