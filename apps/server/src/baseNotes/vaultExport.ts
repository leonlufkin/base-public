import {
  type Note,
  NoteBlobDigest,
  type NoteId,
  NotesError,
  type ProjectId,
  type VaultError,
} from "@t3tools/contracts";
import { noteDisplayTitle } from "@t3tools/shared/baseNotes";
import * as Effect from "effect/Effect";

import * as VaultService from "../vault/VaultService.ts";
import { orderedNotePages } from "./noteRules.ts";

/**
 * What a note looks like in a vault: one Markdown file that names the note in
 * its front matter, with its page images beside it, written through
 * `VaultService`.
 */

const FRONT_MATTER_KEY = "base_note";
const MAXIMUM_FILE_TITLE_LENGTH = 120;
// Front matter is read from the head of a file only, however large the file is.
const MAXIMUM_FRONT_MATTER_LENGTH = 16 * 1024;
const MAXIMUM_NAME_ATTEMPTS = 50;
const MAXIMUM_SEARCH_MATCHES = 20;

/** A page image of an exported note. `path` is relative to the Markdown file. */
export interface ExportedPageImage {
  readonly number: number;
  readonly path: string;
}

/** The front matter line that marks a vault file as the export of `noteId`; also what a search looks for. */
function exportMarker(noteId: NoteId): string {
  return `${FRONT_MATTER_KEY}: ${noteId}`;
}

/** Whether `text` is a Markdown file this server exported `noteId` into. */
export function isExportOf(text: string, noteId: NoteId): boolean {
  const head = text.slice(0, MAXIMUM_FRONT_MATTER_LENGTH).replaceAll("\r\n", "\n");
  if (!head.startsWith("---\n")) return false;
  const end = head.indexOf("\n---", 4);
  if (end === -1) return false;
  return head
    .slice(4, end)
    .split("\n")
    .some((line) => line.trim() === exportMarker(noteId));
}

/**
 * The note's title as a file name: nothing a file system or a wiki link
 * treats specially, bounded, and never empty.
 */
export function exportFileTitle(note: Pick<Note, "title">): string {
  const cleaned = Array.from(
    noteDisplayTitle(note)
      // oxlint-disable-next-line no-control-regex -- control characters are what is removed
      .replace(/[\u0000-\u001f\u007f-\u009f]/g, " ")
      .replace(/[\\/:*?"<>|#^[\]]/g, " ")
      .replace(/\s+/g, " ")
      .trim()
      .replace(/^\.+/, ""),
  )
    .slice(0, MAXIMUM_FILE_TITLE_LENGTH)
    .join("")
    .trim();
  return cleaned.length === 0 ? "Untitled note" : cleaned;
}

/** `Title`, `Title 2`, `Title 3`, …: the names tried until one is free. */
function exportFileTitleCandidate(title: string, attempt: number): string {
  return attempt === 0 ? title : `${title} ${attempt + 1}`;
}

/** A vault-relative folder without leading, trailing or doubled slashes; null when it steps outside the vault. */
export function normalizeExportFolder(folder: string): string | null {
  const segments = folder.split("/").filter((segment) => segment.length > 0);
  if (
    folder.includes("\\") ||
    segments.some((segment) => segment === "." || segment === ".." || segment.trim() !== segment)
  ) {
    return null;
  }
  return segments.join("/");
}

function joinVaultPath(folder: string, name: string): string {
  return folder.length === 0 ? name : `${folder}/${name}`;
}

/** The folder of a vault-relative path; empty for a file in the vault root. */
function vaultFolderOf(notePath: string): string {
  const separator = notePath.lastIndexOf("/");
  return separator === -1 ? "" : notePath.slice(0, separator);
}

/** Where a page's image goes, relative to the folder of the Markdown file. */
function exportImagePath(noteId: NoteId, pageNumber: number, suffix = ""): string {
  return `attachments/${noteId}/page-${String(pageNumber).padStart(3, "0")}${suffix}.png`;
}

/** The Markdown file: front matter naming the note, its typed text, then one embed per page image. */
function exportMarkdown(input: {
  readonly noteId: NoteId;
  readonly text: string;
  readonly images: ReadonlyArray<ExportedPageImage>;
}): string {
  const sections = [`---\n${exportMarker(input.noteId)}\n---`];
  const text = input.text.trim();
  if (text.length > 0) sections.push(text);
  if (input.images.length > 0) {
    sections.push(
      input.images.map((image) => `![Page ${image.number}](${image.path})`).join("\n\n"),
    );
  }
  return `${sections.join("\n\n")}\n`;
}

/** Stops on a refusal that means "a file is already there", which the export handles itself. */
const nullWhenTaken = <A>(effect: Effect.Effect<A, VaultError>) =>
  effect.pipe(
    Effect.catchTags({
      VaultError: (error: VaultError) =>
        error.code === "already_exists" || error.code === "conflict"
          ? Effect.succeed(null)
          : Effect.fail(error),
    }),
  );

/** The vault file an earlier export of the note wrote, wherever the owner has moved it since. */
const findExport = Effect.fn("NotesVaultExport.findExport")(function* (
  projectId: ProjectId,
  noteId: NoteId,
) {
  const vault = yield* VaultService.VaultService;
  const found = yield* vault.search({
    projectId,
    query: exportMarker(noteId),
    limit: MAXIMUM_SEARCH_MATCHES,
  });
  const candidates = [...new Set(found.matches.map((match) => match.path))].toSorted();
  for (const candidate of candidates) {
    const document = yield* vault.readNote({ projectId, path: candidate }).pipe(
      Effect.catchTags({
        VaultError: (error) =>
          error.code === "not_a_vault" ? Effect.fail(error) : Effect.succeed(null),
      }),
    );
    if (document !== null && isExportOf(document.text, noteId)) return document;
  }
  return null;
});

/**
 * Writes `note` into a vault: its page images first, so the embeds resolve the
 * moment the Markdown appears. An earlier export of the same note is replaced
 * where it now is; a file that merely has the note's name is never touched,
 * and the export takes the next free name instead.
 *
 * `folder` is already normalised. `readImage` fails when a page image is absent.
 */
export const exportNoteToVault = Effect.fn("NotesVaultExport.exportNoteToVault")(function* (input: {
  readonly projectId: ProjectId;
  readonly folder: string;
  readonly note: Note;
  readonly readImage: (digest: NoteBlobDigest) => Effect.Effect<Uint8Array, NotesError>;
}) {
  const vault = yield* VaultService.VaultService;
  const { note, projectId } = input;
  const previous = yield* findExport(projectId, note.id);
  // An export the owner moved stays where they put it, with its images beside it.
  const folder = previous === null ? input.folder : vaultFolderOf(previous.note.path);

  const images: Array<ExportedPageImage> = [];
  for (const [position, page] of orderedNotePages(note).entries()) {
    if (page.imageSha256.length === 0) continue;
    const bytes = yield* input.readImage(NoteBlobDigest.make(page.imageSha256));
    const number = position + 1;
    const plain = exportImagePath(note.id, number);
    const written = yield* nullWhenTaken(
      vault
        .writeAttachment({ projectId, path: joinVaultPath(folder, plain), bytes })
        .pipe(Effect.as(plain)),
    );
    if (written !== null) {
      images.push({ number, path: written });
      continue;
    }
    // The page changed since an earlier export and a vault never replaces an
    // attachment: the new render gets a name of its own.
    const renamed = exportImagePath(note.id, number, `-${page.imageSha256.slice(0, 12)}`);
    yield* vault.writeAttachment({ projectId, path: joinVaultPath(folder, renamed), bytes });
    images.push({ number, path: renamed });
  }

  const text = exportMarkdown({ noteId: note.id, text: note.text, images });
  if (previous !== null) {
    const document = yield* vault.writeNote({
      projectId,
      path: previous.note.path,
      text,
      baseRevision: previous.revision,
    });
    return { path: document.note.path };
  }
  const title = exportFileTitle(note);
  for (let attempt = 0; attempt < MAXIMUM_NAME_ATTEMPTS; attempt += 1) {
    const candidate = joinVaultPath(folder, `${exportFileTitleCandidate(title, attempt)}.md`);
    const created = yield* nullWhenTaken(
      vault.writeNote({ projectId, path: candidate, text, baseRevision: null }),
    );
    if (created !== null) return { path: created.note.path };
    // A file of that name exists. It is replaced only when it is this note's
    // own export, which the search above can miss.
    const existing = yield* vault
      .readNote({ projectId, path: candidate })
      .pipe(Effect.catchTags({ VaultError: () => Effect.succeed(null) }));
    if (existing !== null && isExportOf(existing.text, note.id)) {
      const document = yield* vault.writeNote({
        projectId,
        path: candidate,
        text,
        baseRevision: existing.revision,
      });
      return { path: document.note.path };
    }
  }
  return yield* new NotesError({
    code: "vault_unavailable",
    message: "The vault has too many files named like this note.",
  });
});
