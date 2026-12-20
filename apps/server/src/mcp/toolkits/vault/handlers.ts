import { OrchestratorMcpFailure, type ProjectId, VaultError } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import * as ProjectService from "../../../project/ProjectService.ts";
import * as ServerSettings from "../../../serverSettings.ts";
import * as VaultService from "../../../vault/VaultService.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { type Caller, loadCaller, unavailable } from "../../threadAccess.ts";
import { VAULT_LIST_MAXIMUM_NOTES, VaultToolkit } from "./tools.ts";

const DEFAULT_LISTED_NOTES = 200;
/** More vaults than anyone keeps; bounds the project lookups one listing makes. */
const MAXIMUM_LISTED_VAULTS = 64;

/** What an agent is told of a vault failure: its code, message and path, never the underlying cause. */
const withoutCause = (error: VaultError) =>
  new VaultError({
    code: error.code,
    message: error.message,
    ...(error.path === undefined ? {} : { path: error.path }),
    ...(error.currentRevision === undefined ? {} : { currentRevision: error.currentRevision }),
  });

/** The environment's vaults: the projects `vaultProjectIds` names that still exist. */
const listVaults = Effect.fn("mcp.listVaults")(function* () {
  const settings = yield* ServerSettings.ServerSettingsService.pipe(
    Effect.flatMap((service) => service.getSettings),
    Effect.mapError(unavailable),
  );
  const projects = yield* ProjectService.ProjectService;
  const found = yield* Effect.forEach(
    settings.vaultProjectIds.slice(0, MAXIMUM_LISTED_VAULTS),
    (projectId) => projects.getById(projectId).pipe(Effect.mapError(unavailable)),
  );
  return found.flatMap((project) =>
    Option.isSome(project)
      ? [
          {
            projectId: project.value.id,
            title: project.value.title,
            root: project.value.workspaceRoot,
          },
        ]
      : [],
  );
});

/**
 * The vault a call without `projectId` means: the calling thread's own
 * project when that is a vault, else the environment's only vault.
 */
const defaultVault = Effect.fn("mcp.defaultVault")(function* (
  vaults: ReadonlyArray<{ readonly projectId: ProjectId }>,
) {
  const { caller } = yield* loadCaller();
  const own = vaults.find((vault) => vault.projectId === caller?.projectId);
  return own?.projectId ?? (vaults.length === 1 ? vaults[0]?.projectId : undefined);
});

/** The vault a tool acts on. A `projectId` that is not a vault is the service's to refuse. */
const resolveVault = Effect.fn("mcp.resolveVault")(function* (projectId: ProjectId | undefined) {
  if (projectId !== undefined) return projectId;
  const vaults = yield* listVaults();
  const chosen = yield* defaultVault(vaults);
  if (chosen !== undefined) return chosen;
  return yield* new OrchestratorMcpFailure({
    code: "target_required",
    message:
      vaults.length === 0
        ? "This environment has no vault. Its owner names one in Settings."
        : "Pass projectId: this environment has several vaults and your thread is in none of them. vault_list shows them.",
  });
});

/**
 * A note is a file on the owner's disk, so a caller whose own edits wait for
 * approval, or that is only planning, may not write one through this tool.
 */
const requireEditingCaller = loadCaller().pipe(
  Effect.filterOrFail(
    ({ limits }) => limits.runtimeMode !== "approval-required" && limits.interactionMode !== "plan",
    () =>
      new OrchestratorMcpFailure({
        code: "capability_denied",
        message:
          "vault_write edits a file. This caller is planning or needs approval for edits, so it cannot.",
      }),
  ),
);

/**
 * Lets an editing caller write the vault of its own thread's project, and
 * any other vault only with full access. A vault's notes can be the
 * instructions of the threads in its project (a root `AGENTS.md`), threads
 * the caller's own modes say nothing about. An outside client has no project
 * of its own, so its approved ceiling decides.
 */
const requireVaultWriter = Effect.fn("mcp.requireVaultWriter")(function* (
  { caller, limits }: Caller,
  projectId: ProjectId,
) {
  if (caller?.projectId === projectId || limits.runtimeMode === "full-access") return;
  const ownVault = (yield* listVaults()).find((vault) => vault.projectId === caller?.projectId);
  return yield* new OrchestratorMcpFailure({
    code: "capability_denied",
    message:
      caller === undefined
        ? `An MCP client outside a T3 thread writes a vault only when approved for full access, and this one was approved for ${limits.runtimeMode}. It may write no vault.`
        : `Writing a vault outside your thread's own project needs a full-access caller, and this thread runs in ${limits.runtimeMode} mode. ${
            ownVault === undefined
              ? "Its own project is not a vault, so it may write no vault."
              : `It may write its own vault, project ${ownVault.projectId}: omit projectId.`
          }`,
  });
});

// The three reading tools are declared `writes` for whom that declaration
// refuses: an outside client approved as read-only. A vault is the owner's
// own files, which the WebSocket puts behind a file-read scope that approval
// does not carry. Threads the app launched pass.
export const layer = McpToolAccess.toLayer(VaultToolkit, {
  vault_list: McpToolAccess.writes((input) =>
    Effect.gen(function* () {
      const vaults = yield* listVaults();
      const projectId = input.projectId ?? (yield* defaultVault(vaults));
      if (projectId === undefined) return { vaults, listing: null };
      const vault = yield* VaultService.VaultService;
      const index = yield* vault.index({ projectId }).pipe(Effect.mapError(withoutCause));
      const folder = (input.folder ?? "").replace(/^\/+|\/+$/g, "");
      const notes =
        folder === ""
          ? index.notes
          : index.notes.filter((note) => note.path.startsWith(`${folder}/`));
      const start = input.cursor ?? 0;
      const end = start + Math.min(input.limit ?? DEFAULT_LISTED_NOTES, VAULT_LIST_MAXIMUM_NOTES);
      return {
        vaults,
        listing: {
          projectId,
          notes: notes.slice(start, end),
          nextCursor: end < notes.length ? end : null,
          truncated: index.truncated,
          warnings: index.warnings,
        },
      };
    }),
  ),
  vault_search: McpToolAccess.writes((input) =>
    Effect.gen(function* () {
      const projectId = yield* resolveVault(input.projectId);
      const vault = yield* VaultService.VaultService;
      return yield* vault
        .search({
          projectId,
          query: input.query,
          ...(input.limit === undefined ? {} : { limit: input.limit }),
        })
        .pipe(Effect.mapError(withoutCause));
    }),
  ),
  vault_read: McpToolAccess.writes((input) =>
    Effect.gen(function* () {
      const projectId = yield* resolveVault(input.projectId);
      const vault = yield* VaultService.VaultService;
      return yield* vault
        .readNote({ projectId, path: input.path })
        .pipe(Effect.mapError(withoutCause));
    }),
  ),
  vault_write: McpToolAccess.writes((input) =>
    Effect.gen(function* () {
      const caller = yield* requireEditingCaller;
      const projectId = yield* resolveVault(input.projectId);
      yield* requireVaultWriter(caller, projectId);
      const vault = yield* VaultService.VaultService;
      const document = yield* vault
        .writeNote({
          projectId,
          path: input.path,
          text: input.text,
          baseRevision: input.baseRevision,
        })
        .pipe(Effect.mapError(withoutCause));
      return { note: document.note, revision: document.revision };
    }),
  ),
});
