// @vitest-environment jsdom

import { useAtomValue } from "@effect/atom-react";
import { Atom } from "effect/reactivity";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterAll, afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

import { DEFAULT_RESOLVED_KEYBINDINGS } from "../keybindingDefaults";
import { primaryServerKeybindingsAtom } from "../state/server";
import { Sidebar, SidebarProvider } from "./ui/sidebar";
import { useMainSidebarShortcut } from "./useMainSidebarShortcut";
import { useVaultPageShortcuts } from "./vault/useVaultPageShortcuts";

vi.hoisted(() => vi.stubEnv("VITE_PRODUCT_PROFILE", "base"));
vi.mock("../state/server", () => ({
  primaryServerKeybindingsAtom: Atom.make(DEFAULT_RESOLVED_KEYBINDINGS),
}));
afterAll(() => vi.unstubAllEnvs());

const save = vi.fn();
function VaultEditor() {
  useVaultPageShortcuts({ save, quickOpen: vi.fn(), cycleViewMode: vi.fn(), searchText: vi.fn() });
  return <textarea aria-label="Note" />;
}

function Workspace() {
  useMainSidebarShortcut(useAtomValue(primaryServerKeybindingsAtom), false);
  return (
    <>
      <Sidebar aria-label="Threads" />
      <VaultEditor />
    </>
  );
}

let root: Root;
let mount: HTMLDivElement;
beforeEach(() => {
  save.mockClear();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("cookieStore", { set: vi.fn() });
  vi.stubGlobal("matchMedia", () => ({
    matches: false,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));
  vi.spyOn(navigator, "platform", "get").mockReturnValue("MacIntel");
  mount = document.createElement("div");
  document.body.append(mount);
  root = createRoot(mount);
});

afterEach(async () => {
  await act(() => root.unmount());
  mount.remove();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("opens and closes the main sidebar with Cmd+S while the Base vault editor keeps focus", async () => {
  await act(() =>
    root.render(
      <SidebarProvider>
        <Workspace />
      </SidebarProvider>,
    ),
  );
  const editor = mount.querySelector("textarea")!;
  const sidebar = mount.querySelector('[aria-label="Threads"]')!;
  const state = () => sidebar.closest("[data-sidebar-state]")?.getAttribute("data-sidebar-state");
  editor.focus();
  expect(state()).toBe("expanded");
  for (const expected of ["collapsed", "expanded"]) {
    const chord = new KeyboardEvent("keydown", {
      key: "s",
      code: "KeyS",
      metaKey: true,
      bubbles: true,
      cancelable: true,
    });
    await act(() => {
      editor.dispatchEvent(chord);
    });
    expect(chord.defaultPrevented).toBe(true);
    expect(state()).toBe(expected);
    expect(document.activeElement).toBe(editor);
    expect(save).not.toHaveBeenCalled();
  }
});

it("toggles the same sidebar when a focused native preview forwards the resolved command", async () => {
  let dispatch: ((command: string) => void) | undefined;
  vi.stubGlobal("desktopBridge", {
    onMenuAction(listener: (command: string) => void) {
      dispatch = listener;
      return () => {
        dispatch = undefined;
      };
    },
  });
  await act(() =>
    root.render(
      <SidebarProvider>
        <Workspace />
      </SidebarProvider>,
    ),
  );
  const sidebar = mount.querySelector('[data-slot="sidebar"]')!;
  await act(() => dispatch?.("sidebar.toggle"));
  expect(sidebar.getAttribute("data-state")).toBe("collapsed");
  await act(() => dispatch?.("sidebar.toggle"));
  expect(sidebar.getAttribute("data-state")).toBe("expanded");
});
