import {
  NonNegativeInt,
  OrchestratorMcpFailure,
  ProjectId,
  VaultDocument,
  VaultError,
  VaultNoteSummary,
  VaultSearchInput,
  VaultSearchResult,
  VaultWriteNoteInput,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { Tool, Toolkit } from "effect/ai";

import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as ProjectService from "../../../project/ProjectService.ts";
import * as ServerSettings from "../../../serverSettings.ts";
import * as VaultService from "../../../vault/VaultService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

export const VAULT_LIST_MAXIMUM_NOTES = 500;

const VaultProjectId = Schema.optional(
  ProjectId.annotate({
    description:
      "The vault's project. Omit for your thread's own project when it is a vault, else the only vault.",
  }),
);

const shared = {
  // The access gate's refusal travels beside the vault's own.
  failure: Schema.Union([VaultError, OrchestratorMcpFailure]),
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    VaultService.VaultService,
    ServerSettings.ServerSettingsService,
    ProjectService.ProjectService,
  ],
};

const VaultListTool = Tool.make("vault_list", {
  ...shared,
  description:
    "List the Markdown vaults (Obsidian folders) of this environment and the notes of one. `listing` is null when no vault could be chosen; pass `projectId` from `vaults`. Page with `cursor`.",
  parameters: Schema.Struct({
    projectId: VaultProjectId,
    folder: Schema.optional(
      Schema.String.check(Schema.isMaxLength(512)).annotate({
        description: "Only notes in this vault-relative folder or below it.",
      }),
    ),
    cursor: Schema.optional(NonNegativeInt),
    limit: Schema.optional(
      Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: VAULT_LIST_MAXIMUM_NOTES })),
    ),
  }),
  success: Schema.Struct({
    vaults: Schema.Array(
      Schema.Struct({
        projectId: ProjectId,
        title: Schema.String,
        /** Absolute path of the vault on this machine. */
        root: Schema.String,
      }),
    ),
    listing: Schema.NullOr(
      Schema.Struct({
        projectId: ProjectId,
        notes: Schema.Array(VaultNoteSummary),
        nextCursor: Schema.NullOr(NonNegativeInt),
        /** True when the vault is larger than one index holds. */
        truncated: Schema.Boolean,
        warnings: Schema.Array(Schema.String),
      }),
    ),
  }),
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false);

const VaultSearchTool = Tool.make("vault_search", {
  ...shared,
  description:
    "Find text in a vault's note titles and lines, ignoring case. Each match has the note's path and line; read the note with `vault_read`.",
  parameters: Schema.Struct({
    projectId: VaultProjectId,
    query: VaultSearchInput.fields.query,
    limit: VaultSearchInput.fields.limit,
  }),
  success: VaultSearchResult,
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false);

const VaultReadTool = Tool.make("vault_read", {
  ...shared,
  description:
    "Read one vault note: its text, its `revision`, the notes it links to and the notes linking to it. Keep `revision` for `vault_write`.",
  parameters: Schema.Struct({
    projectId: VaultProjectId,
    path: VaultWriteNoteInput.fields.path.annotate({
      description: "Vault-relative path of a Markdown file, such as `ideas/free energy.md`.",
    }),
  }),
  success: VaultDocument,
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false);

const VaultWriteTool = Tool.make("vault_write", {
  ...shared,
  description:
    "Create or replace one vault note with `text`. To replace, pass the `revision` from `vault_read` as `baseRevision`; a `conflict` means the note changed since, so read it again and redo the edit. `baseRevision: null` creates the note and fails if it exists. Folders are created.",
  parameters: Schema.Struct({
    projectId: VaultProjectId,
    path: VaultWriteNoteInput.fields.path,
    text: VaultWriteNoteInput.fields.text,
    baseRevision: VaultWriteNoteInput.fields.baseRevision,
  }),
  success: Schema.Struct({
    note: VaultNoteSummary,
    /** The revision the note now has, for the next `vault_write`. */
    revision: VaultDocument.fields.revision,
  }),
}).annotate(Tool.Destructive, true);

export const VaultToolkit = Toolkit.make(
  VaultListTool,
  VaultSearchTool,
  VaultReadTool,
  VaultWriteTool,
);
