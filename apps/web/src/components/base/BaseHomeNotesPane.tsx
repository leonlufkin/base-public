import { useAtomValue } from "@effect/atom-react";
import { isAtomCommandInterrupted } from "@t3tools/client-runtime/state/runtime";
import { NOTE_LIMITS, NoteId, type EnvironmentId, type NoteSummary } from "@t3tools/contracts";
import { emptyNote, noteDisplayTitle } from "@t3tools/shared/baseNotes";
import { Link, useNavigate } from "@tanstack/react-router";
import { NotebookPenIcon, PlusIcon } from "lucide-react";
import { useState } from "react";

import { isElectron } from "../../env";
import { useNowMinute } from "../../hooks/useNowMinute";
import { randomUUID } from "../../lib/utils";
import { baseEnvironment } from "../../state/base";
import { usePrimaryEnvironment } from "../../state/environments";
import { useNotesHttpAccess } from "../../state/notesAccess";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { formatRelativeTimeLabel } from "../../timestampFormat";
import { Button } from "../ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "../ui/empty";
import { toastManager } from "../ui/toast";
import { BaseHomePane } from "./BaseHomePane";

/** Cards on Home. The notes page lists the rest. */
const RECENT_NOTE_COUNT = 12;
const TITLE_CHARACTERS = 160;
const DEVICE_NAME_CHARACTERS = 64;

/**
 * The name this client signs a note revision with. The desktop app runs its
 * own environment, whose label is the computer's name; a browser has no
 * machine name to offer and signs as "Web".
 */
function useNoteDeviceName(): string {
  const primaryEnvironment = usePrimaryEnvironment();
  const hostName = isElectron ? primaryEnvironment?.serverConfig?.environment.label.trim() : "";
  return hostName ? Array.from(hostName).slice(0, DEVICE_NAME_CHARACTERS).join("") : "Web";
}

function NoteCover({ url }: { readonly url: string | null }) {
  // A cover that cannot be fetched (the blob is still uploading from the
  // device that drew it) falls back to the blank page instead of a broken image.
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  return (
    <span className="flex aspect-4/3 items-center justify-center overflow-hidden border-b border-border/60 bg-muted/60 text-muted-foreground/60">
      {url === null || failedUrl === url ? (
        <NotebookPenIcon aria-hidden className="size-5" />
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

function NoteCard({
  environmentId,
  note,
  coverUrl,
}: {
  readonly environmentId: EnvironmentId;
  readonly note: NoteSummary;
  readonly coverUrl: string | null;
}) {
  const title = Array.from(noteDisplayTitle(note)).slice(0, TITLE_CHARACTERS).join("");
  const preview = Array.from(note.previewText).slice(0, NOTE_LIMITS.previewCharacters).join("");
  return (
    <Link
      className="flex w-full min-w-0 flex-col overflow-hidden rounded-lg border border-border/60 bg-card text-start outline-none hover:border-border focus-visible:ring-2 focus-visible:ring-ring"
      params={{ environmentId, noteId: note.id }}
      to="/notes/$environmentId/$noteId"
    >
      <NoteCover url={coverUrl} />
      <span className="flex min-w-0 flex-col gap-0.5 p-2">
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
      </span>
    </Link>
  );
}

/** Home's Notes pane: the notes edited last, and a way to start one. */
export function BaseHomeNotesPane({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const navigate = useNavigate();
  const list = useEnvironmentQuery(baseEnvironment.notes.list({ environmentId, input: {} }));
  const access = useNotesHttpAccess(environmentId, "read");
  const canWrite = useAtomValue(baseEnvironment.notes.put.permissionAtom(environmentId));
  const putNote = useAtomCommand(baseEnvironment.notes.put, { reportFailure: false });
  const deviceName = useNoteDeviceName();
  const [creating, setCreating] = useState(false);
  // Relative times are read from the clock at render; this keeps them current.
  useNowMinute();

  const createNote = async () => {
    setCreating(true);
    const note = emptyNote({
      id: NoteId.make(randomUUID()),
      pageId: randomUUID(),
      device: deviceName,
      now: new Date(),
    });
    const result = await putNote({ environmentId, input: { note, baseRevision: 0 } });
    setCreating(false);
    if (result._tag === "Success" && result.value.status === "stored") {
      await navigate({
        to: "/notes/$environmentId/$noteId",
        params: { environmentId, noteId: note.id },
      });
      return;
    }
    if (isAtomCommandInterrupted(result)) return;
    toastManager.add({
      type: "error",
      title: "Couldn’t create the note",
      description:
        result._tag === "Success"
          ? "The environment already holds a note with that identifier. Try again."
          : "The environment did not store the note. Check the connection and try again.",
    });
  };

  const notes = list.data?.notes.slice(0, RECENT_NOTE_COUNT) ?? null;

  return (
    <BaseHomePane.Root aria-label="Notes">
      <BaseHomePane.Header>
        <BaseHomePane.Title>
          <NotebookPenIcon aria-hidden />
          Notes
        </BaseHomePane.Title>
        <BaseHomePane.Actions>
          <Button render={<Link to="/notes" />} size="xs" variant="ghost">
            All notes
          </Button>
          <Button
            disabled={!canWrite || creating}
            onClick={() => void createNote()}
            size="xs"
            variant="outline"
          >
            <PlusIcon aria-hidden />
            New note
          </Button>
        </BaseHomePane.Actions>
      </BaseHomePane.Header>
      <BaseHomePane.Body>
        {notes === null ? (
          <BaseHomePane.Notice tone={list.error === null ? "muted" : "error"}>
            {list.error ?? "Loading notes…"}
          </BaseHomePane.Notice>
        ) : notes.length === 0 ? (
          <Empty size="compact">
            <EmptyHeader>
              <EmptyTitle>No notes yet</EmptyTitle>
              <EmptyDescription>
                Notes written here or on an iPad appear as soon as they are saved.
              </EmptyDescription>
            </EmptyHeader>
          </Empty>
        ) : (
          <ul className="grid grid-cols-[repeat(auto-fill,minmax(9rem,1fr))] gap-2 p-3">
            {notes.map((note) => (
              <li key={note.id} className="flex min-w-0">
                <NoteCard
                  coverUrl={access.blobUrl(note.id, note.coverImageSha256)}
                  environmentId={environmentId}
                  note={note}
                />
              </li>
            ))}
          </ul>
        )}
      </BaseHomePane.Body>
    </BaseHomePane.Root>
  );
}
