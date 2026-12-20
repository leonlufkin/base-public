import * as Schema from "effect/Schema";

import {
  IsoDateTime,
  NonNegativeInt,
  PositiveInt,
  ProjectId,
  TrimmedNonEmptyString,
  TrimmedString,
} from "./baseSchemas.ts";

/**
 * Vault: a project the owner keeps Markdown notes in (an Obsidian vault).
 *
 * A vault is an ordinary project that the environment's `vaultProjectIds`
 * setting names, so threads, file mentions and asset URLs work in it like in
 * any other project. These contracts add what Markdown notes need on top of
 * project files: an index of notes and tasks, wiki-link resolution, backlinks,
 * and writes that refuse to overwrite a change made elsewhere.
 */

/** Bounds on one scan of a vault. A vault past a bound is indexed up to it and says so. */
export const VAULT_LIMITS = {
  maximumNoteBytes: 1024 * 1024,
  maximumScanBytes: 32 * 1024 * 1024,
  maximumEntries: 20_000,
  maximumNotes: 5_000,
  maximumTasks: 20_000,
  maximumDepth: 32,
  maximumSearchResults: 200,
  maximumBacklinks: 500,
  maximumPathLength: 512,
} as const;

/** Vault-relative POSIX path of a Markdown file, such as `ideas/free energy.md`. */
export const VaultNotePath = TrimmedNonEmptyString.check(
  Schema.isMaxLength(VAULT_LIMITS.maximumPathLength),
);
export type VaultNotePath = typeof VaultNotePath.Type;

/** SHA-256 of a file's exact bytes as lowercase hex. */
const VaultRevision = Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/));

export const VaultNoteSummary = Schema.Struct({
  path: VaultNotePath,
  /** The file name without its extension. */
  title: Schema.String,
  modifiedAt: Schema.NullOr(IsoDateTime),
  sizeBytes: NonNegativeInt,
});
export type VaultNoteSummary = typeof VaultNoteSummary.Type;

/** A Markdown checkbox line. */
export const VaultTask = Schema.Struct({
  path: VaultNotePath,
  noteTitle: Schema.String,
  /** One-based source line. */
  line: PositiveInt,
  text: Schema.String,
  completed: Schema.Boolean,
  /** Revision of the file the line was read from. */
  revision: VaultRevision,
});
export type VaultTask = typeof VaultTask.Type;

export const VaultIndex = Schema.Struct({
  projectId: ProjectId,
  /** Absolute path of the vault on the environment's host. */
  root: Schema.String,
  notes: Schema.Array(VaultNoteSummary),
  /** Vault-relative folders, including ones that hold no notes. */
  folders: Schema.Array(Schema.String),
  tasks: Schema.Array(VaultTask),
  /** Bounded explanations for files that were skipped. */
  warnings: Schema.Array(Schema.String),
  /** True when a scan bound cut the index short. */
  truncated: Schema.Boolean,
});
export type VaultIndex = typeof VaultIndex.Type;

export const VaultIndexInput = Schema.Struct({ projectId: ProjectId });
export type VaultIndexInput = typeof VaultIndexInput.Type;

/** A `[[wiki link]]` or relative Markdown link found in a note. */
export const VaultLink = Schema.Struct({
  /** The link target as written. */
  target: Schema.String,
  /** The note it resolves to, null when no note matches. */
  path: Schema.NullOr(VaultNotePath),
  line: PositiveInt,
});
export type VaultLink = typeof VaultLink.Type;

/** A line in another note that links to this one. */
export const VaultBacklink = Schema.Struct({
  path: VaultNotePath,
  title: Schema.String,
  line: PositiveInt,
  excerpt: Schema.String,
});
export type VaultBacklink = typeof VaultBacklink.Type;

export const VaultDocument = Schema.Struct({
  note: VaultNoteSummary,
  text: Schema.String,
  revision: VaultRevision,
  links: Schema.Array(VaultLink),
  backlinks: Schema.Array(VaultBacklink),
});
export type VaultDocument = typeof VaultDocument.Type;

export const VaultReadNoteInput = Schema.Struct({ projectId: ProjectId, path: VaultNotePath });
export type VaultReadNoteInput = typeof VaultReadNoteInput.Type;

export const VaultWriteNoteInput = Schema.Struct({
  projectId: ProjectId,
  path: VaultNotePath,
  text: Schema.String,
  /** Revision of the file this text was edited from. The write is refused
      when the file now has another. Null creates the file and is refused when
      it exists. */
  baseRevision: Schema.NullOr(VaultRevision),
});
export type VaultWriteNoteInput = typeof VaultWriteNoteInput.Type;

export const VaultCreateNoteInput = Schema.Struct({
  projectId: ProjectId,
  /** Vault-relative folder; empty is the vault root. */
  folder: TrimmedString,
  /** File name without extension. */
  title: TrimmedNonEmptyString,
  text: Schema.optionalKey(Schema.String),
});
export type VaultCreateNoteInput = typeof VaultCreateNoteInput.Type;

export const VaultRenameNoteInput = Schema.Struct({
  projectId: ProjectId,
  path: VaultNotePath,
  newPath: VaultNotePath,
});
export type VaultRenameNoteInput = typeof VaultRenameNoteInput.Type;

export const VaultDeleteNoteInput = Schema.Struct({
  projectId: ProjectId,
  path: VaultNotePath,
  /** Refused when the file now has another revision. */
  revision: VaultRevision,
});
export type VaultDeleteNoteInput = typeof VaultDeleteNoteInput.Type;

export const VaultDeleteNoteResult = Schema.Struct({
  /** Vault-relative path the file was moved to, inside the vault's `.trash`. */
  trashedPath: Schema.String,
});
export type VaultDeleteNoteResult = typeof VaultDeleteNoteResult.Type;

export const VaultSearchInput = Schema.Struct({
  projectId: ProjectId,
  query: TrimmedNonEmptyString.check(Schema.isMaxLength(256)),
  limit: Schema.optionalKey(
    PositiveInt.check(Schema.isLessThanOrEqualTo(VAULT_LIMITS.maximumSearchResults)),
  ),
});
export type VaultSearchInput = typeof VaultSearchInput.Type;

export const VaultSearchMatch = Schema.Struct({
  path: VaultNotePath,
  title: Schema.String,
  /** One-based line of the match; null when only the title matched. */
  line: Schema.NullOr(PositiveInt),
  excerpt: Schema.String,
});
export type VaultSearchMatch = typeof VaultSearchMatch.Type;

export const VaultSearchResult = Schema.Struct({
  matches: Schema.Array(VaultSearchMatch),
  truncated: Schema.Boolean,
});
export type VaultSearchResult = typeof VaultSearchResult.Type;

export const VaultSetTaskInput = Schema.Struct({
  projectId: ProjectId,
  path: VaultNotePath,
  line: PositiveInt,
  completed: Schema.Boolean,
  /** Revision of the file the task was read from. */
  revision: VaultRevision,
});
export type VaultSetTaskInput = typeof VaultSetTaskInput.Type;

export const VaultErrorCode = Schema.Literals([
  /** The project is not one of the environment's vaults. */
  "not_a_vault",
  "invalid_path",
  "invalid_name",
  "not_found",
  "already_exists",
  /** The file changed since the revision the caller edited from. */
  "conflict",
  "not_utf8",
  "too_large",
  "unavailable",
]);
export type VaultErrorCode = typeof VaultErrorCode.Type;

export class VaultError extends Schema.TaggedError<VaultError>()("VaultError", {
  code: VaultErrorCode,
  message: Schema.String,
  /** Vault-relative path the failure is about, when there is one. */
  path: Schema.optional(Schema.String),
  /** The file's current revision, for `conflict`. */
  currentRevision: Schema.optional(Schema.String),
  cause: Schema.optional(Schema.Defect()),
}) {}
