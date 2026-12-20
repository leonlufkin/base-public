import { resolveAssetUrl } from "@t3tools/client-runtime/state/assets";
import type { EnvironmentId, NoteId, NotesAccess } from "@t3tools/contracts";
import { noteBlobPath } from "@t3tools/shared/baseNotes";
import { useMemo } from "react";

import { baseEnvironment } from "../../state/base";
import { useEnvironmentQuery } from "../../state/query";
import { usePreparedConnection } from "../../state/session";

const BASE_PATH_MAX_LENGTH = 512;

/**
 * HTTP access to one environment's notes under a short-lived grant the
 * environment replaces before it expires. The URLs carry that grant, so they
 * go to an image view or the native notes editor and nowhere else: never log,
 * store or share them.
 */
export interface NotesHttpAccess {
  /** Absolute URL of the notes API root; null until the grant has arrived. */
  readonly baseUrl: string | null;
  /** Absolute URL of a blob; null without a grant or for an empty digest. */
  readonly blobUrl: (noteId: NoteId, digest: string) => string | null;
  readonly error: string | null;
  /** Asks for a new grant now, for when a request was refused as expired. */
  readonly refresh: () => void;
}

/** `enabled` false asks for nothing, for a session that may not hold the scope the access needs. */
export function useNotesHttpAccess(
  environmentId: EnvironmentId | null,
  access: NotesAccess,
  enabled = true,
): NotesHttpAccess {
  const prepared = usePreparedConnection(environmentId);
  const httpBaseUrl = prepared._tag === "Some" ? prepared.value.httpBaseUrl : null;
  const grant = useEnvironmentQuery(
    environmentId === null || !enabled
      ? null
      : baseEnvironment.notes.accessGrant({ environmentId, input: { access } }),
  );
  const grantedPath = grant.data?.basePath ?? null;
  // A grant path is server-relative. Anything else could resolve to another
  // host, which would then receive the credential.
  const basePath =
    grantedPath !== null &&
    grantedPath.length <= BASE_PATH_MAX_LENGTH &&
    grantedPath.startsWith("/") &&
    !grantedPath.startsWith("//") &&
    !grantedPath.includes("\\")
      ? grantedPath
      : null;
  const { error, refresh } = grant;
  return useMemo(
    () => ({
      baseUrl:
        httpBaseUrl === null || basePath === null ? null : resolveAssetUrl(httpBaseUrl, basePath),
      blobUrl: (noteId, digest) =>
        httpBaseUrl === null || basePath === null || !/^[0-9a-f]{64}$/.test(digest)
          ? null
          : resolveAssetUrl(httpBaseUrl, noteBlobPath(basePath, noteId, digest)),
      error,
      refresh,
    }),
    [basePath, error, httpBaseUrl, refresh],
  );
}
