import { VAULT_LIMITS, type ProjectEntry, type VaultIndex } from "@t3tools/contracts";

const NOTE_EXTENSION = ".md";
const TITLE_MAX_LENGTH = 200;
// Characters no desktop file system accepts in a name, plus the ones Obsidian
// refuses because they have meaning inside a link.
const INVALID_TITLE_CHARACTERS = /[\\/:*?"<>|#^[\]\u0000-\u001f]/;

/**
 * Whether a string is a vault-relative POSIX path that stays inside the vault:
 * no leading slash, no backslash, no empty, `.` or `..` segment.
 */
export function isSafeVaultPath(path: string): boolean {
  if (path.length === 0 || path.length > VAULT_LIMITS.maximumPathLength) return false;
  if (path.includes("\\") || /[\u0000-\u001f]/.test(path)) return false;
  return path
    .split("/")
    .every((segment) => segment.length > 0 && segment !== "." && segment !== "..");
}

/** The folder holding a note; empty for the vault root. */
export function vaultFolderOf(path: string): string {
  const separator = path.lastIndexOf("/");
  return separator < 0 ? "" : path.slice(0, separator);
}

export function vaultFileName(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1);
}

/** A note's title: its file name without the Markdown extension. */
export function vaultNoteTitle(path: string): string {
  const name = vaultFileName(path);
  return name.toLowerCase().endsWith(NOTE_EXTENSION) ? name.slice(0, -NOTE_EXTENSION.length) : name;
}

export function isVaultNotePath(path: string): boolean {
  return path.toLowerCase().endsWith(NOTE_EXTENSION);
}

/** The title as a file name can carry it, or null when it cannot name a note. */
export function validVaultNoteTitle(title: string): string | null {
  const trimmed = title.trim();
  if (trimmed.length === 0 || trimmed.length > TITLE_MAX_LENGTH) return null;
  if (INVALID_TITLE_CHARACTERS.test(trimmed) || trimmed.startsWith(".")) return null;
  return trimmed;
}

/** Where a note lands when it is renamed in place; null when the title cannot name a file. */
export function vaultRenamedPath(path: string, title: string): string | null {
  const valid = validVaultNoteTitle(title);
  if (valid === null) return null;
  const folder = vaultFolderOf(path);
  const renamed = `${folder.length > 0 ? `${folder}/` : ""}${valid}${NOTE_EXTENSION}`;
  return isSafeVaultPath(renamed) ? renamed : null;
}

/**
 * Title of the note that keeps an edit the environment refused. The minute
 * is part of it so a second conflict on the same note gets its own file.
 */
export function vaultConflictCopyTitle(title: string, now: Date): string {
  const stamp = now.toISOString().slice(0, 16).replace("T", " ").replace(":", "");
  return `${title.slice(0, TITLE_MAX_LENGTH - 32)} (conflict ${stamp})`;
}

/**
 * Resolves a link or image destination against the note that contains it. A
 * leading slash starts at the vault root. Null when it leaves the vault.
 */
export function resolveVaultRelativePath(notePath: string, destination: string): string | null {
  const normalized = destination.replaceAll("\\", "/");
  const segments = normalized.startsWith("/") ? [] : vaultFolderOf(notePath).split("/");
  for (const segment of normalized.split("/")) {
    if (segment.length === 0 || segment === ".") continue;
    if (segment === "..") {
      if (segments.filter((existing) => existing.length > 0).length === 0) return null;
      segments.pop();
      continue;
    }
    segments.push(segment);
  }
  const resolved = segments.filter((segment) => segment.length > 0).join("/");
  return isSafeVaultPath(resolved) ? resolved : null;
}

/**
 * The vault as entries the file tree draws: every folder, including empty
 * ones, and every note. Paths that would leave the vault are dropped.
 */
export function vaultTreeEntries(
  index: Pick<VaultIndex, "notes" | "folders">,
): ReadonlyArray<ProjectEntry> {
  const entries: ProjectEntry[] = [];
  for (const folder of index.folders) {
    if (entries.length === VAULT_LIMITS.maximumEntries) return entries;
    if (isSafeVaultPath(folder)) entries.push({ path: folder, kind: "directory" });
  }
  for (const note of index.notes) {
    if (entries.length === VAULT_LIMITS.maximumEntries) return entries;
    if (isSafeVaultPath(note.path)) entries.push({ path: note.path, kind: "file" });
  }
  return entries;
}

/** Every folder the entries imply. The index holds the whole vault, so all of them are loaded. */
export function vaultDirectoryPaths(entries: ReadonlyArray<ProjectEntry>): ReadonlySet<string> {
  const directories = new Set<string>();
  for (const entry of entries) {
    const parts = entry.path.split("/");
    const depth = entry.kind === "directory" ? parts.length : parts.length - 1;
    for (let length = 1; length <= depth; length += 1) {
      directories.add(parts.slice(0, length).join("/"));
    }
  }
  return directories;
}
