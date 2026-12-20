import { NotesAccess } from "@t3tools/contracts";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import {
  base64UrlDecodeUtf8,
  base64UrlEncode,
  signPayload,
  timingSafeEqualBase64Url,
} from "../auth/utils.ts";

/**
 * The capability a notes HTTP URL carries in its path: signed claims saying
 * what the holder may do and until when. Asset and upload URLs are signed with
 * the same key; the claim kind keeps one from passing for another.
 */

export const NOTES_ROUTE_PREFIX = "/api/base-notes";

// Shared with asset downloads and attachment uploads, whose claim kinds differ.
export const NOTES_GRANT_SIGNING_SECRET_NAME = "asset-access-signing-key";

/** Clients ask for a new grant every 20 minutes, so one in use never runs out. */
export const NOTES_GRANT_TTL_MS = 60 * 60_000;

// A grant is under 200 characters; anything longer is not one and is not parsed.
const MAXIMUM_GRANT_LENGTH = 512;

// Each level includes the ones before it; nothing else orders them.
const ACCESS_RANK: Record<NotesAccess, number> = { read: 0, write: 1, handoff: 2 };

/** Whether a grant giving `held` allows what needs `needed`. */
export const notesAccessIncludes = (held: NotesAccess, needed: NotesAccess): boolean =>
  ACCESS_RANK[held] >= ACCESS_RANK[needed];

const NotesGrantClaims = Schema.Struct({
  version: Schema.Literal(1),
  kind: Schema.Literal("base-notes"),
  access: NotesAccess,
  expiresAt: Schema.Number,
});
type NotesGrantClaims = typeof NotesGrantClaims.Type;

const claimsJson = Schema.fromJsonString(NotesGrantClaims);
const decodeClaims = Schema.decodeUnknownOption(claimsJson);
const encodeClaims = Schema.encodeSync(claimsJson);

export function signNotesGrant(
  input: { readonly access: NotesAccess; readonly expiresAt: number },
  secret: Uint8Array,
): string {
  const payload = base64UrlEncode(
    encodeClaims({
      version: 1,
      kind: "base-notes",
      access: input.access,
      expiresAt: input.expiresAt,
    }),
  );
  return `${payload}.${signPayload(payload, secret)}`;
}

/** The server-relative root of the notes routes under a grant. */
export function notesGrantBasePath(grant: string): string {
  return `${NOTES_ROUTE_PREFIX}/g/${grant}`;
}

/** The access a grant gives at `nowMs`, null when it is forged, malformed or expired. */
export function readNotesGrant(
  grant: string,
  secret: Uint8Array,
  nowMs: number,
): NotesAccess | null {
  if (grant.length > MAXIMUM_GRANT_LENGTH) return null;
  const [payload, signature, unexpected] = grant.split(".");
  if (!payload || !signature || unexpected !== undefined) return null;
  if (!timingSafeEqualBase64Url(signature, signPayload(payload, secret))) return null;
  let claims: NotesGrantClaims | null;
  try {
    claims = Option.getOrNull(decodeClaims(base64UrlDecodeUtf8(payload)));
  } catch {
    return null;
  }
  return claims === null || claims.expiresAt <= nowMs ? null : claims.access;
}
