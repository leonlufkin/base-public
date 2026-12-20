import type { VaultLink } from "@t3tools/contracts";

import {
  isSafeVaultPath,
  isVaultNotePath,
  resolveVaultRelativePath,
  vaultFileName,
} from "./vaultPaths";

/** A document with more wiki links than this keeps the rest as written. */
const WIKI_LINK_LIMIT = 2_000;
const WIKI_INNER_LIMIT = 300;
const IMAGE_EXTENSION = /\.(?:png|jpe?g|gif|webp|bmp|heic|heif|avif|svg)$/i;
const SCHEME = /^[A-Za-z][A-Za-z0-9+.-]*:/;

export interface RewrittenVaultMarkdown {
  /** Standard Markdown: every resolvable `[[wiki link]]` is an ordinary link. */
  readonly markdown: string;
  /** Destination of each link this wrote, to the note it opens. */
  readonly noteLinks: ReadonlyMap<string, string>;
  /** Destination of each image this wrote, to the vault files it may be, likeliest first. */
  readonly imageEmbeds: ReadonlyMap<string, ReadonlyArray<string>>;
}

export type VaultLinkDestination =
  | { readonly kind: "note"; readonly path: string }
  /** A file in the vault that is not a note, such as a PDF. */
  | { readonly kind: "file"; readonly path: string }
  | { readonly kind: "external"; readonly url: string }
  | { readonly kind: "none" };

export type VaultImageSource =
  | { readonly kind: "vault"; readonly candidates: ReadonlyArray<string> }
  /** An absolute web URL the Markdown renderer loads itself. */
  | { readonly kind: "remote" }
  | { readonly kind: "none" };

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/**
 * A destination the Markdown renderer keeps pressable and labels with the file
 * name: a `./` path, each segment percent-encoded so `#`, `?`, spaces and
 * parentheses in a file name cannot end or split it.
 */
function relativeDestination(path: string): string {
  return `./${path
    .split("/")
    .map((segment) => encodeURIComponent(segment).replace(/\(/g, "%28").replace(/\)/g, "%29"))
    .join("/")}`;
}

function escapeLabel(label: string): string {
  return label.replace(/[\\[\]]/g, "\\$&");
}

function withoutAnchor(target: string): string {
  const anchor = target.search(/[#^]/);
  return anchor < 0 ? target : target.slice(0, anchor);
}

function withoutQueryAndHash(destination: string): string {
  const end = destination.search(/[?#]/);
  return end < 0 ? destination : destination.slice(0, end);
}

/** A parser may hand a destination back as written or percent-decoded; both find the entry. */
function lookup<Value>(
  entries: ReadonlyMap<string, Value>,
  destination: string,
): Value | undefined {
  return entries.get(destination) ?? entries.get(safeDecode(destination));
}

function resolvedNoteTargets(links: ReadonlyArray<VaultLink>): ReadonlyMap<string, string> {
  const targets = new Map<string, string>();
  for (const link of links) {
    if (link.path === null || !isSafeVaultPath(link.path) || targets.has(link.target)) continue;
    targets.set(link.target, link.path);
  }
  return targets;
}

/**
 * Turns Obsidian's `[[wiki links]]` and `![[embeds]]` into standard Markdown
 * the app's renderer understands, using the links the environment resolved
 * for this document. A link it could not resolve stays as its text, with no
 * destination. Code spans and fenced blocks are left exactly as written.
 */
export function rewriteVaultMarkdown(input: {
  readonly text: string;
  readonly notePath: string;
  readonly links: ReadonlyArray<VaultLink>;
}): RewrittenVaultMarkdown {
  const targets = resolvedNoteTargets(input.links);
  const noteLinks = new Map<string, string>();
  const imageEmbeds = new Map<string, ReadonlyArray<string>>();
  let remaining = WIKI_LINK_LIMIT;

  const remember = <Value>(entries: Map<string, Value>, path: string, value: Value): string => {
    const destination = relativeDestination(path);
    entries.set(destination, value);
    entries.set(`./${path}`, value);
    return destination;
  };

  const rewriteWikiLink = (inner: string, embed: boolean): string | null => {
    const pipe = inner.indexOf("|");
    const target = (pipe < 0 ? inner : inner.slice(0, pipe)).trim();
    const alias = pipe < 0 ? "" : inner.slice(pipe + 1).trim();
    if (target.length === 0) return null;

    const file = withoutAnchor(target).trim();
    if (embed && IMAGE_EXTENSION.test(file)) {
      // Obsidian finds an attachment by name anywhere in the vault. Without an
      // attachment index, try beside the note and then from the vault root.
      const candidates = [
        resolveVaultRelativePath(input.notePath, file),
        resolveVaultRelativePath(input.notePath, `/${file}`),
      ].filter((candidate, position, all): candidate is string => {
        return candidate !== null && all.indexOf(candidate) === position;
      });
      const first = candidates[0];
      if (first === undefined) return null;
      // Obsidian uses an image's alias for its width, so it is not alt text.
      return `![${escapeLabel(vaultFileName(first))}](${remember(imageEmbeds, first, candidates)})`;
    }

    const path = targets.get(target) ?? targets.get(inner) ?? targets.get(file);
    if (path === undefined) return escapeLabel(alias.length > 0 ? alias : target);
    const label = alias.length > 0 ? alias : vaultFileName(path);
    return `[${escapeLabel(label)}](${remember(noteLinks, path, path)})`;
  };

  // Each search for a closer is bounded or made once per run length, so a line
  // of nothing but `[[` or backticks cannot cost time quadratic in its length.
  const rewriteLine = (line: string): string => {
    let output = "";
    let position = 0;
    const unclosedBacktickRuns = new Set<number>();
    while (position < line.length) {
      const character = line[position]!;
      if (character === "`") {
        // Copy a code span whole; an unclosed run of backticks is literal text.
        let runEnd = position;
        while (line[runEnd] === "`") runEnd += 1;
        const run = line.slice(position, runEnd);
        const close = unclosedBacktickRuns.has(run.length) ? -1 : line.indexOf(run, runEnd);
        if (close < 0) unclosedBacktickRuns.add(run.length);
        const end = close < 0 ? runEnd : close + run.length;
        output += line.slice(position, end);
        position = end;
        continue;
      }
      const embed = line.startsWith("![[", position);
      if (remaining > 0 && (embed || line.startsWith("[[", position))) {
        const start = position + (embed ? 3 : 2);
        const offset = line.slice(start, start + WIKI_INNER_LIMIT + 2).indexOf("]]");
        const close = offset < 0 ? -1 : start + offset;
        const inner = close < 0 ? "" : line.slice(start, close);
        const rewritten = close < 0 || inner.includes("[") ? null : rewriteWikiLink(inner, embed);
        if (rewritten !== null) {
          remaining -= 1;
          output += rewritten;
          position = close + 2;
          continue;
        }
      }
      output += character;
      position += 1;
    }
    return output;
  };

  let fence: string | null = null;
  const markdown = input.text
    .split("\n")
    .map((line) => {
      const marker = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1]?.[0];
      if (marker !== undefined) {
        if (fence === null) fence = marker;
        else if (fence === marker) fence = null;
        return line;
      }
      return fence !== null || !line.includes("[[") ? line : rewriteLine(line);
    })
    .join("\n");

  return { markdown, noteLinks, imageEmbeds };
}

/** What pressing a link in a vault document opens. */
export function resolveVaultLinkPress(input: {
  readonly href: string;
  readonly notePath: string;
  readonly rewritten: Pick<RewrittenVaultMarkdown, "noteLinks">;
  readonly links: ReadonlyArray<VaultLink>;
}): VaultLinkDestination {
  const href = input.href.trim();
  const wikiNote = lookup(input.rewritten.noteLinks, href);
  if (wikiNote !== undefined) return { kind: "note", path: wikiNote };
  if (href.length === 0 || href.startsWith("#")) return { kind: "none" };
  if (SCHEME.test(href)) {
    return /^(?:https?|mailto|tel):/i.test(href)
      ? { kind: "external", url: href }
      : { kind: "none" };
  }

  // The environment resolved the document's own links, including ones Obsidian
  // finds by note name rather than by path.
  const targets = resolvedNoteTargets(input.links);
  const bare = withoutQueryAndHash(href);
  const resolved =
    lookup(targets, href) ?? lookup(targets, bare) ?? lookup(targets, bare.replace(/^\.\//, ""));
  if (resolved !== undefined) return { kind: "note", path: resolved };

  const path = resolveVaultRelativePath(input.notePath, safeDecode(bare));
  if (path === null) return { kind: "none" };
  return { kind: isVaultNotePath(path) ? "note" : "file", path };
}

/** Where an image in a vault document comes from. */
export function resolveVaultImage(input: {
  readonly href: string;
  readonly notePath: string;
  readonly rewritten: Pick<RewrittenVaultMarkdown, "imageEmbeds">;
}): VaultImageSource {
  const href = input.href.trim();
  const embedded = lookup(input.rewritten.imageEmbeds, href);
  if (embedded !== undefined) return { kind: "vault", candidates: embedded };
  if (SCHEME.test(href)) return /^https?:/i.test(href) ? { kind: "remote" } : { kind: "none" };
  const path = resolveVaultRelativePath(input.notePath, safeDecode(withoutQueryAndHash(href)));
  return path === null ? { kind: "none" } : { kind: "vault", candidates: [path] };
}
