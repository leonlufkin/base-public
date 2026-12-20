import { useAtomValue } from "@effect/atom-react";
import { isMacPlatform } from "@t3tools/shared/keybindings";
import { useEffect, useRef } from "react";

import { resolveShortcutCommand } from "../../keybindings";
import { isEditableFocused } from "../../lib/editableFocus";
import { primaryServerKeybindingsAtom } from "../../state/server";

export interface VaultPageShortcuts {
  /** Cmd/Ctrl-S. */
  readonly save: () => void;
  /** Cmd/Ctrl-P. */
  readonly quickOpen: () => void;
  /** Cmd/Ctrl-E. */
  readonly cycleViewMode: () => void;
  /** Cmd/Ctrl-Shift-F. */
  readonly searchText: () => void;
}

/**
 * The vault page's own chords, live while the page is mounted. They are not
 * in the keybinding settings: those commands are a fixed list in contracts
 * that names no page-level command. The listener runs before the app-wide
 * ones, because Cmd-P and Cmd-S mean something else on a thread. A chord the
 * owner gave the sidebar toggle is left to it, so the sidebar opens and closes
 * the same way on every page.
 */
export function useVaultPageShortcuts(shortcuts: VaultPageShortcuts): void {
  const latest = useRef(shortcuts);
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const latestKeybindings = useRef(keybindings);
  useEffect(() => {
    latestKeybindings.current = keybindings;
  });
  useEffect(() => {
    latest.current = shortcuts;
  });
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.altKey || event.isComposing) return;
      // On macOS Ctrl-P and Ctrl-E move the caret in a text field; only Cmd is a chord there.
      const mac = isMacPlatform(navigator.platform);
      if (mac ? !event.metaKey || event.ctrlKey : !event.ctrlKey || event.metaKey) return;
      // A dialog or the command palette has the keyboard: the page behind it stays as it is.
      if (
        event.target instanceof Element &&
        event.target.closest('[data-keybinding-capture], [role="dialog"], [role="alertdialog"]')
      ) {
        return;
      }
      if (
        resolveShortcutCommand(event, latestKeybindings.current, {
          context: { editableFocus: isEditableFocused(event.target) },
        }) === "sidebar.toggle"
      ) {
        return;
      }
      const key = event.key.toLowerCase();
      const run =
        key === "s" && !event.shiftKey
          ? latest.current.save
          : key === "p" && !event.shiftKey
            ? latest.current.quickOpen
            : key === "e" && !event.shiftKey
              ? latest.current.cycleViewMode
              : key === "f" && event.shiftKey
                ? latest.current.searchText
                : null;
      if (run === null) return;
      event.preventDefault();
      event.stopPropagation();
      run();
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, []);
}
