import { EnvironmentId, NoteId, ProjectId, ThreadId } from "@t3tools/contracts";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

const ID_MAX_LENGTH = 256;

const decodeEnvironmentId = Schema.decodeUnknownOption(EnvironmentId);
const decodeProjectId = Schema.decodeUnknownOption(ProjectId);
const decodeThreadId = Schema.decodeUnknownOption(ThreadId);
const decodeNoteId = Schema.decodeUnknownOption(NoteId);

function boundedString(value: unknown): string | null {
  const first: unknown = Array.isArray(value) ? value[0] : value;
  return typeof first === "string" && first.length > 0 && first.length <= ID_MAX_LENGTH
    ? first
    : null;
}

/**
 * Identifiers that arrive from outside the app's own state: a deep link's
 * route params, or an event from a native view. Each returns null for anything
 * that is not a well-formed id, so a caller never sends one on or builds a URL
 * from it.
 */
export function parseEnvironmentId(value: unknown): EnvironmentId | null {
  return Option.getOrNull(decodeEnvironmentId(boundedString(value)));
}

export function parseProjectId(value: unknown): ProjectId | null {
  return Option.getOrNull(decodeProjectId(boundedString(value)));
}

export function parseThreadId(value: unknown): ThreadId | null {
  return Option.getOrNull(decodeThreadId(boundedString(value)));
}

/** Note ids are lowercase UUIDs; nothing else becomes part of a blob URL. */
export function parseNoteId(value: unknown): NoteId | null {
  return Option.getOrNull(decodeNoteId(boundedString(value)));
}
