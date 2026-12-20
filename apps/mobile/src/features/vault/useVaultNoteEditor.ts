import type { EnvironmentId, ProjectId, VaultDocument } from "@t3tools/contracts";
import { useCallback, useEffect, useRef, useState } from "react";
import { AppState } from "react-native";

import { baseEnvironment } from "../../state/base";
import { useAtomCommand } from "../../state/use-atom-command";
import { vaultFailure } from "./vaultErrors";
import {
  vaultEditorEdited,
  vaultEditorIsDirty,
  vaultEditorOpened,
  vaultEditorOverwriting,
  vaultEditorSaveConflicted,
  vaultEditorSaveFailed,
  vaultEditorSaveRequest,
  vaultEditorSaveStarted,
  vaultEditorSaveSucceeded,
  vaultEditorServerChanged,
  type VaultEditorState,
} from "./vaultNoteEditor";

/** How long typing must pause before the text is written. */
const AUTOSAVE_DELAY_MS = 1_000;

export interface VaultNoteEditor {
  readonly state: VaultEditorState;
  /** Changes when the text was replaced from outside the input, which must then show it. */
  readonly generation: number;
  readonly edit: (text: string) => void;
  /**
   * Writes unsaved text now. Resolves true once the file holds the editor's
   * text, false when a write was refused or failed and text remains unsaved.
   */
  readonly flush: () => Promise<boolean>;
  /** Follows a newer version of the file unless there is unsaved text. */
  readonly follow: (document: VaultDocument) => void;
  /** Replaces the editor's text with the file's, discarding unsaved text. */
  readonly reload: (document: VaultDocument) => void;
  /** Resolves a conflict in favour of the editor's text. */
  readonly overwrite: (currentRevision: string) => Promise<void>;
}

/**
 * The editor of one vault note: text that saves itself about a second after
 * typing stops, when the app leaves the foreground, and when the screen goes
 * away. Each write names the revision the text was edited from, so a change
 * made elsewhere surfaces as a conflict instead of being overwritten.
 *
 * One instance edits one note. Mount it under a key of the note's identity.
 */
export function useVaultNoteEditor(input: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly path: string;
  readonly document: VaultDocument;
  readonly onSaved: (document: VaultDocument) => void;
}): VaultNoteEditor {
  const { environmentId, projectId, path } = input;
  const write = useAtomCommand(baseEnvironment.vault.writeNote, { reportFailure: false });
  const [state, setState] = useState(() => vaultEditorOpened(input.document));
  const [generation, setGeneration] = useState(0);
  // The save loop reads the state between renders, so it lives in a ref the
  // setters below keep in step with what React shows.
  const stateRef = useRef(state);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const saving = useRef<Promise<unknown> | null>(null);
  const onSaved = useRef(input.onSaved);
  onSaved.current = input.onSaved;

  const apply = useCallback((next: VaultEditorState) => {
    if (next === stateRef.current) return;
    stateRef.current = next;
    setState(next);
  }, []);

  const save = useCallback(async (): Promise<boolean> => {
    if (timer.current !== null) {
      clearTimeout(timer.current);
      timer.current = null;
    }
    // One write at a time: the next one must name the revision this one
    // produces. Looping covers a second caller that began waiting meanwhile.
    while (saving.current !== null) await saving.current;
    const request = vaultEditorSaveRequest(stateRef.current);
    if (request === null) return !vaultEditorIsDirty(stateRef.current);
    apply(vaultEditorSaveStarted(stateRef.current));
    const run = (async () => {
      const result = await write({
        environmentId,
        input: { projectId, path, text: request.text, baseRevision: request.baseRevision },
      });
      if (result._tag === "Success") {
        apply(vaultEditorSaveSucceeded(stateRef.current, request.text, result.value.revision));
        onSaved.current(result.value);
        return true;
      }
      const failure = vaultFailure(result);
      apply(
        failure.code === "conflict"
          ? vaultEditorSaveConflicted(stateRef.current)
          : vaultEditorSaveFailed(stateRef.current, failure.message),
      );
      return false;
    })();
    saving.current = run;
    const written = await run;
    saving.current = null;
    // Text typed while a successful write was in flight still needs saving. A
    // failed write waits for the next edit instead of retrying on a timer.
    if (written && vaultEditorIsDirty(stateRef.current) && timer.current === null) {
      timer.current = setTimeout(() => void save(), AUTOSAVE_DELAY_MS);
    }
    return written && !vaultEditorIsDirty(stateRef.current);
  }, [apply, environmentId, path, projectId, write]);

  const edit = useCallback(
    (text: string) => {
      apply(vaultEditorEdited(stateRef.current, text));
      if (timer.current !== null) clearTimeout(timer.current);
      timer.current = vaultEditorIsDirty(stateRef.current)
        ? setTimeout(() => void save(), AUTOSAVE_DELAY_MS)
        : null;
    },
    [apply, save],
  );

  const follow = useCallback(
    (document: VaultDocument) => {
      const next = vaultEditorServerChanged(stateRef.current, document);
      if (next === stateRef.current) return;
      const replacedText = next.text !== stateRef.current.text;
      apply(next);
      if (replacedText) setGeneration((current) => current + 1);
    },
    [apply],
  );

  const reload = useCallback(
    (document: VaultDocument) => {
      if (timer.current !== null) {
        clearTimeout(timer.current);
        timer.current = null;
      }
      apply(vaultEditorOpened(document));
      setGeneration((current) => current + 1);
    },
    [apply],
  );

  const overwrite = useCallback(
    async (currentRevision: string) => {
      apply(vaultEditorOverwriting(stateRef.current, currentRevision));
      await save();
    },
    [apply, save],
  );

  // Leaving the app or the screen writes what is unsaved. The write outlives
  // the screen; its result then has nowhere to show and needs none.
  useEffect(() => {
    const subscription = AppState.addEventListener("change", (status) => {
      if (status !== "active") void save();
    });
    return () => {
      subscription.remove();
      void save();
    };
  }, [save]);

  return { state, generation, edit, flush: save, follow, reload, overwrite };
}
