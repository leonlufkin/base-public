import { VAULT_LIMITS, type VaultNoteSummary } from "@t3tools/contracts";

/**
 * Pure helpers on a vault's index that the clients share: paths, the folder
 * tree a browser shows, and the ranking quick-open and `[[` completion use.
 */

const NOTE_EXTENSION = ".md";

const nameCollator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

/** Orders names the way a file browser does: case-insensitive, `2` before `10`. */
export function compareVaultNames(left: string, right: string): number {
  return nameCollator.compare(left, right) || (left < right ? -1 : left > right ? 1 : 0);
}

/** The folder a vault path lives in; empty for the vault root. */
export function vaultParentFolder(path: string): string {
  const separator = path.lastIndexOf("/");
  return separator < 0 ? "" : path.slice(0, separator);
}

/** The last segment of a vault path. */
export function vaultFileName(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1);
}

/** A note's title: its file name without the Markdown extension. */
export function vaultNoteTitle(path: string): string {
  const name = vaultFileName(path);
  return name.toLowerCase().endsWith(NOTE_EXTENSION)
    ? name.slice(0, name.length - NOTE_EXTENSION.length)
    : name;
}

/** Every folder above a path, outermost first: `a/b/c.md` gives `a`, `a/b`. */
export function vaultAncestorFolders(path: string): ReadonlyArray<string> {
  const segments = path.split("/");
  const folders: Array<string> = [];
  for (let index = 1; index < segments.length; index += 1) {
    folders.push(segments.slice(0, index).join("/"));
  }
  return folders;
}

/** The vault path of a note named `title` in `folder`. */
export function vaultNotePathIn(folder: string, title: string): string {
  const name = `${title}${NOTE_EXTENSION}`;
  return folder.length === 0 ? name : `${folder}/${name}`;
}

function hasControlCharacter(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

/**
 * Whether a string is shaped like a vault-relative note path, for input that
 * arrives from a URL or storage. The server decides what exists; this only
 * keeps a path that could never be valid from being sent or shown.
 */
export function isVaultNotePathShape(path: unknown): path is string {
  if (typeof path !== "string") return false;
  if (path.length === 0 || path.length > VAULT_LIMITS.maximumPathLength) return false;
  if (path !== path.trim() || path.startsWith("/") || path.includes("\\")) return false;
  if (hasControlCharacter(path)) return false;
  const segments = path.split("/");
  if (segments.length > VAULT_LIMITS.maximumDepth + 1) return false;
  return segments.every((segment) => segment.length > 0 && segment !== "." && segment !== "..");
}

/**
 * Why a name the user typed cannot be a note title, or null when it can. The
 * server validates again; this answers while the user is still typing.
 */
export function vaultNoteTitleProblem(title: string): string | null {
  const trimmed = title.trim();
  if (trimmed.length === 0) return "Enter a name.";
  if (trimmed.length > 200) return "The name is too long.";
  if (hasControlCharacter(trimmed) || /[\\/:*?"<>|#^[\]]/.test(trimmed)) {
    return 'A name cannot contain \\ / : * ? " < > | # ^ [ ]';
  }
  if (trimmed.startsWith(".")) return "A name cannot start with a dot.";
  return null;
}

export interface VaultTreeFolder {
  /** Vault-relative path; empty for the root. */
  readonly path: string;
  readonly name: string;
  readonly folders: ReadonlyArray<VaultTreeFolder>;
  readonly notes: ReadonlyArray<VaultNoteSummary>;
  /** Notes in this folder and every folder below it. */
  readonly noteCount: number;
}

interface MutableFolder {
  readonly path: string;
  readonly name: string;
  readonly folders: Array<MutableFolder>;
  readonly notes: Array<VaultNoteSummary>;
  noteCount: number;
}

/**
 * The folder tree of an index: folders before notes, folders by name, notes
 * by title. Folders the index lists without notes are kept, and a folder the
 * index does not list is still created when a note lives in it.
 */
export function buildVaultTree(index: {
  readonly notes: ReadonlyArray<VaultNoteSummary>;
  readonly folders: ReadonlyArray<string>;
}): VaultTreeFolder {
  const root: MutableFolder = { path: "", name: "", folders: [], notes: [], noteCount: 0 };
  const byPath = new Map<string, MutableFolder>([["", root]]);
  const ensure = (path: string): MutableFolder => {
    const existing = byPath.get(path);
    if (existing) return existing;
    const parent = ensure(vaultParentFolder(path));
    const folder: MutableFolder = {
      path,
      name: vaultFileName(path),
      folders: [],
      notes: [],
      noteCount: 0,
    };
    parent.folders.push(folder);
    byPath.set(path, folder);
    return folder;
  };
  for (const folder of index.folders) {
    if (isVaultNotePathShape(folder)) ensure(folder);
  }
  for (const note of index.notes) {
    if (isVaultNotePathShape(note.path)) ensure(vaultParentFolder(note.path)).notes.push(note);
  }
  const finish = (folder: MutableFolder): number => {
    folder.folders.sort((left, right) => compareVaultNames(left.name, right.name));
    folder.notes.sort(
      (left, right) =>
        compareVaultNames(left.title, right.title) || compareVaultNames(left.path, right.path),
    );
    let count = folder.notes.length;
    for (const child of folder.folders) count += finish(child);
    folder.noteCount = count;
    return count;
  };
  finish(root);
  return root;
}

export type VaultTreeRow =
  | {
      readonly kind: "folder";
      readonly path: string;
      readonly name: string;
      readonly depth: number;
      readonly expanded: boolean;
      readonly noteCount: number;
    }
  | {
      readonly kind: "note";
      readonly path: string;
      readonly name: string;
      readonly depth: number;
      readonly note: VaultNoteSummary;
    };

/** The rows a tree view shows, top to bottom, given which folders are open. */
export function flattenVaultTree(
  root: VaultTreeFolder,
  expanded: ReadonlySet<string>,
): ReadonlyArray<VaultTreeRow> {
  const rows: Array<VaultTreeRow> = [];
  const visit = (folder: VaultTreeFolder, depth: number) => {
    for (const child of folder.folders) {
      const isExpanded = expanded.has(child.path);
      rows.push({
        kind: "folder",
        path: child.path,
        name: child.name,
        depth,
        expanded: isExpanded,
        noteCount: child.noteCount,
      });
      if (isExpanded) visit(child, depth + 1);
    }
    for (const note of folder.notes) {
      rows.push({ kind: "note", path: note.path, name: note.title, depth, note });
    }
  };
  visit(root, 0);
  return rows;
}

function isSubsequence(needle: string, haystack: string): boolean {
  let position = 0;
  for (const character of needle) {
    position = haystack.indexOf(character, position);
    if (position < 0) return false;
    position += character.length;
  }
  return true;
}

function titleMatchRank(query: string, title: string, path: string): number | null {
  if (title === query) return 0;
  if (title.startsWith(query)) return 1;
  const wordStart = title.indexOf(query);
  if (wordStart > 0 && /[\s\-_.,/()[\]]/.test(title.charAt(wordStart - 1))) return 2;
  if (wordStart >= 0) return 3;
  if (path.includes(query)) return 4;
  return isSubsequence(query, title) ? 5 : null;
}

/**
 * Notes matching what the user typed, best first, for quick-open and `[[`
 * completion. An exact title beats a prefix, a prefix beats a word start, then
 * anywhere in the title, anywhere in the path, and last the letters in order.
 * With nothing typed, the most recently changed notes come first.
 */
export function rankVaultNotes(
  query: string,
  notes: ReadonlyArray<VaultNoteSummary>,
  limit: number,
): ReadonlyArray<VaultNoteSummary> {
  const needle = query.trim().toLowerCase().slice(0, 256);
  if (limit <= 0) return [];
  if (needle.length === 0) {
    // `.sort()` on a copy, not `.toSorted()`: this also runs on Hermes.
    return [...notes]
      .sort(
        (left, right) =>
          (right.modifiedAt ?? "").localeCompare(left.modifiedAt ?? "") ||
          compareVaultNames(left.title, right.title),
      )
      .slice(0, limit);
  }
  const ranked: Array<{ readonly note: VaultNoteSummary; readonly rank: number }> = [];
  for (const note of notes) {
    const rank = titleMatchRank(needle, note.title.toLowerCase(), note.path.toLowerCase());
    if (rank !== null) ranked.push({ note, rank });
  }
  return ranked
    .sort(
      (left, right) =>
        left.rank - right.rank ||
        left.note.title.length - right.note.title.length ||
        compareVaultNames(left.note.title, right.note.title) ||
        compareVaultNames(left.note.path, right.note.path),
    )
    .slice(0, limit)
    .map((entry) => entry.note);
}
