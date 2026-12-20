import type { EnvironmentId } from "@t3tools/contracts";

import { LabHomeSection } from "../lab/LabHomeSection";
import { NotesHomeSection } from "../notes/NotesHomeSection";
import { VaultHomeSection } from "../vault/VaultHomeSection";
import type { BaseHomeSection, BaseLibrarySource } from "./homeSection";

/**
 * Library and Lab replace the thread list. Their content fills the compact
 * screen or serves as the index beside a separate iPad detail column.
 */
export function BaseHomeSectionContent(props: {
  readonly section: Exclude<BaseHomeSection, "agents">;
  readonly librarySource: BaseLibrarySource;
  readonly placement: "full" | "primary";
  readonly selectedEnvironmentId: EnvironmentId | null;
  readonly onOpenSettings: () => void;
}) {
  if (props.section === "lab") {
    return (
      <LabHomeSection
        placement={props.placement}
        selectedEnvironmentId={props.selectedEnvironmentId}
        onOpenSettings={props.onOpenSettings}
      />
    );
  }
  return props.librarySource === "notes" ? (
    <NotesHomeSection
      placement={props.placement}
      selectedEnvironmentId={props.selectedEnvironmentId}
      onOpenSettings={props.onOpenSettings}
    />
  ) : (
    <VaultHomeSection
      selectedEnvironmentId={props.selectedEnvironmentId}
      onOpenSettings={props.onOpenSettings}
    />
  );
}
