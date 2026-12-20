import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import type { EnvironmentId } from "@t3tools/contracts";
import { useCallback, useMemo, useState } from "react";
import { Alert } from "react-native";

import type { ScreenHeaderAction, ScreenHeaderMenuItem } from "../../components/ScreenHeader";
import { baseEnvironment } from "../../state/base";
import { useAtomCommand } from "../../state/use-atom-command";
import type { VaultBrowserMode } from "./VaultBrowser";
import { promptForVaultText } from "./vaultDialogs";
import { vaultFailure } from "./vaultErrors";
import { validVaultNoteTitle } from "./vaultPaths";

/**
 * What a vault browser's header drives: the search text, whether the notes or
 * the open tasks show, and creating a note at the vault's root. The arrays are
 * stable between changes, as native header items need them to be.
 */
export function useVaultBrowserControls(input: {
  readonly environmentId: EnvironmentId | null;
  readonly project: EnvironmentProject | null;
  readonly onOpenNote: (path: string) => void;
}) {
  const { environmentId, onOpenNote } = input;
  const projectId = input.project?.id ?? null;
  const [searchQuery, setSearchQuery] = useState("");
  const [mode, setMode] = useState<VaultBrowserMode>("notes");
  const canWrite = useAtomValue(baseEnvironment.vault.createNote.permissionAtom(environmentId));
  const createNote = useAtomCommand(baseEnvironment.vault.createNote, { reportFailure: false });

  const newNote = useCallback(() => {
    if (environmentId === null || projectId === null) return;
    promptForVaultText({
      title: "New note",
      initialValue: "",
      confirmText: "Create",
      onConfirm: (value) => {
        const title = validVaultNoteTitle(value);
        if (title === null) {
          Alert.alert("Could not create the note", "That name cannot be used for a note.");
          return;
        }
        void createNote({ environmentId, input: { projectId, folder: "", title } }).then(
          (result) => {
            if (result._tag === "Failure") {
              Alert.alert("Could not create the note", vaultFailure(result).message);
              return;
            }
            onOpenNote(result.value.note.path);
          },
        );
      },
    });
  }, [createNote, environmentId, onOpenNote, projectId]);

  const actions = useMemo<ReadonlyArray<ScreenHeaderAction>>(
    () =>
      projectId !== null && canWrite
        ? [{ accessibilityLabel: "New note", icon: "square.and.pencil", onPress: newNote }]
        : [],
    [canWrite, newNote, projectId],
  );
  const modeItems = useMemo<ReadonlyArray<ScreenHeaderMenuItem>>(
    () => [
      {
        id: "show-notes",
        title: "Notes",
        selected: mode === "notes",
        onPress: () => setMode("notes"),
      },
      {
        id: "show-tasks",
        title: "Open tasks",
        selected: mode === "tasks",
        onPress: () => setMode("tasks"),
      },
    ],
    [mode],
  );

  return { searchQuery, setSearchQuery, mode, actions, modeItems } as const;
}
