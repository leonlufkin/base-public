import { useCallback, useEffect, useRef, useState } from "react";
import { APP_BASE_NAME } from "~/branding";
import { useScribeMicrophone } from "~/lib/scribeMicrophonePreference";
import { Button } from "../ui/button";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { SettingResetButton, SettingsRow, SettingsSection } from "./settingsLayout";
import { searchableSetting } from "./settingsSearch";

export function DictationSettings() {
  const [selection, setSelection] = useScribeMicrophone();
  const [devices, setDevices] = useState<MediaDeviceInfo[] | null>(null);
  const [error, setError] = useState("");
  const [requesting, setRequesting] = useState(false);
  const lifetime = useRef<AbortController | null>(null);
  const generation = useRef(0);
  const media = navigator.mediaDevices;
  const refresh = useCallback(async () => {
    const request = ++generation.current;
    try {
      const all = await media.enumerateDevices();
      if (request !== generation.current) return;
      setDevices(all.filter((device) => device.kind === "audioinput"));
      setError("");
    } catch {
      if (request !== generation.current) return;
      setDevices([]);
      setError("Could not list microphones on this Mac.");
    }
  }, [media]);

  useEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    void refresh();
    media?.addEventListener("devicechange", refresh);
    return () => {
      ++generation.current;
      controller.abort();
      media?.removeEventListener("devicechange", refresh);
    };
  }, [media, refresh]);

  async function requestAccess() {
    const signal = lifetime.current?.signal;
    if (!signal || signal.aborted || requesting) return;
    setRequesting(true);
    try {
      const stream = await media.getUserMedia({ audio: true });
      const stop = () => stream.getTracks().forEach((track) => track.stop());
      if (signal.aborted) {
        stop();
        return;
      }
      signal.addEventListener("abort", stop, { once: true });
      try {
        await refresh();
      } finally {
        signal.removeEventListener("abort", stop);
        if (!signal.aborted) stop();
      }
    } catch (cause) {
      if (!signal.aborted) {
        setError(
          cause instanceof DOMException && cause.name === "NotAllowedError"
            ? `Allow microphone access for ${APP_BASE_NAME} in System Settings → Privacy & Security → Microphone.`
            : "Could not access a microphone. Check that one is connected and try again.",
        );
      }
    } finally {
      if (!signal.aborted) setRequesting(false);
    }
  }

  const inputs = (devices ?? []).filter(
    ({ deviceId }) => deviceId.trim() && deviceId !== "default" && deviceId !== "communications",
  );
  const options = inputs.map(({ deviceId, label }, index) => ({
    deviceId,
    label: label.trim() || `Microphone ${index + 1}`,
  }));
  const selected = options.find(({ deviceId }) => deviceId === selection?.deviceId);
  const missing = selection && !selected && devices !== null;
  const needsAccess =
    devices !== null &&
    (inputs.length === 0 ||
      devices.some((device) => !device.deviceId.trim() || !device.label.trim()));
  const status = requesting
    ? "Requesting microphone access…"
    : error ||
      (devices === null
        ? "Looking for microphones…"
        : missing
          ? "Selected microphone unavailable. Reconnect it or choose another input."
          : inputs.length === 0
            ? "No individual microphones listed."
            : needsAccess
              ? "Allow microphone access to see all microphone names."
              : "");
  const selectionLabel = selected?.label ?? (selection?.label || "Saved microphone");

  return (
    <SettingsSection id="dictation" title="Dictation">
      <SettingsRow
        {...searchableSetting("dictation-microphone")}
        description="Choose the audio input Scribe uses for dictation on this Mac."
        status={
          <>
            <span role="status">{status}</span>
            {needsAccess && typeof media?.getUserMedia === "function" && (
              <Button
                className="mt-1 block"
                size="sm"
                variant="outline"
                disabled={requesting}
                onClick={() => void requestAccess()}
              >
                Allow microphone access
              </Button>
            )}
          </>
        }
        resetAction={
          selection && <SettingResetButton label="microphone" onClick={() => setSelection(null)} />
        }
        control={
          <Select
            value={selection?.deviceId ?? "default"}
            onOpenChange={(open) => {
              if (open) void refresh();
            }}
            onValueChange={(value) => {
              if (value === "default") setSelection(null);
              else {
                const option = options.find(({ deviceId }) => deviceId === value);
                if (option) setSelection(option);
              }
            }}
          >
            <SelectTrigger size="sm" className="w-full sm:w-52" aria-label="Dictation microphone">
              <SelectValue>{selection ? selectionLabel : "System default"}</SelectValue>
            </SelectTrigger>
            <SelectPopup align="end" alignItemWithTrigger={false}>
              <SelectItem value="default">System default</SelectItem>
              {selection && !selected && (
                <SelectItem disabled value={selection.deviceId}>
                  {selectionLabel}
                </SelectItem>
              )}
              {options.map(({ deviceId, label }) => (
                <SelectItem key={deviceId} value={deviceId}>
                  {label}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        }
      />
    </SettingsSection>
  );
}
