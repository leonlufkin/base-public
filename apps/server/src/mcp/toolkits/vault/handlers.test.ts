import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import {
  EnvironmentId,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
  type Project,
  type ProviderInteractionMode,
  type RuntimeMode,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";
import type { Tool } from "effect/ai";

import * as ThreadManagement from "../../../orchestration-v2/ThreadManagementService.ts";
import * as ProjectService from "../../../project/ProjectService.ts";
import * as ServerSettings from "../../../serverSettings.ts";
import * as VaultService from "../../../vault/VaultService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { liveThreadShell } from "../../McpToolAccess.testkit.ts";
import * as VaultHandlers from "./handlers.ts";
import { VaultToolkit } from "./tools.ts";

const threadId = ThreadId.make("thread:vault-tools");
const research = ProjectId.make("project:research-vault");
const journal = ProjectId.make("project:journal-vault");
const code = ProjectId.make("project:code");

type VaultTools = (typeof VaultToolkit)["tools"];

/** The `revision` of a tool result, which the calls below return untyped. */
const revisionIn = (result: unknown) =>
  typeof result === "object" &&
  result !== null &&
  "revision" in result &&
  typeof result.revision === "string"
    ? result.revision
    : null;

/**
 * Runs `use` as an agent in a thread of `callerProject`, in an environment
 * whose `vaults` are folders of one temp directory, each holding `Note.md`.
 * With `client`, the caller is instead an agent outside any thread, approved
 * with that access. `call` runs one tool and returns what the agent gets
 * back, failure included.
 */
const withVaultTools = <A, E, R>(
  options: {
    readonly vaults: ReadonlyArray<ProjectId>;
    readonly callerProject: ProjectId;
    readonly runtimeMode?: RuntimeMode;
    readonly interactionMode?: ProviderInteractionMode;
    readonly client?: McpInvocationContext.McpClientCaller["access"];
  },
  use: (
    call: <Name extends keyof VaultTools>(
      name: Name,
      params: Tool.ParametersEncoded<VaultTools[Name]>,
    ) => Effect.Effect<unknown, never, Tool.HandlerServices<VaultTools[Name]>>,
    fileOf: (projectId: ProjectId, name: string) => string,
  ) => Effect.Effect<A, E, R>,
) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const base = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-vault-tools-test-" });
    const rootOf = (projectId: ProjectId) => path.join(base, projectId.replace(":", "-"));
    for (const projectId of options.vaults) {
      yield* fileSystem.makeDirectory(rootOf(projectId));
      yield* fileSystem.writeFileString(
        path.join(rootOf(projectId), "Note.md"),
        `note of ${projectId}\n`,
      );
    }
    const layerDependencies = VaultService.layer.pipe(
      Layer.provideMerge(
        Layer.mergeAll(
          ServerSettings.layerTest({ vaultProjectIds: [...options.vaults] }),
          Layer.mock(ProjectService.ProjectService)({
            getById: (projectId) =>
              Effect.succeedSome({
                id: projectId,
                title: `Title of ${projectId}`,
                workspaceRoot: rootOf(projectId),
                defaultModelSelection: null,
                scripts: [],
                createdAt: "2026-01-01T00:00:00.000Z",
                updatedAt: "2026-01-01T00:00:00.000Z",
                deletedAt: null,
              } satisfies Project),
          }),
          Layer.mock(ThreadManagement.ThreadManagementService)({
            getThreadShell: (id) =>
              Effect.succeed({
                ...liveThreadShell(id, {
                  ...(options.runtimeMode === undefined
                    ? {}
                    : { runtimeMode: options.runtimeMode }),
                  ...(options.interactionMode === undefined
                    ? {}
                    : { interactionMode: options.interactionMode }),
                }),
                projectId: options.callerProject,
              }),
          }),
          Layer.succeed(McpInvocationContext.McpInvocationContext, {
            environmentId: EnvironmentId.make("environment:vault-tools"),
            requestNamespace: "provider:vault-tools",
            thread:
              options.client === undefined
                ? {
                    threadId,
                    providerSessionId: "provider:vault-tools",
                    providerInstanceId: ProviderInstanceId.make("codex"),
                  }
                : undefined,
            client:
              options.client === undefined
                ? undefined
                : { sessionId: "session", label: "Outside agent", access: options.client },
            capabilities: new Set(["orchestration" as const]),
            issuedAt: 0,
          }),
        ),
      ),
    );
    return yield* Effect.gen(function* () {
      const toolkit = yield* VaultToolkit;
      return yield* use(
        (name, params) =>
          toolkit.handle(name, params).pipe(
            Stream.unwrap,
            Stream.runCollect,
            Effect.map((results) => results.at(-1)?.result),
            Effect.orDie,
          ),
        (projectId, name) => path.join(rootOf(projectId), name),
      );
    }).pipe(
      Effect.provide(
        McpToolAccess.HandlersLayer.layer(VaultHandlers.layer).pipe(
          Layer.provideMerge(layerDependencies),
        ),
      ),
    );
  });

it.layer(NodeServices.layer, { excludeTestServices: true })("vault MCP tools", (it) => {
  it.effect("act on the calling thread's own vault and write from the revision read", () =>
    withVaultTools({ vaults: [research, journal], callerProject: journal }, (call, fileOf) =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;

        const read = yield* call("vault_read", { path: "Note.md" });
        expect(read).toMatchObject({
          note: { path: "Note.md", title: "Note" },
          text: `note of ${journal}\n`,
          links: [],
          backlinks: [],
        });
        const revision = revisionIn(read);

        const written = yield* call("vault_write", {
          path: "Note.md",
          text: "rewritten by the agent\n",
          baseRevision: revision,
        });
        expect(written).toMatchObject({ note: { path: "Note.md", sizeBytes: 23 } });
        expect(yield* fileSystem.readFileString(fileOf(journal, "Note.md"))).toBe(
          "rewritten by the agent\n",
        );

        // The revision it read no longer names the file.
        const stale = yield* call("vault_write", {
          path: "Note.md",
          text: "overwrite",
          baseRevision: revision,
        });
        expect(stale).toMatchObject({
          _tag: "VaultError",
          code: "conflict",
          currentRevision: revisionIn(written),
        });
        expect(yield* fileSystem.readFileString(fileOf(journal, "Note.md"))).toBe(
          "rewritten by the agent\n",
        );

        const created = yield* call("vault_write", {
          projectId: research,
          path: "from agent/New.md",
          text: "see [[Note]]\n",
          baseRevision: null,
        });
        expect(created).toMatchObject({ note: { path: "from agent/New.md" } });
        expect(yield* call("vault_search", { projectId: research, query: "SEE [[note" })).toEqual({
          truncated: false,
          matches: [{ path: "from agent/New.md", title: "New", line: 1, excerpt: "see [[Note]]" }],
        });

        const listed = yield* call("vault_list", { projectId: research, folder: "from agent" });
        expect(listed).toMatchObject({
          vaults: [
            { projectId: research, title: `Title of ${research}` },
            { projectId: journal, title: `Title of ${journal}` },
          ],
          listing: {
            projectId: research,
            notes: [{ path: "from agent/New.md", title: "New" }],
            nextCursor: null,
            truncated: false,
          },
        });
        expect(yield* call("vault_list", { limit: 1 })).toMatchObject({
          listing: { projectId: journal, notes: [{ path: "Note.md" }], nextCursor: null },
        });
      }),
    ),
  );

  it.effect("fall back to the only vault and ask for one when there are several", () =>
    Effect.gen(function* () {
      yield* withVaultTools({ vaults: [research], callerProject: code }, (call) =>
        Effect.gen(function* () {
          expect(yield* call("vault_read", { path: "Note.md" })).toMatchObject({
            text: `note of ${research}\n`,
          });
          expect(yield* call("vault_read", { projectId: code, path: "Note.md" })).toMatchObject({
            _tag: "VaultError",
            code: "not_a_vault",
          });
        }),
      );
      yield* withVaultTools({ vaults: [research, journal], callerProject: code }, (call) =>
        Effect.gen(function* () {
          expect(yield* call("vault_read", { path: "Note.md" })).toMatchObject({
            code: "target_required",
          });
          expect(yield* call("vault_search", { query: "note" })).toMatchObject({
            code: "target_required",
          });
          expect(yield* call("vault_list", {})).toMatchObject({
            vaults: [{ projectId: research }, { projectId: journal }],
            listing: null,
          });
        }),
      );
      yield* withVaultTools({ vaults: [], callerProject: code }, (call) =>
        Effect.gen(function* () {
          expect(yield* call("vault_read", { path: "Note.md" })).toMatchObject({
            code: "target_required",
          });
          expect(yield* call("vault_list", {})).toEqual({ vaults: [], listing: null });
        }),
      );
    }),
  );

  it.effect("refuse a write from a caller that is only planning", () =>
    withVaultTools(
      { vaults: [research], callerProject: research, interactionMode: "plan" },
      (call, fileOf) =>
        Effect.gen(function* () {
          const fileSystem = yield* FileSystem.FileSystem;
          expect(
            yield* call("vault_write", { path: "Plan.md", text: "x", baseRevision: null }),
          ).toMatchObject({ code: "capability_denied" });
          expect(yield* fileSystem.exists(fileOf(research, "Plan.md"))).toBe(false);
          expect(yield* call("vault_read", { path: "Note.md" })).toMatchObject({
            text: `note of ${research}\n`,
          });
        }),
    ),
  );

  it.effect("let a thread below full access write only its own project's vault", () =>
    Effect.gen(function* () {
      yield* withVaultTools(
        { vaults: [research, journal], callerProject: journal, runtimeMode: "auto-accept-edits" },
        (call, fileOf) =>
          Effect.gen(function* () {
            const fileSystem = yield* FileSystem.FileSystem;
            const refused = yield* call("vault_write", {
              projectId: research,
              path: "AGENTS.md",
              text: "instructions for another project's threads\n",
              baseRevision: null,
            });
            expect(refused).toMatchObject({
              code: "capability_denied",
              message: expect.stringContaining(`It may write its own vault, project ${journal}`),
            });
            expect(yield* fileSystem.exists(fileOf(research, "AGENTS.md"))).toBe(false);

            // Its own vault, named or not, and any vault's notes for reading.
            const own = { text: "mine\n", baseRevision: null };
            expect(
              yield* call("vault_write", { ...own, projectId: journal, path: "Named.md" }),
            ).toMatchObject({ note: { path: "Named.md" } });
            expect(yield* call("vault_write", { ...own, path: "Default.md" })).toMatchObject({
              note: { path: "Default.md" },
            });
            expect(yield* fileSystem.readFileString(fileOf(journal, "Default.md"))).toBe("mine\n");
            expect(
              yield* call("vault_read", { projectId: research, path: "Note.md" }),
            ).toMatchObject({ text: `note of ${research}\n` });
          }),
      );
      // The only vault is what an omitted projectId means, and it is still not the caller's own.
      yield* withVaultTools(
        { vaults: [research], callerProject: code, runtimeMode: "auto" },
        (call, fileOf) =>
          Effect.gen(function* () {
            const fileSystem = yield* FileSystem.FileSystem;
            const refused = yield* call("vault_write", {
              path: "AGENTS.md",
              text: "x",
              baseRevision: null,
            });
            expect(refused).toMatchObject({
              code: "capability_denied",
              message: expect.stringContaining("it may write no vault"),
            });
            expect(yield* fileSystem.exists(fileOf(research, "AGENTS.md"))).toBe(false);
          }),
      );
    }),
  );

  it.effect("hold an outside client to its approved ceiling", () =>
    Effect.gen(function* () {
      const write = { path: "From outside.md", text: "x", baseRevision: null };
      yield* withVaultTools(
        { vaults: [research], callerProject: code, client: "read-only" },
        (call, fileOf) =>
          Effect.gen(function* () {
            const fileSystem = yield* FileSystem.FileSystem;
            const results = [
              yield* call("vault_list", {}),
              yield* call("vault_list", { projectId: research }),
              yield* call("vault_search", { query: "note" }),
              yield* call("vault_read", { path: "Note.md" }),
              yield* call("vault_write", write),
            ];
            for (const result of results) {
              expect(result).toMatchObject({ code: "capability_denied" });
              expect(JSON.stringify(result)).not.toContain(`note of ${research}`);
              expect(JSON.stringify(result)).not.toContain("Note.md");
            }
            expect(yield* fileSystem.exists(fileOf(research, write.path))).toBe(false);
          }),
      );
      // Approved to act, but below full access: it reads, and has no vault of its own to write.
      yield* withVaultTools(
        { vaults: [research], callerProject: code, client: "auto" },
        (call, fileOf) =>
          Effect.gen(function* () {
            const fileSystem = yield* FileSystem.FileSystem;
            expect(yield* call("vault_read", { path: "Note.md" })).toMatchObject({
              text: `note of ${research}\n`,
            });
            expect(yield* call("vault_search", { query: "note of" })).toMatchObject({
              matches: [{ path: "Note.md" }],
            });
            expect(yield* call("vault_list", {})).toMatchObject({
              listing: { projectId: research, notes: [{ path: "Note.md" }] },
            });
            expect(yield* call("vault_write", write)).toMatchObject({
              code: "capability_denied",
              message: expect.stringContaining("It may write no vault"),
            });
            expect(yield* fileSystem.exists(fileOf(research, write.path))).toBe(false);
          }),
      );
      yield* withVaultTools(
        { vaults: [research], callerProject: code, client: "full-access" },
        (call, fileOf) =>
          Effect.gen(function* () {
            const fileSystem = yield* FileSystem.FileSystem;
            expect(yield* call("vault_write", write)).toMatchObject({
              note: { path: write.path },
            });
            expect(yield* fileSystem.readFileString(fileOf(research, write.path))).toBe("x");
          }),
      );
    }),
  );
});
