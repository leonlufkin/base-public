import {
  NOTE_LIMITS,
  NOTE_MAXIMUM_REVISION,
  Note,
  NoteBlobDigest,
  NoteHandoff,
  NoteId,
  type NotesAccess,
  NotesError,
  NotesListHandoffsResult,
  NotesListResult,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { HttpMiddleware, HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";

import { NOTES_ROUTE_PREFIX } from "./accessGrant.ts";
import { NotesDeviceHandoffRequest } from "./deviceHandoff.ts";
import * as NotesService from "./NotesService.ts";

/**
 * The notes API over HTTP, as the Swift note editor's `HTTPNotesTransport`
 * speaks it and as every client fetches blobs:
 *
 *     /api/base-notes/g/<grant>/v1/health
 *     /api/base-notes/g/<grant>/v1/notes[/<id>[/blobs/<sha256> | /handoff | /handoffs]]
 *
 * The grant in the path is the credential; there is no other authentication,
 * so these URLs must never reach a log or a trace. A read grant may only GET,
 * and handing a note to an agent takes a handoff grant.
 *
 * Browsers on another origin reach these routes through the server's CORS
 * policy, which allows GET and POST only, so a blob upload is accepted as POST
 * as well as the PUT the Swift client sends.
 */

/** Notes protocol version this server speaks: 2 round-trips paper colors. */
const NOTES_PROTOCOL_VERSION = 2;
// A note at every contract limit is about 13 MiB of text before JSON escaping.
const MAXIMUM_NOTE_BODY_BYTES = 24 * 1024 * 1024;
const MAXIMUM_HANDOFF_BODY_BYTES = 128 * 1024;

const isNoteId = Schema.is(NoteId);
const isBlobDigest = Schema.is(NoteBlobDigest);
const decodeNote = Schema.decodeUnknownEffect(Schema.fromJsonString(Note));
const decodeHandoffRequest = Schema.decodeUnknownEffect(
  Schema.fromJsonString(NotesDeviceHandoffRequest),
);
const encodeNote = Schema.encodeSync(Note);
const encodeHandoff = Schema.encodeSync(NoteHandoff);
const encodeList = Schema.encodeSync(NotesListResult);
const encodeHandoffs = Schema.encodeSync(NotesListHandoffsResult);

export type NotesRoute =
  | { readonly type: "health" }
  | { readonly type: "list" }
  | { readonly type: "get"; readonly noteId: NoteId }
  | { readonly type: "put"; readonly noteId: NoteId }
  | { readonly type: "delete"; readonly noteId: NoteId }
  | { readonly type: "getBlob"; readonly noteId: NoteId; readonly sha256: NoteBlobDigest }
  | { readonly type: "putBlob"; readonly noteId: NoteId; readonly sha256: NoteBlobDigest }
  | { readonly type: "handoff"; readonly noteId: NoteId }
  | { readonly type: "handoffs"; readonly noteId: NoteId };

/** The grant and what follows `/v1/` in a notes URL path, null when the path is not one. */
function splitNotesPath(
  pathname: string,
): { readonly grant: string; readonly segments: ReadonlyArray<string> } | null {
  if (!pathname.startsWith(`${NOTES_ROUTE_PREFIX}/`)) return null;
  const [marker, grant, version, ...segments] = pathname
    .slice(NOTES_ROUTE_PREFIX.length + 1)
    .split("/");
  if (marker !== "g" || !grant || version !== "v1") return null;
  return { grant, segments };
}

/**
 * The route a request names. `problem` is a 400: the path is a notes route,
 * but an id or digest in it is not one. Null is a 404.
 */
export function matchNotesRoute(
  method: string,
  segments: ReadonlyArray<string>,
): NotesRoute | { readonly type: "problem"; readonly message: string } | null {
  const [collection, noteId, member, sha256, ...rest] = segments;
  if (rest.length > 0) return null;
  if (collection === "health" && noteId === undefined) {
    return method === "GET" ? { type: "health" } : null;
  }
  if (collection !== "notes") return null;
  if (noteId === undefined) return method === "GET" ? { type: "list" } : null;
  const validated = (): NoteId | null => (isNoteId(noteId) ? noteId : null);
  const badId = { type: "problem", message: "id: must be a lowercase UUID" } as const;
  if (member === undefined) {
    if (method !== "GET" && method !== "PUT" && method !== "DELETE") return null;
    const id = validated();
    if (id === null) return badId;
    return { type: method === "GET" ? "get" : method === "PUT" ? "put" : "delete", noteId: id };
  }
  if (member === "blobs" && sha256 !== undefined) {
    if (method !== "GET" && method !== "PUT" && method !== "POST") return null;
    const id = validated();
    if (id === null) return badId;
    if (!isBlobDigest(sha256)) {
      return { type: "problem", message: "sha256: must be a lowercase hex SHA-256" };
    }
    return { type: method === "GET" ? "getBlob" : "putBlob", noteId: id, sha256 };
  }
  if (sha256 !== undefined) return null;
  if (member === "handoff" && method === "POST") {
    const id = validated();
    return id === null ? badId : { type: "handoff", noteId: id };
  }
  if (member === "handoffs" && method === "GET") {
    const id = validated();
    return id === null ? badId : { type: "handoffs", noteId: id };
  }
  return null;
}

/** A revision a client states about its own copy, in a request header. */
type RevisionHeader =
  /** The header is absent: the client states nothing, and nothing is checked. */
  | { readonly type: "absent" }
  | { readonly type: "revision"; readonly revision: number }
  /** Present but not a revision. Reading it as absent would skip the check the client asked for. */
  | { readonly type: "invalid" };

export function revisionHeader(value: string | undefined): RevisionHeader {
  if (value === undefined) return { type: "absent" };
  const digits = value.trim();
  // Compared as integers of any size: a number above the bound can round down to it.
  if (!/^\d{1,16}$/.test(digits) || BigInt(digits) > BigInt(NOTE_MAXIMUM_REVISION)) {
    return { type: "invalid" };
  }
  return { type: "revision", revision: Number(digits) };
}

const invalidRevisionHeader = (name: string) =>
  refusal(400, `${name}: must be a non-negative integer revision`);

/**
 * What a request needs of its grant. Handing a note off starts agent work, so
 * it needs more than the grant that writes notes.
 */
function accessNeeded(method: string, route: { readonly type: string } | null): NotesAccess {
  if (route?.type === "handoff") return "handoff";
  return method === "GET" ? "read" : "write";
}

/** The HTTP status the daemon contract gives each refusal. */
function notesErrorStatus(error: NotesError): number {
  switch (error.code) {
    case "invalid_note":
    case "blob_mismatch":
      return 400;
    case "not_found":
      return 404;
    case "too_large":
      return 413;
    case "access_denied":
      return 401;
    case "handoff_target_unavailable":
      return 409;
    case "vault_unavailable":
      return 503;
    case "storage_failed":
      return 500;
  }
}

/** The content type a blob is served with. Images say what they are, so an `<img>` on another origin may show them. */
export function blobContentType(bytes: Uint8Array): string {
  const starts = (...signature: ReadonlyArray<number>) =>
    signature.every((byte, position) => bytes[position] === byte);
  if (starts(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return "image/png";
  if (starts(0xff, 0xd8, 0xff)) return "image/jpeg";
  if (starts(0x47, 0x49, 0x46, 0x38)) return "image/gif";
  if (starts(0x52, 0x49, 0x46, 0x46) && bytes[8] === 0x57 && bytes[9] === 0x45) {
    return "image/webp";
  }
  return "application/octet-stream";
}

const json = (status: number, body: unknown) =>
  HttpServerResponse.jsonUnsafe(body, {
    status,
    headers: { "cache-control": "no-store", "x-content-type-options": "nosniff" },
  });

const refusal = (status: number, message: string, extra: Record<string, unknown> = {}) =>
  json(status, { ok: false, error: message, ...extra });

const noteError = (error: NotesError) => refusal(notesErrorStatus(error), error.message);

/** The request body, null when it is larger than `maximumBytes`. */
const readBody = Effect.fn("NotesHttp.readBody")(function* (
  request: HttpServerRequest.HttpServerRequest,
  maximumBytes: number,
) {
  const declared = Number(request.headers["content-length"]);
  if (Number.isFinite(declared) && declared > maximumBytes) return null;
  const chunks: Array<Uint8Array> = [];
  let received = 0;
  yield* Stream.runForEach(
    request.stream.pipe(
      Stream.takeWhile((chunk) => {
        received += chunk.byteLength;
        return received <= maximumBytes;
      }),
    ),
    (chunk) => Effect.sync(() => chunks.push(chunk)),
  );
  if (received > maximumBytes) return null;
  const body = new Uint8Array(received);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return body;
});

/** A JSON request body decoded by `decode`, or the response that refuses it. */
const readJson = <A>(
  request: HttpServerRequest.HttpServerRequest,
  maximumBytes: number,
  tooLarge: string,
  decode: (text: string) => Effect.Effect<A, Schema.SchemaError>,
) =>
  Effect.gen(function* () {
    const body = yield* readBody(request, maximumBytes).pipe(
      Effect.orElseSucceed(() => "unreadable" as const),
    );
    if (body === "unreadable") return { refused: refusal(400, "read error") } as const;
    if (body === null) return { refused: refusal(413, tooLarge) } as const;
    return yield* decode(new TextDecoder().decode(body)).pipe(
      Effect.map((value) => ({ value }) as const),
      Effect.orElseSucceed(() => ({ refused: refusal(400, "bad json") }) as const),
    );
  });

const respond = Effect.fn("NotesHttp.respond")(function* (
  request: HttpServerRequest.HttpServerRequest,
  route: NotesRoute,
) {
  const notes = yield* NotesService.NotesService;
  switch (route.type) {
    case "health":
      return json(200, { ok: true, notes: NOTES_PROTOCOL_VERSION });
    case "list":
      return json(200, encodeList(yield* notes.list()));
    case "get": {
      const { note } = yield* notes.get({ noteId: route.noteId });
      return note === null ? refusal(404, "not found") : json(200, encodeNote(note));
    }
    case "put": {
      const baseRevision = revisionHeader(request.headers["base-notes-base-revision"]);
      if (baseRevision.type === "invalid") {
        return invalidRevisionHeader("Base-Notes-Base-Revision");
      }
      const body = yield* readJson(request, MAXIMUM_NOTE_BODY_BYTES, "note too large", decodeNote);
      if ("refused" in body) return body.refused;
      if (body.value.id !== route.noteId) {
        return refusal(400, "id: does not match the request path");
      }
      const result = yield* notes.put({
        note: body.value,
        baseRevision: baseRevision.type === "revision" ? baseRevision.revision : null,
      });
      switch (result.status) {
        case "stored":
          return json(200, { ok: true, note: encodeNote(result.note), missing: result.missing });
        case "conflict":
          return refusal(
            409,
            `the environment holds revision ${result.note.revision} of this note`,
            { note: encodeNote(result.note) },
          );
        case "deleted":
          return refusal(410, "note was deleted");
      }
    }
    case "delete": {
      const deletedRevision = revisionHeader(request.headers["base-notes-deleted-revision"]);
      if (deletedRevision.type === "invalid") {
        return invalidRevisionHeader("Base-Notes-Deleted-Revision");
      }
      const result = yield* notes.delete({
        noteId: route.noteId,
        deletedRevision: deletedRevision.type === "revision" ? deletedRevision.revision : null,
      });
      return result.status === "deleted"
        ? json(200, { ok: true })
        : refusal(409, `the environment holds revision ${result.note.revision} of this note`, {
            note: encodeNote(result.note),
          });
    }
    case "getBlob": {
      const bytes = yield* notes.getBlob(route);
      if (bytes === null) return refusal(404, "not found");
      return HttpServerResponse.uint8Array(bytes, {
        contentType: blobContentType(bytes),
        headers: {
          // The address is the content, so a client never needs to ask twice.
          "cache-control": "private, max-age=31536000, immutable",
          "x-content-type-options": "nosniff",
        },
      });
    }
    case "putBlob": {
      const bytes = yield* readBody(request, NOTE_LIMITS.maximumBlobBytes).pipe(
        Effect.orElseSucceed(() => "unreadable" as const),
      );
      if (bytes === "unreadable") return refusal(400, "read error");
      if (bytes === null) return refusal(413, "blob too large (maximum 24 MiB)");
      yield* notes.putBlob({ noteId: route.noteId, sha256: route.sha256, bytes });
      return json(200, { ok: true });
    }
    case "handoff": {
      const body = yield* readJson(
        request,
        MAXIMUM_HANDOFF_BODY_BYTES,
        "handoff request too large",
        decodeHandoffRequest,
      );
      if ("refused" in body) return body.refused;
      const result = yield* notes.handoffFromDevice({ noteId: route.noteId, request: body.value });
      switch (result.status) {
        case "recorded": {
          const handoff = encodeHandoff(result.handoff);
          return result.handoff.state === "sent"
            ? json(200, { ok: true, handoff })
            : // 502 carries the handoff recorded as failed.
              refusal(502, result.handoff.error, { handoff });
        }
        case "missing_blobs":
          return refusal(409, `${result.missing.length} page image(s) have not been uploaded`, {
            missing: result.missing,
          });
        case "revision_mismatch":
          return refusal(
            409,
            `the environment holds revision ${result.storedRevision} of this note`,
            { revision: result.storedRevision },
          );
      }
    }
    case "handoffs":
      return json(200, encodeHandoffs(yield* notes.listHandoffs({ noteId: route.noteId })));
  }
});

const handleNotesRequest = Effect.gen(function* () {
  const request = yield* HttpServerRequest.HttpServerRequest;
  const notes = yield* NotesService.NotesService;
  const url = HttpServerRequest.toURL(request);
  const path = Option.isNone(url) ? null : splitNotesPath(url.value.pathname);
  if (path === null) return refusal(404, "not found");

  const reads = yield* notes
    .verifyAccessGrant(path.grant, "read")
    .pipe(Effect.as(null), Effect.catchTags({ NotesError: (error) => Effect.succeed(error) }));
  if (reads !== null) {
    return reads.code === "storage_failed"
      ? noteError(reads)
      : refusal(401, "the notes access grant is invalid or has expired");
  }
  // Matching reads nothing; the grant is still checked before any refusal says what the path lacks.
  const route = matchNotesRoute(request.method, path.segments);
  const needed = accessNeeded(request.method, route);
  if (needed !== "read") {
    const allowed = yield* notes
      .verifyAccessGrant(path.grant, needed)
      .pipe(Effect.as(true), Effect.catchTags({ NotesError: () => Effect.succeed(false) }));
    if (!allowed) {
      return refusal(
        403,
        needed === "handoff"
          ? "handing a note to an agent needs a notes access grant that allows it"
          : "this notes access grant only reads",
      );
    }
  }

  if (route === null) return refusal(404, "not found");
  if (route.type === "problem") {
    return refusal(400, route.message);
  }
  return yield* respond(request, route).pipe(
    Effect.catchTags({
      NotesError: (error) =>
        (error.code === "storage_failed"
          ? Effect.logError("A notes request failed.", { route: route.type, cause: error.cause })
          : Effect.void
        ).pipe(Effect.as(noteError(error))),
    }),
  );
});

/**
 * Every notes route. Requests are authorised by the grant in their path alone,
 * so the HTTP access log, which records each URL, never sees one.
 */
export const layerNotesRoutes = HttpRouter.add(
  "*",
  `${NOTES_ROUTE_PREFIX}/*`,
  HttpMiddleware.withLoggerDisabled(handleNotesRequest),
);
