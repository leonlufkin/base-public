import {
  NOTE_LIMITS,
  type Note,
  type NoteBlobDigest,
  type NoteHandoff,
  type NoteHandoffId,
  type NoteId,
  type NoteSummary,
  type NotesAccess,
  type NotesAccessGrant,
  type NotesCreateAccessGrantInput,
  type NotesDeleteInput,
  type NotesDeleteResult,
  NotesError,
  type NotesExportToVaultInput,
  type NotesExportToVaultResult,
  type NotesGetInput,
  type NotesGetResult,
  type NotesHandoffInput,
  type NotesHandoffResult,
  type NotesHandoffTarget,
  type NotesListHandoffsInput,
  type NotesListHandoffsResult,
  type NotesListResult,
  type NotesPutInput,
  type NotesPutResult,
  ThreadId,
  VaultError,
} from "@t3tools/contracts";
import { noteDisplayTitle } from "@t3tools/shared/baseNotes";
import * as KeyedLock from "@t3tools/shared/KeyedLock";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Crypto from "effect/Crypto";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as PubSub from "effect/PubSub";
import * as Ref from "effect/Ref";
import * as Semaphore from "effect/Semaphore";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as Hex from "effect/encoding/Hex";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as VaultService from "../vault/VaultService.ts";
import {
  NOTES_GRANT_SIGNING_SECRET_NAME,
  NOTES_GRANT_TTL_MS,
  notesAccessIncludes,
  notesGrantBasePath,
  readNotesGrant,
  signNotesGrant,
} from "./accessGrant.ts";
import {
  type NotesDeviceHandoffRequest,
  deviceHandoffTarget,
  findDeviceHandoffProblem,
} from "./deviceHandoff.ts";
import { handoffMessage } from "./noteBundle.ts";
import {
  findNoteProblem,
  noteSummary,
  notesEqual,
  pageImageDigests,
  noteTimestampAt,
  parseNoteTimestamp,
  referencedBlobDigests,
  utf8ByteLength,
} from "./noteRules.ts";
import {
  type StoredBundle,
  type StoredHandoff,
  compareStoredHandoffs,
  makeNotesFiles,
} from "./notesFiles.ts";
import * as NotesThreadIntake from "./NotesThreadIntake.ts";
import { exportNoteToVault, normalizeExportFolder } from "./vaultExport.ts";

/** A blob no revision references is kept this long: a client uploads the blobs of its next revision before the note that names them. */
const BLOB_GRACE_MS = 60 * 60_000;
/** A materialised revision no delivered handoff names is kept this long after it was last handed out: an agent may still be reading it. */
const BUNDLE_GRACE_MS = 24 * 60 * 60_000;
const MAXIMUM_HANDOFF_ERROR_LENGTH = 1024;
const MAXIMUM_THREAD_TITLE_LENGTH = 120;

/**
 * Handwritten and typed notes the environment holds: the library its clients
 * sync against, the blobs of their pages, and the ways a note leaves it (to an
 * agent thread, into a vault).
 */
export class NotesService extends Context.Service<
  NotesService,
  {
    /** Every live note, newest edit first. */
    readonly list: () => Effect.Effect<NotesListResult, NotesError>;
    /** The list now, then again after every change to any note or handoff. */
    readonly subscribeList: () => Stream.Stream<NotesListResult, NotesError>;
    readonly get: (input: NotesGetInput) => Effect.Effect<NotesGetResult, NotesError>;
    /**
     * Stores one revision. Refused as `conflict` when the environment holds a
     * newer or diverged one, or any other than `baseRevision`; as `deleted`
     * when the note was deleted after this edit.
     */
    readonly put: (input: NotesPutInput) => Effect.Effect<NotesPutResult, NotesError>;
    /**
     * Leaves a tombstone, so a device holding an older copy cannot bring the
     * note back. A note the environment never held leaves nothing behind.
     */
    readonly delete: (input: NotesDeleteInput) => Effect.Effect<NotesDeleteResult, NotesError>;
    /**
     * Replaces the typed text as the next revision, for a writer that holds no
     * copy of its own. Refused as `conflict` unless the note is at `baseRevision`.
     */
    readonly writeText: (input: {
      readonly noteId: NoteId;
      readonly baseRevision: number;
      readonly text: string;
      /** Who commits the revision, as a note's `device`. */
      readonly device: string;
    }) => Effect.Effect<NotesPutResult, NotesError>;
    readonly createAccessGrant: (
      input: NotesCreateAccessGrantInput,
    ) => Effect.Effect<NotesAccessGrant, NotesError>;
    /**
     * Fails unless `token` is a current grant giving `needed`. Each level
     * includes the ones before it: a write grant also reads, and a handoff
     * grant also writes.
     */
    readonly verifyAccessGrant: (
      token: string,
      needed: NotesAccess,
    ) => Effect.Effect<void, NotesError>;
    /** Stores a blob of a live note once its bytes hash to `sha256`. */
    readonly putBlob: (input: {
      readonly noteId: NoteId;
      readonly sha256: NoteBlobDigest;
      readonly bytes: Uint8Array;
    }) => Effect.Effect<void, NotesError>;
    /** Null when the environment does not hold the blob. */
    readonly getBlob: (input: {
      readonly noteId: NoteId;
      readonly sha256: NoteBlobDigest;
    }) => Effect.Effect<Uint8Array | null, NotesError>;
    /**
     * Hands a revision to an agent thread as one message. Idempotent on
     * `handoffId`: a handoff already sent is returned as recorded, and one
     * that failed is tried again into the thread it reached.
     */
    readonly handoff: (input: NotesHandoffInput) => Effect.Effect<NotesHandoffResult, NotesError>;
    /** `handoff` for the request the Swift editor sends, which names a session or a directory. */
    readonly handoffFromDevice: (input: {
      readonly noteId: NoteId;
      readonly request: NotesDeviceHandoffRequest;
    }) => Effect.Effect<NotesHandoffResult, NotesError>;
    /** Past handoffs of a live note, newest first. */
    readonly listHandoffs: (
      input: NotesListHandoffsInput,
    ) => Effect.Effect<NotesListHandoffsResult, NotesError>;
    /** Writes the note into a vault as Markdown, replacing the file an earlier export wrote. */
    readonly exportToVault: (
      input: NotesExportToVaultInput,
    ) => Effect.Effect<NotesExportToVaultResult, NotesError | VaultError>;
    /** The current revision as files an agent can read: `note.md` and one PNG per drawn page. */
    readonly materialize: (input: { readonly noteId: NoteId }) => Effect.Effect<
      {
        readonly directory: string;
        readonly noteFile: string;
        readonly pageFiles: ReadonlyArray<string>;
        readonly note: Note;
      },
      NotesError
    >;
  }
>()("t3/baseNotes/NotesService") {}

interface IndexEntry {
  /** `lastHandoff` stays null here; `last` carries it. */
  readonly summary: NoteSummary;
  readonly updatedMs: number;
  readonly last: StoredHandoff | null;
}

interface HandoffAttempt {
  readonly noteId: NoteId;
  readonly handoffId: NoteHandoffId;
  readonly revision: number;
  readonly instruction: string;
  /** What the client asked for, as it said it: the same handoff id must repeat it exactly. */
  readonly request: unknown;
  readonly resolveTarget: Effect.Effect<
    NotesHandoffTarget,
    NotesThreadIntake.NotesThreadIntakeError
  >;
}

interface Delivery {
  readonly session: string;
  readonly sessionName: string;
  /** Null when the message is in the thread. */
  readonly error: string | null;
}

const notFound = (message: string) => new NotesError({ code: "not_found", message });

const encodeRequest = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

const indexEntry = (note: Note, last: StoredHandoff | null): IndexEntry => ({
  summary: noteSummary(note, null),
  updatedMs: parseNoteTimestamp(note.updated) ?? 0,
  last,
});

/** One line of at most a kilobyte: what a handoff record says went wrong. */
function boundedHandoffError(message: string): string {
  const line = message.replace(/\s+/g, " ").trim();
  const characters = Array.from(line);
  return characters.length <= MAXIMUM_HANDOFF_ERROR_LENGTH
    ? line
    : `${characters.slice(0, MAXIMUM_HANDOFF_ERROR_LENGTH).join("")}…`;
}

const make = Effect.gen(function* () {
  const files = yield* makeNotesFiles;
  const crypto = yield* Crypto.Crypto;
  const path = yield* Path.Path;
  const secretStore = yield* ServerSecretStore.ServerSecretStore;
  const intake = yield* NotesThreadIntake.NotesThreadIntake;
  const vault = yield* VaultService.VaultService;

  // Writers of one note run one at a time, so the files and the index agree.
  const noteLocks = yield* KeyedLock.make<NoteId>();
  // Handoffs and exports take long; they queue among themselves, not behind edits.
  const taskLocks = yield* KeyedLock.make<string>();
  const changes = yield* PubSub.sliding<void>(1);
  const changed = PubSub.publish(changes, undefined);
  const index = yield* Ref.make<ReadonlyMap<NoteId, IndexEntry>>(new Map());
  const indexLoaded = yield* Ref.make(false);
  const indexGate = yield* Semaphore.make(1);

  const updateIndex = (noteId: NoteId, entry: IndexEntry | null) =>
    Ref.update(index, (current) => {
      const next = new Map(current);
      if (entry === null) next.delete(noteId);
      else next.set(noteId, entry);
      return next;
    });

  /** The note unless it is absent or deleted. A tombstone wins over a note file: deletion writes it first. */
  const liveNote = Effect.fn("NotesService.liveNote")(function* (noteId: NoteId) {
    return (yield* files.readTombstone(noteId)) === null ? yield* files.readNote(noteId) : null;
  });

  /**
   * Builds the index from disk on first use. A note whose file cannot be read
   * is left out of the list; reading it by id reports the damage.
   */
  const ensureIndex = Effect.gen(function* () {
    if (yield* Ref.get(indexLoaded)) return;
    yield* indexGate.withPermit(
      Effect.gen(function* () {
        if (yield* Ref.get(indexLoaded)) return;
        const entries = new Map<NoteId, IndexEntry>();
        for (const noteId of yield* files.listNoteIds) {
          const note = yield* liveNote(noteId).pipe(Effect.orElseSucceed(() => null));
          if (note === null) continue;
          const handoffs = yield* files.listHandoffs(noteId).pipe(Effect.orElseSucceed(() => []));
          entries.set(noteId, indexEntry(note, handoffs[0] ?? null));
        }
        yield* Ref.set(index, entries);
        yield* Ref.set(indexLoaded, true);
      }),
    );
  });

  // `Effect.forEach` keeps the digests in page order under concurrency; `Effect.filter` does not.
  const blobsNotHeld = (noteId: NoteId, digests: ReadonlyArray<NoteBlobDigest>) =>
    Effect.forEach(
      digests,
      (digest) => Effect.map(files.hasBlob(noteId, digest), (held) => ({ digest, held })),
      { concurrency: 8 },
    ).pipe(
      Effect.map((results) => results.filter(({ held }) => !held).map(({ digest }) => digest)),
    );

  const missingBlobs = (note: Note) => blobsNotHeld(note.id, referencedBlobDigests(note));

  const list: NotesService["Service"]["list"] = Effect.fn("NotesService.list")(function* () {
    yield* ensureIndex;
    const entries = Array.from((yield* Ref.get(index)).values()).toSorted((left, right) =>
      left.updatedMs !== right.updatedMs
        ? right.updatedMs - left.updatedMs
        : left.summary.id < right.summary.id
          ? -1
          : 1,
    );
    return {
      notes: entries.map((entry) => ({
        ...entry.summary,
        lastHandoff: entry.last?.handoff ?? null,
      })),
    };
  });

  const subscribeList: NotesService["Service"]["subscribeList"] = () =>
    Stream.unwrap(
      Effect.gen(function* () {
        // Subscribe before the first list so a change landing between the two
        // is buffered by the subscription rather than dropped.
        const subscription = yield* PubSub.subscribe(changes);
        return Stream.concat(
          Stream.fromEffect(list()),
          Stream.fromSubscription(subscription).pipe(Stream.mapEffect(() => list())),
        );
      }),
    );

  const get: NotesService["Service"]["get"] = Effect.fn("NotesService.get")(function* (input) {
    return { note: yield* liveNote(input.noteId) };
  });

  const put: NotesService["Service"]["put"] = Effect.fn("NotesService.put")(function* (input) {
    const { note } = input;
    const problem = findNoteProblem(note);
    if (problem !== null) return yield* new NotesError(problem);
    yield* ensureIndex;
    return yield* noteLocks.withLock(
      note.id,
      Effect.gen(function* () {
        const tombstone = yield* files.readTombstone(note.id);
        if (tombstone !== null) {
          const deletedMs = Date.parse(tombstone.deleted);
          if (!Number.isFinite(deletedMs)) {
            return yield* new NotesError({
              code: "storage_failed",
              message: "The note's deletion record is unreadable.",
            });
          }
          // A deleted note comes back only when it was edited after the deletion.
          if ((parseNoteTimestamp(note.updated) ?? 0) <= deletedMs) {
            return { status: "deleted" } as const;
          }
        } else {
          const stored = yield* files.readNote(note.id);
          if (stored !== null) {
            const repeats = note.revision === stored.revision && notesEqual(note, stored);
            if (repeats) {
              return {
                status: "stored",
                note: stored,
                missing: yield* missingBlobs(stored),
              } as const;
            }
            if (
              note.revision <= stored.revision ||
              (input.baseRevision !== null && input.baseRevision !== stored.revision)
            ) {
              return { status: "conflict", note: stored } as const;
            }
          }
        }
        yield* files.writeNote(note);
        // The note file is in place before the tombstone goes: a crash in
        // between leaves the note deleted, and the client's next put repeats this.
        if (tombstone !== null) yield* files.removeTombstone(note.id);
        const previous = (yield* Ref.get(index)).get(note.id);
        const last =
          previous !== undefined
            ? previous.last
            : ((yield* files.listHandoffs(note.id).pipe(Effect.orElseSucceed(() => [])))[0] ??
              null);
        yield* updateIndex(note.id, indexEntry(note, last));
        const nowMs = yield* Clock.currentTimeMillis;
        yield* files.collectBlobs(
          note.id,
          new Set(referencedBlobDigests(note)),
          nowMs - BLOB_GRACE_MS,
        );
        yield* changed;
        return { status: "stored", note, missing: yield* missingBlobs(note) } as const;
      }),
    );
  });

  const deleteNote: NotesService["Service"]["delete"] = Effect.fn("NotesService.delete")(
    function* (input) {
      yield* ensureIndex;
      return yield* noteLocks.withLock(
        input.noteId,
        Effect.gen(function* () {
          if ((yield* files.readTombstone(input.noteId)) === null) {
            // A note that cannot be read can still be deleted.
            const held = yield* Effect.result(files.readNote(input.noteId));
            // No record for a note never held: any client can name ids without
            // end, and each tombstone would stay in the library for good.
            if (held._tag === "Success" && held.success === null) {
              return { status: "deleted" } as const;
            }
            const note = held._tag === "Success" ? held.success : null;
            if (
              note !== null &&
              input.deletedRevision !== null &&
              note.revision > input.deletedRevision
            ) {
              return { status: "kept_newer", note } as const;
            }
            yield* files.writeTombstone({
              id: input.noteId,
              deleted: noteTimestampAt(yield* Clock.currentTimeMillis),
              revision: note?.revision ?? 0,
            });
          }
          // Runs again for an existing tombstone so an interrupted deletion finishes.
          yield* updateIndex(input.noteId, null);
          yield* files.removeNoteContent(input.noteId);
          yield* changed;
          return { status: "deleted" } as const;
        }),
      );
    },
  );

  const writeText: NotesService["Service"]["writeText"] = Effect.fn("NotesService.writeText")(
    function* (input) {
      const note = yield* liveNote(input.noteId);
      if (note === null) return yield* notFound("not found");
      if (note.revision !== input.baseRevision) return { status: "conflict", note } as const;
      // Only the text changes: pages keep the order and numbering their editor
      // gave them. `put` checks the base revision again under the note's lock.
      return yield* put({
        note: {
          ...note,
          text: input.text,
          revision: note.revision + 1,
          updated: noteTimestampAt(yield* Clock.currentTimeMillis),
          device: input.device,
        },
        baseRevision: input.baseRevision,
      });
    },
  );

  const signingSecret = secretStore.getOrCreateRandom(NOTES_GRANT_SIGNING_SECRET_NAME, 32).pipe(
    Effect.mapError(
      (cause) =>
        new NotesError({
          code: "storage_failed",
          message: "The notes access key could not be loaded.",
          cause,
        }),
    ),
  );

  const createAccessGrant: NotesService["Service"]["createAccessGrant"] = Effect.fn(
    "NotesService.createAccessGrant",
  )(function* (input) {
    const expiresAt = (yield* Clock.currentTimeMillis) + NOTES_GRANT_TTL_MS;
    const grant = signNotesGrant({ access: input.access, expiresAt }, yield* signingSecret);
    return {
      access: input.access,
      basePath: notesGrantBasePath(grant),
      expiresAt: noteTimestampAt(expiresAt),
    };
  });

  const verifyAccessGrant: NotesService["Service"]["verifyAccessGrant"] = Effect.fn(
    "NotesService.verifyAccessGrant",
  )(function* (token, needed) {
    const access = readNotesGrant(token, yield* signingSecret, yield* Clock.currentTimeMillis);
    if (access === null) {
      return yield* new NotesError({
        code: "access_denied",
        message: "The notes access grant is invalid or has expired.",
      });
    }
    if (!notesAccessIncludes(access, needed)) {
      return yield* new NotesError({
        code: "access_denied",
        message:
          needed === "handoff"
            ? "Handing a note to an agent needs a notes access grant that allows it."
            : "This notes access grant only reads.",
      });
    }
  });

  const putBlob: NotesService["Service"]["putBlob"] = Effect.fn("NotesService.putBlob")(
    function* (input) {
      if (input.bytes.byteLength > NOTE_LIMITS.maximumBlobBytes) {
        return yield* new NotesError({
          code: "too_large",
          message: "blob too large (maximum 24 MiB)",
        });
      }
      const digest = yield* crypto.digest("SHA-256", input.bytes).pipe(
        Effect.map(Hex.encode),
        Effect.mapError(
          (cause) =>
            new NotesError({
              code: "storage_failed",
              message: "The blob could not be verified.",
              cause,
            }),
        ),
      );
      if (digest !== input.sha256) {
        return yield* new NotesError({
          code: "blob_mismatch",
          message: "sha256: does not match the uploaded bytes",
        });
      }
      // Under the note's lock, so a deletion cannot run between the check and the write.
      yield* noteLocks.withLock(
        input.noteId,
        Effect.gen(function* () {
          if ((yield* liveNote(input.noteId)) === null) return yield* notFound("not found");
          yield* files.writeBlob(
            input.noteId,
            input.sha256,
            input.bytes,
            yield* Clock.currentTimeMillis,
          );
        }),
      );
    },
  );

  const getBlob: NotesService["Service"]["getBlob"] = (input) =>
    files.readBlob(input.noteId, input.sha256);

  /**
   * The note's current revision as a bundle, built under the note's lock so
   * the pages placed are the ones the revision names. Refuses, without
   * building, when another revision is expected or a page image is absent.
   */
  const materializeRevision = (noteId: NoteId, expectedRevision: number | null) =>
    noteLocks.withLock(
      noteId,
      Effect.gen(function* () {
        const note = yield* liveNote(noteId);
        if (note === null) return yield* notFound("not found");
        if (expectedRevision !== null && note.revision !== expectedRevision) {
          return { type: "revision", stored: note.revision } as const;
        }
        const images = pageImageDigests(note);
        const missing = yield* blobsNotHeld(noteId, images);
        if (missing.length > 0) return { type: "missing", missing } as const;
        const nowMs = yield* Clock.currentTimeMillis;
        const bundle = yield* files.buildBundle(note, noteTimestampAt(nowMs));
        // Also for a bundle built long ago: its reader starts now.
        yield* files.touchBundle(bundle.directory, nowMs);
        const handoffs = yield* files.listHandoffs(noteId).pipe(Effect.orElseSucceed(() => []));
        // Only a handoff that reached a thread told an agent where to read. One
        // that reached none keeps its bundle for the grace period like any other,
        // or a client could pin a bundle per revision with handoffs to nowhere.
        const delivered = handoffs.filter((record) => record.handoff.session.length > 0);
        yield* files.collectBundles(
          noteId,
          new Set([bundle.directory, ...delivered.map((record) => record.handoff.bundle)]),
          nowMs - BUNDLE_GRACE_MS,
        );
        return { type: "built", note, bundle } as const;
      }),
    );

  const missingImagesMessage = (count: number) =>
    count === 1
      ? "1 page image has not been uploaded"
      : `${count} page images have not been uploaded`;

  const materialize: NotesService["Service"]["materialize"] = Effect.fn("NotesService.materialize")(
    function* (input) {
      const result = yield* materializeRevision(input.noteId, null);
      switch (result.type) {
        case "built":
          return {
            directory: result.bundle.directory,
            noteFile: result.bundle.noteFile,
            pageFiles: result.bundle.pages
              .filter((page) => page.image.length > 0)
              .map((page) => path.join(result.bundle.directory, ...page.image.split("/"))),
            note: result.note,
          };
        case "missing":
          return yield* notFound(missingImagesMessage(result.missing.length));
        case "revision":
          return yield* notFound("not found");
      }
    },
  );

  /**
   * Gets the message into a thread, and says which thread as soon as one is
   * known, also when the message then fails: a retry sends into that thread
   * instead of creating another.
   */
  const deliver = Effect.fn("NotesService.deliver")(function* (input: {
    readonly handoffId: NoteHandoffId;
    readonly resolveTarget: HandoffAttempt["resolveTarget"];
    readonly defaultTitle: string;
    readonly text: string;
    readonly session: string;
    readonly sessionName: string;
  }) {
    const failure = (
      error: NotesThreadIntake.NotesThreadIntakeError,
      reached: Pick<Delivery, "session" | "sessionName">,
    ): Delivery => ({ ...reached, error: boundedHandoffError(error.message) });

    let reached = { session: input.session, sessionName: input.sessionName };
    if (reached.session.length === 0) {
      const resolved = yield* Effect.result(input.resolveTarget);
      if (resolved._tag === "Failure") return failure(resolved.failure, reached);
      const target = resolved.success;
      if (target.type === "new-thread") {
        const title = target.title.length > 0 ? target.title : input.defaultTitle;
        const launched = yield* Effect.result(
          intake.launch({
            handoffId: input.handoffId,
            projectId: target.projectId,
            title,
            modelSelection: target.modelSelection,
            text: input.text,
          }),
        );
        if (launched._tag === "Success") {
          return {
            session: launched.success.threadId,
            sessionName: launched.success.title,
            error: null,
          } satisfies Delivery;
        }
        const created = launched.failure.threadId;
        return failure(
          launched.failure,
          created === undefined ? reached : { session: created, sessionName: title },
        );
      }
      const thread = yield* Effect.result(intake.thread(target.threadId));
      if (thread._tag === "Failure") return failure(thread.failure, reached);
      if (thread.success === null) {
        return failure(
          new NotesThreadIntake.NotesThreadIntakeError({ reason: "thread_not_found" }),
          reached,
        );
      }
      reached = { session: thread.success.threadId, sessionName: thread.success.title };
    }
    const threadId = ThreadId.make(reached.session);
    const sent = yield* Effect.result(
      intake
        .delivered({ handoffId: input.handoffId, threadId })
        .pipe(
          Effect.flatMap((already) =>
            already
              ? Effect.void
              : intake.send({ handoffId: input.handoffId, threadId, text: input.text }),
          ),
        ),
    );
    return sent._tag === "Failure"
      ? failure(sent.failure, reached)
      : ({ ...reached, error: null } satisfies Delivery);
  });

  const sha256Hex = (text: string) =>
    crypto.digest("SHA-256", new TextEncoder().encode(text)).pipe(
      Effect.map(Hex.encode),
      Effect.mapError(
        (cause) =>
          new NotesError({
            code: "storage_failed",
            message: "The handoff could not be identified.",
            cause,
          }),
      ),
    );

  const runHandoff = Effect.fn("NotesService.runHandoff")(function* (attempt: HandoffAttempt) {
    if (utf8ByteLength(attempt.instruction) > NOTE_LIMITS.maximumInstructionBytes) {
      return yield* new NotesError({ code: "too_large", message: "instruction: exceeds 16 KiB" });
    }
    yield* ensureIndex;
    const request = yield* sha256Hex(encodeRequest(attempt.request));
    const { noteId, handoffId } = attempt;
    // The owner's device may suspend right after asking: once started, a
    // handoff runs to a recorded outcome.
    return yield* taskLocks.withLock(
      `handoff/${noteId}/${handoffId}`,
      Effect.gen(function* () {
        const known = yield* files.readHandoff(noteId, handoffId);
        if (known !== null) {
          if (known.request !== request) {
            return yield* new NotesError({
              code: "invalid_note",
              message: "handoff id already belongs to a different request",
            });
          }
          if (known.handoff.state === "sent") {
            return { status: "recorded", handoff: known.handoff } as const;
          }
        }
        // A retry hands off what the first attempt materialised, also after
        // the note has moved on, for as long as that bundle is kept. Under the
        // note's lock, as collection is: the bundle is there and counted as
        // in use, or it is gone and this attempt materialises again.
        const earlier = known?.handoff.bundle ?? "";
        let bundle: StoredBundle | null =
          earlier.length === 0
            ? null
            : yield* noteLocks.withLock(
                noteId,
                Effect.gen(function* () {
                  yield* files.touchBundle(earlier, yield* Clock.currentTimeMillis);
                  return yield* files.readBundle(earlier).pipe(Effect.orElseSucceed(() => null));
                }),
              );
        if (
          bundle !== null &&
          (bundle.manifest.note_id !== noteId || bundle.manifest.revision !== attempt.revision)
        ) {
          bundle = null;
        }
        if (bundle === null) {
          const materialized = yield* materializeRevision(noteId, attempt.revision);
          if (materialized.type === "revision") {
            return { status: "revision_mismatch", storedRevision: materialized.stored } as const;
          }
          if (materialized.type === "missing") {
            return { status: "missing_blobs", missing: materialized.missing } as const;
          }
          bundle = materialized.bundle;
        }

        const startedMs = known?.started ?? (yield* Clock.currentTimeMillis);
        const before: NoteHandoff = known?.handoff ?? {
          id: handoffId,
          noteId,
          revision: attempt.revision,
          created: noteTimestampAt(startedMs),
          state: "failed",
          error: "",
          session: "",
          sessionName: "",
          bundle: bundle.directory,
        };
        const text = handoffMessage({
          instruction: attempt.instruction,
          directory: bundle.directory,
          pages: bundle.pages,
          markdown: bundle.markdown,
        });
        const delivery: Delivery =
          text === null
            ? {
                session: before.session,
                sessionName: before.sessionName,
                error: "The instruction and page list do not fit in one message.",
              }
            : yield* deliver({
                handoffId,
                resolveTarget: attempt.resolveTarget,
                defaultTitle: Array.from(noteDisplayTitle({ title: bundle.manifest.title }))
                  .slice(0, MAXIMUM_THREAD_TITLE_LENGTH)
                  .join(""),
                text,
                session: before.session,
                sessionName: before.sessionName,
              }).pipe(
                Effect.exit,
                Effect.flatMap((exit) =>
                  Exit.isSuccess(exit)
                    ? Effect.succeed(exit.value)
                    : // A defect while sending is still an outcome the owner must see.
                      Effect.logError("A note handoff failed unexpectedly.", {
                        noteId,
                        handoffId,
                        cause: Cause.pretty(exit.cause),
                      }).pipe(
                        Effect.as({
                          session: before.session,
                          sessionName: before.sessionName,
                          error: "The note could not be sent to the thread.",
                        } satisfies Delivery),
                      ),
                ),
              );
        const record: StoredHandoff = {
          handoff: {
            ...before,
            bundle: bundle.directory,
            session: delivery.session,
            sessionName: delivery.sessionName,
            state: delivery.error === null ? "sent" : "failed",
            error: delivery.error ?? "",
          },
          request,
          started: startedMs,
        };
        yield* files.writeHandoff(record);
        yield* Ref.update(index, (current) => {
          const entry = current.get(noteId);
          if (
            entry === undefined ||
            (entry.last !== null &&
              entry.last.handoff.id !== handoffId &&
              compareStoredHandoffs(entry.last, record) < 0)
          ) {
            return current;
          }
          return new Map(current).set(noteId, { ...entry, last: record });
        });
        yield* changed;
        return { status: "recorded", handoff: record.handoff } as const;
      }).pipe(Effect.uninterruptible),
    );
  });

  const handoff: NotesService["Service"]["handoff"] = (input) =>
    runHandoff({
      noteId: input.noteId,
      handoffId: input.handoffId,
      revision: input.revision,
      instruction: input.instruction,
      request: {
        revision: input.revision,
        instruction: input.instruction,
        target: input.target,
      },
      resolveTarget: Effect.succeed(input.target),
    });

  const handoffFromDevice: NotesService["Service"]["handoffFromDevice"] = Effect.fn(
    "NotesService.handoffFromDevice",
  )(function* ({ noteId, request }) {
    const problem = findDeviceHandoffProblem(request);
    const target = deviceHandoffTarget(request);
    if (problem !== null || target === null) {
      return yield* new NotesError({
        code: "invalid_note",
        message: problem ?? "target: must name either a session or a session to create",
      });
    }
    return yield* runHandoff({
      noteId,
      handoffId: request.id,
      revision: request.revision,
      instruction: request.instruction,
      // The target as the device named it: the directory may become a project
      // between two attempts of one handoff.
      request: {
        revision: request.revision,
        instruction: request.instruction,
        device: target,
      },
      resolveTarget:
        target.type === "session"
          ? Effect.succeed({ type: "thread", threadId: ThreadId.make(target.session.trim()) })
          : intake.resolveDeviceTarget(target.create),
    });
  });

  const listHandoffs: NotesService["Service"]["listHandoffs"] = Effect.fn(
    "NotesService.listHandoffs",
  )(function* (input) {
    if ((yield* liveNote(input.noteId)) === null) return yield* notFound("not found");
    return {
      handoffs: (yield* files.listHandoffs(input.noteId)).map((record) => record.handoff),
    };
  });

  const exportToVault: NotesService["Service"]["exportToVault"] = Effect.fn(
    "NotesService.exportToVault",
  )(function* (input) {
    const folder = normalizeExportFolder(input.folder);
    if (folder === null) {
      return yield* new VaultError({
        code: "invalid_path",
        message: "The folder is not inside the vault.",
      });
    }
    // One export of a note at a time, so two cannot both pick a free name.
    return yield* taskLocks.withLock(
      `export/${input.noteId}`,
      Effect.gen(function* () {
        const note = yield* liveNote(input.noteId);
        if (note === null) return yield* notFound("not found");
        return yield* exportNoteToVault({
          projectId: input.projectId,
          folder,
          note,
          readImage: (digest) =>
            files.readBlob(note.id, digest).pipe(
              Effect.filterOrFail(
                (bytes): bytes is Uint8Array => bytes !== null,
                () => notFound(missingImagesMessage(1)),
              ),
            ),
        }).pipe(Effect.provideService(VaultService.VaultService, vault));
      }),
    );
  });

  return NotesService.of({
    list,
    subscribeList,
    get,
    put,
    delete: deleteNote,
    writeText,
    createAccessGrant,
    verifyAccessGrant,
    putBlob,
    getBlob,
    handoff,
    handoffFromDevice,
    listHandoffs,
    exportToVault,
    materialize,
  });
});

export const layer = Layer.effect(NotesService, make);
