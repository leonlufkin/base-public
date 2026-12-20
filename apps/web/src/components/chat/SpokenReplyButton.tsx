import { Volume2Icon, VolumeXIcon } from "lucide-react";
import { stopSpeechPlayback, useSpeechPlayback } from "~/lib/speechPlayback";
import { toggleThreadAutoSpeak, useThreadAutoSpeak } from "~/lib/spokenReplyStore";
import { cn } from "~/lib/utils";
import { Button } from "../ui/button";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";

export function SpokenReplyButton({ threadKey }: { threadKey: string | null }) {
  const autoSpeak = useThreadAutoSpeak(threadKey);
  const playback = useSpeechPlayback();
  const isSpeaking = playback.phase === "loading" || playback.phase === "speaking";

  if (!threadKey) return null;

  const handleClick = () => {
    if (isSpeaking) {
      stopSpeechPlayback();
      return;
    }
    const next = toggleThreadAutoSpeak(threadKey);
    if (!next) {
      stopSpeechPlayback();
    }
  };

  const label = isSpeaking
    ? "Stop spoken reply"
    : autoSpeak
      ? "Disable spoken replies for this thread"
      : "Enable spoken replies for this thread";

  const tooltipText = isSpeaking
    ? "Stop speaking (Esc)"
    : autoSpeak
      ? "Spoken replies on for this thread · Click to turn off"
      : "Spoken replies off · Auto-enables when you dictate";

  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            size="icon-sm"
            variant={isSpeaking || autoSpeak ? "secondary" : "ghost-muted"}
            aria-label={label}
            aria-pressed={autoSpeak || isSpeaking}
            onPointerDown={(event) => event.preventDefault()}
            onClick={handleClick}
          />
        }
      >
        {autoSpeak || isSpeaking ? (
          <Volume2Icon className={cn(isSpeaking && "animate-pulse")} />
        ) : (
          <VolumeXIcon />
        )}
      </TooltipTrigger>
      <TooltipPopup>{tooltipText}</TooltipPopup>
    </Tooltip>
  );
}
