import { resolveAssetUrl } from "@t3tools/client-runtime/state/assets";
import type { EnvironmentId, NoteId, NotesAccess } from "@t3tools/contracts";
import { noteBlobPath } from "@t3tools/shared/baseNotes";
import { useMemo } from "react";

import { baseEnvironment } from "./base";
import { useEnvironmentHttpBaseUrl } from "./environments";
import { useEnvironmentQuery } from "./query";

/**
 * HTTP access to one environment's notes: where its blobs are, and how to
 * address one. The URLs carry a short-lived credential, so they are for
 * `fetch` and `<img>` only: never log, store or share them.
 */
export interface NotesHttpAccess {
  /** Absolute URL of the notes API root, null until the grant has arrived. */
  readonly baseUrl: string | null;
  /** Absolute URL of a blob, null without a grant or for an empty digest. */
  readonly blobUrl: (noteId: NoteId, digest: string) => string | null;
  /** Asks for a new grant now, for when a request was refused as expired. */
  readonly refresh: () => void;
}

/**
 * The current notes access grant of an environment, replaced before it
 * expires. `write` is needed to upload blobs; `read` is enough to show them.
 */
export function useNotesHttpAccess(
  environmentId: EnvironmentId | null,
  access: NotesAccess,
): NotesHttpAccess {
  const httpBaseUrl = useEnvironmentHttpBaseUrl(environmentId);
  const grant = useEnvironmentQuery(
    environmentId === null
      ? null
      : baseEnvironment.notes.accessGrant({ environmentId, input: { access } }),
  );
  const basePath = grant.data?.basePath ?? null;
  const refresh = grant.refresh;
  return useMemo(() => {
    const baseUrl =
      httpBaseUrl === null || basePath === null ? null : resolveAssetUrl(httpBaseUrl, basePath);
    return {
      baseUrl,
      blobUrl: (noteId, digest) =>
        httpBaseUrl === null || basePath === null || digest.length === 0
          ? null
          : resolveAssetUrl(httpBaseUrl, noteBlobPath(basePath, noteId, digest)),
      refresh,
    };
  }, [httpBaseUrl, basePath, refresh]);
}
