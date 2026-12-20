import {
  BaseWorkspaceState,
  OrchestratorMcpFailure,
  ThreadId,
  TrimmedNonEmptyString,
  WorkspacePanelCommand,
  WorkspacePanelCommandAction,
  WorkspacePanelSingletonKind,
  WorkspacePdfRotation,
  WorkspacePdfZoomMode,
  WorkspacePromptStashEntry,
  WorkspaceSidebarUiState,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { Tool, Toolkit } from "effect/ai";

import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as WorkspaceStateService from "../../../workspace/WorkspaceStateService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const shared = {
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    WorkspaceStateService.WorkspaceStateService,
  ],
};

const WorkspaceStateReadTool = Tool.make("workspace_state_read", {
  ...shared,
  description:
    "Read Base's server-authoritative workspace state: hidden threads & environments, known environments, sidebar project scope/order, open right-panel surfaces, PDF view state, client preferences, prompt stash, and unsent drafts.",
  success: BaseWorkspaceState,
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false);

const WorkspaceThreadsVisibilityTool = Tool.make("workspace_threads_visibility", {
  ...shared,
  description:
    "Batch hide or unhide threads (by scoped `<environmentId>:<threadId>` key) or entire environments in Base's sidebar. Changes persist on the server and sync live to connected clients.",
  parameters: Schema.Struct({
    hideThreadKeys: Schema.optional(Schema.Array(TrimmedNonEmptyString)),
    unhideThreadKeys: Schema.optional(Schema.Array(TrimmedNonEmptyString)),
    hideEnvironmentIds: Schema.optional(Schema.Array(TrimmedNonEmptyString)),
    unhideEnvironmentIds: Schema.optional(Schema.Array(TrimmedNonEmptyString)),
    clearEnvironmentOverridesFor: Schema.optional(Schema.Array(TrimmedNonEmptyString)),
    clearHiddenThreadsForEnvironments: Schema.optional(Schema.Boolean),
  }),
  success: Schema.Struct({
    revision: Schema.Int,
    hiddenThreadKeys: Schema.Array(Schema.String),
    unhiddenThreadKeys: Schema.Array(Schema.String),
    hiddenEnvironmentIds: Schema.Array(Schema.String),
  }),
}).annotate(Tool.Destructive, true);

const WorkspacePanelControlTool = Tool.make("workspace_panel_control", {
  ...shared,
  description:
    "Control the Base right-panel surfaces for a thread: open/reveal a file or PDF, open PDFs side-by-side, open diff/files/links/ports/pull-requests/council tabs, activate or close surfaces, show/hide the panel, or jump a PDF to a page/zoom/rotation. Omit `threadId` and `threadKey` to target this thread.",
  parameters: Schema.Struct({
    threadKey: Schema.optional(
      TrimmedNonEmptyString.annotate({
        description:
          "Scoped `<environmentId>:<threadId>` key. Optional when targeting this environment.",
      }),
    ),
    threadId: Schema.optional(
      ThreadId.annotate({
        description: "Thread ID in the current environment. Omit for the caller's thread.",
      }),
    ),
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
  }),
  success: Schema.Struct({
    revision: Schema.Int,
    command: WorkspacePanelCommand,
  }),
}).annotate(Tool.Destructive, false);

const WorkspaceSidebarSetTool = Tool.make("workspace_sidebar_set", {
  ...shared,
  description:
    "Update Base's sidebar layout state: filter by a logical project scope key (`null` for all projects), reorder projects, or expand/collapse projects. Syncs live to connected clients.",
  parameters: Schema.Struct({
    projectScopeKey: Schema.optional(Schema.NullOr(Schema.String)),
    projectOrder: Schema.optional(Schema.Array(Schema.String)),
    projectExpandedById: Schema.optional(Schema.Record(Schema.String, Schema.Boolean)),
  }),
  success: Schema.Struct({
    revision: Schema.Int,
    sidebarUi: WorkspaceSidebarUiState,
  }),
}).annotate(Tool.Destructive, false);

const WorkspacePreferencesUpdateTool = Tool.make("workspace_preferences_update", {
  ...shared,
  description:
    "Update client UI preferences (never edit client-settings.json directly). Keys are validated against ClientSettingsSchema (e.g. `sidebarHiddenEnvironmentIds`, `transcriptStyle`, `chatWidth`, `sidebarWorkingShelfEnabled`, `sidebarProjectSortOrder`, `toolDetail`, `timestampFormat`, `diffLayout`, `wordWrap`, `notificationMode`, `followUpBehavior`). Syncs live to connected clients.",
  parameters: Schema.Struct({
    patch: Schema.Record(Schema.String, Schema.Unknown).annotate({
      description: "Object of validated ClientSettings keys and values to update.",
    }),
  }),
  success: Schema.Struct({
    revision: Schema.Int,
    values: Schema.Record(Schema.String, Schema.Unknown),
  }),
}).annotate(Tool.Destructive, true);

const WorkspaceStashManageTool = Tool.make("workspace_stash_manage", {
  ...shared,
  description:
    "Inspect or manage Base's prompt stash and unsent composer text drafts without touching localStorage.",
  parameters: Schema.Struct({
    action: Schema.Literals(["list", "add", "remove", "set_draft", "clear_draft"]),
    prompt: Schema.optional(Schema.String),
    entryId: Schema.optional(TrimmedNonEmptyString),
    scopeKey: Schema.optional(TrimmedNonEmptyString),
  }),
  success: Schema.Struct({
    revision: Schema.Int,
    promptStash: Schema.Array(WorkspacePromptStashEntry),
    draftsByScope: Schema.Record(Schema.String, Schema.String),
  }),
}).annotate(Tool.Destructive, true);

export const WorkspaceToolkit = Toolkit.make(
  WorkspaceStateReadTool,
  WorkspaceThreadsVisibilityTool,
  WorkspacePanelControlTool,
  WorkspaceSidebarSetTool,
  WorkspacePreferencesUpdateTool,
  WorkspaceStashManageTool,
);
