import { useAtomValue } from "@effect/atom-react";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";
import {
  VAULT_LIMITS,
  VaultErrorCode,
  type EnvironmentId,
  type ProjectId,
  type VaultDeleteNoteResult,
  type VaultDocument,
  type VaultSearchResult,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { useMemo } from "react";

import { baseEnvironment } from "~/state/base";
import { useAtomCommand } from "~/state/use-atom-command";

import type { VaultRequestResult } from "./vaultNoteSession";

const isVaultErrorCode = Schema.is(VaultErrorCode);

/**
 * A vault command's outcome with the environment's own explanation when it
 * refused: the message is what the user is shown.
 */
function vaultRequestResult<A>(result: AtomCommandResult<A, unknown>): VaultRequestResult<A> {
  if (result._tag === "Success") return { ok: true, value: result.value };
  if (isAtomCommandInterrupted(result)) {
    return { ok: false, code: null, message: "The request was interrupted." };
  }
  const error = squashAtomCommandFailure(result);
  const code =
    typeof error === "object" && error !== null && "code" in error && isVaultErrorCode(error.code)
      ? error.code
      : null;
  const message =
    error instanceof Error && error.message.trim().length > 0
      ? error.message
      : "The environment request failed.";
  return { ok: false, code, message };
}

export interface VaultRequests {
  /** False when this connection may not change files; every write control is then hidden or disabled. */
  readonly canWrite: boolean;
  readonly readNote: (path: string) => Promise<VaultRequestResult<VaultDocument>>;
  readonly writeNote: (input: {
    readonly path: string;
    readonly text: string;
    readonly baseRevision: string | null;
  }) => Promise<VaultRequestResult<VaultDocument>>;
  readonly createNote: (input: {
    readonly folder: string;
    readonly title: string;
    readonly text?: string;
  }) => Promise<VaultRequestResult<VaultDocument>>;
  readonly renameNote: (input: {
    readonly path: string;
    readonly newPath: string;
  }) => Promise<VaultRequestResult<VaultDocument>>;
  readonly deleteNote: (input: {
    readonly path: string;
    readonly revision: string;
  }) => Promise<VaultRequestResult<VaultDeleteNoteResult>>;
  readonly search: (query: string) => Promise<VaultRequestResult<VaultSearchResult>>;
  readonly setTask: (input: {
    readonly path: string;
    readonly line: number;
    readonly completed: boolean;
    readonly revision: string;
  }) => Promise<VaultRequestResult<VaultDocument>>;
}

/** The vault commands of one vault, with failures returned instead of reported, so each caller shows its own. */
export function useVaultRequests(
  environmentId: EnvironmentId,
  projectId: ProjectId,
): VaultRequests {
  const canWrite = useAtomValue(baseEnvironment.vault.writeNote.permissionAtom(environmentId));
  const options = { reportFailure: false } as const;
  const readNote = useAtomCommand(baseEnvironment.vault.readNote, options);
  const writeNote = useAtomCommand(baseEnvironment.vault.writeNote, options);
  const createNote = useAtomCommand(baseEnvironment.vault.createNote, options);
  const renameNote = useAtomCommand(baseEnvironment.vault.renameNote, options);
  const deleteNote = useAtomCommand(baseEnvironment.vault.deleteNote, options);
  const search = useAtomCommand(baseEnvironment.vault.search, options);
  const setTask = useAtomCommand(baseEnvironment.vault.setTask, options);
  // Kept apart from `canWrite` so a grant arriving late does not hand callers new functions.
  const requests = useMemo<Omit<VaultRequests, "canWrite">>(
    () => ({
      readNote: async (path) =>
        vaultRequestResult(await readNote({ environmentId, input: { projectId, path } })),
      writeNote: async (input) =>
        vaultRequestResult(await writeNote({ environmentId, input: { projectId, ...input } })),
      createNote: async (input) =>
        vaultRequestResult(await createNote({ environmentId, input: { projectId, ...input } })),
      renameNote: async (input) =>
        vaultRequestResult(await renameNote({ environmentId, input: { projectId, ...input } })),
      deleteNote: async (input) =>
        vaultRequestResult(await deleteNote({ environmentId, input: { projectId, ...input } })),
      search: async (query) =>
        vaultRequestResult(
          await search({
            environmentId,
            input: { projectId, query, limit: VAULT_LIMITS.maximumSearchResults },
          }),
        ),
      setTask: async (input) =>
        vaultRequestResult(await setTask({ environmentId, input: { projectId, ...input } })),
    }),
    [
      createNote,
      deleteNote,
      environmentId,
      projectId,
      readNote,
      renameNote,
      search,
      setTask,
      writeNote,
    ],
  );
  return useMemo(() => ({ canWrite, ...requests }), [canWrite, requests]);
}
