import { CouncilSession } from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import { writeFileStringAtomically } from "../atomicWrite.ts";

const CouncilStoreFile = Schema.Struct({
  version: Schema.Literal(1),
  councils: Schema.Array(CouncilSession),
});

const CouncilStoreJson = Schema.fromJsonString(CouncilStoreFile);
const decodeUnknownJson = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown));
const decodeStoreUnknown = Schema.decodeUnknownEffect(CouncilStoreFile);
const encodeStoreJson = Schema.encodeSync(CouncilStoreJson);

export const COUNCIL_STORE_FILE_NAME = "councils.json";

export interface CouncilStore {
  readonly load: Effect.Effect<ReadonlyArray<CouncilSession>>;
  readonly save: (councils: ReadonlyArray<CouncilSession>) => Effect.Effect<void>;
}

/**
 * Backfills fields added in later Council versions (parentThreadId,
 * consolidation tracking, and settlement tracking) so existing `councils.json`
 * files upgrade smoothly without losing persisted sessions.
 */
function normalizeLegacyStorePayload(parsed: unknown): unknown {
  if (!parsed || typeof parsed !== "object") return parsed;
  const record = parsed as Record<string, unknown>;
  if (!Array.isArray(record.councils)) return parsed;
  return {
    ...record,
    councils: record.councils.map((entry) => {
      if (!entry || typeof entry !== "object") return entry;
      const council = entry as Record<string, unknown>;
      return {
        parentThreadId: null,
        consolidationTriggeredAt: null,
        consolidationMessageId: null,
        consolidationError: null,
        settledAt: null,
        ...council,
      };
    }),
  };
}

/**
 * Atomic JSON file store for Council sessions under `stateDir/councils.json`.
 * Kept separate from upstream's SQLite migration ledger so Base fork updates
 * never contend for upstream migration IDs.
 */
export const makeCouncilStore = Effect.fn("CouncilStore.make")(function* (stateDir: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const filePath = path.join(stateDir, COUNCIL_STORE_FILE_NAME);

  const load: Effect.Effect<ReadonlyArray<CouncilSession>> = Effect.gen(function* () {
    const exists = yield* fs.exists(filePath).pipe(Effect.orElseSucceed(() => false));
    if (!exists) return [];
    const raw = yield* fs.readFileString(filePath).pipe(Effect.orElseSucceed(() => ""));
    if (!raw.trim()) return [];
    return yield* decodeUnknownJson(raw).pipe(
      Effect.map(normalizeLegacyStorePayload),
      Effect.flatMap((normalized) => decodeStoreUnknown(normalized)),
      Effect.map((parsed) => parsed.councils),
      Effect.catchCause((cause) =>
        Effect.gen(function* () {
          const nowMs = yield* Clock.currentTimeMillis;
          const backupPath = path.join(stateDir, `councils.corrupt-${nowMs}.json`);
          yield* fs.writeFileString(backupPath, raw).pipe(Effect.ignore);
          yield* Effect.logWarning(
            "Failed to decode councils.json; backed up corrupt file and starting with empty council list",
            {
              filePath,
              backupPath,
              cause,
            },
          );
          return [] as ReadonlyArray<CouncilSession>;
        }),
      ),
    );
  });

  const save = (councils: ReadonlyArray<CouncilSession>): Effect.Effect<void> =>
    Effect.gen(function* () {
      yield* fs.makeDirectory(stateDir, { recursive: true }).pipe(Effect.ignore);
      const serialized = encodeStoreJson({ version: 1, councils });
      yield* writeFileStringAtomically({
        filePath,
        contents: `${serialized}\n`,
      }).pipe(
        Effect.provideService(FileSystem.FileSystem, fs),
        Effect.provideService(Path.Path, path),
        Effect.catchCause((cause) =>
          Effect.logWarning("Failed to persist councils.json", { filePath, cause }),
        ),
      );
    });

  return { load, save } satisfies CouncilStore;
});
