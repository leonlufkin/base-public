import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import {
  DEFAULT_SERVER_SETTINGS,
  EnvironmentId,
  ProviderInstanceId,
  ThreadId,
} from "@t3tools/contracts";
import {
  resolveT3McpToolDefinition,
  resolveT3McpToolPresentation,
  resolveT3McpToolSummaryAction,
} from "@t3tools/shared/t3McpToolPresentation";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import { HttpRouter } from "effect/http";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import { McpProtocol, McpServer, Tool } from "effect/ai";

import * as ServerConfig from "../../../config.ts";
import * as ServerEnvironment from "../../../environment/ServerEnvironment.ts";
import * as ThreadCommandExecutor from "../../../orchestration-v2/ThreadCommandExecutor.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as ServerSettings from "../../../serverSettings.ts";
import * as WorkspaceStateService from "../../../workspace/WorkspaceStateService.ts";
import * as McpHttpServer from "../../McpHttpServer.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { liveThreadShell } from "../../McpToolAccess.testkit.ts";
import * as EnvironmentHandlers from "../environment/handlers.ts";
import { EnvironmentToolkit } from "../environment/tools.ts";
import * as NotesHandlers from "../notes/handlers.ts";
import { NotesToolkit } from "../notes/tools.ts";
import * as ThreadHandlers from "../thread/handlers.ts";
import { ThreadToolkit } from "../thread/tools.ts";
import * as WorkspaceHandlers from "./handlers.ts";
import { WorkspaceToolkit } from "./tools.ts";

const environmentId = EnvironmentId.make("env-workspace-mcp");
const threadId = ThreadId.make("thread-workspace-mcp");

describe("Base toolkits MCP registration and schemas", () => {
  it("publishes object-root, $ref-free JSON schemas for every workspace, environment, notes, and thread tool", () => {
    for (const toolkit of [WorkspaceToolkit, EnvironmentToolkit, NotesToolkit, ThreadToolkit]) {
      for (const tool of Object.values(toolkit.tools)) {
        const schema = Tool.getJsonSchema(tool);
        expect(schema, tool.name).toMatchObject({ type: "object" });
        expect(JSON.stringify(schema), tool.name).not.toContain('"$ref"');
      }
    }

    // Verify presentation & branding for all WorkspaceToolkit and EnvironmentToolkit tools
    for (const toolkit of [WorkspaceToolkit, EnvironmentToolkit]) {
      for (const tool of Object.values(toolkit.tools)) {
        const definition = resolveT3McpToolDefinition(tool.name);
        expect(definition, tool.name).not.toBeNull();
        expect(resolveT3McpToolPresentation(tool.name)?.logo, tool.name).toBe("t3-code");
        expect(resolveT3McpToolSummaryAction(tool.name), tool.name).not.toBeNull();
      }
    }
  });

  it.effect(
    "registers WorkspaceToolkit, EnvironmentToolkit, NotesToolkit, and ThreadToolkit cleanly on McpServer",
    () =>
      Effect.scoped(
        Layer.build(
          Layer.mergeAll(
            McpHttpServer.toolkitRegistration(WorkspaceToolkit, WorkspaceHandlers.layer),
            McpHttpServer.toolkitRegistration(EnvironmentToolkit, EnvironmentHandlers.layer),
            McpHttpServer.toolkitRegistration(NotesToolkit, NotesHandlers.layer),
            McpHttpServer.toolkitRegistration(ThreadToolkit, ThreadHandlers.layer),
          ).pipe(
            Layer.provide(
              McpServer.layerHttp({
                name: "test",
                version: "1.0.0",
                path: "/mcp",
                protocols: [McpProtocol.v2025_06_18],
              }).pipe(Layer.provide(HttpRouter.layer)),
            ),
          ),
        ),
      ),
  );

  it.effect(
    "executes workspace and environment MCP tools end-to-end without touching JSON files",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const tmpDir = yield* fs.makeTempDirectoryScoped({ prefix: "base-workspace-mcp-" });

          const serverEnvLayer = Layer.mock(ServerEnvironment.ServerEnvironment)({
            getEnvironmentId: Effect.succeed(environmentId),
            getDescriptor: Effect.succeed({
              environmentId,
              label: "MacBook Pro",
              platform: { os: "darwin", arch: "arm64" },
              serverVersion: "2.1.22",
              capabilities: { repositoryIdentity: true, workspaceState: true },
            }),
          });

          const workspaceLayer = WorkspaceStateService.layer.pipe(
            Layer.provide(
              Layer.mergeAll(
                ServerConfig.layerTest(tmpDir, tmpDir),
                serverEnvLayer,
                NodeCrypto.layer,
              ).pipe(Layer.provideMerge(NodeServices.layer)),
            ),
          );

          const deps = Layer.mergeAll(
            workspaceLayer,
            serverEnvLayer,
            ThreadCommandExecutor.layer,
            Layer.mock(ServerSettings.ServerSettingsService)({
              getSettings: Effect.succeed(DEFAULT_SERVER_SETTINGS),
              updateSettings: () => Effect.succeed(DEFAULT_SERVER_SETTINGS),
            }),
            Layer.mock(ThreadManagementService.ThreadManagementService)({
              getThreadShell: (id) => Effect.succeed(liveThreadShell(id)),
            }),
            Layer.succeed(McpInvocationContext.McpInvocationContext, {
              environmentId,
              requestNamespace: "provider:workspace-mcp",
              thread: {
                threadId,
                providerSessionId: "provider:workspace-mcp",
                providerInstanceId: ProviderInstanceId.make("codex"),
              },
              client: undefined,
              capabilities: new Set(["orchestration" as const]),
              issuedAt: 0,
            }),
          );

          yield* Effect.gen(function* () {
            const workspaceToolkit = yield* WorkspaceToolkit;
            const environmentToolkit = yield* EnvironmentToolkit;

            const callWorkspace = <K extends keyof (typeof WorkspaceToolkit)["tools"]>(
              name: K,
              params: Tool.ParametersEncoded<(typeof WorkspaceToolkit)["tools"][K]>,
            ) =>
              workspaceToolkit.handle(name, params).pipe(
                Stream.unwrap,
                Stream.runCollect,
                Effect.map((results) => results.at(-1)?.result),
              );

            const callEnv = <K extends keyof (typeof EnvironmentToolkit)["tools"]>(
              name: K,
              params: Tool.ParametersEncoded<(typeof EnvironmentToolkit)["tools"][K]>,
            ) =>
              environmentToolkit.handle(name, params).pipe(
                Stream.unwrap,
                Stream.runCollect,
                Effect.map((results) => results.at(-1)?.result),
              );

            // Hide a remote environment via environment tool
            const hideEnvResult = yield* callEnv("t3_environment_visibility_set", {
              environmentId: "env-mac-mini",
              hidden: true,
            });
            expect(hideEnvResult).toMatchObject({
              environmentId: "env-mac-mini",
              hidden: true,
              hiddenEnvironmentIds: ["env-mac-mini"],
            });

            // List known environments (zero-arg tool)
            const envsResult = yield* callEnv("t3_environments_list", {});
            expect(envsResult).toMatchObject({
              currentEnvironmentId: environmentId,
              hiddenEnvironmentIds: ["env-mac-mini"],
            });

            // Control right panel and read state back
            const panelResult = yield* callWorkspace("workspace_panel_control", {
              action: "open_file",
              relativePath: "README.md",
              revealLine: 12,
            });
            expect(panelResult).toMatchObject({
              command: {
                threadKey: `${environmentId}:${threadId}`,
                action: "open_file",
                relativePath: "README.md",
                revealLine: 12,
              },
            });

            // Update client preferences via MCP
            const prefsResult = yield* callWorkspace("workspace_preferences_update", {
              patch: { chatWidth: "wide" },
            });
            expect(prefsResult).toMatchObject({ values: { chatWidth: "wide" } });

            // Read full workspace state (zero-arg tool)
            const fullState = yield* callWorkspace("workspace_state_read", {});
            expect(fullState).toMatchObject({
              hiddenEnvironmentIds: ["env-mac-mini"],
              clientPreferences: { values: { chatWidth: "wide" } },
            });
          }).pipe(
            Effect.provide(
              Layer.mergeAll(
                McpToolAccess.HandlersLayer.layer(WorkspaceHandlers.layer),
                McpToolAccess.HandlersLayer.layer(EnvironmentHandlers.layer),
              ).pipe(Layer.provideMerge(deps)),
            ),
          );
        }).pipe(Effect.provide(NodeServices.layer)),
      ),
  );
});
