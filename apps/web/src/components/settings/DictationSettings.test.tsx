// @vitest-environment jsdom

import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { getScribeMicrophone } from "~/lib/scribeMicrophonePreference";
import { DictationSettings } from "./DictationSettings";

vi.mock("./settingsLayout", () => ({
  SettingsSection: ({ children }: { children: ReactNode }) => children,
  SettingsRow: ({ status, control }: { status: ReactNode; control: ReactNode }) => (
    <>
      {status}
      {control}
    </>
  ),
  SettingResetButton: () => null,
}));

afterEach(() => vi.unstubAllGlobals());

it.each(["permission", "enumeration"] as const)(
  "only requests access explicitly and releases all tracks when leaving during %s",
  async (pending) => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const tracks = [{ stop: vi.fn() }, { stop: vi.fn() }];
    const stream = { getTracks: () => tracks };
    const permission = Promise.withResolvers<typeof stream>();
    const enumeration = Promise.withResolvers<MediaDeviceInfo[]>();
    const enumerateDevices = vi.fn().mockResolvedValueOnce([]).mockReturnValue(enumeration.promise);
    const getUserMedia = vi.fn(() => permission.promise);
    vi.stubGlobal("navigator", {
      mediaDevices: Object.assign(new EventTarget(), { enumerateDevices, getUserMedia }),
    });
    const host = document.createElement("div");
    const root = createRoot(host);
    await act(() => root.render(<DictationSettings />));
    expect(getUserMedia).not.toHaveBeenCalled();
    expect(host.querySelector('[role="status"]')?.textContent).toContain(
      "No individual microphones",
    );
    const button = host.querySelector("button")!;
    expect(button.textContent).toBe("Allow microphone access");
    await act(() => button.click());
    expect(getUserMedia).toHaveBeenCalledWith({ audio: true });
    if (pending === "enumeration") await act(() => permission.resolve(stream));
    await act(() => root.unmount());
    if (pending === "permission") await act(() => permission.resolve(stream));
    for (const track of tracks) expect(track.stop).toHaveBeenCalledOnce();
    await act(() => enumeration.resolve([]));
    for (const track of tracks) expect(track.stop).toHaveBeenCalledOnce();
  },
);

it("remembers the chosen mic across settings visits and keeps it selected when disconnected", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const inputs = [
    { kind: "audioinput", deviceId: "default", label: "Default - MacBook Pro Microphone" },
    { kind: "audioinput", deviceId: "usb", label: "Desk microphone" },
  ];
  const mediaDevices = Object.assign(new EventTarget(), { enumerateDevices: async () => inputs });
  vi.stubGlobal("navigator", { mediaDevices });
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  try {
    await act(() => root.render(<DictationSettings />));
    const trigger = host.querySelector<HTMLButtonElement>('[role="combobox"]')!;
    await act(() => {
      trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
    });
    const deskMic = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(
      (option) => option.textContent === "Desk microphone",
    );
    expect(deskMic).toBeDefined();
    await act(() => deskMic!.click());
    expect(getScribeMicrophone()).toEqual({ deviceId: "usb", label: "Desk microphone" });
    await act(() => root.render(null));
    inputs.pop();
    await act(() => root.render(<DictationSettings />));
    expect(host.querySelector('[role="combobox"]')?.textContent).toBe("Desk microphone");
    expect(host.querySelector('[role="status"]')?.textContent).toMatch(/unavailable/i);
    inputs.push({ kind: "audioinput", deviceId: "usb", label: "Desk microphone" });
    await act(() => {
      mediaDevices.dispatchEvent(new Event("devicechange"));
    });
    expect(host.querySelector('[role="status"]')?.textContent).toBe("");
  } finally {
    await act(() => root.unmount());
    host.remove();
    window.localStorage.clear();
  }
});
