import {
  parseProductProfile,
  resolveProductIdentity,
  type ProductProfile,
  type ProviderInstanceEnvironment,
} from "@t3tools/contracts";
import { HostProcessEnvironment, HostProcessPlatform } from "@t3tools/shared/hostProcess";
import {
  listLoginShellCandidates,
  mergePathEntries,
  readEnvironmentFromLoginShell,
  readPathFromLaunchctl,
  resolveWindowsEnvironment,
} from "@t3tools/shared/shell";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as NodeOS from "node:os";

import { OMP_STORAGE_VARIABLES } from "./provider/OmpLoginEnvironment.ts";

function logPathHydrationWarning(message: string, error?: unknown): void {
  process.stderr.write(
    `[server] ${message} ${error instanceof Error ? error.message : (error ?? "")}\n`,
  );
}

function hydratePosixEnvironment(
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
): ProviderInstanceEnvironment {
  // An explicit service environment selects its own store. Never mix it with a
  // different login-shell session directory or profile.
  const probeOmp =
    platform === "linux" && !OMP_STORAGE_VARIABLES.some((key) => env[key] !== undefined);
  const names = probeOmp ? ["PATH", ...OMP_STORAGE_VARIABLES] : ["PATH"];
  let captured: NodeJS.ProcessEnv = {};
  for (const shell of listLoginShellCandidates(platform, env.SHELL)) {
    try {
      captured = readEnvironmentFromLoginShell(shell, names);
    } catch (error) {
      logPathHydrationWarning(`Failed to read PATH from login shell ${shell}.`, error);
    }

    if (captured.PATH) break;
  }

  const shellPath = captured.PATH;
  const launchctlPath = platform === "darwin" && !shellPath ? readPathFromLaunchctl() : undefined;
  const mergedPath = mergePathEntries(shellPath ?? launchctlPath, env.PATH, platform);
  if (mergedPath) {
    env.PATH = mergedPath;
  }
  return probeOmp
    ? OMP_STORAGE_VARIABLES.flatMap((name) => {
        const value = captured[name];
        return value ? [{ name, value, sensitive: false }] : [];
      })
    : [];
}

export function hydratePosixHome(
  env: NodeJS.ProcessEnv,
  resolveHomeDir = () => NodeOS.userInfo().homedir,
): void {
  if ((env.HOME?.trim() ?? "").length > 0) return;

  const homeDir = resolveHomeDir();
  if (homeDir.length > 0) {
    env.HOME = homeDir;
  }
}

export const hydrateServerEnvironment = Effect.fn("hydrateServerEnvironment")(
  function* (): Effect.fn.Return<
    ProviderInstanceEnvironment,
    never,
    FileSystem.FileSystem | Path.Path
  > {
    const platform = yield* HostProcessPlatform;
    const env = yield* HostProcessEnvironment;

    if (platform === "win32") {
      const repairedEnvironment = yield* resolveWindowsEnvironment(env).pipe(
        Effect.catchDefect((defect) =>
          Effect.sync(() => {
            logPathHydrationWarning("Failed to hydrate PATH from the user environment.", defect);
            return {} as Partial<NodeJS.ProcessEnv>;
          }),
        ),
      );
      for (const [key, value] of Object.entries(repairedEnvironment)) {
        if (value !== undefined) {
          env[key] = value;
        }
      }
      return [];
    }

    if (platform !== "darwin" && platform !== "linux") return [];

    yield* Effect.sync(() => hydratePosixHome(env)).pipe(
      Effect.catchDefect((defect) =>
        Effect.sync(() => {
          logPathHydrationWarning("Failed to hydrate HOME from the user account.", defect);
        }),
      ),
    );
    return yield* Effect.sync(() => hydratePosixEnvironment(env, platform)).pipe(
      Effect.catchDefect((defect) =>
        Effect.sync(() => {
          logPathHydrationWarning("Failed to hydrate PATH from the user environment.", defect);
          return [];
        }),
      ),
    );
  },
);

export const expandHomePath = Effect.fn(function* (input: string) {
  const { join } = yield* Path.Path;
  if (input === "~") {
    return NodeOS.homedir();
  }
  if (input.startsWith("~/") || input.startsWith("~\\")) {
    return join(NodeOS.homedir(), input.slice(2));
  }
  return input;
});

/** Upstream keeps the bare T3 home it has always used; every other product owns a directory inside it. */
export const resolveProfileBaseDir = Effect.fn(function* (
  baseDir: string,
  profile: ProductProfile = parseProductProfile(process.env.T3_PRODUCT_PROFILE),
) {
  const { join } = yield* Path.Path;
  return profile === "upstream"
    ? baseDir
    : join(baseDir, resolveProductIdentity(profile).stateDirectoryName);
});

export const resolveBaseDir = Effect.fn(function* (
  raw: string | undefined,
  profile: ProductProfile = parseProductProfile(process.env.T3_PRODUCT_PROFILE),
) {
  const { join, resolve } = yield* Path.Path;
  if (raw && raw.trim().length > 0) {
    return resolve(yield* expandHomePath(raw.trim()));
  }
  return yield* resolveProfileBaseDir(join(NodeOS.homedir(), ".t3"), profile);
});
