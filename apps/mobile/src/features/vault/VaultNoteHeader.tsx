import { memo, useMemo } from "react";

import {
  ScreenHeader,
  type ScreenHeaderAction,
  type ScreenHeaderMenu,
} from "../../components/ScreenHeader";

export type VaultNoteCommand =
  | "back"
  | "toggleMode"
  | "askAgent"
  | "newNote"
  | "rename"
  | "copyPath"
  | "remove";

/**
 * Header of a vault note. Memoized on plain values and one stable
 * `onCommand`, because every render of a screen header re-applies its native
 * items, and the note re-renders on each keystroke.
 */
export const VaultNoteHeader = memo(function VaultNoteHeader(props: {
  readonly title: string;
  readonly subtitle: string;
  readonly editing: boolean;
  readonly canWrite: boolean;
  readonly onCommand: (command: VaultNoteCommand) => void;
}) {
  const { canWrite, editing, onCommand } = props;
  const actions = useMemo<ReadonlyArray<ScreenHeaderAction>>(
    () =>
      canWrite
        ? [
            {
              accessibilityLabel: editing ? "Done editing" : "Edit note",
              icon: editing ? "checkmark" : "pencil",
              onPress: () => onCommand("toggleMode"),
            },
          ]
        : [],
    [canWrite, editing, onCommand],
  );
  const menus = useMemo<ReadonlyArray<ScreenHeaderMenu>>(
    () => [
      {
        title: "Note actions",
        icon: "ellipsis",
        items: [
          {
            id: "ask-agent",
            title: "Ask an agent",
            icon: "text.bubble",
            onPress: () => onCommand("askAgent"),
          },
          ...(canWrite
            ? [
                {
                  id: "new-note",
                  title: "New note",
                  icon: "plus",
                  onPress: () => onCommand("newNote"),
                },
                {
                  id: "rename",
                  title: "Rename",
                  icon: "pencil",
                  onPress: () => onCommand("rename"),
                },
              ]
            : []),
          {
            id: "copy-path",
            title: "Copy path",
            icon: "doc.on.doc",
            onPress: () => onCommand("copyPath"),
          },
          ...(canWrite
            ? [
                {
                  id: "delete",
                  title: "Delete",
                  icon: "trash",
                  onPress: () => onCommand("remove"),
                },
              ]
            : []),
        ],
      },
    ],
    [canWrite, onCommand],
  );
  return (
    <ScreenHeader
      title={props.title}
      subtitle={props.subtitle}
      onBack={() => onCommand("back")}
      hideBottomBorder
      actions={actions}
      menus={menus}
      optionsVersion={[editing, canWrite]}
    />
  );
});
