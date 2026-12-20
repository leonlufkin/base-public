import type { EnvironmentId, ProjectId } from "@t3tools/contracts";
import { Link } from "@tanstack/react-router";
import { LibraryBigIcon } from "lucide-react";

import { Button } from "~/components/ui/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "~/components/ui/empty";
import { SidebarInset } from "~/components/ui/sidebar";
import { Spinner } from "~/components/ui/spinner";
import { useBaseSurfaceEnvironmentIds } from "~/state/baseSurfaces";
import { useEnvironments } from "~/state/environments";

import { VaultWorkspace } from "./VaultWorkspace";

/** Longest id a URL may name; anything longer is not one this app made. */
const MAXIMUM_ID_LENGTH = 128;

/**
 * The vault a URL names. The ids come from the address bar, so the page asks
 * the environment for nothing until a connected environment with a vault
 * surface answers to that id.
 */
export function VaultWorkspacePage(props: {
  readonly environmentId: string;
  readonly projectId: string;
  readonly path: string | null;
  readonly line: number | null;
}) {
  const environmentIds = useBaseSurfaceEnvironmentIds("vault");
  const { isReady } = useEnvironments();
  const environmentId = environmentIds.find((candidate) => candidate === props.environmentId);
  const projectIdIsValid =
    props.projectId.length > 0 && props.projectId.length <= MAXIMUM_ID_LENGTH;

  if (environmentId === undefined || !projectIdIsValid) {
    const waiting = !isReady && projectIdIsValid;
    return (
      <SidebarInset className="h-dvh min-h-0 overflow-hidden overscroll-y-none">
        <Empty>
          <EmptyMedia variant="icon">{waiting ? <Spinner /> : <LibraryBigIcon />}</EmptyMedia>
          <EmptyHeader>
            <EmptyTitle>{waiting ? "Connecting…" : "This vault is not available"}</EmptyTitle>
            <EmptyDescription>
              {waiting
                ? "The vault opens once its environment is connected."
                : "Its environment is not connected, or does not keep a vault."}
            </EmptyDescription>
          </EmptyHeader>
          <EmptyContent>
            <Button
              render={<Link to="/vault" search={{ manage: true }} />}
              size="sm"
              variant="outline"
            >
              All vaults
            </Button>
          </EmptyContent>
        </Empty>
      </SidebarInset>
    );
  }

  const projectId = props.projectId as ProjectId;
  return (
    <VaultWorkspace
      // Another vault is another workspace: its tree, its open note and its dialogs start over.
      key={`${environmentId}:${projectId}`}
      environmentId={environmentId satisfies EnvironmentId}
      projectId={projectId}
      path={props.path}
      line={props.line}
    />
  );
}
