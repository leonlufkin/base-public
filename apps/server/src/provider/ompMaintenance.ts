import * as NodeUtil from "node:util";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import * as ProcessRunner from "../processRunner.ts";
import {
  OMP_DIALECT,
  OMP_HISTORY_UPDATE_LOCK,
  ompHistoryUpstreamVersion,
  parseOmpVersion,
} from "./piDialect.ts";
import {
  makeManualOnlyProviderMaintenanceCapabilities,
  makeProviderMaintenanceCapabilities,
  resolvePackageManagedProviderMaintenance,
  type ProviderMaintenanceCapabilitiesResolver,
} from "./providerMaintenance.ts";

const provider = OMP_DIALECT.driverKind;
export const manualOmpMaintenance = makeManualOnlyProviderMaintenanceCapabilities({
  provider,
  packageName: null,
});

export const ompMaintenanceResolver: ProviderMaintenanceCapabilitiesResolver = {
  resolve: Effect.fn("OmpMaintenance.resolve")(function* (context) {
    if (!context) return manualOmpMaintenance;
    const runner = yield* ProcessRunner.make();
    const path = yield* Path.Path;
    const installedVersion = yield* runner
      .run({
        command: context.resolvedCommandPath,
        args: ["--version"],
        env: context.env,
        timeout: "4 seconds",
        maxOutputBytes: 1024,
      })
      .pipe(
        Effect.map((result) => (result.code === 0 ? parseOmpVersion(result.stdout) : null)),
        Effect.orElseSucceed(() => null),
      );
    if (!installedVersion) return manualOmpMaintenance;
    // Check the build before package-manager ownership: no public installer
    // can carry this patch. npm is the porting target, never the install command.
    if (ompHistoryUpstreamVersion(installedVersion)) {
      const target = context.resolvedCommandPath;
      const fs = yield* FileSystem.FileSystem;
      const checkout =
        context.env.T3CODE_OMP_HISTORY_REPO?.trim() ||
        (yield* fs
          .readFileString(`${target}.history-repo`)
          .pipe(Effect.orElseSucceed(() => ""))).trim() ||
        (context.env.HOME && path.join(context.env.HOME, "GitHub", "base"));
      if (!checkout || !path.isAbsolute(checkout)) return manualOmpMaintenance;
      const updateScriptPath = path.join(checkout, "packaging", "omp", "update.py");
      const scriptExists = yield* fs
        .exists(updateScriptPath)
        .pipe(Effect.orElseSucceed(() => false));
      if (!scriptExists) return manualOmpMaintenance;
      return makeProviderMaintenanceCapabilities({
        provider,
        packageName: OMP_DIALECT.npmPackage,
        updateExecutable: "python3",
        updateArgs: [updateScriptPath, "--target", target],
        updateLockKey: OMP_HISTORY_UPDATE_LOCK,
        platform: context.platform,
        env: context.env,
      });
    }
    const capabilities = yield* resolvePackageManagedProviderMaintenance(
      { provider, npmPackageName: OMP_DIALECT.npmPackage, nativeUpdate: { args: ["update"] } },
      context,
    );
    const update = capabilities.update;
    if (update?.lockKey !== "omp-native") return capabilities;

    // The standalone updater targets the `omp` on PATH, even when invoked by absolute path.
    const name = path.basename(update.executable);
    const windows = context.platform === "win32";
    if (!(windows ? /^omp(?:\.exe|\.cmd|\.bat)?$/i.test(name) : name === "omp")) {
      return manualOmpMaintenance;
    }
    const env = {
      ...context.env,
      PATH: [
        path.dirname(update.executable),
        context.env.PATH ?? (windows ? context.env.Path : undefined),
      ]
        .filter(Boolean)
        .join(windows ? ";" : ":"),
    };
    const output = yield* runner
      .run({
        command: update.executable,
        args: ["update", "--check"],
        env,
        timeout: "10 seconds",
        maxOutputBytes: 16 * 1024,
      })
      .pipe(
        Effect.map((result) =>
          result.code === 0 ? NodeUtil.stripVTControlCharacters(result.stdout) : "",
        ),
        Effect.orElseSucceed(() => ""),
      );
    // A managed build can exit zero with instructions instead of an offer. Only
    // trust a version from the binary's own channel; never fall back to public npm.
    const offered = /^New version available: (\S+)\s*$/m.exec(output)?.[1];
    const current = /^(?:[^\w\r\n]+)?Already up to date\s*$/m.test(output)
      ? /^Current version: (\S+)\s*$/m.exec(output)?.[1]
      : undefined;
    const latestVersion = parseOmpVersion(offered ?? current ?? "");
    return latestVersion === null
      ? manualOmpMaintenance
      : { ...capabilities, latestVersion, update: { ...update, env } };
  }),
};
