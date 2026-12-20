// @vitest-environment jsdom

import { Editor } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { captureDictationInsertion } from "~/composer-dictation";
import { startScribeRecording } from "~/lib/scribeRecording";
import { toastManager } from "../ui/toast";
import { ScribeDictationButton } from "./ScribeDictationButton";

vi.mock("~/lib/scribeRecording", () => ({ startScribeRecording: vi.fn() }));

let root: Root;
let host: HTMLDivElement;
let editor: Editor;
let transcript: PromiseWithResolvers<string>;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  editor = new Editor({ extensions: [StarterKit], content: "<p>Fix the typo now.</p>" });
  transcript = Promise.withResolvers<string>();
  vi.mocked(startScribeRecording).mockImplementation(async (_signal, _limit, _level, onMic) => {
    onMic("USB Headset");
    return { finish: async () => new ArrayBuffer(9_600) };
  });
});

afterEach(async () => {
  await act(() => root.unmount());
  editor.destroy();
  host.remove();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

const scribe = {
  checkReady: async () => {},
  transcribe: vi.fn((_pcm: ArrayBuffer, _requestId: string) => transcript.promise),
  cancel: vi.fn(async (_requestId: string): Promise<void> => undefined),
};
const onActiveChange = () => {};
async function renderDraft(
  key: string,
  extra?: {
    onDictationStart?: () => void;
    onTranscriptInserted?: (text: string) => void;
  },
) {
  await act(() =>
    root.render(
      <ScribeDictationButton
        key={key}
        scribe={scribe}
        captureInsertion={() => captureDictationInsertion(editor)}
        onActiveChange={onActiveChange}
        {...(extra?.onDictationStart ? { onDictationStart: extra.onDictationStart } : {})}
        {...(extra?.onTranscriptInserted
          ? { onTranscriptInserted: extra.onTranscriptInserted }
          : {})}
      />,
    ),
  );
}

async function click(label: string) {
  const button = host.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
  expect(button).not.toBeNull();
  await act(() => button!.click());
}

it("replaces the original selection even if the caret moved, and the change is undoable", async () => {
  const onDictationStart = vi.fn();
  const onTranscriptInserted = vi.fn();
  await renderDraft("thread-a", { onDictationStart, onTranscriptInserted });
  editor.commands.setTextSelection({ from: 9, to: 13 });
  await click("Dictate with Scribe");
  expect(onDictationStart).toHaveBeenCalledOnce();
  editor.commands.setTextSelection(1);
  await click("Finish recording and transcribe");
  await act(() => transcript.resolve("regression"));
  expect(editor.getText()).toBe("Fix the regression now.");
  expect(onTranscriptInserted).toHaveBeenCalledExactlyOnceWith("regression");
  expect(scribe.transcribe).toHaveBeenCalledWith(expect.any(ArrayBuffer), expect.any(String));
  expect(scribe.cancel).not.toHaveBeenCalled();
  editor.commands.undo();
  expect(editor.getText()).toBe("Fix the typo now.");
});

it("finishes recording on Enter and keeps decoding if the window loses visibility", async () => {
  const onTranscriptInserted = vi.fn();
  await renderDraft("thread-a", { onTranscriptInserted });
  await click("Dictate with Scribe");
  await act(() => {
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  });
  expect(host.querySelector('[role="status"]')?.textContent).toContain("Transcribing");

  Object.defineProperty(document, "hidden", { configurable: true, get: () => true });
  try {
    await act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(scribe.cancel).not.toHaveBeenCalled();
    await act(() => transcript.resolve("spoken reply"));
    expect(onTranscriptInserted).toHaveBeenCalledExactlyOnceWith("spoken reply");
    expect(editor.getText()).toContain("spoken reply");
  } finally {
    Object.defineProperty(document, "hidden", { configurable: true, get: () => false });
  }
});

it("shows ten quiet bars that grow with speech, then swaps them for processing dots", async () => {
  await renderDraft("thread-a");
  await click("Dictate with Scribe");
  const onLevel = vi.mocked(startScribeRecording).mock.calls[0]![2];
  const capsule = host.querySelector('[role="group"] > [aria-hidden="true"]')!;
  const heights = () =>
    Array.from(capsule.children, (bar) => parseFloat((bar as HTMLSpanElement).style.height));
  onLevel(0);
  const quiet = heights();
  expect(quiet).toHaveLength(10);
  expect(quiet.every((height) => height >= 3 && height < 5)).toBe(true);
  onLevel(0.9);
  const speech = heights();
  expect(speech.every((height, index) => height > quiet[index]! && height <= 19)).toBe(true);
  expect(new Set(speech).size).toBeGreaterThan(1);
  await click("Finish recording and transcribe");
  expect(capsule.children).toHaveLength(3);
  onLevel(1);
  expect(capsule.firstElementChild?.getAttribute("style")).not.toContain("height");
  await act(() => transcript.resolve("done"));
  expect(capsule.isConnected).toBe(false);
});

it("names the captured mic through decode failure, but not for a later failed start", async () => {
  using toast = vi.spyOn(toastManager, "add").mockReturnValue("error");
  await renderDraft("thread-a");
  await click("Dictate with Scribe");
  const status = host.querySelector('[role="status"]')!;
  expect(status.textContent).toContain("Mic: USB Headset");
  await click("Finish recording and transcribe");
  expect(status.textContent).toContain("Mic: USB Headset");
  await act(() => transcript.reject(new Error("No transcript")));
  expect(toast).toHaveBeenLastCalledWith(
    expect.objectContaining({
      title: expect.stringContaining("USB Headset"),
      description: "No transcript",
    }),
  );

  vi.mocked(startScribeRecording).mockRejectedValueOnce(new Error("No input device"));
  await click("Dictate with Scribe");
  expect(toast).toHaveBeenLastCalledWith(
    expect.objectContaining({ title: "Dictation unavailable", description: "No input device" }),
  );
});

it("holds the waveform phase still for reduced motion without hiding the speech level", async () => {
  await renderDraft("thread-a");
  vi.stubGlobal("matchMedia", () => ({ matches: true }));
  await click("Dictate with Scribe");
  const onLevel = vi.mocked(startScribeRecording).mock.calls[0]![2];
  const bar = host.querySelector<HTMLSpanElement>('[aria-hidden="true"] > span')!;
  const now = vi.spyOn(performance, "now");
  try {
    now.mockReturnValue(1000);
    onLevel(0.8);
    const speaking = bar.style.height;
    now.mockReturnValue(1100);
    onLevel(0.8);
    expect(bar.style.height).toBe(speaking);
    onLevel(0);
    expect(parseFloat(bar.style.height)).toBeLessThan(parseFloat(speaking));
  } finally {
    now.mockRestore();
  }
});

it("Escape discards capture before any audio is sent for decoding", async () => {
  await renderDraft("thread-a");
  await click("Dictate with Scribe");
  await act(() => {
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  });
  expect(vi.mocked(startScribeRecording).mock.calls[0]?.[0].aborted).toBe(true);
  expect(scribe.transcribe).not.toHaveBeenCalled();
  expect(scribe.cancel).not.toHaveBeenCalled();
  expect(host.querySelector('[role="group"]')).toBeNull();
});

it.each(["discard", "switch draft"])("a late result cannot insert after %s", async (action) => {
  await renderDraft("thread-a");
  await click("Dictate with Scribe");
  await click("Finish recording and transcribe");
  const requestId = scribe.transcribe.mock.calls[0]![1];
  scribe.cancel.mockRejectedValueOnce(new Error("Already stopped"));
  if (action === "discard") await click("Discard dictation");
  else await renderDraft("thread-b");
  expect(vi.mocked(startScribeRecording).mock.calls[0]?.[0].aborted).toBe(true);
  expect(scribe.cancel).toHaveBeenCalledExactlyOnceWith(requestId);
  await act(() => transcript.resolve("old recording"));
  expect(editor.getText()).toBe("Fix the typo now.");
});

it("an old decode cannot cancel or insert into a fresh dictation", async () => {
  await renderDraft("thread-a");
  await click("Dictate with Scribe");
  await click("Finish recording and transcribe");
  const first = transcript;
  await click("Discard dictation");
  transcript = Promise.withResolvers<string>();
  await click("Dictate with Scribe");
  await click("Finish recording and transcribe");
  const firstId = scribe.transcribe.mock.calls[0]![1];
  const secondId = scribe.transcribe.mock.calls[1]![1];
  expect(firstId).not.toBe(secondId);
  await act(() => first.resolve("discarded"));
  expect(host.querySelector('[role="status"]')?.textContent).toContain("Transcribing");
  await act(() => transcript.resolve("fresh"));
  expect(editor.getText()).toContain("fresh");
  expect(editor.getText()).not.toContain("discarded");
  expect(scribe.cancel).toHaveBeenCalledExactlyOnceWith(firstId);
});

it("never replaces text edited while Whisper is decoding", async () => {
  await renderDraft("thread-a");
  await click("Dictate with Scribe");
  await click("Finish recording and transcribe");
  editor.commands.setContent("<p>New instructions.</p>");
  await act(() => transcript.resolve("outdated recording"));
  expect(editor.getText()).toBe("New instructions.");
});
