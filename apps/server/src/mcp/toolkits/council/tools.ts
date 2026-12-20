import {
  CouncilId,
  CouncilSession,
  OrchestratorMcpFailure,
  ProjectId,
  ThreadId,
  TrimmedNonEmptyString,
  COUNCIL_LIMITS,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { Tool, Toolkit } from "effect/ai";

import * as CouncilService from "../../../council/CouncilService.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const shared = {
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    CouncilService.CouncilService,
  ],
};

const CouncilListTool = Tool.make("council_list", {
  ...shared,
  description:
    "List Council multi-agent sessions, newest first, including each council's parentThreadId, status, timer (null for single-pass), sync count, consolidation status, settlement/archive timestamps, and member thread IDs.",
  // No `parameters`: Tool.make defaults to Tool.EmptyParams, which encodes to
  // a top-level `type: "object"` JSON Schema required by McpServer.
  success: Schema.Struct({
    councils: Schema.Array(CouncilSession),
  }),
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false);

const CouncilGetTool = Tool.make("council_get", {
  ...shared,
  description:
    "Fetch one Council session by ID, including its parentThreadId, member threads, timer, settlement/archive state, and consolidation state.",
  parameters: Schema.Struct({
    councilId: CouncilId,
  }),
  success: Schema.Struct({
    council: Schema.NullOr(CouncilSession),
  }),
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false);

const CouncilStartTool = Tool.make("council_start", {
  ...shared,
  description:
    "Start or reuse a Council session on parentThreadId (defaults to the caller's thread when omitted). By default, if an unsettled, unarchived council already exists on that parent thread, it is reused by sending a follow-up round to its existing member threads. Pass createNew: true to launch a brand-new council instead (default: Neon (High) on Antigravity, Astra (High) on OMP openai-codex, Opus (High) on OMP anthropic); when a new council is created, any older idle unsettled councils on that parent thread are automatically settled while actively working councils stay open as a parallel group.",
  parameters: Schema.Struct({
    projectId: ProjectId,
    prompt: TrimmedNonEmptyString,
    parentThreadId: Schema.optional(ThreadId),
    createNew: Schema.optional(Schema.Boolean),
    title: Schema.optional(TrimmedNonEmptyString),
    additionalInstructions: Schema.optional(Schema.String),
    durationMinutes: Schema.optional(
      Schema.NullOr(
        Schema.Int.check(
          Schema.isGreaterThanOrEqualTo(COUNCIL_LIMITS.minDurationMinutes),
          Schema.isLessThanOrEqualTo(COUNCIL_LIMITS.maxDurationMinutes),
        ),
      ),
    ),
    syncIntervalMinutes: Schema.optional(
      Schema.NullOr(
        Schema.Int.check(
          Schema.isGreaterThanOrEqualTo(COUNCIL_LIMITS.minSyncIntervalMinutes),
          Schema.isLessThanOrEqualTo(COUNCIL_LIMITS.maxSyncIntervalMinutes),
        ),
      ),
    ),
  }),
  success: Schema.Struct({
    council: CouncilSession,
  }),
})
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false);

const CouncilSyncNowTool = Tool.make("council_sync_now", {
  ...shared,
  description:
    "Trigger an immediate peer check-in sync round across all active member threads of a Council.",
  parameters: Schema.Struct({
    councilId: CouncilId,
  }),
  success: Schema.Struct({
    council: CouncilSession,
  }),
})
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false);

const CouncilFinalizeTool = Tool.make("council_finalize", {
  ...shared,
  description:
    "Trigger the final peer sync and wrap-up round on a Council so all members produce their final output before consolidating back into the parent thread.",
  parameters: Schema.Struct({
    councilId: CouncilId,
  }),
  success: Schema.Struct({
    council: CouncilSession,
  }),
})
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false);

const CouncilConsolidateTool = Tool.make("council_consolidate", {
  ...shared,
  description:
    "Consolidate a Council's member outputs back into its parent thread immediately (for early synthesis or retrying consolidation).",
  parameters: Schema.Struct({
    councilId: CouncilId,
  }),
  success: Schema.Struct({
    council: CouncilSession,
  }),
})
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false);

const CouncilStopTool = Tool.make("council_stop", {
  ...shared,
  description: "Stop a running Council and interrupt any active member runs.",
  parameters: Schema.Struct({
    councilId: CouncilId,
  }),
  success: Schema.Struct({
    council: CouncilSession,
  }),
})
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, true);

const CouncilBroadcastTool = Tool.make("council_broadcast", {
  ...shared,
  description: "Broadcast a follow-up message to every active member thread of a Council.",
  parameters: Schema.Struct({
    councilId: CouncilId,
    text: TrimmedNonEmptyString,
  }),
  success: Schema.Struct({
    council: CouncilSession,
  }),
})
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false);

const CouncilSettleTool = Tool.make("council_settle", {
  ...shared,
  description:
    "Settle a Council and its member threads without settling its parent thread. Once settled, a subsequent council_start on the same parent thread launches a fresh Council.",
  parameters: Schema.Struct({
    councilId: CouncilId,
  }),
  success: Schema.Struct({
    council: CouncilSession,
  }),
})
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false);

const CouncilUnsettleTool = Tool.make("council_unsettle", {
  ...shared,
  description: "Un-settle a previously settled Council and its member threads.",
  parameters: Schema.Struct({
    councilId: CouncilId,
  }),
  success: Schema.Struct({
    council: CouncilSession,
  }),
})
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false);

const CouncilArchiveTool = Tool.make("council_archive", {
  ...shared,
  description: "Archive a Council and its member threads without archiving its parent thread.",
  parameters: Schema.Struct({
    councilId: CouncilId,
  }),
  success: Schema.Struct({
    council: CouncilSession,
  }),
})
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false);

const CouncilUnarchiveTool = Tool.make("council_unarchive", {
  ...shared,
  description: "Unarchive a previously archived Council and its member threads.",
  parameters: Schema.Struct({
    councilId: CouncilId,
  }),
  success: Schema.Struct({
    council: CouncilSession,
  }),
})
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false);

export const CouncilToolkit = Toolkit.make(
  CouncilListTool,
  CouncilGetTool,
  CouncilStartTool,
  CouncilSyncNowTool,
  CouncilFinalizeTool,
  CouncilConsolidateTool,
  CouncilStopTool,
  CouncilBroadcastTool,
  CouncilSettleTool,
  CouncilUnsettleTool,
  CouncilArchiveTool,
  CouncilUnarchiveTool,
);
