import {
  APERTURE_LAB_RUN_LIMIT,
  ApertureLabRun,
  type ApertureConnectionError,
  type ApertureLabRunsResult,
  type ApertureSettings,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import type * as HttpClientResponse from "effect/http/HttpClientResponse";

const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;

const badResponse = (message: string): ApertureConnectionError => ({
  _tag: "ApertureConnectionError",
  code: "bad_response",
  message,
});

interface LabTarget {
  readonly origin: string;
  readonly path: string;
  readonly entity: string;
  readonly project: string;
}

export function labTarget(
  settings: ApertureSettings,
): Effect.Effect<LabTarget, ApertureConnectionError> {
  if (!settings.labEnabled) {
    return Effect.fail({
      _tag: "ApertureConnectionError",
      code: "forbidden",
      message: "Aperture Lab is disabled.",
    });
  }
  const { defaultEntity: entity, defaultProject: project } = settings;
  // Reject ambiguous path segments rather than allowing a proxy to interpret an encoded slash,
  // a double-encoded escape, or the URL constructor's special handling of dot segments.
  if (
    [entity, project].some(
      (value) =>
        value.length === 0 ||
        value.length > 256 ||
        value === "." ||
        value === ".." ||
        /[/\\%?#\p{Cc}]/u.test(value),
    )
  ) {
    return Effect.fail(badResponse("Configure a valid Aperture entity and project for Lab."));
  }
  return Effect.try({
    try: () => {
      const url = new URL(settings.apiUrl);
      const loopbackHttp =
        url.protocol === "http:" &&
        (url.hostname === "localhost" || url.hostname === "127.0.0.1" || url.hostname === "[::1]");
      if (
        (url.protocol !== "https:" && !loopbackHttp) ||
        url.username ||
        url.password ||
        url.pathname !== "/" ||
        url.search ||
        url.hash
      ) {
        throw new Error("Invalid API origin.");
      }
      return {
        origin: url.origin,
        entity,
        project,
        path: `/api/v1/entities/${encodeURIComponent(entity)}/projects/${encodeURIComponent(project)}/runs?limit=${APERTURE_LAB_RUN_LIMIT}`,
      };
    },
    catch: () =>
      badResponse("Configure an HTTPS Aperture API origin (HTTP is allowed only on loopback)."),
  });
}

// Zyphra/aperture crates/aperture-protocol/src/run.rs: the GET route returns RunListResponse
// containing RunDto (run_id, not the query API's id). Never project config, summary or metadata.
const decodePage = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Struct({
      runs: Schema.Array(
        Schema.Struct({
          entity: Schema.String,
          project: Schema.String,
          run_id: ApertureLabRun.fields.id,
          name: ApertureLabRun.fields.name,
          state: ApertureLabRun.fields.state,
        }),
      ).check(Schema.isMaxLength(APERTURE_LAB_RUN_LIMIT)),
    }),
  ),
);

export function readLabPage(
  { entity, project }: LabTarget,
  response: HttpClientResponse.HttpClientResponse,
): Effect.Effect<ApertureLabRunsResult, ApertureConnectionError> {
  return Effect.gen(function* () {
    if (response.status !== 200) {
      return yield* Effect.fail(badResponse(`Aperture returned HTTP ${response.status}.`));
    }
    const tooLarge = badResponse("The Aperture run list exceeds the size limit.");
    if (Number(response.headers["content-length"]) > MAX_RESPONSE_BYTES) {
      return yield* Effect.fail(tooLarge);
    }
    const invalid = badResponse("Aperture returned an invalid run list.");
    const decoder = new TextDecoder("utf-8", { fatal: true });
    let bytes = 0;
    let text = "";
    yield* response.stream.pipe(
      Stream.mapError(() => invalid),
      Stream.runForEach((chunk) => {
        bytes += chunk.byteLength;
        if (bytes > MAX_RESPONSE_BYTES) return Effect.fail(tooLarge);
        return Effect.try({
          try: () => {
            text += decoder.decode(chunk, { stream: true });
          },
          catch: () => invalid,
        });
      }),
    );
    const tail = yield* Effect.try({ try: () => decoder.decode(), catch: () => invalid });
    const page = yield* decodePage(text + tail).pipe(Effect.mapError(() => invalid));
    const runs = [];
    for (const row of page.runs) {
      if (row.entity !== entity || row.project !== project) return yield* Effect.fail(invalid);
      runs.push({ id: row.run_id, name: row.name, state: row.state });
    }
    return { entity, project, runs };
  });
}
