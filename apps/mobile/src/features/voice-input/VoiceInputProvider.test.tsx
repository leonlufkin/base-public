// @vitest-environment jsdom
import { act, useEffect } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

import { useGlobalVoiceInput, VoiceInputProvider } from "./VoiceInputProvider";

const device = vi.hoisted(() => ({
  appState: "active",
  listeners: new Set<(state: string) => void>(),
  getTranscriber: vi.fn(),
  loadSpeechModule: vi.fn(),
  requestPermission: vi.fn(),
}));
vi.mock("react-native", () => ({
  Platform: { OS: "ios" },
  AppState: {
    get currentState() {
      return device.appState;
    },
    addEventListener: (_: string, listener: (state: string) => void) => {
      device.listeners.add(listener);
      return { remove: () => device.listeners.delete(listener) };
    },
  },
}));
vi.mock("expo-audio", () => ({
  RecordingPresets: { HIGH_QUALITY: {} },
  requestRecordingPermissionsAsync: device.requestPermission,
}));
vi.mock("expo-file-system", () => ({}));
vi.mock("expo-keep-awake", () => ({}));
vi.mock("react-native-reanimated", () => ({ useSharedValue: (value: unknown) => ({ value }) }));
vi.mock("../showcase/nativeShowcaseScene", () => ({ getNativeShowcaseScene: () => null }));
vi.mock("../../native/voiceTranscription", () => {
  device.loadSpeechModule();
  return { getLocalVoiceTranscriber: device.getTranscriber };
});

it("does not load speech on Home and refreshes mic availability when returning to a composer", async () => {
  let voice!: { isAvailable: boolean; setOwnerFocused(key: string, focused: boolean): void };
  function Composer() {
    const current = useGlobalVoiceInput();
    useEffect(() => {
      voice = current;
    }, [current]);
    return null;
  }
  const changeState = (state: string) => {
    device.appState = state;
    for (const listener of device.listeners) listener(state);
  };
  const prepare = vi.fn();
  device.getTranscriber.mockReturnValueOnce({ prepare }).mockReturnValueOnce(null);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const root = createRoot(document.createElement("div"));
  try {
    await act(() =>
      root.render(
        <VoiceInputProvider>
          <Composer />
        </VoiceInputProvider>,
      ),
    );
    expect(device.loadSpeechModule).not.toHaveBeenCalled();
    await act(async () => {
      voice.setOwnerFocused("draft", true);
    });
    await act(() => vi.dynamicImportSettled());
    expect(voice.isAvailable).toBe(true);
    await act(() => changeState("inactive"));
    await act(() => changeState("active"));
    expect(voice.isAvailable).toBe(true);
    expect(device.getTranscriber).toHaveBeenCalledOnce();
    await act(() => changeState("background"));
    await act(() => changeState("active"));
    await act(() => vi.dynamicImportSettled());
    expect(device.getTranscriber).toHaveBeenCalledTimes(2);
    expect(voice.isAvailable).toBe(false);
    expect(device.requestPermission).not.toHaveBeenCalled();
    expect(prepare).not.toHaveBeenCalled();
  } finally {
    await act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});
