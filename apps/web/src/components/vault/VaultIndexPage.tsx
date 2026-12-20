import { Navigate } from "@tanstack/react-router";
import { LibraryBigIcon } from "lucide-react";

import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "~/components/ui/empty";
import { ScrollArea } from "~/components/ui/scroll-area";
import { SidebarInset } from "~/components/ui/sidebar";
import { Spinner } from "~/components/ui/spinner";
import { WorkspacePageContainer } from "~/components/WorkspacePageContainer";
import { WorkspacePageHeader } from "~/components/WorkspacePageHeader";
import { isElectron } from "~/env";
import { useBaseSurfaceEnvironmentIds } from "~/state/baseSurfaces";
import {
  useAllEnvironmentShellsBootstrapped,
  useProjects,
  useServerConfigs,
} from "~/state/entities";
import { useEnvironments, usePrimaryEnvironmentId } from "~/state/environments";

import { VaultEnvironmentSection } from "./VaultEnvironmentSection";

/**
 * Every vault of every connected environment. With exactly one, the page is
 * that vault; `manage` keeps the list open, which is how a second vault is
 * added and how a project stops being one.
 */
export function VaultIndexPage(props: { readonly manage: boolean }) {
  const environmentIds = useBaseSurfaceEnvironmentIds("vault");
  const { environments, isReady } = useEnvironments();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const serverConfigs = useServerConfigs();
  const projects = useProjects();
  const bootstrapped = useAllEnvironmentShellsBootstrapped();

  const vaults = environmentIds.flatMap((environmentId) =>
    (serverConfigs.get(environmentId)?.settings.vaultProjectIds ?? []).map((projectId) => ({
      environmentId,
      projectId,
    })),
  );
  const onlyVault = vaults.length === 1 ? vaults[0] : undefined;
  if (!props.manage && onlyVault !== undefined) {
    return (
      <Navigate
        to="/vault/$environmentId/$projectId"
        params={{ environmentId: onlyVault.environmentId, projectId: onlyVault.projectId }}
        replace
      />
    );
  }

  return (
    <SidebarInset className="h-dvh min-h-0 overflow-hidden overscroll-y-none isolate">
      <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-background text-foreground">
        <WorkspacePageHeader className="border-b border-border" electron={isElectron}>
          <h1 className="text-sm font-medium text-foreground">Vault</h1>
        </WorkspacePageHeader>
        {environmentIds.length === 0 ? (
          <Empty>
            <EmptyMedia variant="icon">{isReady ? <LibraryBigIcon /> : <Spinner />}</EmptyMedia>
            <EmptyHeader>
              <EmptyTitle>{isReady ? "No vault to show" : "Connecting…"}</EmptyTitle>
              <EmptyDescription>
                {isReady
                  ? "No connected environment keeps a vault. Connect one, or update its server."
                  : "Vaults appear once an environment is connected."}
              </EmptyDescription>
            </EmptyHeader>
          </Empty>
        ) : (
          <ScrollArea className="min-h-0 flex-1">
            <WorkspacePageContainer>
              {vaults.length > 0 ? (
                <p className="text-sm text-muted-foreground">
                  A vault is a project whose Markdown notes you browse, search and edit here. Agents
                  work in it like in any other project.
                </p>
              ) : (
                <Empty size="compact" className="flex-none">
                  <EmptyMedia variant="icon">
                    <LibraryBigIcon />
                  </EmptyMedia>
                  <EmptyHeader>
                    <EmptyTitle>No vault yet</EmptyTitle>
                    <EmptyDescription>
                      Choose the project that holds your Markdown notes, such as your Obsidian
                      vault, or add its folder. Nothing in the folder is changed.
                    </EmptyDescription>
                  </EmptyHeader>
                </Empty>
              )}
              {environmentIds.map((environmentId) => {
                const environment = environments.find(
                  (candidate) => candidate.environmentId === environmentId,
                );
                return (
                  <VaultEnvironmentSection
                    key={environmentId}
                    environmentId={environmentId}
                    label={environmentIds.length > 1 ? (environment?.label ?? environmentId) : null}
                    platform={environment?.serverConfig?.environment.platform.os ?? ""}
                    isLocal={environmentId === primaryEnvironmentId}
                    projects={projects.filter((project) => project.environmentId === environmentId)}
                  />
                );
              })}
              {bootstrapped ? null : (
                <p className="flex items-center gap-2 text-xs text-muted-foreground">
                  <Spinner size="xs" /> Loading projects…
                </p>
              )}
            </WorkspacePageContainer>
          </ScrollArea>
        )}
      </div>
    </SidebarInset>
  );
}
