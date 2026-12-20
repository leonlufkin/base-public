import { useCallback, useEffect, useState } from "react";
import {
  probeSpeechStatus,
  speakText,
  stopSpeechPlayback,
  useSpeechPlayback,
  type SpeechProviderStatus,
} from "~/lib/speechPlayback";
import { useSpeechPreferences } from "~/lib/speechPreferences";
import { Button } from "../ui/button";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import { SettingResetButton, SettingsRow, SettingsSection } from "./settingsLayout";
import { searchableSetting } from "./settingsSearch";

function formatEngineSummary(status: SpeechProviderStatus | null): string {
  if (!status) return "Checking speech engine…";
  switch (status.engine) {
    case "zonos3-desktop":
      return `Local neural TTS ready · ${status.model ?? "Zyphra/ZONOS3-Mini (MLX)"}`;
    case "zonos3-server":
      return `Server neural TTS ready · ${status.model ?? "Zyphra/ZONOS3-Mini (MLX)"}`;
    case "browser":
      return "Using system speech synthesis.";
    case "none":
      return "No text-to-speech engine detected.";
  }
}

export function SpeechSettings() {
  const [preferences, updatePreferences] = useSpeechPreferences();
  const playback = useSpeechPlayback();
  const [status, setStatus] = useState<SpeechProviderStatus | null>(null);
  const [testing, setTesting] = useState(false);

  const refresh = useCallback(async (force = false) => {
    const next = await probeSpeechStatus(force);
    setStatus(next);
  }, []);

  useEffect(() => {
    let active = true;
    void probeSpeechStatus(true).then((next) => {
      if (active) setStatus(next);
    });
    return () => {
      active = false;
    };
  }, []);

  const voices = status?.voices ?? [];
  const selectedVoice = voices.find(
    (voice) => voice.label === preferences.voice || voice.id === preferences.voice,
  );
  const voiceDisplayLabel = selectedVoice?.label ?? preferences.voice ?? "Default voice";
  const isPlaying = playback.phase === "loading" || playback.phase === "speaking";

  async function handleTestVoice() {
    if (isPlaying) {
      stopSpeechPlayback();
      return;
    }
    setTesting(true);
    try {
      await speakText("Spoken replies are active and ready.", {
        voice: preferences.voice,
      });
    } finally {
      setTesting(false);
    }
  }

  return (
    <SettingsSection id="spoken-replies" title="Spoken replies (TTS)">
      <SettingsRow
        {...searchableSetting("speech-auto-speak")}
        description="Automatically enable spoken replies for a thread whenever you dictate to a model. Press Esc or start speaking to interrupt."
        status={<span role="status">{formatEngineSummary(status)}</span>}
        control={
          <Switch
            checked={preferences.autoSpeakOnDictation}
            onCheckedChange={(checked) => updatePreferences({ autoSpeakOnDictation: checked })}
            aria-label="Auto-enable spoken replies when speaking"
          />
        }
      />
      <SettingsRow
        {...searchableSetting("speech-voice")}
        description="Choose the voice used for spoken model replies."
        resetAction={
          preferences.voice && (
            <SettingResetButton label="voice" onClick={() => updatePreferences({ voice: null })} />
          )
        }
        control={
          <div className="flex items-center gap-2">
            <Select
              value={preferences.voice ?? "default"}
              onOpenChange={(open) => {
                if (open) void refresh(true);
              }}
              onValueChange={(value) => {
                updatePreferences({ voice: value === "default" ? null : value });
              }}
            >
              <SelectTrigger size="sm" className="w-full sm:w-44" aria-label="Spoken reply voice">
                <SelectValue>{voiceDisplayLabel}</SelectValue>
              </SelectTrigger>
              <SelectPopup align="end" alignItemWithTrigger={false}>
                <SelectItem value="default">Default voice</SelectItem>
                {preferences.voice && !selectedVoice && (
                  <SelectItem value={preferences.voice}>{preferences.voice}</SelectItem>
                )}
                {voices.map((voice) => (
                  <SelectItem key={voice.id} value={voice.label}>
                    {voice.label}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
            <Button
              size="sm"
              variant="outline"
              disabled={!status?.available || testing}
              onClick={() => void handleTestVoice()}
            >
              {isPlaying ? "Stop" : "Test voice"}
            </Button>
          </div>
        }
      />
    </SettingsSection>
  );
}
