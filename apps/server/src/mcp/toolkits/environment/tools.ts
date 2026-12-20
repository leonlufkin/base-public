import {
  BackgroundActivityProfile,
  BackgroundActivityProfileSelection,
  BranchNamingMode,
  EnvironmentId,
  EnvironmentMachineKind,
  ExecutionEnvironmentDescriptor,
  KnownEnvironmentRecord,
  ModelSelection,
  OrchestratorMcpFailure,
  ProjectId,
  PullRequestMergeMethod,
  ResponseStreamingMode,
  RuntimeMode,
  ServerSettings,
  ServerSettingsPatch,
  SidebarAutoSettleAfterDays,
  TrimmedNonEmptyString,
  WorktreeSubmodules,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { Tool, Toolkit } from "effect/ai";
import * as ServerEnvironment from "../../../environment/ServerEnvironment.ts";
import * as ThreadCommandExecutor from "../../../orchestration-v2/ThreadCommandExecutor.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as Settings from "../../../serverSettings.ts";
import * as WorkspaceStateService from "../../../workspace/WorkspaceStateService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const PreferenceFields = {
  defaultThreadEnvMode: ServerSettings.fields.defaultThreadEnvMode,
  newWorktreesStartFromOrigin: ServerSettings.fields.newWorktreesStartFromOrigin,
  worktreeSubmodules: Schema.NullOr(WorktreeSubmodules),
  worktreesDirectory: Schema.String,
  addProjectBaseDirectory: Schema.String,
  enableProviderUpdateChecks: ServerSettings.fields.enableProviderUpdateChecks,
  continueThreadsAfterServerUpdate: Schema.Boolean,
  responseStreamingMode: ResponseStreamingMode,
  enableAgentBrowserAccess: Schema.Boolean,
  enableAgentDeviceAccess: Schema.Boolean,
  enableDeviceSupport: Schema.Boolean,
  defaultAutoPull: Schema.Boolean,
  defaultRuntimeMode: RuntimeMode,
  defaultModelSelection: Schema.NullOr(ModelSelection),
  sidebarAutoSettleAfterDays: Schema.NullOr(SidebarAutoSettleAfterDays),
  sidebarAutoSettleOnMerge: Schema.Boolean,
  snoozeLimitedThreads: Schema.Boolean,
  autoResumeLimitedThreads: Schema.Boolean,
  removeAgentCreditsOnMerge: Schema.Boolean,
  branchNamingMode: BranchNamingMode,
  branchNamePrefix: Schema.String,
  branchNameInstructions: Schema.String,
  threadTitleInstructions: Schema.String,
  pullRequestMergeMethod: Schema.NullOr(PullRequestMergeMethod),
  vaultProjectIds: Schema.Array(ProjectId),
  gpuMonitorHosts: Schema.Array(Schema.String),
  suCreditHosts: Schema.Array(Schema.String),
  environmentIcon: Schema.NullOr(EnvironmentMachineKind),
  defaultTheme: Schema.String,
  backgroundActivity: Schema.Struct({ profile: BackgroundActivityProfileSelection }),
  sourceControlWritingStyle: Schema.Struct({
    mode: Schema.String,
    followChangeRequestTemplates: Schema.Boolean,
    customInstructions: Schema.String,
    truncated: Schema.Boolean,
  }),
};

const shared = {
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    ServerEnvironment.ServerEnvironment,
    Settings.ServerSettingsService,
    ThreadCommandExecutor.ThreadCommandExecutor,
    WorkspaceStateService.WorkspaceStateService,
  ],
};

const EnvironmentReadTool = Tool.make("t3_environment_read", {
  ...shared,
  description:
    "Read this server's identity and full non-secret preferences (including restart continuation, auto-settle, default model/runtime, worktree, vault, GPU hosts, and agent access). Providers and models: `orchestrator_capabilities`.",
  success: Schema.Struct({
    environmentId: ExecutionEnvironmentDescriptor.fields.environmentId,
    label: Schema.String,
    serverVersion: Schema.String,
    platform: ExecutionEnvironmentDescriptor.fields.platform,
    preferences: Schema.Struct(PreferenceFields),
  }),
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false);

const EnvironmentPreferencesTool = Tool.make("t3_environment_preferences_update", {
  ...shared,
  description:
    "Update environment-wide server preferences (never edit settings.json directly). Live full-access or default caller thread only. Omitted fields are unchanged; `customInstructions: ''` clears it.",
  parameters: Schema.Struct({
    defaultThreadEnvMode: ServerSettingsPatch.fields.defaultThreadEnvMode,
    newWorktreesStartFromOrigin: ServerSettingsPatch.fields.newWorktreesStartFromOrigin,
    worktreeSubmodules: ServerSettingsPatch.fields.worktreeSubmodules,
    worktreesDirectory: ServerSettingsPatch.fields.worktreesDirectory,
    addProjectBaseDirectory: ServerSettingsPatch.fields.addProjectBaseDirectory,
    enableProviderUpdateChecks: ServerSettingsPatch.fields.enableProviderUpdateChecks,
    continueThreadsAfterServerUpdate: ServerSettingsPatch.fields.continueThreadsAfterServerUpdate,
    responseStreamingMode: ServerSettingsPatch.fields.responseStreamingMode,
    enableAgentBrowserAccess: ServerSettingsPatch.fields.enableAgentBrowserAccess,
    enableAgentDeviceAccess: ServerSettingsPatch.fields.enableAgentDeviceAccess,
    enableDeviceSupport: ServerSettingsPatch.fields.enableDeviceSupport,
    defaultAutoPull: ServerSettingsPatch.fields.defaultAutoPull,
    defaultRuntimeMode: ServerSettingsPatch.fields.defaultRuntimeMode,
    defaultModelSelection: ServerSettingsPatch.fields.defaultModelSelection,
    sidebarAutoSettleAfterDays: ServerSettingsPatch.fields.sidebarAutoSettleAfterDays,
    sidebarAutoSettleOnMerge: ServerSettingsPatch.fields.sidebarAutoSettleOnMerge,
    snoozeLimitedThreads: ServerSettingsPatch.fields.snoozeLimitedThreads,
    autoResumeLimitedThreads: ServerSettingsPatch.fields.autoResumeLimitedThreads,
    removeAgentCreditsOnMerge: ServerSettingsPatch.fields.removeAgentCreditsOnMerge,
    branchNamingMode: ServerSettingsPatch.fields.branchNamingMode,
    branchNamePrefix: ServerSettingsPatch.fields.branchNamePrefix,
    branchNameInstructions: ServerSettingsPatch.fields.branchNameInstructions,
    threadTitleInstructions: ServerSettingsPatch.fields.threadTitleInstructions,
    pullRequestMergeMethod: ServerSettingsPatch.fields.pullRequestMergeMethod,
    vaultProjectIds: ServerSettingsPatch.fields.vaultProjectIds,
    gpuMonitorHosts: ServerSettingsPatch.fields.gpuMonitorHosts,
    suCreditHosts: ServerSettingsPatch.fields.suCreditHosts,
    environmentIcon: ServerSettingsPatch.fields.environmentIcon,
    backgroundActivity: Schema.optionalKey(Schema.Struct({ profile: BackgroundActivityProfile })),
    sourceControlWritingStyle: ServerSettingsPatch.fields.sourceControlWritingStyle,
  }),
  success: Schema.Struct(PreferenceFields),
}).annotate(Tool.Destructive, true);

const EnvironmentsListTool = Tool.make("t3_environments_list", {
  ...shared,
  description:
    "List all known Base environments (local and remote machines reported by connected clients, including offline ones), along with whether each environment is hidden in the sidebar.",
  success: Schema.Struct({
    currentEnvironmentId: EnvironmentId,
    hiddenEnvironmentIds: Schema.Array(Schema.String),
    environments: Schema.Array(
      Schema.Struct({
        ...KnownEnvironmentRecord.fields,
        hidden: Schema.Boolean,
      }),
    ),
  }),
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false);

const EnvironmentVisibilitySetTool = Tool.make("t3_environment_visibility_set", {
  ...shared,
  description:
    "Hide or unhide all threads belonging to an environment in the sidebar (works even when that remote environment is offline). Syncs live to connected Base clients.",
  parameters: Schema.Struct({
    environmentId: TrimmedNonEmptyString.annotate({
      description: "Environment ID to hide or unhide (discoverable via `t3_environments_list`).",
    }),
    hidden: Schema.Boolean.annotate({
      description: "True to hide all threads from this environment; false to unhide.",
    }),
    clearThreadOverrides: Schema.optional(
      Schema.Boolean.annotate({
        description:
          "When true, also clears individual hidden/unhidden thread overrides for this environment.",
      }),
    ),
  }),
  success: Schema.Struct({
    environmentId: Schema.String,
    hidden: Schema.Boolean,
    hiddenEnvironmentIds: Schema.Array(Schema.String),
  }),
}).annotate(Tool.Destructive, true);

export const EnvironmentToolkit = Toolkit.make(
  EnvironmentReadTool,
  EnvironmentPreferencesTool,
  EnvironmentsListTool,
  EnvironmentVisibilitySetTool,
);
