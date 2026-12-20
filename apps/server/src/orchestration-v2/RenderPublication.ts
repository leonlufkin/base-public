import { type ProviderInstanceId, type ThreadId, TurnItemId } from "@t3tools/contracts";
import type { ApertureEmbedReference } from "@t3tools/shared/apertureEmbed";
import type { HtmlRenderReference } from "@t3tools/shared/htmlRender";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

import * as EventSink from "./EventSink.ts";
import * as IdAllocator from "./IdAllocator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";

export class RenderPublicationError extends Schema.TaggedError<RenderPublicationError>()(
  "RenderPublicationError",
  {
    reason: Schema.Literals(["read", "inactive", "write"]),
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message() {
    switch (this.reason) {
      case "read":
        return "Could not read the render's calling run.";
      case "inactive":
        return "The render's calling attempt is not running; the render was not published.";
      case "write":
        return "Could not publish the render to the thread.";
    }
  }
}

type RenderOutput =
  | { readonly htmlRender: HtmlRenderReference }
  | { readonly apertureEmbed: ApertureEmbedReference };

type Publish = (output: RenderOutput) => Effect.Effect<void, RenderPublicationError>;

export class RenderPublication extends Context.Service<
  RenderPublication,
  {
    /** Capture before measurement or attachment I/O, not when the reference is ready. */
    readonly capture: (caller: {
      readonly threadId: ThreadId;
      readonly providerInstanceId: ProviderInstanceId;
    }) => Effect.Effect<Publish, RenderPublicationError>;
  }
>()("t3/orchestration-v2/RenderPublication") {}

export const layer = Layer.effect(
  RenderPublication,
  Effect.gen(function* () {
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const sink = yield* EventSink.EventSinkV2;
    const ids = yield* IdAllocator.IdAllocatorV2;
    return RenderPublication.of({
      capture: Effect.fn("RenderPublication.capture")(function* ({ threadId, providerInstanceId }) {
        const { run, providerThread, providerTurn } = yield* projections
          .getRunningTurnContext(threadId)
          .pipe(Effect.mapError((cause) => new RenderPublicationError({ reason: "read", cause })));
        const activeAttemptId = run?.activeAttemptId;
        if (run?.providerInstanceId !== providerInstanceId || activeAttemptId == null) {
          return yield* new RenderPublicationError({ reason: "inactive" });
        }
        const startedAt = yield* DateTime.now;
        const publish: Publish = Effect.fn("RenderPublication.publish")(
          function* (output: RenderOutput) {
            const toolName =
              "htmlRender" in output
                ? "t3-code.html_render"
                : `t3-code.aperture_${output.apertureEmbed.kind}_render`;
            const reference = "htmlRender" in output ? output.htmlRender : output.apertureEmbed;
            const id = yield* ids.allocate.event({ threadId });
            const completedAt = yield* DateTime.now;
            const result = yield* sink.writeIfRunCurrent({
              threadId,
              runId: run.id,
              activeAttemptId,
              expectedStatus: "running",
              events: [
                {
                  id,
                  type: "turn-item.updated",
                  threadId,
                  runId: run.id,
                  ...(run.rootNodeId === null ? {} : { nodeId: run.rootNodeId }),
                  ...(providerThread === undefined ? {} : { driver: providerThread.driver }),
                  providerInstanceId,
                  occurredAt: completedAt,
                  payload: {
                    id: TurnItemId.make(`render:${id}`),
                    type: "dynamic_tool",
                    threadId,
                    runId: run.id,
                    nodeId: run.rootNodeId,
                    providerThreadId: run.providerThreadId,
                    providerTurnId: providerTurn?.id ?? null,
                    nativeItemRef: null,
                    parentItemId: null,
                    // EventSink assigns the durable position within the run at commit.
                    ordinal: 0,
                    status: "completed",
                    title: reference.title,
                    toolName,
                    input: null,
                    output,
                    startedAt,
                    completedAt,
                    updatedAt: completedAt,
                  },
                },
              ],
            });
            if (!result.committed) {
              return yield* new RenderPublicationError({ reason: "inactive" });
            }
          },
          Effect.mapError((cause) =>
            cause._tag === "RenderPublicationError"
              ? cause
              : new RenderPublicationError({ reason: "write", cause }),
          ),
        );
        return publish;
      }),
    });
  }),
);
