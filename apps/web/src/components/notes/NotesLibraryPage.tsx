import { useAtomValue } from "@effect/atom-react";
import { NOTE_LIMITS, NoteId, type EnvironmentId, type NoteSummary } from "@t3tools/contracts";
import { emptyNote, nextNoteRevision, noteDisplayTitle } from "@t3tools/shared/baseNotes";
import { Link, useNavigate } from "@tanstack/react-router";
import * as Schema from "effect/Schema";
import {
  MoreHorizontalIcon,
  NotebookPenIcon,
  PencilIcon,
  PlusIcon,
  Trash2Icon,
} from "lucide-react";
import { useId, useMemo, useState } from "react";

import { isElectron } from "~/env";
import { useLocalStorage } from "~/hooks/useLocalStorage";
import { useNowMinute } from "~/hooks/useNowMinute";
import { randomUUID } from "~/lib/utils";
import { baseEnvironment } from "~/state/base";
import { useBaseSurfaceEnvironmentIds } from "~/state/baseSurfaces";
import { useEnvironments } from "~/state/environments";
import { useNotesHttpAccess } from "~/state/notesAccess";
import { useEnvironmentQuery } from "~/state/query";
import { useAtomCommand } from "~/state/use-atom-command";
import { formatRelativeTimeLabel } from "~/timestampFormat";

import { WorkspacePageContainer } from "../WorkspacePageContainer";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../ui/alert-dialog";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "../ui/empty";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { ScrollArea } from "../ui/scroll-area";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { SidebarInset } from "../ui/sidebar";
import { Spinner } from "../ui/spinner";
import { toastManager } from "../ui/toast";
import { truncateUtf8 } from "./noteDocument";
import {
  NOTE_LIBRARY_SORTS,
  NOTE_LIBRARY_SORT_LABELS,
  filterAndSortNotes,
} from "./notesLibrary.logic";
import { noteRequestValue, useNoteDeviceName } from "./useNoteEnvironmentIo";

const TITLE_CHARACTERS = 160;
const NOTE_LIBRARY_SORT_STORAGE_KEY = "t3code:base-notes:library-sort:v1";
const LibrarySort = Schema.Literals(NOTE_LIBRARY_SORTS);

function shownTitle(note: { readonly title: string }): string {
  return Array.from(noteDisplayTitle(note)).slice(0, TITLE_CHARACTERS).join("");
}

function failureMessage(cause: unknown): string {
  return cause instanceof Error && cause.message.trim().length > 0
    ? cause.message
    : "The environment request failed.";
}

function NoteCover({ url }: { readonly url: string | null }) {
  // A cover that cannot be fetched (its blob is still uploading from the
  // device that drew it) falls back to the blank page instead of a broken image.
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  return (
    <span className="flex aspect-4/3 items-center justify-center overflow-hidden border-b border-border/60 bg-muted/60 text-muted-foreground/60">
      {url === null || failedUrl === url ? (
        <NotebookPenIcon aria-hidden className="size-6" />
      ) : (
        <img
          alt=""
          className="size-full object-cover object-top"
          decoding="async"
          draggable={false}
          loading="lazy"
          onError={() => setFailedUrl(url)}
          src={url}
        />
      )}
    </span>
  );
}

function NoteCard(props: {
  readonly environmentId: EnvironmentId;
  readonly note: NoteSummary;
  readonly coverUrl: string | null;
  readonly canWrite: boolean;
  readonly onRename: (note: NoteSummary) => void;
  readonly onDelete: (note: NoteSummary) => void;
}) {
  const { environmentId, note } = props;
  const title = shownTitle(note);
  const preview = Array.from(note.previewText).slice(0, NOTE_LIMITS.previewCharacters).join("");
  return (
    <li className="group relative flex min-w-0">
      <Link
        className="flex w-full min-w-0 flex-col overflow-hidden rounded-lg border border-border/60 bg-card text-start outline-none hover:border-border focus-visible:ring-2 focus-visible:ring-ring"
        params={{ environmentId, noteId: note.id }}
        to="/notes/$environmentId/$noteId"
      >
        <NoteCover url={props.coverUrl} />
        <span className="flex min-w-0 flex-col gap-1 p-3">
          <span className="truncate text-sm font-medium text-foreground">{title}</span>
          {preview.length > 0 ? (
            <span className="line-clamp-2 text-xs wrap-anywhere text-muted-foreground">
              {preview}
            </span>
          ) : null}
          <span className="truncate text-2xs text-muted-foreground/80 tabular-nums">
            {formatRelativeTimeLabel(note.updated)}
            {" · "}
            {note.pageCount === 1 ? "1 page" : `${note.pageCount} pages`}
          </span>
          {note.lastHandoff === null ? null : (
            <span className="flex min-w-0 items-center gap-1.5">
              <Badge size="sm" variant={note.lastHandoff.state === "sent" ? "success" : "error"}>
                {note.lastHandoff.state === "sent" ? "Handed off" : "Handoff failed"}
              </Badge>
              <span className="min-w-0 truncate text-2xs text-muted-foreground">
                {Array.from(note.lastHandoff.sessionName).slice(0, TITLE_CHARACTERS).join("")}
              </span>
            </span>
          )}
        </span>
      </Link>
      {props.canWrite ? (
        <div className="absolute end-1.5 top-1.5 opacity-0 group-focus-within:opacity-100 group-hover:opacity-100 has-[[data-popup-open]]:opacity-100 pointer-coarse:opacity-100">
          <Menu>
            <MenuTrigger
              render={
                <Button aria-label={`Actions for ${title}`} size="icon-xs" variant="outline" />
              }
            >
              <MoreHorizontalIcon />
            </MenuTrigger>
            <MenuPopup align="end">
              <MenuItem onClick={() => props.onRename(note)}>
                <PencilIcon />
                Rename
              </MenuItem>
              <MenuItem variant="destructive" onClick={() => props.onDelete(note)}>
                <Trash2Icon />
                Delete
              </MenuItem>
            </MenuPopup>
          </Menu>
        </div>
      ) : null}
    </li>
  );
}

/** Asks for a note's new title. `onSubmit` resolves with the reason it failed, or null. */
function RenameNoteDialog(props: {
  readonly note: NoteSummary;
  readonly onSubmit: (title: string) => Promise<string | null>;
  readonly onClose: () => void;
}) {
  const id = useId();
  const [title, setTitle] = useState(props.note.title);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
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
            if (busy) return;
            setBusy(true);
            setFailure(null);
            void props.onSubmit(title.trim()).then((refusal) => {
              setBusy(false);
              setFailure(refusal);
            });
          }}
        >
          <DialogHeader>
            <DialogTitle>Rename note</DialogTitle>
            <DialogDescription>An empty title shows as “Untitled note”.</DialogDescription>
          </DialogHeader>
          <DialogPanel>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor={`${id}-title`}>Title</Label>
              <Input
                id={`${id}-title`}
                autoFocus
                value={title}
                maxLength={240}
                onChange={(event) => {
                  setTitle(event.target.value);
                  setFailure(null);
                }}
              />
              {failure === null ? null : (
                <p role="alert" className="text-sm text-destructive-foreground">
                  {failure}
                </p>
              )}
            </div>
          </DialogPanel>
          <DialogFooter>
            <Button type="button" variant="outline" disabled={busy} onClick={props.onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={busy} aria-busy={busy}>
              Rename
            </Button>
          </DialogFooter>
        </form>
      </DialogPopup>
    </Dialog>
  );
}

function DeleteNoteDialog(props: {
  readonly note: NoteSummary;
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
          <AlertDialogTitle>Delete “{shownTitle(props.note)}”?</AlertDialogTitle>
          <AlertDialogDescription>
            The note and its {props.note.pageCount === 1 ? "page" : `${props.note.pageCount} pages`}{" "}
            are removed from this environment and from every device that syncs with it. A device
            that has edited the note since keeps its version.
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
            Delete note
          </Button>
        </AlertDialogFooter>
      </AlertDialogPopup>
    </AlertDialog>
  );
}

/** The notes of one environment as a grid of cards, with search, sorting and the note's own actions. */
function NotesLibrary(props: { readonly environmentId: EnvironmentId; readonly query: string }) {
  const { environmentId } = props;
  const list = useEnvironmentQuery(baseEnvironment.notes.list({ environmentId, input: {} }));
  const access = useNotesHttpAccess(environmentId, "read");
  const canWrite = useAtomValue(baseEnvironment.notes.put.permissionAtom(environmentId));
  const getNote = useAtomCommand(baseEnvironment.notes.get, { reportFailure: false });
  const putNote = useAtomCommand(baseEnvironment.notes.put, { reportFailure: false });
  const deleteNote = useAtomCommand(baseEnvironment.notes.delete, { reportFailure: false });
  const deviceName = useNoteDeviceName();
  const [sort] = useLocalStorage(NOTE_LIBRARY_SORT_STORAGE_KEY, "edited", LibrarySort);
  const [renaming, setRenaming] = useState<NoteSummary | null>(null);
  const [deleting, setDeleting] = useState<NoteSummary | null>(null);
  // Relative times are read from the clock at render; this keeps them current.
  useNowMinute();

  const notes = list.data?.notes ?? null;
  const shown = useMemo(
    () => (notes === null ? [] : filterAndSortNotes(notes, props.query, sort)),
    [notes, props.query, sort],
  );

  const rename = async (summary: NoteSummary, title: string): Promise<string | null> => {
    try {
      const held = noteRequestValue(
        await getNote({ environmentId, input: { noteId: summary.id } }),
      ).note;
      if (held === null) return "The note no longer exists on the environment.";
      const next = truncateUtf8(title, NOTE_LIMITS.maximumTitleBytes);
      if (next !== held.title) {
        const result = noteRequestValue(
          await putNote({
            environmentId,
            input: {
              note: nextNoteRevision(
                { ...held, title: next },
                { device: deviceName, now: new Date() },
              ),
              baseRevision: held.revision,
            },
          }),
        );
        if (result.status === "deleted") return "The note was deleted on the environment.";
        if (result.status === "conflict") {
          return "The note changed on another device just now. Try again.";
        }
      }
      setRenaming(null);
      return null;
    } catch (cause) {
      return failureMessage(cause);
    }
  };

  const remove = async (summary: NoteSummary): Promise<string | null> => {
    try {
      const result = noteRequestValue(
        await deleteNote({
          environmentId,
          input: { noteId: summary.id, deletedRevision: summary.revision },
        }),
      );
      setDeleting(null);
      if (result.status === "kept_newer") {
        toastManager.add({
          type: "info",
          title: "The note was kept",
          description:
            "Another device edited it after this list was loaded. Review the newer version before deleting it.",
        });
      }
      return null;
    } catch (cause) {
      return failureMessage(cause);
    }
  };

  if (notes === null) {
    return list.error === null ? (
      <div className="flex justify-center py-16">
        <Spinner size="lg" aria-label="Loading notes" />
      </div>
    ) : (
      <Empty>
        <EmptyHeader>
          <EmptyTitle>Notes could not be loaded</EmptyTitle>
          <EmptyDescription>{list.error}</EmptyDescription>
        </EmptyHeader>
        <Button size="sm" variant="outline" onClick={list.refresh}>
          Try again
        </Button>
      </Empty>
    );
  }
  if (notes.length === 0) {
    return (
      <Empty>
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <NotebookPenIcon />
          </EmptyMedia>
          <EmptyTitle>No notes yet</EmptyTitle>
          <EmptyDescription>
            {canWrite
              ? "Start a note here, or write one on an iPad: it appears as soon as it is saved."
              : "Notes written on a device that syncs with this environment appear here."}
          </EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  }
  return (
    <>
      {shown.length === 0 ? (
        <Empty size="compact">
          <EmptyHeader>
            <EmptyTitle>No note matches</EmptyTitle>
            <EmptyDescription>
              Search looks in titles and in the start of each note&rsquo;s text.
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        <ul className="grid grid-cols-[repeat(auto-fill,minmax(12rem,1fr))] gap-4">
          {shown.map((note) => (
            <NoteCard
              key={note.id}
              environmentId={environmentId}
              note={note}
              coverUrl={access.blobUrl(note.id, note.coverImageSha256)}
              canWrite={canWrite}
              onRename={setRenaming}
              onDelete={setDeleting}
            />
          ))}
        </ul>
      )}
      {renaming === null ? null : (
        <RenameNoteDialog
          key={renaming.id}
          note={renaming}
          onSubmit={(title) => rename(renaming, title)}
          onClose={() => setRenaming(null)}
        />
      )}
      {deleting === null ? null : (
        <DeleteNoteDialog
          key={deleting.id}
          note={deleting}
          onConfirm={() => remove(deleting)}
          onClose={() => setDeleting(null)}
        />
      )}
    </>
  );
}

function NewNoteButton({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const navigate = useNavigate();
  const canWrite = useAtomValue(baseEnvironment.notes.put.permissionAtom(environmentId));
  const putNote = useAtomCommand(baseEnvironment.notes.put, { reportFailure: false });
  const deviceName = useNoteDeviceName();
  const [creating, setCreating] = useState(false);

  const create = async () => {
    setCreating(true);
    const note = emptyNote({
      id: NoteId.make(randomUUID()),
      pageId: randomUUID(),
      device: deviceName,
      now: new Date(),
    });
    try {
      const result = noteRequestValue(
        await putNote({ environmentId, input: { note, baseRevision: 0 } }),
      );
      if (result.status !== "stored") {
        throw new Error("The environment already holds a note with that identifier. Try again.");
      }
      await navigate({
        to: "/notes/$environmentId/$noteId",
        params: { environmentId, noteId: note.id },
      });
    } catch (cause) {
      toastManager.add({
        type: "error",
        title: "Couldn’t create the note",
        description: failureMessage(cause),
      });
    } finally {
      setCreating(false);
    }
  };

  return (
    <Button
      size="sm"
      disabled={!canWrite || creating}
      aria-busy={creating}
      title={canWrite ? undefined : "This connection may not change notes."}
      onClick={() => void create()}
    >
      <PlusIcon aria-hidden />
      New note
    </Button>
  );
}

/** The Notes page: every note of an environment, and where a new one starts. */
export function NotesLibraryPage() {
  const environmentIds = useBaseSurfaceEnvironmentIds("notes");
  const { environments } = useEnvironments();
  const [chosen, setChosen] = useState<EnvironmentId | null>(null);
  const [query, setQuery] = useState("");
  const [sort, setSort] = useLocalStorage(NOTE_LIBRARY_SORT_STORAGE_KEY, "edited", LibrarySort);
  const environmentId =
    chosen !== null && environmentIds.includes(chosen) ? chosen : (environmentIds[0] ?? null);
  const labelOf = (id: EnvironmentId) =>
    environments.find((environment) => environment.environmentId === id)?.label ?? id;

  return (
    <SidebarInset className="isolate h-dvh min-h-0 overflow-hidden overscroll-y-none">
      <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-background text-foreground">
        <WorkspacePageHeader electron={isElectron} className="h-auto flex-wrap gap-y-2 py-2">
          <h1 className="flex shrink-0 items-center gap-2 text-sm font-medium">
            <NotebookPenIcon aria-hidden className="size-4 text-muted-foreground" />
            Notes
          </h1>
          {environmentIds.length > 1 && environmentId !== null ? (
            <Select
              value={environmentId}
              onValueChange={(value) => {
                const next = environmentIds.find((id) => id === value);
                if (next !== undefined) setChosen(next);
              }}
            >
              <SelectTrigger
                aria-label="Environment"
                size="compact"
                variant="ghost"
                className="w-auto min-w-0"
              >
                <SelectValue>{labelOf(environmentId)}</SelectValue>
              </SelectTrigger>
              <SelectPopup alignItemWithTrigger={false}>
                {environmentIds.map((id) => (
                  <SelectItem key={id} value={id}>
                    {labelOf(id)}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          ) : null}
          {environmentId === null ? null : (
            <div className="ms-auto flex min-w-0 items-center gap-2">
              <div className="w-56 min-w-0">
                <Input
                  type="search"
                  size="sm"
                  aria-label="Search notes"
                  placeholder="Search notes"
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                />
              </div>
              <Select
                value={sort}
                onValueChange={(value) => {
                  const next = NOTE_LIBRARY_SORTS.find((entry) => entry === value);
                  if (next !== undefined) setSort(next);
                }}
              >
                <SelectTrigger
                  aria-label="Sort notes"
                  size="compact"
                  variant="ghost"
                  className="w-auto min-w-0"
                >
                  <SelectValue>{NOTE_LIBRARY_SORT_LABELS[sort]}</SelectValue>
                </SelectTrigger>
                <SelectPopup align="end" alignItemWithTrigger={false}>
                  {NOTE_LIBRARY_SORTS.map((entry) => (
                    <SelectItem key={entry} value={entry}>
                      {NOTE_LIBRARY_SORT_LABELS[entry]}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
              <NewNoteButton environmentId={environmentId} />
            </div>
          )}
        </WorkspacePageHeader>
        <ScrollArea className="min-h-0 flex-1">
          <WorkspacePageContainer width="expanded">
            {environmentId === null ? (
              <Empty>
                <EmptyHeader>
                  <EmptyMedia variant="icon">
                    <NotebookPenIcon />
                  </EmptyMedia>
                  <EmptyTitle>No environment with notes</EmptyTitle>
                  <EmptyDescription>
                    Connect an environment that keeps notes, or update one that predates them, and
                    its notes appear here.
                  </EmptyDescription>
                </EmptyHeader>
              </Empty>
            ) : (
              <NotesLibrary key={environmentId} environmentId={environmentId} query={query} />
            )}
          </WorkspacePageContainer>
        </ScrollArea>
      </div>
    </SidebarInset>
  );
}
