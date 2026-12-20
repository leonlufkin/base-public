import { StackActions, useNavigation, type StaticScreenProps } from "@react-navigation/native";
import { useCallback, useMemo } from "react";
import { View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { EmptyState } from "../../components/EmptyState";
import { MaterialScreenContent } from "../../components/MaterialScreenContent";
import { ScreenHeader, type ScreenHeaderMenu } from "../../components/ScreenHeader";
import { parseEnvironmentId, parseProjectId } from "../base/routeIds";
import { useBaseRouteEnvironment } from "../base/useBaseSurfaceEnvironment";
import { VaultBrowser } from "./VaultBrowser";
import { useVaultBrowserControls } from "./useVaultBrowserControls";
import { useVaultProjects } from "./useVaultProjects";

type VaultRouteScreenProps = StaticScreenProps<{
  readonly environmentId: string;
  readonly projectId: string;
}>;

/** One vault as a screen of its own, for a link that names it. Home shows the same browser. */
export function VaultRouteScreen(props: VaultRouteScreenProps) {
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const environmentId = parseEnvironmentId(props.route.params.environmentId);
  const projectId = parseProjectId(props.route.params.projectId);
  const environment = useBaseRouteEnvironment("vault", environmentId);
  const supported = environment?.advertises === true;
  const vaults = useVaultProjects(supported ? environmentId : null);
  const project = vaults.find((vault) => vault.id === projectId) ?? null;
  const openNote = useCallback(
    (path: string) => {
      if (environmentId === null || project === null) return;
      // Pushed in every layout, so Back returns to this vault's tree.
      navigation.dispatch(
        StackActions.push("VaultNote", { environmentId, projectId: project.id, path }),
      );
    },
    [environmentId, navigation, project],
  );
  const controls = useVaultBrowserControls({ environmentId, project, onOpenNote: openNote });
  const menus = useMemo<ReadonlyArray<ScreenHeaderMenu>>(
    () => [{ title: "Vault options", icon: "ellipsis", items: controls.modeItems }],
    [controls.modeItems],
  );
  const search = useMemo(
    () => ({
      value: controls.searchQuery,
      onChangeText: controls.setSearchQuery,
      placeholder: "Search notes",
      closeAccessibilityLabel: "Close note search",
      clearAccessibilityLabel: "Clear note search",
    }),
    [controls.searchQuery, controls.setSearchQuery],
  );

  if (environmentId === null || environment === null || project === null) {
    return (
      <View className="flex-1 bg-sheet">
        <ScreenHeader title="Vault" onBack={() => navigation.goBack()} hideBottomBorder />
        <View className="flex-1 items-center justify-center px-6">
          <EmptyState
            title="Vault unavailable"
            detail={
              environment === null
                ? "This link does not name a saved environment."
                : !supported
                  ? `${environment.label} does not offer a vault.`
                  : environment.connected
                    ? `This project is not a vault on ${environment.label}.`
                    : `${environment.label} is not connected, so its vaults are not known yet.`
            }
          />
        </View>
      </View>
    );
  }

  return (
    <View className="flex-1 bg-sheet">
      <ScreenHeader
        title={project.title}
        subtitle={environment.label}
        onBack={() => navigation.goBack()}
        hideBottomBorder
        search={search}
        actions={controls.actions}
        menus={menus}
      />
      <MaterialScreenContent>
        <VaultBrowser
          environmentId={environmentId}
          project={project}
          connected={environment.connected}
          environmentLabel={environment.label}
          mode={controls.mode}
          searchQuery={controls.searchQuery}
          selectedPath={null}
          bottomInset={insets.bottom}
          onSelectNote={openNote}
        />
      </MaterialScreenContent>
    </View>
  );
}
