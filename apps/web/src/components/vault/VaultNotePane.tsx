import type { EnvironmentId, VaultNoteSummary } from "@t3tools/contracts";
import { vaultOffsetOfLine } from "@t3tools/shared/vaultEditing";
import type { VaultLinkAtOffset, VaultLinkResolver } from "@t3tools/shared/vaultLinks";
import { vaultNoteTitle } from "@t3tools/shared/vaultTree";
import { CircleAlertIcon, FileQuestionIcon } from "lucide-react";
import { useEffect, useRef } from "react";

import { Alert, AlertAction, AlertDescription, AlertTitle } from "~/components/ui/alert";
import { Button } from "~/components/ui/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "~/components/ui/empty";
import { Spinner } from "~/components/ui/spinner";
import { useDebouncedValue } from "~/state/queries";
import { cn } from "~/lib/utils";

import { revealLineInPreview } from "./previewReveal";
import { VaultConflictBanner, type VaultConflictChoice } from "./VaultConflictBanner";
import type { VaultViewMode } from "./vaultClientState";
import { VaultMarkdownPreview, type VaultPreviewLinkTarget } from "./VaultMarkdownPreview";
import type { VaultNoteSession, VaultNoteSessionSnapshot } from "./vaultNoteSession";
import { VaultSourceEditor, type VaultLineReveal } from "./VaultSourceEditor";

/** The preview follows typing after this pause, so a keystroke never waits for a render. */
const PREVIEW_DELAY_MS = 200;

/**
 * The centre of the vault: the open note as source, as a rendered preview, or
 * both, with whatever stands between the buffer and the file shown above it.
 */
export function VaultNotePane(props: {
  readonly environmentId: EnvironmentId;
  /** Absolute path of the vault on the environment's host; null until the index has arrived. */
  readonly root: string | null;
  readonly path: string;
  readonly session: VaultNoteSession | null;
  readonly snapshot: VaultNoteSessionSnapshot;
  readonly viewMode: VaultViewMode;
  readonly canWrite: boolean;
  readonly notes: ReadonlyArray<VaultNoteSummary>;
  readonly resolver: VaultLinkResolver;
  readonly reveal: VaultLineReveal | null;
  /** The conflict choice being carried out. */
  readonly conflictBusy: boolean;
  readonly onChooseConflict: (choice: VaultConflictChoice) => void;
  readonly onFollowLink: (link: VaultLinkAtOffset) => void;
  readonly onOpenPreviewLink: (link: VaultPreviewLinkTarget) => void;
  readonly onToggleTask: (line: number, completed: boolean) => void;
  readonly onCreateMissingNote: () => void;
}) {
  const { session, snapshot, viewMode, reveal, root } = props;
  const previewRef = useRef<HTMLDivElement>(null);
  const previewText = useDebouncedValue(snapshot.text, PREVIEW_DELAY_MS);
  const showSource = viewMode !== "preview";
  const showPreview = viewMode !== "source";

  // The newest text, read when a reveal fires rather than re-running the reveal on every keystroke.
  const textRef = useRef(snapshot.text);
  useEffect(() => {
    textRef.current = snapshot.text;
  }, [snapshot.text]);
  const revealId = reveal?.id;
  const revealLine = reveal?.line;
  useEffect(() => {
    const container = previewRef.current;
    if (container === null || revealLine === undefined || !showPreview) return;
    const text = textRef.current;
    const from = vaultOffsetOfLine(text, revealLine);
    const newline = text.indexOf("\n", from);
    return revealLineInPreview(container, text.slice(from, newline < 0 ? text.length : newline));
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- A new request for the same line scrolls again.
  }, [revealId, revealLine, showPreview]);

  if (session === null || snapshot.phase === "loading") {
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center">
        <Spinner size="md" tone="muted" />
      </div>
    );
  }

  if (snapshot.phase === "failed") {
    const missing = snapshot.loadFailure?.code === "not_found";
    return (
      <Empty size="compact">
        <EmptyMedia variant="icon">
          {missing ? <FileQuestionIcon /> : <CircleAlertIcon />}
        </EmptyMedia>
        <EmptyHeader>
          <EmptyTitle>{missing ? "No such note" : "This note could not be opened"}</EmptyTitle>
          <EmptyDescription>
            {snapshot.loadFailure?.message ?? "The environment did not answer."}
          </EmptyDescription>
        </EmptyHeader>
        <EmptyContent>
          {missing && props.canWrite ? (
            <Button size="sm" onClick={props.onCreateMissingNote}>
              Create “{vaultNoteTitle(props.path).slice(0, 80)}”
            </Button>
          ) : (
            <Button size="sm" variant="outline" onClick={() => void session.checkDisk()}>
              Try again
            </Button>
          )}
        </EmptyContent>
      </Empty>
    );
  }

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      {snapshot.conflict === null ? null : (
        <VaultConflictBanner
          conflict={snapshot.conflict}
          mineText={snapshot.text}
          canWrite={props.canWrite}
          busy={props.conflictBusy || snapshot.saving}
          onChoose={props.onChooseConflict}
        />
      )}
      {snapshot.saveFailure === null || snapshot.conflict !== null ? null : (
        <Alert variant="error" className="mx-3 mt-3">
          <CircleAlertIcon />
          <AlertTitle>This note is not saved</AlertTitle>
          <AlertDescription>
            {snapshot.saveFailure} Your text is kept here and in this browser.
          </AlertDescription>
          <AlertAction>
            <Button size="sm" variant="outline" onClick={() => void session.flush()}>
              Try again
            </Button>
          </AlertAction>
        </Alert>
      )}
      <div
        className={cn(
          "grid min-h-0 flex-1",
          showSource && showPreview
            ? "grid-cols-2 divide-x divide-border/60 max-md:grid-cols-1 max-md:grid-rows-2 max-md:divide-x-0 max-md:divide-y"
            : "grid-cols-1",
        )}
      >
        {showSource ? (
          <VaultSourceEditor
            // A note's caret, completion and scroll position are its own.
            key={props.path}
            className="min-h-0"
            text={snapshot.text}
            readOnly={!props.canWrite}
            noteTitle={vaultNoteTitle(props.path)}
            notes={props.notes}
            resolver={props.resolver}
            reveal={reveal}
            onEdit={session.edit}
            onUndo={session.undo}
            onRedo={session.redo}
            onBlur={() => void session.flush()}
            onFollowLink={props.onFollowLink}
          />
        ) : null}
        {showPreview ? (
          <div ref={previewRef} className="min-h-0 min-w-0 overflow-y-auto overscroll-contain">
            {root === null ? null : (
              <VaultMarkdownPreview
                environmentId={props.environmentId}
                root={root}
                notePath={props.path}
                text={showSource ? previewText : snapshot.text}
                links={snapshot.document?.links ?? []}
                resolver={props.resolver}
                onOpenLink={props.onOpenPreviewLink}
                onToggleTask={
                  props.canWrite && snapshot.conflict === null ? props.onToggleTask : undefined
                }
              />
            )}
          </div>
        ) : null}
      </div>
    </div>
  );
}
