import type { ProviderInstanceConfig, ProviderInstanceEnvironment } from "@t3tools/contracts";
import { parseCliArgs } from "@t3tools/shared/cliArgs";
import * as Context from "effect/Context";

export const OMP_STORAGE_VARIABLES: readonly string[] = [
  "PI_CODING_AGENT_DIR",
  "PI_CODING_AGENT_SESSION_DIR",
  "OMP_PROFILE",
  "PI_PROFILE",
];

/** Linux login-shell defaults for the built-in OMP slot, never the global Pi environment. */
export const OmpLoginEnvironment = Context.Reference<ProviderInstanceEnvironment>(
  "t3/provider/OmpLoginEnvironment",
  { defaultValue: () => [] },
);

export function applyOmpLoginEnvironment(
  instance: ProviderInstanceConfig,
  login: ProviderInstanceEnvironment,
): ProviderInstanceConfig {
  if (
    login.length === 0 ||
    instance.driver !== "omp" ||
    instance.environment?.some(
      ({ name }) => name === "HOME" || OMP_STORAGE_VARIABLES.includes(name),
    )
  ) {
    return instance;
  }
  // A shell agent directory would otherwise outrank a deliberately selected native profile.
  const config = instance.config;
  if (
    typeof config === "object" &&
    config !== null &&
    "launchArgs" in config &&
    typeof config.launchArgs === "string" &&
    config.launchArgs
  ) {
    const { flags } = parseCliArgs(config.launchArgs);
    if (Object.hasOwn(flags, "profile") || Object.hasOwn(flags, "session-dir")) return instance;
  }
  return {
    ...instance,
    environment: instance.environment?.length ? [...login, ...instance.environment] : login,
  };
}
