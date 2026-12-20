import { Link } from "@tanstack/react-router";
import type { EnvironmentId } from "@t3tools/contracts";
import { useState } from "react";

import { isElectron } from "../../env";
import { useBaseSurfaceEnvironmentId } from "../../state/baseSurfaces";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import { Button } from "../ui/button";
import { SidebarInset } from "../ui/sidebar";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { BaseHomeNotesPane } from "./BaseHomeNotesPane";
import { BaseHomeVaultPane } from "./BaseHomeVaultPane";

/** The previews share navigation, not storage. Keep both mounted across narrow-screen switches. */
export function LibraryPanes({
  notes,
  vault,
}: {
  readonly notes: EnvironmentId | null;
  readonly vault: EnvironmentId | null;
}) {
  const [chosen, setChosen] = useState<"notes" | "vault">("notes");
  const showNotes = notes !== null && (vault === null || chosen === "notes");

  return (
    <section
      aria-label="Library collections"
      className="@container/library flex min-h-0 min-w-0 flex-1 flex-col"
    >
      {notes !== null && vault !== null ? (
        <ToggleGroup
          aria-label="Library collection"
          className="mx-3 my-2 @2xl/library:hidden"
          onValueChange={([value]) => {
            if (value === "notes" || value === "vault") setChosen(value);
          }}
          value={[chosen]}
        >
          <Toggle value="notes">Notes</Toggle>
          <Toggle value="vault">Vault</Toggle>
        </ToggleGroup>
      ) : null}
      <div className="flex min-h-0 flex-1 divide-border/60 @2xl/library:divide-x">
        {notes !== null ? (
          <div
            className="hidden min-h-0 min-w-0 flex-1 data-[shown=true]:flex @2xl/library:flex"
            data-shown={showNotes}
          >
            <BaseHomeNotesPane environmentId={notes} />
          </div>
        ) : null}
        {vault !== null ? (
          <div
            className="hidden min-h-0 min-w-0 flex-1 data-[shown=true]:flex @2xl/library:flex"
            data-shown={!showNotes}
          >
            <BaseHomeVaultPane environmentId={vault} />
          </div>
        ) : null}
        {notes === null && vault === null ? (
          <p className="p-4 text-sm text-muted-foreground">
            Connect a server with Notes or Vault to open a collection.
          </p>
        ) : null}
      </div>
    </section>
  );
}

export function LibraryPage() {
  const notes = useBaseSurfaceEnvironmentId("notes");
  const vault = useBaseSurfaceEnvironmentId("vault");
  return (
    <SidebarInset className="h-dvh min-h-0 overflow-hidden overscroll-y-none">
      <WorkspacePageHeader className="border-b border-border" electron={isElectron}>
        <h1 className="text-sm font-medium">Library</h1>
        <nav aria-label="Open full collection" className="ms-auto flex gap-1">
          {notes !== null ? (
            <Button render={<Link to="/notes" />} size="xs" variant="ghost">
              Open Notes
            </Button>
          ) : null}
          {vault !== null ? (
            <Button render={<Link to="/vault" />} size="xs" variant="ghost">
              Open Vault
            </Button>
          ) : null}
        </nav>
      </WorkspacePageHeader>
      <LibraryPanes notes={notes} vault={vault} />
    </SidebarInset>
  );
}
