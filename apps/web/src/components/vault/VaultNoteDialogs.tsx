import { isVaultNotePathShape, vaultNoteTitleProblem } from "@t3tools/shared/vaultTree";
import { useId, useState } from "react";

import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "~/components/ui/alert-dialog";
import { Button } from "~/components/ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "~/components/ui/dialog";
import { Input } from "~/components/ui/input";
import { Label } from "~/components/ui/label";

/**
 * Asks for a note's name and folder, for a new note and for a rename alike.
 * `onSubmit` resolves to the reason the environment refused, or null when it
 * worked, in which case the caller closes the dialog.
 */
export function VaultNoteNameDialog(props: {
  readonly heading: string;
  readonly description: string;
  readonly submitLabel: string;
  readonly initialName: string;
  readonly initialFolder: string;
  readonly onSubmit: (input: {
    readonly name: string;
    readonly folder: string;
  }) => Promise<string | null>;
  readonly onClose: () => void;
}) {
  const id = useId();
  const [name, setName] = useState(props.initialName);
  const [folder, setFolder] = useState(props.initialFolder);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const trimmedFolder = folder.trim().replace(/^\/+|\/+$/g, "");
  const nameProblem = vaultNoteTitleProblem(name);
  const folderProblem =
    trimmedFolder.length === 0 || isVaultNotePathShape(trimmedFolder)
      ? null
      : "Enter a folder inside the vault, such as ideas/physics.";
  const problem = (name.length === 0 ? null : nameProblem) ?? folderProblem ?? failure;

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) props.onClose();
      }}
    >
      <DialogPopup className="sm:max-w-md">
        <form
          className="flex min-h-0 flex-col"
          onSubmit={(event) => {
            event.preventDefault();
            if (busy || nameProblem !== null || folderProblem !== null) return;
            setBusy(true);
            setFailure(null);
            void props.onSubmit({ name: name.trim(), folder: trimmedFolder }).then((refusal) => {
              setBusy(false);
              setFailure(refusal);
            });
          }}
        >
          <DialogHeader>
            <DialogTitle>{props.heading}</DialogTitle>
            <DialogDescription>{props.description}</DialogDescription>
          </DialogHeader>
          <DialogPanel>
            <div className="flex flex-col gap-4">
              <div className="flex flex-col gap-1.5">
                <Label htmlFor={`${id}-name`}>Name</Label>
                <Input
                  id={`${id}-name`}
                  autoFocus
                  value={name}
                  maxLength={200}
                  spellCheck={false}
                  aria-invalid={problem !== null || undefined}
                  aria-describedby={problem === null ? undefined : `${id}-problem`}
                  onChange={(event) => {
                    setName(event.target.value);
                    setFailure(null);
                  }}
                />
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor={`${id}-folder`}>Folder</Label>
                <Input
                  id={`${id}-folder`}
                  font="mono"
                  value={folder}
                  maxLength={400}
                  placeholder="Vault root"
                  spellCheck={false}
                  onChange={(event) => {
                    setFolder(event.target.value);
                    setFailure(null);
                  }}
                />
              </div>
              {problem === null ? null : (
                <p
                  id={`${id}-problem`}
                  role="alert"
                  className="text-sm text-destructive-foreground"
                >
                  {problem}
                </p>
              )}
            </div>
          </DialogPanel>
          <DialogFooter>
            <Button type="button" variant="outline" disabled={busy} onClick={props.onClose}>
              Cancel
            </Button>
            <Button
              type="submit"
              disabled={busy || nameProblem !== null || folderProblem !== null}
              aria-busy={busy}
            >
              {props.submitLabel}
            </Button>
          </DialogFooter>
        </form>
      </DialogPopup>
    </Dialog>
  );
}

/** Confirms moving a note to the vault's trash. `onConfirm` resolves like `VaultNoteNameDialog.onSubmit`. */
export function VaultDeleteNoteDialog(props: {
  readonly title: string;
  readonly onConfirm: () => Promise<string | null>;
  readonly onClose: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  return (
    <AlertDialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) props.onClose();
      }}
    >
      <AlertDialogPopup>
        <AlertDialogHeader>
          <AlertDialogTitle>Delete “{props.title}”?</AlertDialogTitle>
          <AlertDialogDescription>
            The note moves to the vault’s .trash folder, where it stays until you empty it. Links to
            it in other notes are left as they are.
          </AlertDialogDescription>
          {failure === null ? null : (
            <p role="alert" className="text-sm text-destructive-foreground">
              {failure}
            </p>
          )}
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogClose render={<Button variant="outline" disabled={busy} />}>
            Cancel
          </AlertDialogClose>
          <Button
            variant="destructive"
            disabled={busy}
            aria-busy={busy}
            onClick={() => {
              setBusy(true);
              setFailure(null);
              void props.onConfirm().then((refusal) => {
                setBusy(false);
                setFailure(refusal);
              });
            }}
          >
            Move to trash
          </Button>
        </AlertDialogFooter>
      </AlertDialogPopup>
    </AlertDialog>
  );
}
