import { Link } from "@tanstack/react-router";

import { isElectron } from "../../env";
import { useBaseSurfaceEnvironmentId, useHasApertureLabEnabled } from "../../state/baseSurfaces";
import { Button } from "../ui/button";
import { SidebarInset } from "../ui/sidebar";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import { BaseHomeAgentsPane } from "./BaseHomeAgentsPane";
import { LibraryPanes } from "./LibraryPage";

/** Home keeps Code in view. Library has space for previews alongside it on wider displays. */
export function BaseHome() {
  const notesEnvironmentId = useBaseSurfaceEnvironmentId("notes");
  const vaultEnvironmentId = useBaseSurfaceEnvironmentId("vault");
  const hasApertureLab = useHasApertureLabEnabled();
  const hasLibrary = notesEnvironmentId !== null || vaultEnvironmentId !== null;

  return (
    <SidebarInset className="h-dvh min-h-0 overflow-hidden overscroll-y-none">
      <div className="@container/base-home flex min-h-0 min-w-0 flex-1 flex-col bg-background">
        <WorkspacePageHeader className="border-b border-border" electron={isElectron}>
          <h1 className="text-sm font-medium text-foreground">Home</h1>
          <nav aria-label="Home destinations" className="ms-auto flex gap-1">
            <Button render={<Link to="/library" />} size="xs" variant="ghost">
              Library
            </Button>
            {hasApertureLab ? (
              <Button render={<Link to="/lab/aperture" />} size="xs" variant="ghost">
                Lab → Aperture
              </Button>
            ) : null}
          </nav>
        </WorkspacePageHeader>
        <div className="flex min-h-0 flex-1">
          {hasLibrary ? (
            <div className="hidden min-h-0 min-w-0 flex-[2] flex-col border-e border-border/60 @4xl/base-home:flex">
              <h2 className="border-b border-border/60 px-4 py-2 text-xs font-medium text-muted-foreground">
                Library
              </h2>
              <LibraryPanes notes={notesEnvironmentId} vault={vaultEnvironmentId} />
            </div>
          ) : null}
          <BaseHomeAgentsPane />
        </div>
      </div>
    </SidebarInset>
  );
}
