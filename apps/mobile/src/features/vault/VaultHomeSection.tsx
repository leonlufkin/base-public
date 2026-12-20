import { useNavigationState } from "@react-navigation/native";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts";
import { use, useCallback, useMemo, useState } from "react";
import { Pressable, ScrollView, View } from "react-native";

import { SymbolView } from "../../components/AppSymbol";
import { AppText as Text } from "../../components/AppText";
import { EmptyState } from "../../components/EmptyState";
import type { ScreenHeaderMenu } from "../../components/ScreenHeader";
import { cn } from "../../lib/cn";
import { NativePrimaryColumnContext } from "../../native/v5-workspace-context";
import { BaseHomeSectionHeader } from "../base/BaseHomeSectionHeader";
import { BaseLibrarySourceControl } from "../base/BaseLibrarySourceControl";
import { useBaseHomeDetailNavigation } from "../base/useBaseDetailNavigation";
import { useBaseHomeContentInsets } from "../base/useBaseHomeContentInsets";
import { useBaseSurfaceEnvironment } from "../base/useBaseSurfaceEnvironment";
import { VaultBrowser } from "./VaultBrowser";
import { useVaultBrowserControls } from "./useVaultBrowserControls";
import { useVaultProjects } from "./useVaultProjects";

function VaultList(props: {
  readonly vaults: ReadonlyArray<EnvironmentProject>;
  readonly bottomInset: number;
  readonly onChoose: (projectId: ProjectId) => void;
}) {
  return (
    <ScrollView
      className="flex-1"
      contentContainerStyle={{ paddingTop: 8, paddingBottom: props.bottomInset + 8 }}
    >
      {props.vaults.map((vault) => (
        <Pressable
          key={vault.id}
          accessibilityRole="button"
          onPress={() => props.onChoose(vault.id)}
          className="mx-2 min-h-12 flex-row items-center gap-3 rounded-[12px] px-3 py-2 active:bg-subtle"
        >
          <SymbolView
            name="folder"
            size={18}
            tintColorClassName="accent-icon-subtle"
            type="monochrome"
          />
          <View className="min-w-0 flex-1">
            <Text className="text-sm font-t3-bold text-foreground" numberOfLines={1}>
              {vault.title}
            </Text>
            <Text className="text-xs text-foreground-muted" numberOfLines={1}>
              {vault.workspaceRoot}
            </Text>
          </View>
          <SymbolView
            name="chevron.right"
            size={12}
            tintColorClassName="accent-icon-muted"
            type="monochrome"
          />
        </Pressable>
      ))}
    </ScrollView>
  );
}

/**
 * The Vault section of Home: the environment's vaults, and the notes of the
 * one that is open. A single vault opens directly. A note opens as its own
 * screen, in the detail column when Home is the primary column of a split
 * layout.
 */
export function VaultHomeSection(props: {
  readonly selectedEnvironmentId: EnvironmentId | null;
  readonly onOpenSettings: () => void;
}) {
  const environment = useBaseSurfaceEnvironment("vault", props.selectedEnvironmentId);
  const environmentId = environment?.environmentId ?? null;
  const vaults = useVaultProjects(environmentId);
  const [chosenProjectId, setChosenProjectId] = useState<ProjectId | null>(null);
  const project =
    vaults.length === 1
      ? (vaults[0] ?? null)
      : (vaults.find((vault) => vault.id === chosenProjectId) ?? null);
  const projectId = project?.id ?? null;
  const insets = useBaseHomeContentInsets();
  const openDetail = useBaseHomeDetailNavigation();
  const primaryColumn = use(NativePrimaryColumnContext);
  const selectedPath = useNavigationState((state) => {
    const route = state.routes[state.index];
    if (route?.name !== "VaultNote") return null;
    const params = route.params as
      | { readonly environmentId?: unknown; readonly projectId?: unknown; readonly path?: unknown }
      | undefined;
    return params?.environmentId === environmentId &&
      params?.projectId === projectId &&
      typeof params?.path === "string"
      ? params.path
      : null;
  });
  const openNote = useCallback(
    (path: string) => {
      if (environmentId === null || projectId === null) return;
      openDetail("VaultNote", { environmentId, projectId, path });
    },
    [environmentId, openDetail, projectId],
  );
  const controls = useVaultBrowserControls({ environmentId, project, onOpenNote: openNote });
  const { modeItems, searchQuery, setSearchQuery } = controls;
  const menu = useMemo<ScreenHeaderMenu | undefined>(
    () =>
      projectId === null
        ? undefined
        : {
            title: "Vault options",
            icon: "ellipsis",
            items: [
              ...modeItems,
              ...(vaults.length > 1
                ? [
                    {
                      id: "vaults",
                      title: "Vault",
                      items: vaults.map((vault) => ({
                        id: `vault:${vault.id}`,
                        title: vault.title,
                        selected: vault.id === projectId,
                        onPress: () => setChosenProjectId(vault.id),
                      })),
                    },
                  ]
                : []),
            ],
          },
    [modeItems, projectId, vaults],
  );
  const search = useMemo(
    () =>
      projectId === null
        ? undefined
        : { value: searchQuery, onChangeText: setSearchQuery, placeholder: "Search notes" },
    [projectId, searchQuery, setSearchQuery],
  );

  return (
    <View
      className={cn("flex-1", primaryColumn ? "bg-drawer" : "bg-screen")}
      style={{ paddingTop: insets.top }}
    >
      <BaseHomeSectionHeader
        title={project?.title ?? "Vault"}
        subtitle={environment?.label}
        search={search}
        actions={controls.actions}
        menu={menu}
        onOpenSettings={props.onOpenSettings}
      />
      <BaseLibrarySourceControl />
      {environment === null || environmentId === null ? (
        <View className="flex-1 items-center justify-center px-6">
          <EmptyState
            variant="plain"
            title="No vault here"
            detail="No saved environment offers a vault. Connect one that does to read your notes."
          />
        </View>
      ) : vaults.length === 0 ? (
        <View className="flex-1 items-center justify-center px-6">
          <EmptyState
            variant="plain"
            title="No vault yet"
            detail={`A vault is a project that holds your Markdown notes. Open the Vault page in Base on a desktop or the web, connected to ${environment.label}, and mark a project there. It then appears here.`}
          />
        </View>
      ) : project === null ? (
        <VaultList vaults={vaults} bottomInset={insets.bottom} onChoose={setChosenProjectId} />
      ) : (
        <VaultBrowser
          environmentId={environmentId}
          project={project}
          connected={environment.connected}
          environmentLabel={environment.label}
          mode={controls.mode}
          searchQuery={searchQuery}
          selectedPath={selectedPath}
          bottomInset={insets.bottom}
          onSelectNote={openNote}
        />
      )}
    </View>
  );
}
