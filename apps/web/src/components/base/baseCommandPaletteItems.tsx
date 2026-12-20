import { FlaskConicalIcon, HouseIcon, LibraryBigIcon, NotebookPenIcon } from "lucide-react";

import { ITEM_ICON_CLASS, type CommandPaletteActionItem } from "../CommandPalette.logic";

export function buildBaseNavigationItems(input: {
  readonly navigate: (
    to: "/" | "/library" | "/notes" | "/vault" | "/lab/aperture",
  ) => Promise<void>;
  readonly notesAvailable: boolean;
  readonly vaultAvailable: boolean;
}): ReadonlyArray<CommandPaletteActionItem> {
  return [
    {
      kind: "action",
      value: "action:base-home",
      searchTerms: ["home", "go to home", "start", "overview", "hub"],
      title: "Go to Home",
      icon: <HouseIcon className={ITEM_ICON_CLASS} />,
      run: () => input.navigate("/"),
    },
    {
      kind: "action",
      value: "action:base-library",
      searchTerms: ["library", "notes", "vault"],
      title: "Go to Library",
      icon: <LibraryBigIcon className={ITEM_ICON_CLASS} />,
      run: () => input.navigate("/library"),
    },
    {
      kind: "action",
      value: "action:base-aperture",
      searchTerms: ["lab", "aperture", "experiments", "runs"],
      title: "Go to Lab → Aperture",
      icon: <FlaskConicalIcon className={ITEM_ICON_CLASS} />,
      run: () => input.navigate("/lab/aperture"),
    },
    ...(input.notesAvailable
      ? [
          {
            kind: "action",
            value: "action:base-notes",
            searchTerms: ["notes", "go to notes", "notebook", "handwriting", "ink", "pages"],
            title: "Go to Library → Notes",
            icon: <NotebookPenIcon className={ITEM_ICON_CLASS} />,
            run: () => input.navigate("/notes"),
          } satisfies CommandPaletteActionItem,
        ]
      : []),
    ...(input.vaultAvailable
      ? [
          {
            kind: "action",
            value: "action:base-vault",
            searchTerms: ["vault", "go to vault", "obsidian", "markdown", "wiki", "tasks"],
            title: "Go to Library → Vault",
            icon: <LibraryBigIcon className={ITEM_ICON_CLASS} />,
            run: () => input.navigate("/vault"),
          } satisfies CommandPaletteActionItem,
        ]
      : []),
  ];
}
