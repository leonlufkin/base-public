import type { DesktopBridge } from "@t3tools/contracts";
import { MicIcon, XIcon } from "lucide-react";
import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { startScribeRecording } from "~/lib/scribeRecording";
import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";

// Scribe's ten bar profiles and periods (in seconds), in display order.
const bars = [
  [0.44, 0.58],
  [0.64, 0.42],
  [0.82, 0.66],
  [0.58, 0.5],
  [1, 0.74],
  [0.86, 0.46],
  [0.68, 0.62],
  [0.8, 0.4],
  [0.56, 0.7],
  [0.42, 0.54],
] as const;

// What the status line says in each active phase, in the order a dictation passes through them.
const status = {
  connecting: "Preparing Scribe…",
  preparing: "Preparing microphone…",
  recording: "Recording",
  transcribing: "Transcribing…",
} as const;

type Phase = "idle" | keyof typeof status;

function paintWaveform(capsule: HTMLSpanElement, level: number, time: number) {
  const energy = level ** 0.72;
  bars.forEach(([profile, period], index) => {
    const bar = capsule.children[index] as HTMLSpanElement;
    const motion = (Math.sin((time * 2 * Math.PI) / period + index * 0.71) + 1) / 2;
    const nominal = 3.4 + profile * (1.2 + 13 * energy);
    const height = nominal * (0.94 + (0.06 + 0.22 * energy) * motion);
    bar.style.height = `${Math.min(19, Math.max(3, height)).toFixed(2)}px`;
  });
}

export function ScribeDictationButton({
  scribe,
  captureInsertion,
  onActiveChange,
  onDictationStart,
  onTranscriptInserted,
}: {
  scribe: NonNullable<DesktopBridge["scribe"]>;
  captureInsertion: () => ((transcript: string) => boolean) | null;
  onActiveChange: (active: boolean) => void;
  onDictationStart?: () => void;
  onTranscriptInserted?: (transcript: string) => void;
}) {
  const [phase, setPhase] = useState<Phase>("idle");
  const [microphone, setMicrophone] = useState<string | null>(null);
  const phaseRef = useRef<Phase>("idle");
  const session = useRef<{ abort: AbortController; finish: () => void } | null>(null);
  const waveform = useRef<HTMLSpanElement>(null);

  const updatePhase = useCallback((next: Phase) => {
    phaseRef.current = next;
    setPhase(next);
  }, []);

  const cancel = useCallback(() => {
    const pending = session.current;
    if (!pending) return;
    session.current = null;
    pending.abort.abort();
    pending.finish();
    updatePhase("idle");
    onActiveChange(false);
  }, [onActiveChange, updatePhase]);

  // The parent keys this control to the draft (including a queued edit or question answer).
  useLayoutEffect(() => cancel, [cancel]);

  async function start() {
    if (session.current) return;
    const insert = captureInsertion();
    if (!insert) return;
    // Barge-in: stop any active spoken reply immediately when the user speaks.
    onDictationStart?.();
    const abort = new AbortController();
    const { promise: finished, resolve: finish } = Promise.withResolvers<void>();
    session.current = { abort, finish };
    onActiveChange(true);
    let captureMic: string | null = null;
    setMicrophone(null);
    updatePhase("connecting");
    window.addEventListener(
      "keydown",
      (event) => {
        if (event.isComposing) return;
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopImmediatePropagation();
          cancel();
          return;
        }
        if (
          event.key === "Enter" &&
          !event.shiftKey &&
          !event.metaKey &&
          !event.ctrlKey &&
          !event.altKey &&
          phaseRef.current === "recording"
        ) {
          event.preventDefault();
          event.stopImmediatePropagation();
          session.current?.finish();
        }
      },
      { capture: true, signal: abort.signal },
    );
    document.addEventListener(
      "visibilitychange",
      () => {
        // Never discard an already-finished recording while WhisperKit is decoding.
        if (document.hidden && phaseRef.current !== "transcribing") {
          cancel();
        }
      },
      { signal: abort.signal },
    );
    try {
      // Check the local transcription backend before asking for the microphone.
      // A freshly launched Scribe holds this open while its model loads.
      await scribe.checkReady();
      abort.signal.throwIfAborted();
      updatePhase("preparing");
      const reducedMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)");
      const recording = await startScribeRecording(
        abort.signal,
        finish,
        (level) => {
          // The worklet drives this at most 25 times/second; no React update or animation timer.
          if (!abort.signal.aborted && waveform.current) {
            const time = reducedMotion?.matches ? 0 : performance.now() / 1000;
            paintWaveform(waveform.current, level, time);
          }
        },
        (label) => {
          captureMic = label || "Name unavailable";
          setMicrophone(captureMic);
        },
      );
      abort.signal.throwIfAborted();
      updatePhase("recording");
      await finished;
      abort.signal.throwIfAborted();
      updatePhase("transcribing");
      const pcm = await recording.finish();
      abort.signal.throwIfAborted();
      // @effect-diagnostics-next-line cryptoRandomUUID:off
      const requestId = crypto.randomUUID();
      const cancelDecode = () => void scribe.cancel(requestId).catch(() => undefined);
      abort.signal.addEventListener("abort", cancelDecode, { once: true });
      let transcript: string;
      try {
        transcript = await scribe.transcribe(pcm, requestId);
      } finally {
        abort.signal.removeEventListener("abort", cancelDecode);
      }
      if (!abort.signal.aborted) {
        if (insert(transcript)) {
          onTranscriptInserted?.(transcript);
        } else {
          toastManager.add({
            type: "error",
            title: "Draft changed. Copy your dictation instead.",
            description: transcript,
            timeout: 0,
          });
        }
      }
    } catch (error) {
      if (!abort.signal.aborted) {
        toastManager.add({
          type: "error",
          title: captureMic
            ? `Dictation unavailable · Mic: ${captureMic}`
            : "Dictation unavailable",
          description: error instanceof Error ? error.message : "Could not record with Scribe.",
          data: { hideCopyButton: true },
        });
      }
    } finally {
      if (session.current?.abort === abort) cancel();
    }
  }

  if (phase === "idle") {
    return (
      <Tooltip>
        <TooltipTrigger
          render={
            <Button
              size="icon-sm"
              variant="ghost"
              aria-label="Dictate with Scribe"
              onPointerDown={(event) => event.preventDefault()}
              onClick={() => void start()}
            />
          }
        >
          <MicIcon />
        </TooltipTrigger>
        <TooltipPopup>Dictate with Scribe on this Mac</TooltipPopup>
      </Tooltip>
    );
  }

  return (
    <div className="flex items-center gap-1" role="group" aria-label="Scribe dictation">
      <span
        aria-hidden="true"
        ref={phase === "recording" ? waveform : null}
        className="flex h-[30px] w-[70px] shrink-0 items-center justify-center gap-[2.2px] rounded-full border border-white/16 bg-[#141414]"
      >
        {phase === "recording"
          ? bars.map(([profile, period]) => (
              <span
                key={period}
                className="w-[2.7px] rounded-full bg-white/90 motion-safe:transition-[height] motion-safe:duration-[80ms]"
                style={{ height: 3.4 + profile * 1.2 }}
              />
            ))
          : [0, 1, 2].map((index) => (
              <span
                key={index}
                className="mx-[0.65px] size-1 rounded-full bg-white/90 motion-safe:animate-pulse motion-safe:[animation-iteration-count:2]"
                style={{ animationDuration: "720ms", animationDelay: `${-240 * index}ms` }}
              />
            ))}
      </span>
      {phase === "recording" ? (
        <Button
          size="sm"
          variant="secondary"
          aria-label="Finish recording and transcribe"
          onPointerDown={(event) => event.preventDefault()}
          onClick={() => session.current?.finish()}
        >
          Finish
        </Button>
      ) : null}
      <span role="status" className="min-w-0 text-xs leading-tight text-muted-foreground">
        {status[phase]}
        {microphone !== null && (
          <span className="block max-w-[min(12rem,24vw)] truncate" title={`Mic: ${microphone}`}>
            Mic: {microphone}
          </span>
        )}
      </span>
      <Button
        size="icon-sm"
        variant="ghost"
        aria-label="Discard dictation"
        title="Discard dictation (Esc)"
        onPointerDown={(event) => event.preventDefault()}
        onClick={cancel}
      >
        <XIcon />
      </Button>
    </div>
  );
}
