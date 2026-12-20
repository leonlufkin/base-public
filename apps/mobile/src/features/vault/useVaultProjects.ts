import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import type { EnvironmentId } from "@t3tools/contracts";
import { useMemo } from "react";

import { useEnvironmentServerConfig, useProjects } from "../../state/entities";

/** A setting names vaults by hand; a list of this many is already more than a switcher shows well. */
const VAULT_LIMIT = 64;

/**
 * The environment's vaults: its projects whose ids the `vaultProjectIds`
 * setting names, in the setting's order. A named project the environment no
 * longer has is skipped.
 */
export function useVaultProjects(
  environmentId: EnvironmentId | null,
): ReadonlyArray<EnvironmentProject> {
  const config = useEnvironmentServerConfig(environmentId);
  const projects = useProjects();
  const vaultProjectIds = config?.settings.vaultProjectIds;
  return useMemo(() => {
    if (environmentId === null || vaultProjectIds === undefined) return [];
    const vaults: EnvironmentProject[] = [];
    for (const projectId of vaultProjectIds.slice(0, VAULT_LIMIT)) {
      const project = projects.find(
        (candidate) => candidate.environmentId === environmentId && candidate.id === projectId,
      );
      if (project !== undefined && !vaults.includes(project)) vaults.push(project);
    }
    return vaults;
  }, [environmentId, projects, vaultProjectIds]);
}
