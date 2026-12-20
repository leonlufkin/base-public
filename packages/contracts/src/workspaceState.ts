import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import {
  EnvironmentId,
  IsoDateTime,
  NonNegativeInt,
  TrimmedNonEmptyString,
} from "./baseSchemas.ts";

/**
 * Sanitized environment directory entry reported by clients or the local server.
 * Never carries credentials, bearer tokens, or pairing secrets.
 */
export const KnownEnvironmentRecord = Schema.Struct({
  environmentId: EnvironmentId,
  label: TrimmedNonEmptyString,
  displayUrl: Schema.NullOr(Schema.String),
  isPrimary: Schema.Boolean,
  connected: Schema.Boolean,
  enabled: Schema.Boolean,
  updatedAt: IsoDateTime,
});
export type KnownEnvironmentRecord = typeof KnownEnvironmentRecord.Type;

export const WorkspacePdfZoomMode = Schema.Literals(["fit-width", "fit-page", "custom"]);
export type WorkspacePdfZoomMode = typeof WorkspacePdfZoomMode.Type;

export const WorkspacePdfRotation = Schema.Literals([0, 90, 180, 270]);
export type WorkspacePdfRotation = typeof WorkspacePdfRotation.Type;

export const WorkspacePdfViewEntry = Schema.Struct({
  scrollTop: Schema.Number,
  scrollRatio: Schema.Number,
  currentPage: Schema.Int,
  zoomMode: WorkspacePdfZoomMode,
  customScale: Schema.Number,
  rotation: WorkspacePdfRotation,
  updatedAt: Schema.Number,
});
export type WorkspacePdfViewEntry = typeof WorkspacePdfViewEntry.Type;

export const WorkspaceRightPanelSurfaceSummary = Schema.Struct({
  id: Schema.String,
  kind: Schema.String,
  relativePath: Schema.optional(Schema.String),
  splitPdfPaths: Schema.optional(Schema.Array(Schema.String)),
  councilId: Schema.optional(Schema.String),
  title: Schema.optional(Schema.String),
});
export type WorkspaceRightPanelSurfaceSummary = typeof WorkspaceRightPanelSurfaceSummary.Type;

export const WorkspaceRightPanelThreadSnapshot = Schema.Struct({
  isOpen: Schema.Boolean,
  activeSurfaceId: Schema.NullOr(Schema.String),
  surfaces: Schema.Array(WorkspaceRightPanelSurfaceSummary),
});
export type WorkspaceRightPanelThreadSnapshot = typeof WorkspaceRightPanelThreadSnapshot.Type;

export const WorkspacePanelCommandAction = Schema.Literals([
  "open_file",
  "open_pdf_side_by_side",
  "add_split_pdf",
  "remove_split_pdf",
  "open_kind",
  "open_council",
  "activate_surface",
  "close_surface",
  "close_all_surfaces",
  "show_panel",
  "hide_panel",
  "set_pdf_view",
]);
export type WorkspacePanelCommandAction = typeof WorkspacePanelCommandAction.Type;

export const WorkspacePanelSingletonKind = Schema.Literals([
  "diff",
  "files",
  "links",
  "ports",
  "pull-requests",
]);
export type WorkspacePanelSingletonKind = typeof WorkspacePanelSingletonKind.Type;

export const WorkspacePanelCommand = Schema.Struct({
  id: TrimmedNonEmptyString,
  threadKey: TrimmedNonEmptyString,
  action: WorkspacePanelCommandAction,
  relativePath: Schema.optional(Schema.String),
  revealLine: Schema.optional(Schema.Int),
  surfaceId: Schema.optional(Schema.String),
  kind: Schema.optional(WorkspacePanelSingletonKind),
  councilId: Schema.optional(Schema.String),
  councilLayout: Schema.optional(Schema.Literals(["tabs", "columns"])),
  pdfPage: Schema.optional(Schema.Int),
  pdfZoomMode: Schema.optional(WorkspacePdfZoomMode),
  pdfCustomScale: Schema.optional(Schema.Number),
  pdfRotation: Schema.optional(WorkspacePdfRotation),
  createdAt: IsoDateTime,
});
export type WorkspacePanelCommand = typeof WorkspacePanelCommand.Type;

export const WorkspaceSidebarUiState = Schema.Struct({
  projectScopeKey: Schema.NullOr(Schema.String).pipe(
    Schema.withDecodingDefault(Effect.succeed(null)),
  ),
  projectOrder: Schema.Array(Schema.String).pipe(Schema.withDecodingDefault(Effect.succeed([]))),
  projectExpandedById: Schema.Record(Schema.String, Schema.Boolean).pipe(
    Schema.withDecodingDefault(Effect.succeed({})),
  ),
});
export type WorkspaceSidebarUiState = typeof WorkspaceSidebarUiState.Type;

export const WorkspacePromptStashEntry = Schema.Struct({
  id: TrimmedNonEmptyString,
  prompt: Schema.String,
  createdAt: Schema.String,
});
export type WorkspacePromptStashEntry = typeof WorkspacePromptStashEntry.Type;

export const WorkspaceClientPreferencesPatch = Schema.Struct({
  revision: NonNegativeInt,
  patch: Schema.Record(Schema.String, Schema.Unknown),
  updatedAt: IsoDateTime,
});
export type WorkspaceClientPreferencesPatch = typeof WorkspaceClientPreferencesPatch.Type;

export const WorkspaceClientPreferencesState = Schema.Struct({
  values: Schema.Record(Schema.String, Schema.Unknown).pipe(
    Schema.withDecodingDefault(Effect.succeed({})),
  ),
  pendingPatch: Schema.NullOr(WorkspaceClientPreferencesPatch).pipe(
    Schema.withDecodingDefault(Effect.succeed(null)),
  ),
});
export type WorkspaceClientPreferencesState = typeof WorkspaceClientPreferencesState.Type;

/**
 * Server-authoritative Base workspace state shared across web/desktop clients
 * and MCP tools. Persisted on the server and streamed live over WebSocket RPCs.
 */
export const BaseWorkspaceState = Schema.Struct({
  revision: NonNegativeInt.pipe(Schema.withDecodingDefault(Effect.succeed(0))),
  hiddenThreadKeys: Schema.Array(Schema.String).pipe(
    Schema.withDecodingDefault(Effect.succeed([])),
  ),
  unhiddenThreadKeys: Schema.Array(Schema.String).pipe(
    Schema.withDecodingDefault(Effect.succeed([])),
  ),
  hiddenEnvironmentIds: Schema.Array(Schema.String).pipe(
    Schema.withDecodingDefault(Effect.succeed([])),
  ),
  knownEnvironments: Schema.Array(KnownEnvironmentRecord).pipe(
    Schema.withDecodingDefault(Effect.succeed([])),
  ),
  sidebarUi: WorkspaceSidebarUiState.pipe(
    Schema.withDecodingDefault(
      Effect.succeed({
        projectScopeKey: null,
        projectOrder: [],
        projectExpandedById: {},
      }),
    ),
  ),
  rightPanelByThread: Schema.Record(Schema.String, WorkspaceRightPanelThreadSnapshot).pipe(
    Schema.withDecodingDefault(Effect.succeed({})),
  ),
  pdfViewStateByKey: Schema.Record(Schema.String, WorkspacePdfViewEntry).pipe(
    Schema.withDecodingDefault(Effect.succeed({})),
  ),
  panelCommands: Schema.Array(WorkspacePanelCommand).pipe(
    Schema.withDecodingDefault(Effect.succeed([])),
  ),
  clientPreferences: WorkspaceClientPreferencesState.pipe(
    Schema.withDecodingDefault(
      Effect.succeed({
        values: {},
        pendingPatch: null,
      }),
    ),
  ),
  promptStash: Schema.Array(WorkspacePromptStashEntry).pipe(
    Schema.withDecodingDefault(Effect.succeed([])),
  ),
  draftsByScope: Schema.Record(Schema.String, Schema.String).pipe(
    Schema.withDecodingDefault(Effect.succeed({})),
  ),
  updatedAt: IsoDateTime.pipe(
    Schema.withDecodingDefault(Effect.succeed("1970-01-01T00:00:00.000Z")),
  ),
});
export type BaseWorkspaceState = typeof BaseWorkspaceState.Type;

export const WorkspaceGetInput = Schema.Struct({});
export type WorkspaceGetInput = typeof WorkspaceGetInput.Type;

export const WorkspaceSyncClientInput = Schema.Struct({
  hiddenThreadKeys: Schema.optional(Schema.Array(Schema.String)),
  unhiddenThreadKeys: Schema.optional(Schema.Array(Schema.String)),
  hiddenEnvironmentIds: Schema.optional(Schema.Array(Schema.String)),
  knownEnvironments: Schema.optional(Schema.Array(KnownEnvironmentRecord)),
  sidebarUi: Schema.optional(WorkspaceSidebarUiState),
  rightPanelByThread: Schema.optional(
    Schema.Record(Schema.String, WorkspaceRightPanelThreadSnapshot),
  ),
  pdfViewStateByKey: Schema.optional(Schema.Record(Schema.String, WorkspacePdfViewEntry)),
  clientPreferencesValues: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
  ackClientPreferencesPatchRevision: Schema.optional(NonNegativeInt),
  promptStash: Schema.optional(Schema.Array(WorkspacePromptStashEntry)),
  draftsByScope: Schema.optional(Schema.Record(Schema.String, Schema.String)),
});
export type WorkspaceSyncClientInput = typeof WorkspaceSyncClientInput.Type;

export const WorkspacePanelCommandInput = Schema.Struct({
  threadKey: TrimmedNonEmptyString,
  action: WorkspacePanelCommandAction,
  relativePath: Schema.optional(Schema.String),
  revealLine: Schema.optional(Schema.Int),
  surfaceId: Schema.optional(Schema.String),
  kind: Schema.optional(WorkspacePanelSingletonKind),
  councilId: Schema.optional(Schema.String),
  councilLayout: Schema.optional(Schema.Literals(["tabs", "columns"])),
  pdfPage: Schema.optional(Schema.Int),
  pdfZoomMode: Schema.optional(WorkspacePdfZoomMode),
  pdfCustomScale: Schema.optional(Schema.Number),
  pdfRotation: Schema.optional(WorkspacePdfRotation),
});
export type WorkspacePanelCommandInput = typeof WorkspacePanelCommandInput.Type;

export const WorkspaceMutateInput = Schema.Struct({
  hideThreadKeys: Schema.optional(Schema.Array(TrimmedNonEmptyString)),
  unhideThreadKeys: Schema.optional(Schema.Array(TrimmedNonEmptyString)),
  hideEnvironmentIds: Schema.optional(Schema.Array(TrimmedNonEmptyString)),
  unhideEnvironmentIds: Schema.optional(Schema.Array(TrimmedNonEmptyString)),
  clearEnvironmentOverridesFor: Schema.optional(Schema.Array(TrimmedNonEmptyString)),
  clearHiddenThreadsForEnvironments: Schema.optional(Schema.Boolean),
  sidebarUiPatch: Schema.optional(
    Schema.Struct({
      projectScopeKey: Schema.optional(Schema.NullOr(Schema.String)),
      projectOrder: Schema.optional(Schema.Array(Schema.String)),
      projectExpandedById: Schema.optional(Schema.Record(Schema.String, Schema.Boolean)),
    }),
  ),
  panelCommand: Schema.optional(WorkspacePanelCommandInput),
  clientPreferencesPatch: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
  stashAdd: Schema.optional(
    Schema.Struct({
      id: Schema.optional(TrimmedNonEmptyString),
      prompt: Schema.String,
    }),
  ),
  stashRemoveId: Schema.optional(TrimmedNonEmptyString),
  draftSet: Schema.optional(
    Schema.Struct({
      scopeKey: TrimmedNonEmptyString,
      prompt: Schema.String,
    }),
  ),
  draftClearScopeKey: Schema.optional(TrimmedNonEmptyString),
});
export type WorkspaceMutateInput = typeof WorkspaceMutateInput.Type;

export class WorkspaceStateError extends Schema.TaggedError<WorkspaceStateError>()(
  "WorkspaceStateError",
  {
    code: Schema.Literals(["invalid_request", "storage_failed"]),
    message: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {}
