import type { VaultNoteSummary } from "@t3tools/contracts";

import { compareVaultNames, vaultParentFolder } from "./vaultTree.ts";

/**
 * Links between vault notes as the owner writes them: `[[wiki links]]` and
 * relative Markdown links. The server resolves the links of a saved note;
 * these helpers answer for text that is still being edited.
 */

/** Longest `[[…]]` body or link destination read; anything longer is prose. */
const MAXIMUM_LINK_LENGTH = 512;
/** How far around the cursor a link is looked for on a very long line. */
const LINK_SCAN_WINDOW = 2048;

const NOTE_EXTENSION_PATTERN = /\.md$/i;
const SCHEME_PATTERN = /^[A-Za-z][A-Za-z0-9+.-]*:/;

export interface VaultWikiLinkParts {
  /** The note named, without heading or alias. Empty for `[[#Heading]]`. */
  readonly target: string;
  /** Heading or `^block` after `#`, null when absent. */
  readonly heading: string | null;
  readonly alias: string | null;
}

/** Splits the inside of `[[Note#Heading|Alias]]`. A table-escaped `\|` also separates the alias. */
export function parseVaultWikiLinkBody(body: string): VaultWikiLinkParts {
  const bar = body.indexOf("|");
  const destination = (
    bar < 0 ? body : body.slice(0, body.charAt(bar - 1) === "\\" ? bar - 1 : bar)
  ).trim();
  const aliasText = bar < 0 ? "" : body.slice(bar + 1).trim();
  const hash = destination.indexOf("#");
  const headingText = hash < 0 ? "" : destination.slice(hash + 1).trim();
  return {
    target: (hash < 0 ? destination : destination.slice(0, hash)).trim(),
    heading: headingText.length === 0 ? null : headingText,
    alias: aliasText.length === 0 ? null : aliasText,
  };
}

/** What a reader sees for a wiki link: its alias, else the note and heading it names. */
export function vaultWikiLinkLabel(parts: VaultWikiLinkParts): string {
  if (parts.alias !== null) return parts.alias;
  if (parts.heading === null) return parts.target;
  return parts.target.length === 0 ? parts.heading : `${parts.target} > ${parts.heading}`;
}

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/**
 * The path part of a Markdown link destination when it points at a file
 * beside this one: no scheme, not an anchor, not absolute. Null otherwise.
 */
export function vaultRelativeLinkDestination(destination: string): string | null {
  const trimmed = destination.trim();
  const unwrapped =
    trimmed.startsWith("<") && trimmed.endsWith(">") ? trimmed.slice(1, -1).trim() : trimmed;
  if (unwrapped.length === 0 || unwrapped.length > MAXIMUM_LINK_LENGTH) return null;
  if (unwrapped.startsWith("#") || unwrapped.startsWith("/") || unwrapped.startsWith("\\")) {
    return null;
  }
  if (SCHEME_PATTERN.test(unwrapped) || unwrapped.startsWith("//")) return null;
  const path = safeDecode(unwrapped.split(/[?#]/, 1)[0] ?? "").trim();
  return path.length === 0 ? null : path;
}

/**
 * A relative path resolved against the folder of the note that names it, as a
 * vault path. Null when it climbs out of the vault.
 */
export function resolveVaultRelativePath(relativePath: string, fromPath: string): string | null {
  const segments = vaultParentFolder(fromPath)
    .split("/")
    .filter((segment) => segment.length > 0);
  for (const segment of relativePath.replaceAll("\\", "/").split("/")) {
    if (segment.length === 0 || segment === ".") continue;
    if (segment === "..") {
      if (segments.length === 0) return null;
      segments.pop();
      continue;
    }
    segments.push(segment);
  }
  return segments.length === 0 ? null : segments.join("/");
}

/** Resolves link targets against one index. Build it once per index, not per link. */
export interface VaultLinkResolver {
  /**
   * The note a link target names, null when none does. `target` is a wiki
   * link's note part or a Markdown link's relative path; a heading or alias
   * still attached is ignored.
   */
  readonly resolve: (target: string, fromPath: string) => string | null;
  /** How a `[[link]]` to this note is written: its title, or its path when another note shares the title. */
  readonly linkTextFor: (note: Pick<VaultNoteSummary, "path" | "title">) => string;
}

/**
 * Obsidian's resolution: a target with a folder is a path, from the linking
 * note's folder, then from the vault root, then as the tail of any note's
 * path; a bare name is a note title, preferring the linking note's folder,
 * then the shortest path.
 */
export function createVaultLinkResolver(
  notes: ReadonlyArray<Pick<VaultNoteSummary, "path" | "title">>,
): VaultLinkResolver {
  const byPath = new Map<string, string>();
  const byTitle = new Map<string, Array<string>>();
  for (const note of notes) {
    byPath.set(note.path.toLowerCase(), note.path);
    const key = note.title.toLowerCase();
    const sameTitle = byTitle.get(key);
    if (sameTitle) sameTitle.push(note.path);
    else byTitle.set(key, [note.path]);
  }
  const notePath = (path: string | null): string | null => {
    if (path === null) return null;
    const lower = path.toLowerCase();
    return byPath.get(lower) ?? byPath.get(`${lower}.md`) ?? null;
  };
  const preferred = (paths: ReadonlyArray<string>, fromPath: string): string | null => {
    const folder = vaultParentFolder(fromPath);
    return (
      paths.find((path) => vaultParentFolder(path) === folder) ??
      [...paths].sort(
        (left, right) =>
          left.split("/").length - right.split("/").length || compareVaultNames(left, right),
      )[0] ??
      null
    );
  };
  return {
    resolve(target, fromPath) {
      const destination = parseVaultWikiLinkBody(target.slice(0, MAXIMUM_LINK_LENGTH))
        .target.replaceAll("\\", "/")
        .replace(/^\.\//, "");
      if (destination.length === 0) return byPath.get(fromPath.toLowerCase()) ?? null;
      if (!destination.includes("/")) {
        const titled = byTitle.get(destination.replace(NOTE_EXTENSION_PATTERN, "").toLowerCase());
        if (titled) return preferred(titled, fromPath);
      }
      const exact =
        notePath(resolveVaultRelativePath(destination, fromPath)) ??
        notePath(resolveVaultRelativePath(destination, ""));
      if (exact !== null || destination.startsWith("../")) return exact;
      const tail = `/${destination.toLowerCase()}`;
      const tails = [...byPath.entries()]
        .filter(([lower]) => lower.endsWith(tail) || lower.endsWith(`${tail}.md`))
        .map(([, path]) => path);
      return preferred(tails, fromPath);
    },
    linkTextFor(note) {
      const sameTitle = byTitle.get(note.title.toLowerCase());
      return sameTitle !== undefined && sameTitle.length > 1
        ? note.path.replace(NOTE_EXTENSION_PATTERN, "")
        : note.title;
    },
  };
}

export interface VaultLinkAtOffset {
  readonly kind: "wiki" | "markdown";
  /** Start and end of the whole link in the text. */
  readonly from: number;
  readonly to: number;
  /** What to resolve: a wiki link's body, or a Markdown link's relative path. */
  readonly target: string;
}

/**
 * The vault link the cursor is in or touching, for "follow link". Only the
 * cursor's own line is read, and on a very long line only a window around it.
 */
export function vaultLinkAtOffset(text: string, offset: number): VaultLinkAtOffset | null {
  if (offset < 0 || offset > text.length) return null;
  const lineStart = text.lastIndexOf("\n", offset - 1) + 1;
  const newline = text.indexOf("\n", offset);
  const lineEnd = newline < 0 ? text.length : newline;
  const from = Math.max(lineStart, offset - LINK_SCAN_WINDOW);
  const line = text.slice(from, Math.min(lineEnd, offset + LINK_SCAN_WINDOW));
  const cursor = offset - from;

  for (const match of line.matchAll(/\[\[([^[\]\n]+)\]\]/g)) {
    const end = match.index + match[0].length;
    if (cursor < match.index || cursor > end) continue;
    const body = match[1] ?? "";
    if (body.length > MAXIMUM_LINK_LENGTH) return null;
    return { kind: "wiki", from: from + match.index, to: from + end, target: body };
  }
  for (const match of line.matchAll(/\[[^[\]\n]*\]\(\s*(<[^>\n]+>|[^\s)]+)[^)\n]*\)/g)) {
    const end = match.index + match[0].length;
    if (cursor < match.index || cursor > end) continue;
    const target = vaultRelativeLinkDestination(match[1] ?? "");
    if (target === null) return null;
    return { kind: "markdown", from: from + match.index, to: from + end, target };
  }
  return null;
}

export interface VaultWikiCompletion {
  /** Where the typed title starts, just after `[[`. */
  readonly from: number;
  /** The cursor. */
  readonly to: number;
  readonly query: string;
}

/**
 * The note title being typed when the cursor sits in an unfinished `[[`, null
 * otherwise. Typing `|`, `#` or `]` ends the title, so completion stops there.
 */
export function vaultWikiCompletionAt(text: string, cursor: number): VaultWikiCompletion | null {
  if (cursor < 2 || cursor > text.length) return null;
  const lineStart = text.lastIndexOf("\n", cursor - 1) + 1;
  const windowStart = Math.max(lineStart, cursor - MAXIMUM_LINK_LENGTH);
  const open = text.lastIndexOf("[[", cursor - 1);
  if (open < windowStart || open + 2 > cursor) return null;
  const query = text.slice(open + 2, cursor);
  if (/[\]|#[\n]/.test(query)) return null;
  return { from: open + 2, to: cursor, query };
}

/**
 * The text after accepting a completion: the typed title replaced by the
 * note's link text, the link closed unless it already is, the cursor after it.
 */
export function applyVaultWikiCompletion(
  text: string,
  completion: VaultWikiCompletion,
  linkText: string,
): { readonly text: string; readonly cursor: number } {
  const closed = text.startsWith("]]", completion.to);
  const before = text.slice(0, completion.from);
  const after = text.slice(completion.to);
  return {
    text: `${before}${linkText}${closed ? "" : "]]"}${after}`,
    cursor: before.length + linkText.length + 2,
  };
}

/**
 * Where a note that a dangling link names would be created, as a suggestion
 * the user confirms: a relative Markdown link names a path beside the linking
 * note, a wiki link with a folder names a path from the vault root, and a bare
 * name goes next to the linking note.
 */
export function vaultNewNoteLocationForLink(
  target: string,
  fromPath: string,
): { readonly folder: string; readonly title: string } {
  const destination = parseVaultWikiLinkBody(
    target.slice(0, MAXIMUM_LINK_LENGTH),
  ).target.replaceAll("\\", "/");
  const relative = NOTE_EXTENSION_PATTERN.test(destination) || /^\.{1,2}\//.test(destination);
  const resolved = destination.includes("/")
    ? resolveVaultRelativePath(destination, relative ? fromPath : "")
    : null;
  const path = resolved ?? `${vaultParentFolder(fromPath)}/${destination.replace(/^.*\//, "")}`;
  const separator = path.lastIndexOf("/");
  return {
    folder: separator <= 0 ? "" : path.slice(0, separator),
    title: path.slice(separator + 1).replace(NOTE_EXTENSION_PATTERN, ""),
  };
}
