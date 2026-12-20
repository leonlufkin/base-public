import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { EnvironmentId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";

import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as WorkspaceStateService from "./WorkspaceStateService.ts";

const localEnvironmentId = EnvironmentId.make("env-local-test");

const makeWorkspaceLayer = (stateDir: string) =>
  WorkspaceStateService.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        ServerConfig.layerTest(stateDir, stateDir),
        Layer.mock(ServerEnvironment.ServerEnvironment)({
          getEnvironmentId: Effect.succeed(localEnvironmentId),
          getDescriptor: Effect.succeed({
            environmentId: localEnvironmentId,
            label: "Local MacBook",
            platform: { os: "darwin", arch: "arm64" },
            serverVersion: "2.1.22",
            capabilities: { repositoryIdentity: true, workspaceState: true },
          }),
        }),
        NodeCrypto.layer,
      ).pipe(Layer.provideMerge(NodeServices.layer)),
    ),
  );

it.effect(
  "persists visibility, panel commands, validated preferences, and stash across reloads",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const tmpDir = yield* fs.makeTempDirectoryScoped({ prefix: "base-workspace-state-" });

        // Seed a legacy client-settings.json in userdata/ with hidden Mac Mini environment
        yield* fs.makeDirectory(path.join(tmpDir, "userdata"), { recursive: true });
        yield* fs.writeFileString(
          path.join(tmpDir, "userdata", "client-settings.json"),
          JSON.stringify({ sidebarHiddenEnvironmentIds: ["env-mac-mini"] }),
        );

        // First lifecycle: loads legacy seed, mutates state, validates preferences
        yield* Effect.gen(function* () {
          const svc = yield* WorkspaceStateService.WorkspaceStateService;
          const initial = yield* svc.get();
          expect(initial.hiddenEnvironmentIds).toEqual(["env-mac-mini"]);
          expect(initial.knownEnvironments[0]?.environmentId).toBe(localEnvironmentId);

          const afterHide = yield* svc.mutate({
            hideThreadKeys: ["env-local-test:thread-1"],
            unhideThreadKeys: ["env-mac-mini:thread-pinned"],
            sidebarUiPatch: { projectScopeKey: "proj:base", projectOrder: ["proj:base"] },
            panelCommand: {
              threadKey: "env-local-test:thread-1",
              action: "set_pdf_view",
              relativePath: "docs/paper.pdf",
              pdfPage: 4,
              pdfZoomMode: "custom",
              pdfCustomScale: 1.5,
            },
            clientPreferencesPatch: { chatWidth: "wide", wordWrap: false },
            stashAdd: { prompt: "Remember to benchmark latency" },
            draftSet: { scopeKey: "env-local-test:thread-1", prompt: "Draft message" },
          });

          expect(afterHide.hiddenThreadKeys).toEqual(["env-local-test:thread-1"]);
          expect(afterHide.unhiddenThreadKeys).toEqual(["env-mac-mini:thread-pinned"]);
          expect(afterHide.sidebarUi.projectScopeKey).toBe("proj:base");
          expect(afterHide.panelCommands).toHaveLength(1);
          expect(
            afterHide.pdfViewStateByKey["env-local-test:thread-1::docs/paper.pdf"],
          ).toMatchObject({
            currentPage: 4,
            zoomMode: "custom",
            customScale: 1.5,
          });
          expect(afterHide.clientPreferences.pendingPatch?.patch).toEqual({
            chatWidth: "wide",
            wordWrap: false,
          });
          expect(afterHide.promptStash[0]?.prompt).toBe("Remember to benchmark latency");
          expect(afterHide.draftsByScope["env-local-test:thread-1"]).toBe("Draft message");

          // Rejects invalid preference keys
          const invalidResult = yield* Effect.result(
            svc.mutate({ clientPreferencesPatch: { notARealSetting: true } }),
          );
          expect(invalidResult._tag).toBe("Failure");

          // Subscribing yields current state immediately
          const firstEmission = yield* svc.subscribe().pipe(Stream.take(1), Stream.runCollect);
          expect([...firstEmission][0]?.revision).toBe(afterHide.revision);
        }).pipe(Effect.provide(makeWorkspaceLayer(tmpDir)));

        // Second lifecycle: reloads durably from workspace-state.json
        yield* Effect.gen(function* () {
          const svc = yield* WorkspaceStateService.WorkspaceStateService;
          const reloaded = yield* svc.get();
          expect(reloaded.hiddenThreadKeys).toEqual(["env-local-test:thread-1"]);
          expect(reloaded.hiddenEnvironmentIds).toEqual(["env-mac-mini"]);
          expect(reloaded.sidebarUi.projectScopeKey).toBe("proj:base");
          expect(reloaded.promptStash[0]?.prompt).toBe("Remember to benchmark latency");
        }).pipe(Effect.provide(makeWorkspaceLayer(tmpDir)));
      }).pipe(Effect.provide(NodeServices.layer)),
    ),
);
