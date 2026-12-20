/**
 * What the WebSocket route and its handlers need from the server, written out.
 *
 * `ws.ts` annotates its handler layer and its route layer with these instead
 * of leaving the types to inference. Inferring them means inferring every RPC
 * handler in one statement, which exceeds the type checker's instantiation
 * budget. Whether it did depended on which file asked for the type first and
 * on what that checker had already resolved, so the failure (`any` in
 * `server.ts`, and every layer built on it losing its requirement checks)
 * came and went with unrelated files being added. With the annotations each
 * statement is checked on its own and the answer is the same every time.
 *
 * A handler that starts using a service not listed here fails to typecheck in
 * `ws.ts` with the missing service in the message; add it to
 * `WsRequestServices`, or to `WsConnectionServices` when the route provides it
 * itself. A service listed here that no handler uses any more is harmless: the
 * server provides it anyway.
 */
import type * as Config from "effect/Config";
import type * as Crypto from "effect/Crypto";
import type * as FileSystem from "effect/FileSystem";
import type * as Path from "effect/Path";
import type { HttpClient, HttpRouter } from "effect/http";
import type * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import type * as SqlClient from "effect/sql/SqlClient";

import type { ApertureConnection } from "./aperture/ApertureConnection.ts";
import type { ApertureEmbedBridge } from "./aperture/ApertureEmbedBridge.ts";
import type { EnvironmentAuth } from "./auth/EnvironmentAuth.ts";
import type { PairingGrantStore } from "./auth/PairingGrantStore.ts";
import type { ServerSecretStore } from "./auth/ServerSecretStore.ts";
import type { SessionStore } from "./auth/SessionStore.ts";
import type { BackgroundPolicy } from "./background/BackgroundPolicy.ts";
import type { NotesService } from "./baseNotes/NotesService.ts";
import type { CheckpointDiffQuery } from "./checkpointing/CheckpointDiffQuery.ts";
import type { ServerConfig } from "./config.ts";
import type { DeviceService } from "./device/DeviceService.ts";
import type { ProcessDiagnostics } from "./diagnostics/ProcessDiagnostics.ts";
import type { ProcessResourceMonitor } from "./diagnostics/ProcessResourceMonitor.ts";
import type { TraceDiagnostics } from "./diagnostics/TraceDiagnostics.ts";
import type { DirectEndpoints } from "./environment/DirectEndpoints.ts";
import type { RemoteOpenTargets } from "./environment/RemoteOpenTargets.ts";
import type { ServerEnvironment } from "./environment/ServerEnvironment.ts";
import type { EnvironmentThemeService } from "./environmentTheme.ts";
import type { GitWorkflowService } from "./git/GitWorkflowService.ts";
import type { GpuStatusService } from "./gpuStatus/GpuStatusService.ts";
import type { SuCreditsService } from "./suCredits/SuCreditsService.ts";
import type { CouncilService } from "./council/CouncilService.ts";
import type { Keybindings } from "./keybindings.ts";
import type { McpAppRequests } from "./mcpApps/McpAppRequests.ts";
import type { OrchestratorV2 } from "./orchestration-v2/Orchestrator.ts";
import type { ProjectStoreV2 } from "./orchestration-v2/ProjectStore.ts";
import type { ProviderSessionManagerV2 } from "./orchestration-v2/ProviderSessionManager.ts";
import type { PullRequestSyncReactor } from "./orchestration-v2/PullRequestSyncReactor.ts";
import type { ThreadLaunchService } from "./orchestration-v2/ThreadLaunchService.ts";
import type { ThreadLiveOverlay } from "./orchestration-v2/ThreadLiveOverlay.ts";
import type { ThreadManagementService } from "./orchestration-v2/ThreadManagementService.ts";
import type { ThreadSearch } from "./orchestration-v2/ThreadSearch.ts";
import type { OrchestrationEventStore } from "./persistence/OrchestrationEventStore.ts";
import type { PreviewManager } from "./preview/Manager.ts";
import type { PortDiscovery } from "./preview/PortScanner.ts";
import type { ExternalLauncher } from "./process/externalLauncher.ts";
import type { AgentSessionImporter } from "./project/AgentSessionImporter.ts";
import type { ManagedProjectFolders } from "./project/ManagedProjectFolders.ts";
import type { ProjectCloneTracker } from "./project/ProjectCloneTracker.ts";
import type { ProjectEnrichmentService } from "./project/ProjectEnrichmentService.ts";
import type { ProjectFaviconResolver } from "./project/ProjectFaviconResolver.ts";
import type { ProjectService } from "./project/ProjectService.ts";
import type { ProjectSetupScriptRunner } from "./project/ProjectSetupScriptRunner.ts";
import type { RepositoryIdentityResolver } from "./project/RepositoryIdentityResolver.ts";
import type { WorktreeSetupTracker } from "./project/WorktreeSetupTracker.ts";
import type { AcpRegistryRuntimeCoordinator } from "./provider/acp/AcpRegistryRuntimeCoordinator.ts";
import type { AcpRegistryCatalog } from "./provider/acp/AcpRegistrySupport.ts";
import type { AntigravityInstallation } from "./provider/AntigravityInstallation.ts";
import type { CodexInstallation } from "./provider/CodexInstallation.ts";
import type { ModelManifest } from "./provider/ModelManifest.ts";
import type { NativeSessionCoordinator } from "./provider/NativeSessionCoordinator.ts";
import type { ProviderAuthService } from "./provider/ProviderAuthService.ts";
import type { ProviderInstanceRegistry } from "./provider/ProviderInstanceRegistry.ts";
import type { ProviderRegistry } from "./provider/ProviderRegistry.ts";
import type { HostResources } from "./resourceTelemetry/HostResources.ts";
import type { ResourceTelemetry } from "./resourceTelemetry/ResourceTelemetry.ts";
import type { ReviewService } from "./review/ReviewService.ts";
import type { ScheduledTaskService } from "./scheduledTasks/ScheduledTaskService.ts";
import type { SecretRequests } from "./secrets/SecretRequests.ts";
import type { ServerLifecycleEvents } from "./serverLifecycleEvents.ts";
import type { ServerRuntimeStartup } from "./serverRuntimeStartup.ts";
import type { ServerSettingsService } from "./serverSettings.ts";
import type { SourceControlRepositoryService } from "./sourceControl/SourceControlRepositoryService.ts";
import type { AnalyticsService } from "./telemetry/AnalyticsService.ts";
import type { TerminalManager } from "./terminal/Manager.ts";
import type { UsageLimitSources } from "./usage/UsageLimitSources.ts";
import type { UsageService } from "./usage/UsageService.ts";
import type { VaultService } from "./vault/VaultService.ts";
import type { VcsProcess } from "./vcs/VcsProcess.ts";
import type { VcsProvisioningService } from "./vcs/VcsProvisioningService.ts";
import type { VcsStatusBroadcaster } from "./vcs/VcsStatusBroadcaster.ts";
import type { WorkspaceEntries } from "./workspace/WorkspaceEntries.ts";
import type { WorkspaceFileSystem } from "./workspace/WorkspaceFileSystem.ts";
import type { WorkspacePaths } from "./workspace/WorkspacePaths.ts";
import type { WorkspaceStateService } from "./workspace/WorkspaceStateService.ts";
import type { RelayClient } from "@t3tools/shared/relayClient";
import type { PreviewAutomationBroker } from "./mcp/PreviewAutomationBroker.ts";
import type { ServerBrowser } from "./preview/ServerBrowser.ts";
import type { PullRequestService } from "./pullRequest/PullRequestService.ts";
import type { ServerSelfUpdate } from "./cloud/selfUpdate.ts";
import type { NpmRelease } from "./cloud/npmRelease.ts";
import type { AgentSessionScanner } from "./project/AgentSessionScanner.ts";
import type { ProviderMaintenanceRunner } from "./provider/providerMaintenanceRunner.ts";
import type { SourceControlDiscovery } from "./sourceControl/SourceControlDiscovery.ts";

/** Services an RPC handler resolves from the server's context, per request. */
type WsRequestServices =
  | AcpRegistryCatalog
  | AcpRegistryRuntimeCoordinator
  | AgentSessionImporter
  | AnalyticsService
  | AntigravityInstallation
  | ApertureConnection
  | ApertureEmbedBridge
  | BackgroundPolicy
  | CheckpointDiffQuery
  | ChildProcessSpawner.ChildProcessSpawner
  | CodexInstallation
  | Crypto.Crypto
  | DeviceService
  | DirectEndpoints
  | EnvironmentAuth
  | EnvironmentThemeService
  | ExternalLauncher
  | FileSystem.FileSystem
  | GitWorkflowService
  | CouncilService
  | GpuStatusService
  | SuCreditsService
  | HostResources
  | HttpClient.HttpClient
  | Keybindings
  | ManagedProjectFolders
  | McpAppRequests
  | ModelManifest
  | NativeSessionCoordinator
  | NotesService
  | OrchestrationEventStore
  | OrchestratorV2
  | PairingGrantStore
  | Path.Path
  | PortDiscovery
  | PreviewManager
  | ProcessDiagnostics
  | ProcessResourceMonitor
  | ProjectCloneTracker
  | ProjectEnrichmentService
  | ProjectFaviconResolver
  | ProjectService
  | ProjectSetupScriptRunner
  | ProjectStoreV2
  | ProviderAuthService
  | ProviderInstanceRegistry
  | ProviderRegistry
  | ProviderSessionManagerV2
  | PullRequestSyncReactor
  | RelayClient
  | RemoteOpenTargets
  | RepositoryIdentityResolver
  | ResourceTelemetry
  | ReviewService
  | ScheduledTaskService
  | SecretRequests
  | ServerConfig
  | ServerEnvironment
  | ServerLifecycleEvents
  | ServerRuntimeStartup
  | ServerSecretStore
  | ServerSettingsService
  | SessionStore
  | SourceControlRepositoryService
  | TerminalManager
  | ThreadLaunchService
  | ThreadLiveOverlay
  | ThreadManagementService
  | ThreadSearch
  | TraceDiagnostics
  | UsageLimitSources
  | UsageService
  | VaultService
  | VcsProcess
  | VcsProvisioningService
  | VcsStatusBroadcaster
  | WorkspaceEntries
  | WorkspaceFileSystem
  | WorkspacePaths
  | WorkspaceStateService
  | WorktreeSetupTracker;

/** Services the route hands its handlers itself, once per connection. */
type WsConnectionServices =
  | AgentSessionScanner
  | NpmRelease
  | ProviderMaintenanceRunner
  | PullRequestService
  | ServerSelfUpdate
  | SourceControlDiscovery
  | SqlClient.SqlClient;

/** What the core handlers' layer requires before the route provides its share. */
export type WsCoreHandlerRequirements = WsRequestServices | WsConnectionServices;

/** Everything `ws.ts`'s route layer requires: what it reads while it is built, and per request. */
export type WsLayerRequirements =
  | ChildProcessSpawner.ChildProcessSpawner
  | FileSystem.FileSystem
  | HttpRouter.HttpRouter
  | Path.Path
  | PreviewAutomationBroker
  | PullRequestService
  | ServerBrowser
  | ServerSelfUpdate
  | SqlClient.SqlClient
  | HttpRouter.Request<"Error", Config.ConfigError>
  | HttpRouter.Request.From<"Requires", WsRequestServices>;
