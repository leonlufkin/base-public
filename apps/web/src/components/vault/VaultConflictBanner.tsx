import { collapseVaultDiff, diffVaultText, type VaultDiffRow } from "@t3tools/shared/vaultDiff";
import { TriangleAlertIcon } from "lucide-react";
import { useMemo, useState } from "react";

import { Alert, AlertAction, AlertDescription, AlertTitle } from "~/components/ui/alert";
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
import { cn } from "~/lib/utils";

import type { VaultNoteConflict } from "./vaultNoteSession";

/** Rows of the comparison drawn at once; a longer one says it was cut. */
const MAXIMUM_REVIEW_ROWS = 1_500;
const REVIEW_CONTEXT_LINES = 3;

export type VaultConflictChoice = "overwrite" | "keep-theirs" | "save-copy";

function ReviewCell(props: {
  readonly line: number | null;
  readonly text: string | null;
  readonly changed: boolean;
}) {
  return (
    <div
      className={cn(
        "flex min-w-0 gap-2 px-2 font-mono text-xs leading-5",
        props.text === null && "bg-muted/40",
        props.changed && props.text !== null && "bg-warning/12",
      )}
    >
      <span className="w-9 shrink-0 text-right text-muted-foreground select-none">
        {props.line ?? ""}
      </span>
      <span className="min-w-0 flex-1 break-words whitespace-pre-wrap">{props.text ?? ""}</span>
    </div>
  );
}

function ReviewRow({ row }: { readonly row: VaultDiffRow }) {
  const changed = row.kind !== "same";
  return (
    <div className="grid grid-cols-2 divide-x divide-border/60">
      <ReviewCell line={row.leftLine} text={row.left} changed={changed} />
      <ReviewCell line={row.rightLine} text={row.right} changed={changed} />
    </div>
  );
}

/** The file on disk beside the text in the editor, differing lines marked, long unchanged runs folded. */
function VaultConflictReview(props: { readonly diskText: string; readonly mineText: string }) {
  const { sections, truncated, aligned } = useMemo(() => {
    const diff = diffVaultText(props.diskText, props.mineText);
    return {
      ...collapseVaultDiff(diff, REVIEW_CONTEXT_LINES, MAXIMUM_REVIEW_ROWS),
      aligned: diff.aligned,
    };
  }, [props.diskText, props.mineText]);
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <div className="grid grid-cols-2 gap-px text-xs font-medium text-muted-foreground">
        <span className="px-2">On disk</span>
        <span className="px-2">Mine</span>
      </div>
      <div className="overflow-hidden rounded-lg border border-border/60">
        {sections.length === 0 ? (
          <p className="px-3 py-2 text-xs text-muted-foreground">Both versions are empty.</p>
        ) : (
          sections.map((section) =>
            section.kind === "unchanged" ? (
              <p
                key={`unchanged-${section.leftLine}`}
                className="border-y border-border/60 bg-muted/40 px-3 py-0.5 text-center text-xs text-muted-foreground first:border-t-0 last:border-b-0"
              >
                {section.count} unchanged {section.count === 1 ? "line" : "lines"}
              </p>
            ) : (
              section.rows.map((row) => (
                <ReviewRow key={`${row.leftLine ?? "-"}:${row.rightLine ?? "-"}`} row={row} />
              ))
            ),
          )
        )}
      </div>
      {truncated ? (
        <p className="text-xs text-muted-foreground">
          The comparison is long; only its first {MAXIMUM_REVIEW_ROWS} lines are shown.
        </p>
      ) : null}
      {aligned ? null : (
        <p className="text-xs text-muted-foreground">
          These versions are too large to line up; differing parts are shown as replaced.
        </p>
      )}
    </div>
  );
}

/**
 * Shown while the file and the editor disagree. Nothing is saved until the
 * user picks which text wins; the editor keeps what was typed meanwhile.
 */
export function VaultConflictBanner(props: {
  readonly conflict: VaultNoteConflict;
  readonly mineText: string;
  readonly canWrite: boolean;
  /** The choice being carried out; its buttons wait. */
  readonly busy: boolean;
  readonly onChoose: (choice: VaultConflictChoice) => void;
}) {
  const { conflict, busy } = props;
  const [reviewOpen, setReviewOpen] = useState(false);
  const diskText = conflict.kind === "changed" ? conflict.diskText : null;
  const choose = (choice: VaultConflictChoice) => {
    setReviewOpen(false);
    props.onChoose(choice);
  };
  const choices = (
    <>
      <Button
        size="sm"
        variant="outline"
        disabled={busy || !props.canWrite}
        onClick={() => choose("overwrite")}
      >
        {conflict.kind === "deleted" ? "Save mine here" : "Overwrite with mine"}
      </Button>
      <Button size="sm" variant="outline" disabled={busy} onClick={() => choose("keep-theirs")}>
        {conflict.kind === "deleted" ? "Discard mine" : "Keep theirs"}
      </Button>
      <Button
        size="sm"
        variant="outline"
        disabled={busy || !props.canWrite}
        onClick={() => choose("save-copy")}
      >
        Save mine as a copy
      </Button>
    </>
  );

  return (
    <>
      <Alert variant="warning" controlAlignment="first-line" className="mx-3 mt-3">
        <TriangleAlertIcon />
        <AlertTitle>
          {conflict.kind === "deleted"
            ? "This note was deleted or moved on disk"
            : "This note changed on disk"}
        </AlertTitle>
        <AlertDescription>
          <p>
            {conflict.kind === "deleted"
              ? "Your text is kept here and has not been saved."
              : "Another editor or an agent saved it after you started typing. Your text is kept here and has not been saved."}
          </p>
          <AlertAction className="flex-wrap">
            {diskText === null ? null : (
              <Button size="sm" variant="outline" onClick={() => setReviewOpen(true)}>
                Review changes
              </Button>
            )}
            {choices}
          </AlertAction>
        </AlertDescription>
      </Alert>
      {/* Outside the alert, whose slots would lay a dialog out as its icon. */}
      {diskText === null ? null : (
        <Dialog open={reviewOpen} onOpenChange={setReviewOpen}>
          <DialogPopup className="sm:max-w-5xl">
            <DialogHeader>
              <DialogTitle>Review changes</DialogTitle>
              <DialogDescription>
                The file on disk is on the left, your unsaved text on the right.
              </DialogDescription>
            </DialogHeader>
            <DialogPanel>
              <VaultConflictReview diskText={diskText} mineText={props.mineText} />
            </DialogPanel>
            <DialogFooter className="flex-wrap">{choices}</DialogFooter>
          </DialogPopup>
        </Dialog>
      )}
    </>
  );
}
