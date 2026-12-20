import {
  DEFAULT_SERVER_SETTINGS,
  ProviderDriverKind,
  ProviderInstanceId,
} from "@t3tools/contracts";
import { HostProcessEnvironment, HostProcessPlatform } from "@t3tools/shared/hostProcess";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { it as effectIt } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import { describe, expect } from "vite-plus/test";

import * as ServerConfig from "../config.ts";
import { hydrateServerEnvironment } from "../os-jank.ts";
import { listNativeSessionFiles, resolveNativeSessionDirectory } from "./NativeSessionStore.ts";
import { mergeProviderInstanceEnvironment } from "./ProviderInstanceEnvironment.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import {
  DEV_REPLAY_INSTANCE_ID,
  deriveProviderInstanceConfigMap,
  seedDevReplayInstance,
} from "./ProviderInstanceRegistryHydration.ts";

describe("built-in OMP session discovery", () => {
  effectIt.effect.skipIf(process.platform === "win32")(
    "finds terminal sessions under the existing OMP id on a fresh Linux service",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const home = yield* fs.makeTempDirectoryScoped();
        const shell = path.join(home, "login-shell");
        // The service inherits neither the login directory nor the terminal's credentials.
        yield* fs.writeFileString(
          shell,
          `#!/bin/sh\nunset PI_CODING_AGENT_SESSION_DIR OMP_PROFILE PI_PROFILE\nexport PI_CODING_AGENT_DIR="$0.store" PRIVATE_TOKEN=not-for-code\nexec /bin/sh -c "$2"\n`,
          { mode: 0o700 },
        );
        const sessions = path.join(`${shell}.store`, "sessions", "-workspace");
        yield* fs.makeDirectory(sessions, { recursive: true });
        yield* fs.writeFileString(
          path.join(sessions, "chat.jsonl"),
          JSON.stringify({ type: "session", id: "terminal-chat", cwd: home }) + "\n",
        );
        const serviceEnv = { HOME: home, SHELL: shell, PATH: "/bin" };
        const login = yield* hydrateServerEnvironment().pipe(
          Effect.provideService(HostProcessPlatform, "linux"),
          Effect.provideService(HostProcessEnvironment, serviceEnv),
        );
        const entries = deriveProviderInstanceConfigMap(DEFAULT_SERVER_SETTINGS, login);
        const id = ProviderInstanceId.make("omp");
        const environment = mergeProviderInstanceEnvironment(entries[id]?.environment, serviceEnv);
        const files = yield* Effect.promise(() =>
          listNativeSessionFiles(
            { runtime: "omp", cwd: home, environment, launchArguments: [] },
            id,
          ),
        );
        expect(files.map(({ summary }) => [summary.providerInstanceId, summary.sessionId])).toEqual(
          [["omp", "terminal-chat"]],
        );
        expect(
          Object.keys(entries).filter(
            (key) => entries[ProviderInstanceId.make(key)]?.driver === "omp",
          ),
        ).toEqual(["omp"]);
        expect(environment.PRIVATE_TOKEN).toBeUndefined();
        expect(
          resolveNativeSessionDirectory({
            runtime: "pi",
            cwd: home,
            launchArguments: [],
            environment: mergeProviderInstanceEnvironment(
              entries[ProviderInstanceId.make("pi")]?.environment,
              serviceEnv,
            ),
          }),
        ).toBe(path.join(home, ".pi", "agent", "sessions"));
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  effectIt("preserves a configured profile and separately bound OMP accounts", () => {
    const id = ProviderInstanceId.make("omp");
    const named = ProviderInstanceId.make("existing-account");
    const instance = {
      driver: ProviderDriverKind.make("omp"),
      config: { launchArgs: "--profile=work" },
    };
    const settings = {
      ...DEFAULT_SERVER_SETTINGS,
      providerInstances: { [id]: instance, [named]: { driver: instance.driver } },
    };
    const login = [{ name: "PI_CODING_AGENT_DIR", value: "/node-local", sensitive: false }];
    const entries = deriveProviderInstanceConfigMap(settings, login);
    expect(entries[id]?.environment).toBeUndefined();
    expect(entries[named]?.environment).toBeUndefined();
  });
});

describe("seedDevReplayInstance", () => {
  const seed = (devUrl: URL | undefined) =>
    Effect.gen(function* () {
      const config = yield* ServerConfig.ServerConfig;
      yield* seedDevReplayInstance().pipe(
        Effect.provideService(ServerConfig.ServerConfig, { ...config, devUrl }),
      );
      const settings = yield* ServerSettingsService;
      return (yield* settings.getSettings).providerInstances[DEV_REPLAY_INSTANCE_ID];
    }).pipe(
      Effect.provide(
        Layer.mergeAll(
          ServerConfig.layerTest(process.cwd(), { prefix: "t3-dev-replay-seed-" }),
          ServerSettingsService.layerTest({
            providerInstances: {
              [DEV_REPLAY_INSTANCE_ID]: {
                driver: ProviderDriverKind.make("acpRegistry"),
                displayName: "My replay",
                enabled: false,
                config: { source: "local", commandPath: "/old/node" },
              },
            },
          }),
        ).pipe(Layer.provideMerge(NodeServices.layer)),
      ),
    );

  effectIt.effect("leaves settings alone outside dev", () =>
    seed(undefined).pipe(
      Effect.map((instance) =>
        expect(instance?.config).toEqual({ source: "local", commandPath: "/old/node" }),
      ),
    ),
  );

  effectIt.effect("points a dev server at the replay agent and keeps user edits", () =>
    seed(new URL("http://localhost:5733")).pipe(
      Effect.map((instance) => {
        expect(instance?.displayName).toBe("My replay");
        expect(instance?.enabled).toBe(false);
        expect(instance?.config).toMatchObject({
          source: "local",
          commandPath: process.execPath,
          commandArgs: [expect.stringMatching(/scripts[/\\]dev-replay-agent\.ts$/)],
        });
      }),
    ),
  );
});
