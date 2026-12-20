import { VAULT_LIMITS, type VaultBacklink } from "@t3tools/contracts";

import { foldName, isMarkdownName, noteTitle } from "./vaultPaths.ts";
import { clipText, splitLines } from "./vaultText.ts";

/** The most links one note contributes to the link graph. */
export const MAXIMUM_NOTE_LINKS = 2_000;
const MAXIMUM_EXCERPT_LENGTH = 240;

// A target longer than a path can be is not a link worth resolving.
const WIKI_LINK = /\[\[([^[\]\r\n]{1,1024})\]\]/g;
const MARKDOWN_LINK =
  /\[[^[\]\r\n]*\]\(\s*(<[^<>\r\n]{1,1024}>|(?:[^\s()<>]|\([^\s()<>]*\)){1,1024})(?:\s+(?:"[^"\r\n]*"|'[^'\r\n]*'))?\s*\)/g;
const URL_SCHEME = /^[a-z][a-z0-9+.-]*:/i;
const FENCE = /^\s*(`{3,}|~{3,})(.*)$/;

/** A link as a note writes it, before it is matched to a note. */
export interface ParsedVaultLink {
  /** The destination as written: no alias, heading kept (`Note#Heading`, `../a/b.md#h`). */
  readonly target: string;
  /** One-based source line. */
  readonly line: number;
  /** The line the link is on, for showing as a backlink. */
  readonly excerpt: string;
  /** A `[text](path.md)` link, which is relative to its note's folder; false for `[[wiki]]`. */
  readonly markdown: boolean;
}

/** Blanks out the inline code spans of one line, keeping every other column. */
function maskInlineCode(line: string): string {
  if (!line.includes("`")) return line;
  const runs: Array<{ readonly start: number; readonly end: number }> = [];
  for (let index = 0; index < line.length; index += 1) {
    if (line[index] !== "`") continue;
    const start = index;
    while (line[index + 1] === "`") index += 1;
    runs.push({ start, end: index + 1 });
  }
  // A span closes at the next run of exactly its opener's length. Each length
  // keeps a cursor into its own runs, so a hostile line stays linear.
  const sameLength = new Map<number, { readonly indexes: Array<number>; cursor: number }>();
  for (const [index, run] of runs.entries()) {
    const length = run.end - run.start;
    const entry = sameLength.get(length);
    if (entry === undefined) sameLength.set(length, { indexes: [index], cursor: 0 });
    else entry.indexes.push(index);
  }
  let masked = "";
  let copied = 0;
  for (let index = 0; index < runs.length; index += 1) {
    const open = runs[index];
    const entry = open === undefined ? undefined : sameLength.get(open.end - open.start);
    if (open === undefined || entry === undefined) continue;
    while (entry.cursor < entry.indexes.length && (entry.indexes[entry.cursor] ?? 0) <= index) {
      entry.cursor += 1;
    }
    const closeIndex = entry.indexes[entry.cursor];
    const close = closeIndex === undefined ? undefined : runs[closeIndex];
    if (closeIndex === undefined || close === undefined) continue;
    masked += line.slice(copied, open.start) + " ".repeat(close.end - open.start);
    copied = close.end;
    index = closeIndex;
  }
  return masked + line.slice(copied);
}

function decodeUriPath(path: string): string {
  try {
    return decodeURIComponent(path);
  } catch {
    return path;
  }
}

/** The path a Markdown link names, without its query and fragment. */
const markdownLinkPath = (destination: string) =>
  decodeUriPath(destination.split(/[?#]/, 1)[0] ?? "");

/**
 * The first `limit` links of a note: `[[Note]]`, `[[Note|alias]]`,
 * `[[Note#heading]]`, embeds `![[…]]`, and relative Markdown links to
 * Markdown files. Links inside fenced code blocks and inline code are text,
 * not links.
 */
export function parseVaultLinks(
  text: string,
  limit = MAXIMUM_NOTE_LINKS,
): ReadonlyArray<ParsedVaultLink> {
  const links: Array<ParsedVaultLink> = [];
  let fence: { readonly character: string; readonly length: number } | null = null;
  for (const [index, line] of splitLines(text).entries()) {
    if (links.length >= limit) break;
    const marker = FENCE.exec(line);
    if (fence !== null) {
      const run = marker?.[1];
      if (
        run !== undefined &&
        run.startsWith(fence.character) &&
        run.length >= fence.length &&
        marker?.[2]?.trim() === ""
      ) {
        fence = null;
      }
      continue;
    }
    const run = marker?.[1];
    if (run !== undefined && !(run.startsWith("`") && marker?.[2]?.includes("`"))) {
      fence = { character: run.charAt(0), length: run.length };
      continue;
    }
    if (!line.includes("[")) continue;

    const visible = maskInlineCode(line);
    // One string for every link on the line, so a line full of links costs its length once.
    const excerpt = clipText(line.trim(), MAXIMUM_EXCERPT_LENGTH);
    const found: Array<Pick<ParsedVaultLink, "target" | "markdown"> & { readonly at: number }> = [];
    for (const match of visible.matchAll(WIKI_LINK)) {
      // In a table the alias separator is written `\|`.
      const target = (match[1] ?? "").split("|", 1)[0]?.replace(/\\$/, "").trim() ?? "";
      if (target.length > 0) found.push({ at: match.index, target, markdown: false });
    }
    for (const match of visible.matchAll(MARKDOWN_LINK)) {
      const written = match[1] ?? "";
      const target = written.startsWith("<") ? written.slice(1, -1).trim() : written;
      if (URL_SCHEME.test(target) || target.startsWith("#") || target.startsWith("//")) continue;
      if (!isMarkdownName(markdownLinkPath(target))) continue;
      found.push({ at: match.index, target, markdown: true });
    }
    found.sort((left, right) => left.at - right.at);
    for (const link of found.slice(0, limit - links.length)) {
      links.push({ target: link.target, line: index + 1, excerpt, markdown: link.markdown });
    }
  }
  return links;
}

interface LookupNote {
  readonly path: string;
  /** The folded folder segments of the note. */
  readonly folder: ReadonlyArray<string>;
}

/** The notes of a vault, arranged for resolving links against them. */
export interface VaultNoteLookup {
  readonly byPath: ReadonlyMap<string, string>;
  readonly byTitle: ReadonlyMap<string, ReadonlyArray<LookupNote>>;
}

export function makeNoteLookup(paths: Iterable<string>): VaultNoteLookup {
  const byPath = new Map<string, string>();
  const byTitle = new Map<string, Array<LookupNote>>();
  for (const path of paths) {
    const folded = foldName(path);
    byPath.set(folded, path);
    const title = noteTitle(folded);
    const note = { path, folder: folded.split("/").slice(0, -1) };
    const sameTitle = byTitle.get(title);
    if (sameTitle === undefined) byTitle.set(title, [note]);
    else sameTitle.push(note);
  }
  return { byPath, byTitle };
}

/** `relative` applied to the folder `base`, or null when it climbs out of the vault. */
function joinPath(base: ReadonlyArray<string>, relative: string): string | null {
  const segments = [...base];
  for (const segment of relative.split("/")) {
    if (segment === "" || segment === ".") continue;
    if (segment === "..") {
      if (segments.length === 0) return null;
      segments.pop();
    } else {
      segments.push(segment);
    }
  }
  return segments.length === 0 ? null : segments.join("/");
}

/** How many folders lie between two folders of the vault. */
function folderDistance(from: ReadonlyArray<string>, to: ReadonlyArray<string>): number {
  let shared = 0;
  while (shared < from.length && shared < to.length && from[shared] === to[shared]) shared += 1;
  return from.length - shared + to.length - shared;
}

/**
 * The note a link points at, resolved the way Obsidian does: the exact vault
 * path first (a Markdown link's path counted from its note's folder), else
 * the note with that file name, ignoring case. Among several with the name,
 * the one nearest the linking note's folder wins. Null when no note matches.
 */
export function resolveVaultLink(
  lookup: VaultNoteLookup,
  fromPath: string,
  link: Pick<ParsedVaultLink, "target" | "markdown">,
): string | null {
  const destination = (
    link.markdown ? markdownLinkPath(link.target) : (link.target.split("#", 1)[0] ?? "")
  ).trim();
  // `[[#Heading]]` points into the note it is written in.
  if (destination === "") return link.markdown ? null : fromPath;

  const fromFolder = foldName(fromPath).split("/").slice(0, -1);
  const relative = destination.startsWith("./") || destination.startsWith("../");
  const candidates = [
    link.markdown || relative
      ? joinPath(destination.startsWith("/") ? [] : fromFolder, destination)
      : null,
    relative ? null : joinPath([], destination),
  ];
  for (const candidate of candidates) {
    if (candidate === null) continue;
    const folded = foldName(candidate);
    const exact =
      lookup.byPath.get(folded) ??
      (isMarkdownName(folded)
        ? undefined
        : (lookup.byPath.get(`${folded}.md`) ?? lookup.byPath.get(`${folded}.markdown`)));
    if (exact !== undefined) return exact;
  }

  const named = foldName(destination)
    .split("/")
    .filter((segment) => segment !== "" && segment !== "." && segment !== "..");
  const name = named.pop();
  if (name === undefined) return null;
  let nearest: LookupNote | null = null;
  let nearestDistance = Number.POSITIVE_INFINITY;
  for (const note of lookup.byTitle.get(noteTitle(name)) ?? []) {
    // `[[folder/Note]]` names the end of the note's folder path.
    const offset = note.folder.length - named.length;
    if (offset < 0 || named.some((segment, index) => note.folder[offset + index] !== segment)) {
      continue;
    }
    const distance = folderDistance(fromFolder, note.folder);
    if (
      nearest === null ||
      distance < nearestDistance ||
      (distance === nearestDistance &&
        (note.folder.length < nearest.folder.length ||
          (note.folder.length === nearest.folder.length && note.path < nearest.path)))
    ) {
      nearest = note;
      nearestDistance = distance;
    }
  }
  return nearest?.path ?? null;
}

/**
 * Every note's incoming links, keyed by the folded path of the note linked
 * to. A line counts once however many links to the note it holds, a note
 * does not backlink itself, and each list stops at the backlink limit.
 */
export function collectBacklinks(
  notes: ReadonlyArray<{ readonly path: string; readonly links: ReadonlyArray<ParsedVaultLink> }>,
  lookup: VaultNoteLookup,
): ReadonlyMap<string, ReadonlyArray<VaultBacklink>> {
  const backlinks = new Map<string, Array<VaultBacklink>>();
  for (const note of notes) {
    const title = noteTitle(note.path);
    for (const link of note.links) {
      const target = resolveVaultLink(lookup, note.path, link);
      if (target === null || target === note.path) continue;
      const key = foldName(target);
      let incoming = backlinks.get(key);
      if (incoming === undefined) {
        incoming = [];
        backlinks.set(key, incoming);
      }
      if (incoming.length >= VAULT_LIMITS.maximumBacklinks) continue;
      const last = incoming.at(-1);
      if (last !== undefined && last.path === note.path && last.line === link.line) continue;
      incoming.push({ path: note.path, title, line: link.line, excerpt: link.excerpt });
    }
  }
  return backlinks;
}
