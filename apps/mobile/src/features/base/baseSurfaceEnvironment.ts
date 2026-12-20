import type { EnvironmentId } from "@t3tools/contracts";

export type BaseSurface = "notes" | "vault";

type CapableEnvironmentMap = ReadonlyMap<
  EnvironmentId,
  {
    readonly entry: { readonly enabled: boolean; readonly target: { readonly label: string } };
    readonly connection: { readonly phase: string };
    readonly serverConfig: {
      readonly environment: {
        readonly capabilities: {
          readonly gpuStatus?: boolean | undefined;
          readonly suCredits?: boolean | undefined;
        };
      };
    } | null;
  }
>;

function capableEnvironmentIds(
  environments: CapableEnvironmentMap,
  capability: "gpuStatus" | "suCredits",
): EnvironmentId[] {
  return [...environments]
    .filter(
      ([, env]) =>
        env.entry.enabled &&
        env.connection.phase === "connected" &&
        env.serverConfig?.environment.capabilities[capability] === true,
    )
    .sort(([, a], [, b]) => a.entry.target.label.localeCompare(b.entry.target.label))
    .map(([id]) => id);
}

/** Home's filter is already applied. Never ask a disabled, disconnected or older host for GPUs. */
export function gpuEnvironmentIds(environments: CapableEnvironmentMap): EnvironmentId[] {
  return capableEnvironmentIds(environments, "gpuStatus");
}

/** Home's filter is already applied. Never ask a disabled, disconnected or older host for SU credits. */
export function suCreditEnvironmentIds(environments: CapableEnvironmentMap): EnvironmentId[] {
  return capableEnvironmentIds(environments, "suCredits");
}

export interface BaseSurfaceCandidate {
  readonly environmentId: EnvironmentId;
  readonly connected: boolean;
  /** The environment's descriptor lists the surface among its capabilities. */
  readonly advertises: boolean;
}

/**
 * The environment a Base surface talks to: the one Home is filtered to when it
 * offers the surface, else the first connected environment that does, else the
 * first known to offer it (so a surface that works offline still has a host).
 * Null when none advertises it, so older servers receive no Notes or Vault RPCs.
 */
export function chooseBaseSurfaceEnvironment(input: {
  readonly selectedEnvironmentId: EnvironmentId | null;
  readonly candidates: ReadonlyArray<BaseSurfaceCandidate>;
}): EnvironmentId | null {
  const supported = input.candidates.filter((candidate) => candidate.advertises);
  const selected = supported.find(
    (candidate) => candidate.environmentId === input.selectedEnvironmentId,
  );
  return (
    selected?.environmentId ??
    supported.find((candidate) => candidate.connected)?.environmentId ??
    supported[0]?.environmentId ??
    null
  );
}
