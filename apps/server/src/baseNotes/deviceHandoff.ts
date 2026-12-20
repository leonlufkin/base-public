import { NOTE_LIMITS, NOTE_MAXIMUM_REVISION, NoteHandoffId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { utf8ByteLength } from "./noteRules.ts";

/**
 * The handoff request the Swift note editor sends
 * (`POST …/v1/notes/{id}/handoff`). It names a target the way the Base daemon
 * did: a session, or an agent to start in a directory. `NotesService` turns
 * that into a thread or a project.
 */

const MAXIMUM_LABEL_BYTES = 200;
const MAXIMUM_SESSION_BYTES = 256;
const MAXIMUM_DIRECTORY_BYTES = 4096;

export const NotesDeviceAgent = Schema.Literals(["omp", "claude", "codex"]);
export type NotesDeviceAgent = typeof NotesDeviceAgent.Type;

export const NotesDeviceHandoffCreate = Schema.Struct({
  name: Schema.String,
  agent: NotesDeviceAgent,
  dir: Schema.String,
  /** Empty asks for the agent's default model. */
  model: Schema.String.pipe(Schema.withDecodingDefault(Effect.succeed(""))),
});
export type NotesDeviceHandoffCreate = typeof NotesDeviceHandoffCreate.Type;

export const NotesDeviceHandoffRequest = Schema.Struct({
  id: NoteHandoffId,
  revision: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: NOTE_MAXIMUM_REVISION })),
  instruction: Schema.String.pipe(Schema.withDecodingDefault(Effect.succeed(""))),
  target: Schema.Struct({
    session: Schema.optionalKey(Schema.String),
    create: Schema.optionalKey(Schema.NullOr(NotesDeviceHandoffCreate)),
  }),
});
export type NotesDeviceHandoffRequest = typeof NotesDeviceHandoffRequest.Type;

// C0, DEL and C1 controls, which no one-line label carries.
// oxlint-disable-next-line no-control-regex -- the pattern exists to find control characters
const CONTROL_CHARACTER = /[\u0000-\u001f\u007f-\u009f]/;

function isLabel(value: string, maximumBytes: number): boolean {
  return (
    value.trim().length > 0 &&
    utf8ByteLength(value) <= maximumBytes &&
    !CONTROL_CHARACTER.test(value) &&
    !value.includes("/")
  );
}

/** The session or the agent to start, whichever the request names; null when it names both or neither. */
export function deviceHandoffTarget(
  request: NotesDeviceHandoffRequest,
):
  | { readonly type: "session"; readonly session: string }
  | { readonly type: "create"; readonly create: NotesDeviceHandoffCreate }
  | null {
  const session = request.target.session ?? "";
  const create = request.target.create ?? null;
  if ((session.length === 0) === (create === null)) return null;
  return create === null ? { type: "session", session } : { type: "create", create };
}

/** The first rule of the daemon's handoff contract the request breaks, or null. */
export function findDeviceHandoffProblem(request: NotesDeviceHandoffRequest): string | null {
  if (utf8ByteLength(request.instruction) > NOTE_LIMITS.maximumInstructionBytes) {
    return "instruction: exceeds 16 KiB";
  }
  const target = deviceHandoffTarget(request);
  if (target === null) return "target: must name either a session or a session to create";
  if (target.type === "session") {
    return isLabel(target.session, MAXIMUM_SESSION_BYTES)
      ? null
      : "target.session: must be a chat id or name";
  }
  const { create } = target;
  if (!isLabel(create.name, MAXIMUM_LABEL_BYTES)) {
    return "target.create.name: must be a one-line name without slashes";
  }
  const directory = create.dir.trim();
  if (
    !(directory.startsWith("/") || directory === "~" || directory.startsWith("~/")) ||
    utf8ByteLength(directory) > MAXIMUM_DIRECTORY_BYTES ||
    CONTROL_CHARACTER.test(directory)
  ) {
    return "target.create.dir: must be absolute";
  }
  // Trimmed first, as the launch trims it: the name checked is the name the provider gets.
  const model = create.model.trim();
  if (
    model.length > 0 &&
    (!isLabel(model.replaceAll("/", ""), MAXIMUM_LABEL_BYTES) || model.startsWith("-"))
  ) {
    return "target.create.model: is not a model name";
  }
  return null;
}
