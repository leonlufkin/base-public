import { OrchestratorMcpFailure, type WorkspaceStateError } from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import * as WorkspaceStateService from "../../../workspace/WorkspaceStateService.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { readCaller } from "../../threadAccess.ts";
import { WorkspaceToolkit } from "./tools.ts";

const toFailure = (error: WorkspaceStateError) =>
  new OrchestratorMcpFailure({
    code: error.code === "invalid_request" ? "invalid_request" : "orchestration_error",
    message: error.message,
  });

export const layer = McpToolAccess.toLayer(WorkspaceToolkit, {
  workspace_state_read: McpToolAccess.reads(() =>
    Effect.gen(function* () {
      yield* readCaller();
      const workspace = yield* WorkspaceStateService.WorkspaceStateService;
      return yield* workspace.get();
    }),
  ),
  workspace_threads_visibility: McpToolAccess.writes((input) =>
    Effect.gen(function* () {
      yield* readCaller();
      const workspace = yield* WorkspaceStateService.WorkspaceStateService;
      const next = yield* workspace.mutate(input).pipe(Effect.mapError(toFailure));
      return {
        revision: next.revision,
        hiddenThreadKeys: next.hiddenThreadKeys,
        unhiddenThreadKeys: next.unhiddenThreadKeys,
        hiddenEnvironmentIds: next.hiddenEnvironmentIds,
      };
    }),
  ),
  workspace_panel_control: McpToolAccess.writes((input) =>
    Effect.gen(function* () {
      const { scope } = yield* readCaller();
      const resolvedThreadId = input.threadId ?? scope.thread?.threadId;
      const threadKey =
        input.threadKey ??
        (resolvedThreadId !== undefined ? `${scope.environmentId}:${resolvedThreadId}` : undefined);
      if (threadKey === undefined) {
        return yield* new OrchestratorMcpFailure({
          code: "invalid_request",
          message:
            "Provide threadKey or threadId when calling workspace_panel_control outside a thread.",
        });
      }
      const workspace = yield* WorkspaceStateService.WorkspaceStateService;
      const next = yield* workspace
        .mutate({
          panelCommand: {
            threadKey,
            action: input.action,
            ...(input.relativePath !== undefined ? { relativePath: input.relativePath } : {}),
            ...(input.revealLine !== undefined ? { revealLine: input.revealLine } : {}),
            ...(input.surfaceId !== undefined ? { surfaceId: input.surfaceId } : {}),
            ...(input.kind !== undefined ? { kind: input.kind } : {}),
            ...(input.councilId !== undefined ? { councilId: input.councilId } : {}),
            ...(input.councilLayout !== undefined ? { councilLayout: input.councilLayout } : {}),
            ...(input.pdfPage !== undefined ? { pdfPage: input.pdfPage } : {}),
            ...(input.pdfZoomMode !== undefined ? { pdfZoomMode: input.pdfZoomMode } : {}),
            ...(input.pdfCustomScale !== undefined ? { pdfCustomScale: input.pdfCustomScale } : {}),
            ...(input.pdfRotation !== undefined ? { pdfRotation: input.pdfRotation } : {}),
          },
        })
        .pipe(Effect.mapError(toFailure));
      const command = next.panelCommands.at(-1);
      if (!command) {
        return yield* new OrchestratorMcpFailure({
          code: "orchestration_error",
          message: "Panel command was not recorded.",
        });
      }
      return {
        revision: next.revision,
        command,
      };
    }),
  ),
  workspace_sidebar_set: McpToolAccess.writes((input) =>
    Effect.gen(function* () {
      yield* readCaller();
      const workspace = yield* WorkspaceStateService.WorkspaceStateService;
      const next = yield* workspace
        .mutate({
          sidebarUiPatch: {
            ...(input.projectScopeKey !== undefined
              ? { projectScopeKey: input.projectScopeKey }
              : {}),
            ...(input.projectOrder !== undefined ? { projectOrder: input.projectOrder } : {}),
            ...(input.projectExpandedById !== undefined
              ? { projectExpandedById: input.projectExpandedById }
              : {}),
          },
        })
        .pipe(Effect.mapError(toFailure));
      return {
        revision: next.revision,
        sidebarUi: next.sidebarUi,
      };
    }),
  ),
  workspace_preferences_update: McpToolAccess.writesEnvironment((input) =>
    Effect.gen(function* () {
      yield* readCaller();
      const workspace = yield* WorkspaceStateService.WorkspaceStateService;
      const next = yield* workspace
        .mutate({
          clientPreferencesPatch: input.patch,
        })
        .pipe(Effect.mapError(toFailure));
      return {
        revision: next.revision,
        values: next.clientPreferences.values,
      };
    }),
  ),
  workspace_stash_manage: McpToolAccess.writes((input) =>
    Effect.gen(function* () {
      yield* readCaller();
      const workspace = yield* WorkspaceStateService.WorkspaceStateService;
      if (input.action === "list") {
        const state = yield* workspace.get();
        return {
          revision: state.revision,
          promptStash: state.promptStash,
          draftsByScope: state.draftsByScope,
        };
      }
      if (input.action === "add") {
        if (input.prompt === undefined) {
          return yield* new OrchestratorMcpFailure({
            code: "invalid_request",
            message: "action 'add' requires prompt.",
          });
        }
        const next = yield* workspace
          .mutate({
            stashAdd: {
              ...(input.entryId !== undefined ? { id: input.entryId } : {}),
              prompt: input.prompt,
            },
          })
          .pipe(Effect.mapError(toFailure));
        return {
          revision: next.revision,
          promptStash: next.promptStash,
          draftsByScope: next.draftsByScope,
        };
      }
      if (input.action === "remove") {
        if (input.entryId === undefined) {
          return yield* new OrchestratorMcpFailure({
            code: "invalid_request",
            message: "action 'remove' requires entryId.",
          });
        }
        const next = yield* workspace
          .mutate({ stashRemoveId: input.entryId })
          .pipe(Effect.mapError(toFailure));
        return {
          revision: next.revision,
          promptStash: next.promptStash,
          draftsByScope: next.draftsByScope,
        };
      }
      if (input.action === "set_draft") {
        if (input.scopeKey === undefined || input.prompt === undefined) {
          return yield* new OrchestratorMcpFailure({
            code: "invalid_request",
            message: "action 'set_draft' requires scopeKey and prompt.",
          });
        }
        const next = yield* workspace
          .mutate({ draftSet: { scopeKey: input.scopeKey, prompt: input.prompt } })
          .pipe(Effect.mapError(toFailure));
        return {
          revision: next.revision,
          promptStash: next.promptStash,
          draftsByScope: next.draftsByScope,
        };
      }
      if (input.scopeKey === undefined) {
        return yield* new OrchestratorMcpFailure({
          code: "invalid_request",
          message: "action 'clear_draft' requires scopeKey.",
        });
      }
      const next = yield* workspace
        .mutate({ draftClearScopeKey: input.scopeKey })
        .pipe(Effect.mapError(toFailure));
      return {
        revision: next.revision,
        promptStash: next.promptStash,
        draftsByScope: next.draftsByScope,
      };
    }),
  ),
});
