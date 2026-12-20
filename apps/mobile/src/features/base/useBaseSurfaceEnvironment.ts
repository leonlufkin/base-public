import type { EnvironmentId } from "@t3tools/contracts";
import { useMemo } from "react";

import { useServerConfigs } from "../../state/entities";
import { useWorkspaceEnvironments } from "../../state/workspace";
import { chooseBaseSurfaceEnvironment, type BaseSurface } from "./baseSurfaceEnvironment";

export interface BaseSurfaceEnvironment {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly connected: boolean;
}

/**
 * The environment a Base surface on Home shows: the one Home's environment
 * filter names, else the first connected one that advertises the surface.
 */
export function useBaseSurfaceEnvironment(
  surface: BaseSurface,
  selectedEnvironmentId: EnvironmentId | null,
): BaseSurfaceEnvironment | null {
  const environments = useWorkspaceEnvironments();
  const serverConfigs = useServerConfigs();
  return useMemo(() => {
    // `.sort()` on a copy: Hermes does not ship `toSorted`.
    const ordered = environments
      .filter((environment) => environment.isEnabled)
      .sort((left, right) => left.environmentLabel.localeCompare(right.environmentLabel));
    const environmentId = chooseBaseSurfaceEnvironment({
      selectedEnvironmentId,
      candidates: ordered.map((environment) => ({
        environmentId: environment.environmentId,
        connected: environment.connectionState === "connected",
        advertises:
          serverConfigs.get(environment.environmentId)?.environment.capabilities[surface] === true,
      })),
    });
    const environment = ordered.find((candidate) => candidate.environmentId === environmentId);
    return environment === undefined
      ? null
      : {
          environmentId: environment.environmentId,
          label: environment.environmentLabel,
          connected: environment.connectionState === "connected",
        };
  }, [environments, selectedEnvironmentId, serverConfigs, surface]);
}

/** One environment as a Base route screen needs it: its label and whether it is reachable now. */
export function useBaseRouteEnvironment(
  surface: BaseSurface,
  environmentId: EnvironmentId | null,
): (BaseSurfaceEnvironment & { readonly advertises: boolean }) | null {
  const environments = useWorkspaceEnvironments();
  const serverConfigs = useServerConfigs();
  return useMemo(() => {
    const environment = environments.find((candidate) => candidate.environmentId === environmentId);
    return environment === undefined
      ? null
      : {
          environmentId: environment.environmentId,
          label: environment.environmentLabel,
          connected: environment.connectionState === "connected",
          advertises:
            serverConfigs.get(environment.environmentId)?.environment.capabilities[surface] ===
            true,
        };
  }, [environmentId, environments, serverConfigs, surface]);
}
