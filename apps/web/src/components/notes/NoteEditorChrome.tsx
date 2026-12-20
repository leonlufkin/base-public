import { ArrowUpIcon, CheckIcon, CircleAlertIcon, CircleDotIcon, CloudOffIcon } from "lucide-react";
import { useState, type ReactNode } from "react";

import {
  AlertDialog,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../ui/alert-dialog";
import { Button } from "../ui/button";
import { noteSaveIndicator, type NoteSaveIndicator, type NoteSaveState } from "./noteSaveMachine";

const SAVE_LABELS: Record<NoteSaveIndicator, { readonly label: string; readonly icon: ReactNode }> =
  {
    saved: { label: "Saved", icon: <CheckIcon /> },
    saving: { label: "Saving…", icon: <ArrowUpIcon /> },
    unsaved: { label: "Unsaved", icon: <CircleDotIcon /> },
    offline: { label: "Offline", icon: <CloudOffIcon /> },
    error: { label: "Not saved", icon: <CircleAlertIcon /> },
  };

/**
 * Where the note's edits are: with the environment, on their way, or only
 * here. Always shown. Pressing it saves now, which is also how a failed save
 * is retried without waiting for the next attempt.
 */
export function NoteSaveStatus(props: {
  readonly save: NoteSaveState;
  readonly readOnly: boolean;
  readonly onSaveNow: () => void;
}) {
  const indicator = noteSaveIndicator(props.save);
  const { label, icon } = SAVE_LABELS[indicator];
  const detail =
    indicator === "offline"
      ? `The environment is out of reach. Your edits are kept here and saved when it is back. ${props.save.error ?? ""}`
      : indicator === "error"
        ? `The last save failed and will be tried again. ${props.save.error ?? ""}`
        : indicator === "unsaved"
          ? "Saves a moment after you stop editing. Press to save now."
          : indicator === "saving"
            ? "Sending your edits to the environment."
            : "The environment has every edit.";
  if (props.readOnly) {
    return (
      <span className="shrink-0 text-xs text-muted-foreground" role="status">
        Read-only
      </span>
    );
  }
  return (
    <Button
      size="xs"
      variant={indicator === "error" ? "ghost-destructive" : "ghost-muted"}
      role="status"
      aria-live="polite"
      title={detail.trim()}
      disabled={indicator === "saved" || indicator === "saving"}
      onClick={props.onSaveNow}
    >
      {icon}
      {label}
    </Button>
  );
}

/**
 * Shown when the note was deleted on the environment while it had edits here.
 * Nothing is lost until the owner decides: the edit becomes a new note, or is
 * dropped. `onKeep` and `onDiscard` reject with the reason when they fail.
 */
export function DeletedNoteDialog(props: {
  readonly onKeep: () => Promise<void>;
  readonly onDiscard: () => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const run = (action: () => Promise<void>) => {
    setBusy(true);
    setFailure(null);
    void action()
      .catch((cause: unknown) =>
        setFailure(cause instanceof Error ? cause.message : "The environment request failed."),
      )
      .finally(() => setBusy(false));
  };
  return (
    <AlertDialog open>
      <AlertDialogPopup>
        <AlertDialogHeader>
          <AlertDialogTitle>This note was deleted on another device</AlertDialogTitle>
          <AlertDialogDescription>
            The environment no longer holds it, so the edits you made here have nowhere to be saved.
            Keep them as a new note, or discard them.
          </AlertDialogDescription>
          {failure === null ? null : (
            <p role="alert" className="text-sm text-destructive-foreground">
              {failure}
            </p>
          )}
        </AlertDialogHeader>
        <AlertDialogFooter>
          <Button
            variant="destructive-outline"
            disabled={busy}
            onClick={() => run(props.onDiscard)}
          >
            Discard my edits
          </Button>
          <Button disabled={busy} aria-busy={busy} onClick={() => run(props.onKeep)}>
            Keep as a new note
          </Button>
        </AlertDialogFooter>
      </AlertDialogPopup>
    </AlertDialog>
  );
}
