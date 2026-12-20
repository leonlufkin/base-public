import type { VaultErrorCode } from "@t3tools/contracts";
import * as Cause from "effect/Cause";

const MESSAGE_LIMIT = 300;
const REVISION = /^[0-9a-f]{64}$/;

export interface VaultFailure {
  /** The vault's own reason, null for a failure of another kind (no connection, no permission). */
  readonly code: VaultErrorCode | null;
  readonly message: string;
  /** The file's revision now, when a `conflict` says. */
  readonly currentRevision: string | null;
}

const FALLBACK_MESSAGE: Partial<Record<VaultErrorCode, string>> = {
  not_a_vault: "This project is no longer a vault.",
  not_found: "The note no longer exists.",
  already_exists: "A note with that name already exists.",
  conflict: "The note changed since it was opened.",
  invalid_name: "That name cannot be used for a note.",
  invalid_path: "That path is outside the vault.",
  too_large: "The note is too large.",
  not_utf8: "The file is not text.",
};

/** Reads why a vault command failed out of its result. */
export function vaultFailure(result: { readonly cause: Cause.Cause<unknown> }): VaultFailure {
  const error = Cause.squash(result.cause);
  const record =
    typeof error === "object" && error !== null ? (error as Record<string, unknown>) : null;
  const code =
    record !== null && record._tag === "VaultError" && typeof record.code === "string"
      ? (record.code as VaultErrorCode)
      : null;
  const message =
    record !== null && typeof record.message === "string" ? record.message.trim() : "";
  return {
    code,
    message:
      message.length > 0
        ? message.slice(0, MESSAGE_LIMIT)
        : ((code === null ? undefined : FALLBACK_MESSAGE[code]) ??
          "The environment could not complete the request."),
    currentRevision:
      record !== null &&
      typeof record.currentRevision === "string" &&
      REVISION.test(record.currentRevision)
        ? record.currentRevision
        : null,
  };
}
