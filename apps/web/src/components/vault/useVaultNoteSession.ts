import type { EnvironmentId, ProjectId } from "@t3tools/contracts";
import { vaultDraftKey } from "@t3tools/shared/vaultDrafts";
import { useEffect, useState, useSyncExternalStore } from "react";

import { vaultDrafts } from "./vaultClientState";
import {
  createVaultNoteSession,
  EMPTY_VAULT_NOTE_SNAPSHOT,
  type VaultNoteSession,
  type VaultNoteSessionSnapshot,
} from "./vaultNoteSession";
import type { VaultRequests } from "./vaultRequests";

const subscribeToNothing = () => () => undefined;
const readEmptySnapshot = () => EMPTY_VAULT_NOTE_SNAPSHOT;

/**
 * The session of the note a vault page has open. A new session starts when
 * the path changes; the one before it saves, or leaves its text as a draft.
 * `session` is null while no note is open or the open one is still starting.
 */
export function useVaultNoteSession(input: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly path: string | null;
  readonly requests: VaultRequests;
}): { readonly session: VaultNoteSession | null; readonly snapshot: VaultNoteSessionSnapshot } {
  const { environmentId, projectId, path } = input;
  const { readNote, writeNote } = input.requests;
  const [current, setCurrent] = useState<{
    readonly path: string;
    readonly session: VaultNoteSession;
  } | null>(null);

  useEffect(() => {
    if (path === null) return;
    const session = createVaultNoteSession({
      read: () => readNote(path),
      write: ({ text, baseRevision }) => writeNote({ path, text, baseRevision }),
      drafts: vaultDrafts,
      draftKey: vaultDraftKey(environmentId, projectId, path),
      now: Date.now,
      schedule: (task, delayMs) => {
        const timer = window.setTimeout(task, delayMs);
        return () => window.clearTimeout(timer);
      },
    });
    session.start();
    // oxlint-disable-next-line react/set-state-in-effect -- A session saves and holds timers, so it is made where it can be disposed.
    setCurrent({ path, session });
    // A reload or a closed tab gives no time to save: the draft is what survives it.
    const persistDraft = () => session.persistDraft();
    window.addEventListener("pagehide", persistDraft);
    return () => {
      window.removeEventListener("pagehide", persistDraft);
      session.dispose();
    };
  }, [environmentId, path, projectId, readNote, writeNote]);

  // The session of the previous path lingers for one render after the path changes.
  const session = current !== null && current.path === path ? current.session : null;
  const snapshot = useSyncExternalStore(
    session?.subscribe ?? subscribeToNothing,
    session?.getSnapshot ?? readEmptySnapshot,
  );
  return { session, snapshot };
}
