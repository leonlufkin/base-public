import {
  NOTE_LIMITS,
  Note,
  type NoteBlobDigest,
  NoteHandoff,
  type NoteHandoffId,
  NoteId,
  NotesError,
} from "@t3tools/contracts";
import * as Crypto from "effect/Crypto";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import type * as PlatformError from "effect/PlatformError";
import * as Schema from "effect/Schema";
import * as Hex from "effect/encoding/Hex";

import { writeFileStringAtomically } from "../atomicWrite.ts";
import * as ServerConfig from "../config.ts";
import {
  BUNDLE_MANIFEST_FILE,
  BUNDLE_NOTE_FILE,
  BUNDLE_PAGES_DIRECTORY,
  BundleManifest,
  type BundlePage,
  bundleManifest,
  bundleManifestJson,
  bundlePages,
  renderNoteMarkdown,
} from "./noteBundle.ts";
import { noteJson, orderedNotePages } from "./noteRules.ts";

/**
 * The files of the note library, under the server's state directory:
 *
 *     base-notes/<note-id>/note.json            the note, as the contract encodes it
 *     base-notes/<note-id>/tombstone.json       present once the note is deleted
 *     base-notes/<note-id>/blobs/<sha256>       ink, pictures and page renders
 *     base-notes/<note-id>/bundles/<key>/       a revision materialised for an agent
 *     base-notes/<note-id>/handoffs/<id>.json   a handoff's record
 *
 * Directories are 0700 and files 0600. This module only reads and writes;
 * `NotesService` holds the rules and serialises writers.
 */

const NOTES_DIRECTORY = "base-notes";
const UPLOAD_PREFIX = ".upload-";
const BUNDLE_BUILD_PREFIX = ".build-";
const PRIVATE_DIRECTORY = 0o700;
const PRIVATE_FILE = 0o600;

/** Marks a deleted note so a device holding an older copy cannot bring it back. */
export const NoteTombstone = Schema.Struct({
  id: NoteId,
  /** RFC 3339 UTC with milliseconds: an edit from the same second, before the deletion, stays deleted. */
  deleted: Schema.String,
  revision: Schema.Number,
});
export type NoteTombstone = typeof NoteTombstone.Type;

/** A handoff as the library keeps it. */
export const StoredHandoff = Schema.Struct({
  handoff: NoteHandoff,
  /** Identifies what the client asked for, so a reused handoff id is the same request or refused. */
  request: Schema.String,
  /** Milliseconds since 1970 of the first attempt; orders the records of a note. */
  started: Schema.Number,
});
export type StoredHandoff = typeof StoredHandoff.Type;

/** A note revision on disk for an agent to read. */
export interface StoredBundle {
  readonly directory: string;
  readonly noteFile: string;
  readonly markdown: string;
  readonly pages: ReadonlyArray<BundlePage>;
  readonly manifest: BundleManifest;
}

const isNoteId = Schema.is(NoteId);
const noteFromJson = Schema.fromJsonString(Note);
const tombstoneJson = Schema.fromJsonString(NoteTombstone);
const storedHandoffJson = Schema.fromJsonString(StoredHandoff);
const manifestJson = Schema.fromJsonString(BundleManifest);
const decodeNote = Schema.decodeUnknownEffect(noteFromJson);
const decodeTombstone = Schema.decodeUnknownEffect(tombstoneJson);
const encodeTombstone = Schema.encodeSync(tombstoneJson);
const decodeStoredHandoff = Schema.decodeUnknownEffect(storedHandoffJson);
const encodeStoredHandoff = Schema.encodeSync(storedHandoffJson);
const decodeManifest = Schema.decodeUnknownEffect(manifestJson);

const storageFailed = (message: string) => (cause: unknown) =>
  new NotesError({ code: "storage_failed", message, cause });

const isNotFound = (error: PlatformError.PlatformError) => error.reason._tag === "NotFound";

const nullWhenAbsent = <A>(effect: Effect.Effect<A, PlatformError.PlatformError>) =>
  effect.pipe(Effect.catchIf(isNotFound, () => Effect.succeed(null)));

/** Newest first; records from the same millisecond in id order. */
export function compareStoredHandoffs(left: StoredHandoff, right: StoredHandoff): number {
  return left.started !== right.started
    ? right.started - left.started
    : left.handoff.id < right.handoff.id
      ? -1
      : 1;
}

export const makeNotesFiles = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const config = yield* ServerConfig.ServerConfig;
  const crypto = yield* Crypto.Crypto;

  const root = path.join(config.stateDir, NOTES_DIRECTORY);
  const noteDirectory = (noteId: NoteId) => path.join(root, noteId);
  const notePath = (noteId: NoteId) => path.join(root, noteId, "note.json");
  const tombstonePath = (noteId: NoteId) => path.join(root, noteId, "tombstone.json");
  const blobsDirectory = (noteId: NoteId) => path.join(root, noteId, "blobs");
  const blobPath = (noteId: NoteId, digest: NoteBlobDigest) =>
    path.join(root, noteId, "blobs", digest);
  const bundlesDirectory = (noteId: NoteId) => path.join(root, noteId, "bundles");
  const handoffsDirectory = (noteId: NoteId) => path.join(root, noteId, "handoffs");
  const handoffPath = (noteId: NoteId, handoffId: NoteHandoffId) =>
    path.join(root, noteId, "handoffs", `${handoffId}.json`);

  const ensureDirectory = (directory: string) =>
    fileSystem
      .makeDirectory(directory, { recursive: true, mode: PRIVATE_DIRECTORY })
      .pipe(Effect.andThen(fileSystem.chmod(directory, PRIVATE_DIRECTORY)));

  const writePrivateFile = (filePath: string, contents: string) =>
    writeFileStringAtomically({ filePath, contents }).pipe(
      Effect.andThen(fileSystem.chmod(filePath, PRIVATE_FILE)),
      Effect.provideService(FileSystem.FileSystem, fileSystem),
      Effect.provideService(Path.Path, path),
    );

  /** Ids of every note directory, live or deleted. */
  const listNoteIds = ensureDirectory(root).pipe(
    Effect.andThen(fileSystem.readDirectory(root)),
    Effect.map((names) => names.filter(isNoteId)),
    Effect.mapError(storageFailed("The note library could not be read.")),
  );

  const readNote = Effect.fn("NotesFiles.readNote")(function* (noteId: NoteId) {
    const contents = yield* nullWhenAbsent(fileSystem.readFileString(notePath(noteId))).pipe(
      Effect.mapError(storageFailed("The note could not be read.")),
    );
    if (contents === null) return null;
    const note = yield* decodeNote(contents).pipe(
      Effect.mapError(storageFailed("The stored note is unreadable.")),
    );
    if (note.id !== noteId) {
      return yield* new NotesError({
        code: "storage_failed",
        message: "The stored note names another note.",
      });
    }
    return note;
  });

  const writeNote = (note: Note) =>
    ensureDirectory(noteDirectory(note.id)).pipe(
      Effect.andThen(writePrivateFile(notePath(note.id), noteJson(note))),
      Effect.mapError(storageFailed("The note could not be saved.")),
    );

  const readTombstone = Effect.fn("NotesFiles.readTombstone")(function* (noteId: NoteId) {
    const contents = yield* nullWhenAbsent(fileSystem.readFileString(tombstonePath(noteId))).pipe(
      Effect.mapError(storageFailed("The note's deletion record could not be read.")),
    );
    if (contents === null) return null;
    return yield* decodeTombstone(contents).pipe(
      Effect.mapError(storageFailed("The note's deletion record is unreadable.")),
    );
  });

  const writeTombstone = (tombstone: NoteTombstone) =>
    ensureDirectory(noteDirectory(tombstone.id)).pipe(
      Effect.andThen(writePrivateFile(tombstonePath(tombstone.id), encodeTombstone(tombstone))),
      Effect.mapError(storageFailed("The note's deletion could not be recorded.")),
    );

  const removeTombstone = (noteId: NoteId) =>
    fileSystem
      .remove(tombstonePath(noteId), { force: true })
      .pipe(Effect.mapError(storageFailed("The note could not be restored.")));

  /** Removes the note and its blobs. Bundles and handoff records stay: a thread was told to read them. */
  const removeNoteContent = (noteId: NoteId) =>
    fileSystem
      .remove(notePath(noteId), { force: true })
      .pipe(
        Effect.andThen(fileSystem.remove(blobsDirectory(noteId), { recursive: true, force: true })),
        Effect.mapError(storageFailed("The note could not be deleted.")),
      );

  const hasBlob = (noteId: NoteId, digest: NoteBlobDigest) =>
    fileSystem.stat(blobPath(noteId, digest)).pipe(
      Effect.map((info) => info.type === "File"),
      Effect.orElseSucceed(() => false),
    );

  /**
   * Stores verified bytes under their digest: they land under a temporary
   * name first, so a reader never sees part of a blob.
   */
  const writeBlob = Effect.fn("NotesFiles.writeBlob")(
    function* (noteId: NoteId, digest: NoteBlobDigest, bytes: Uint8Array, nowMs: number) {
      const target = blobPath(noteId, digest);
      if (yield* hasBlob(noteId, digest)) {
        // Refreshing its age keeps collection away from a blob whose note
        // revision has not arrived yet. Times are in seconds.
        return yield* fileSystem.utimes(target, nowMs / 1000, nowMs / 1000);
      }
      const directory = blobsDirectory(noteId);
      yield* ensureDirectory(directory);
      const temporary = path.join(directory, `${UPLOAD_PREFIX}${yield* crypto.randomUUIDv4}.tmp`);
      yield* fileSystem.writeFile(temporary, bytes, { mode: PRIVATE_FILE }).pipe(
        Effect.andThen(fileSystem.rename(temporary, target)),
        Effect.onError(() => fileSystem.remove(temporary, { force: true }).pipe(Effect.ignore)),
      );
    },
    Effect.mapError(storageFailed("The blob could not be stored.")),
  );

  const readBlob = Effect.fn("NotesFiles.readBlob")(
    function* (noteId: NoteId, digest: NoteBlobDigest) {
      const target = blobPath(noteId, digest);
      const info = yield* nullWhenAbsent(fileSystem.stat(target));
      if (
        info === null ||
        info.type !== "File" ||
        Number(info.size) > NOTE_LIMITS.maximumBlobBytes
      ) {
        return null;
      }
      return yield* nullWhenAbsent(fileSystem.readFile(target));
    },
    Effect.mapError(storageFailed("The blob could not be read.")),
  );

  /**
   * Removes blobs the note no longer references, and abandoned uploads, once
   * they are older than `cutoffMs`. A failure only postpones the cleanup to
   * the next revision.
   */
  const collectBlobs = Effect.fn("NotesFiles.collectBlobs")(
    function* (noteId: NoteId, referenced: ReadonlySet<string>, cutoffMs: number) {
      const directory = blobsDirectory(noteId);
      const names = yield* fileSystem.readDirectory(directory);
      for (const name of names) {
        if (referenced.has(name)) continue;
        if (!/^[0-9a-f]{64}$/.test(name) && !name.startsWith(UPLOAD_PREFIX)) continue;
        const file = path.join(directory, name);
        const modified = Option.getOrUndefined((yield* fileSystem.stat(file)).mtime);
        if (modified !== undefined && modified.getTime() < cutoffMs) {
          yield* fileSystem.remove(file, { force: true });
        }
      }
    },
    (effect) => Effect.ignore(effect),
  );

  const readHandoff = Effect.fn("NotesFiles.readHandoff")(function* (
    noteId: NoteId,
    handoffId: NoteHandoffId,
  ) {
    const contents = yield* nullWhenAbsent(
      fileSystem.readFileString(handoffPath(noteId, handoffId)),
    ).pipe(Effect.mapError(storageFailed("The handoff record could not be read.")));
    if (contents === null) return null;
    return yield* decodeStoredHandoff(contents).pipe(
      Effect.mapError(storageFailed("The handoff record is unreadable.")),
    );
  });

  /**
   * Every readable record of a note, newest first. One damaged record must not
   * hide the others or the note itself; reading it by id still reports it.
   */
  const listHandoffs = Effect.fn("NotesFiles.listHandoffs")(function* (noteId: NoteId) {
    const names = yield* nullWhenAbsent(fileSystem.readDirectory(handoffsDirectory(noteId))).pipe(
      Effect.mapError(storageFailed("The note's handoffs could not be read.")),
    );
    const records: Array<StoredHandoff> = [];
    for (const name of names ?? []) {
      if (!name.endsWith(".json")) continue;
      const contents = yield* fileSystem
        .readFileString(path.join(handoffsDirectory(noteId), name))
        .pipe(Effect.orElseSucceed(() => null));
      if (contents === null) continue;
      const record = yield* decodeStoredHandoff(contents).pipe(Effect.orElseSucceed(() => null));
      if (record !== null && `${record.handoff.id}.json` === name) records.push(record);
    }
    return records.toSorted(compareStoredHandoffs);
  });

  const writeHandoff = (record: StoredHandoff) =>
    ensureDirectory(handoffsDirectory(record.handoff.noteId)).pipe(
      Effect.andThen(
        writePrivateFile(
          handoffPath(record.handoff.noteId, record.handoff.id),
          encodeStoredHandoff(record),
        ),
      ),
      Effect.mapError(storageFailed("The handoff could not be recorded.")),
    );

  /** A finished bundle at `directory`, null when none was built there. */
  const readBundle = Effect.fn("NotesFiles.readBundle")(
    function* (directory: string) {
      const manifestContents = yield* nullWhenAbsent(
        fileSystem.readFileString(path.join(directory, BUNDLE_MANIFEST_FILE)),
      );
      if (manifestContents === null) return null;
      const manifest = yield* decodeManifest(manifestContents);
      const noteFile = path.join(directory, BUNDLE_NOTE_FILE);
      const markdown = yield* fileSystem.readFileString(noteFile);
      return {
        directory,
        noteFile,
        markdown,
        manifest,
        pages: manifest.pages.map((page) => ({ number: page.number, image: page.image })),
      } satisfies StoredBundle;
    },
    Effect.mapError(storageFailed("The materialised note is unreadable.")),
  );

  /**
   * The directory an agent reads `note` from: `note.md`, `pages/page-NNN.png`
   * and `manifest.json`. It appears complete or not at all, and a revision
   * already materialised is returned as it was built. Every page image must be
   * stored. A bundle holds each distinct image once, however many pages show
   * it, and shares no file with the blobs: an agent may write to what it was
   * given without changing what the library stores.
   */
  const buildBundle = Effect.fn("NotesFiles.buildBundle")(
    function* (note: Note, materialised: string) {
      const json = noteJson(note);
      const digest = Hex.encode(yield* crypto.digest("SHA-256", new TextEncoder().encode(json)));
      // A deleted note that comes back may reuse a revision number for other content.
      const directory = path.join(
        bundlesDirectory(note.id),
        `${note.revision}-${digest.slice(0, 12)}`,
      );
      const existing = yield* readBundle(directory).pipe(Effect.orElseSucceed(() => null));
      if (existing !== null) return existing;

      const pages = orderedNotePages(note);
      const files = bundlePages(pages);
      const markdown = renderNoteMarkdown(note, pages, files);
      const manifest = bundleManifest({ note, pages, files, materialised });

      yield* ensureDirectory(bundlesDirectory(note.id));
      const temporary = yield* fileSystem.makeTempDirectory({
        directory: bundlesDirectory(note.id),
        prefix: BUNDLE_BUILD_PREFIX,
      });
      yield* Effect.gen(function* () {
        yield* fileSystem.chmod(temporary, PRIVATE_DIRECTORY);
        yield* fileSystem.makeDirectory(path.join(temporary, BUNDLE_PAGES_DIRECTORY), {
          mode: PRIVATE_DIRECTORY,
        });
        // Where in this bundle each image already is, by digest.
        const placedImages = new Map<string, string>();
        for (const [position, page] of pages.entries()) {
          const image = files[position]?.image ?? "";
          if (image.length === 0) continue;
          const placed = path.join(temporary, ...image.split("/"));
          const copyOf = (source: string) =>
            fileSystem
              .copyFile(source, placed)
              .pipe(Effect.andThen(fileSystem.chmod(placed, PRIVATE_FILE)));
          const first = placedImages.get(page.imageSha256);
          if (first === undefined) {
            yield* copyOf(path.join(blobsDirectory(note.id), page.imageSha256));
            placedImages.set(page.imageSha256, placed);
          } else {
            // Another name for the bundle's own file. Where the volume cannot
            // link, the page gets bytes of its own.
            yield* fileSystem.link(first, placed).pipe(Effect.catch(() => copyOf(first)));
          }
        }
        yield* fileSystem.writeFileString(path.join(temporary, BUNDLE_NOTE_FILE), markdown, {
          mode: PRIVATE_FILE,
        });
        yield* fileSystem.writeFileString(
          path.join(temporary, BUNDLE_MANIFEST_FILE),
          bundleManifestJson(manifest),
          { mode: PRIVATE_FILE },
        );
        yield* fileSystem.rename(temporary, directory);
      }).pipe(
        Effect.onError(() =>
          fileSystem.remove(temporary, { recursive: true, force: true }).pipe(Effect.ignore),
        ),
      );
      return {
        directory,
        noteFile: path.join(directory, BUNDLE_NOTE_FILE),
        markdown,
        manifest,
        pages: files,
      } satisfies StoredBundle;
    },
    Effect.mapError(storageFailed("The note could not be materialised.")),
  );

  /**
   * Counts a bundle as in use at `nowMs`, which is what its age is measured
   * from. A bundle that is gone stays gone. Times are in seconds.
   */
  const touchBundle = (directory: string, nowMs: number) =>
    fileSystem.utimes(directory, nowMs / 1000, nowMs / 1000).pipe(Effect.ignore);

  /**
   * Removes bundles, and builds a crash left behind, last in use before
   * `cutoffMs` and not in `keep`. A failure only postpones the cleanup.
   */
  const collectBundles = Effect.fn("NotesFiles.collectBundles")(
    function* (noteId: NoteId, keep: ReadonlySet<string>, cutoffMs: number) {
      const directory = bundlesDirectory(noteId);
      for (const name of yield* fileSystem.readDirectory(directory)) {
        const bundle = path.join(directory, name);
        if (keep.has(bundle)) continue;
        const modified = Option.getOrUndefined((yield* fileSystem.stat(bundle)).mtime);
        if (modified !== undefined && modified.getTime() < cutoffMs) {
          yield* fileSystem.remove(bundle, { recursive: true, force: true });
        }
      }
    },
    (effect) => Effect.ignore(effect),
  );

  return {
    blobPath,
    buildBundle,
    collectBlobs,
    collectBundles,
    hasBlob,
    listHandoffs,
    listNoteIds,
    readBlob,
    readBundle,
    readHandoff,
    readNote,
    readTombstone,
    removeNoteContent,
    removeTombstone,
    touchBundle,
    writeBlob,
    writeHandoff,
    writeNote,
    writeTombstone,
  };
});

export type NotesFiles = Effect.Success<typeof makeNotesFiles>;
