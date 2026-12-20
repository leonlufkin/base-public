import type { EnvironmentId } from "@t3tools/contracts";
import { useMemo, useRef } from "react";

import { useEnvironments, usePrimaryEnvironmentId } from "./environments";

export type BaseSurface =
  | "notes"
  | "vault"
  | "gpuStatus"
  | "suCredits"
  | "council"
  | "workspaceState";

const EMPTY_ENVIRONMENT_IDS: ReadonlyArray<EnvironmentId> = [];

/**
 * Connected environments that advertise a Base surface, the primary one first.
 * An environment from before the surfaces existed is left out, so a caller
 * never sends it a method it does not have.
 */
export function useBaseSurfaceEnvironmentIds(surface: BaseSurface): ReadonlyArray<EnvironmentId> {
  const { environments } = useEnvironments();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const prevRef = useRef<ReadonlyArray<EnvironmentId>>(EMPTY_ENVIRONMENT_IDS);
  return useMemo(() => {
    const supported = environments
      .filter((environment) => environment.serverConfig?.environment.capabilities[surface] === true)
      .map((environment) => environment.environmentId);
    const next =
      supported.length === 0
        ? EMPTY_ENVIRONMENT_IDS
        : supported.toSorted(
            (left, right) =>
              Number(right === primaryEnvironmentId) - Number(left === primaryEnvironmentId),
          );
    const prev = prevRef.current;
    if (prev.length === next.length && prev.every((id, index) => id === next[index])) {
      return prev;
    }
    prevRef.current = next;
    return next;
  }, [environments, primaryEnvironmentId, surface]);
}

/** The environment a Base surface shows when the route names none; null while none has it. */
export function useBaseSurfaceEnvironmentId(surface: BaseSurface): EnvironmentId | null {
  return useBaseSurfaceEnvironmentIds(surface)[0] ?? null;
}

/** Whether any connected environment has enabled Aperture Lab in its server settings. */
export function useHasApertureLabEnabled(): boolean {
  const { environments } = useEnvironments();
  return environments.some(
    (environment) =>
      environment.serverConfig?.environment.capabilities.apertureLab === true &&
      environment.serverConfig.settings.aperture.labEnabled === true,
  );
}
