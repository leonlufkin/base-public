import {
  EnvironmentId,
  OrchestrationV2ShellSnapshotJson,
  OrchestrationV2ThreadDetailSnapshot,
  OrchestrationV2ThreadProjectionJson,
  ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

// v4 partial thread caches could save a cursor past a dropped conversation row.
export const ORCHESTRATION_CACHE_SCHEMA_VERSION = 5 as const;
const readableCacheVersion = Schema.Literals([4, ORCHESTRATION_CACHE_SCHEMA_VERSION]);

export const StoredOrchestrationShellSnapshot = Schema.Struct({
  schemaVersion: readableCacheVersion,
  environmentId: EnvironmentId,
  snapshot: OrchestrationV2ShellSnapshotJson,
});

export const StoredOrchestrationThreadSnapshot = Schema.Struct({
  schemaVersion: readableCacheVersion,
  environmentId: EnvironmentId,
  threadId: ThreadId,
  snapshot: OrchestrationV2ThreadDetailSnapshot.mapFields((fields) => ({
    ...fields,
    projection: OrchestrationV2ThreadProjectionJson,
  })),
}).check(
  Schema.makeFilter(
    ({ schemaVersion, snapshot }) =>
      schemaVersion !== 4 || (!snapshot.hasMoreHistory && snapshot.historyCursor == null),
  ),
);

/** Invalid orchestration caches are disposable and must never block live synchronization. */
export function decodeOrDiscardOrchestrationCache<A, E, R, E2, R2>(
  decode: Effect.Effect<Option.Option<A>, E, R>,
  discard: Effect.Effect<void, E2, R2>,
) {
  return decode.pipe(Effect.catch(() => discard.pipe(Effect.as(Option.none<A>()))));
}
