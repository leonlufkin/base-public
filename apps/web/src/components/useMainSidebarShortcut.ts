import type { ResolvedKeybindingsConfig } from "@t3tools/contracts";
import { useEffect } from "react";
import { isRichTextBoldShortcut, resolveShortcutCommand } from "../keybindings";
import { isEditableFocused } from "../lib/editableFocus";
import { isPreviewFocused } from "../lib/previewFocus";
import { isTerminalFocused } from "../lib/terminalFocus";
import { useSidebar } from "./ui/sidebar";

export function useMainSidebarShortcut(
  keybindings: ResolvedKeybindingsConfig,
  usagePageOpen: boolean,
) {
  const { toggleSidebar } = useSidebar();
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing) return;
      const target = event.target instanceof HTMLElement ? event.target : null;
      if (target?.closest("[data-keybinding-capture]")) return;
      if (isRichTextBoldShortcut(event) && target?.closest('[data-composer-rich-text="true"]')) {
        // Code's default sidebar chord is also bold in the rich-text composer.
        return;
      }
      const command = resolveShortcutCommand(event, keybindings, {
        context: {
          usagePageOpen,
          editableFocus: isEditableFocused(target),
          terminalFocus: isTerminalFocused(),
          previewFocus: isPreviewFocused(),
          composerFocus: !!target?.closest('[data-testid="composer-editor"]'),
        },
      });
      if (command !== "sidebar.toggle") return;
      event.preventDefault();
      event.stopPropagation();
      if (!event.repeat) toggleSidebar();
    };
    // Capture before a focused editor applies its own shortcut. Native preview
    // guests instead deliver the resolved command through the desktop bridge.
    window.addEventListener("keydown", onKeyDown, true);
    const unsubscribe = window.desktopBridge?.onMenuAction?.((command) => {
      if (command === "sidebar.toggle") toggleSidebar();
    });
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      unsubscribe?.();
    };
  }, [keybindings, toggleSidebar, usagePageOpen]);
}
