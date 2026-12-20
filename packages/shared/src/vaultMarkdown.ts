import {
  parseVaultWikiLinkBody,
  vaultRelativeLinkDestination,
  vaultWikiLinkLabel,
} from "./vaultLinks.ts";

/**
 * Turns a vault note into Markdown a plain renderer shows correctly, without
 * changing the note: `[[wiki links]]` and links to other notes become links
 * the vault can intercept, images inside the vault become loadable URLs, and
 * front matter becomes a code block. Every replacement stays on its own line,
 * so a line number in the result is the same line in the note.
 */

/** Fragment a rewritten note link points at; the number indexes `VaultRenderPlan.links`. */
const VAULT_LINK_FRAGMENT_PREFIX = "vault-link-";

export const VAULT_RENDER_LIMITS = {
  maximumLinks: 5_000,
  maximumImages: 200,
  maximumLabelLength: 1_000,
  maximumFrontMatterLines: 500,
} as const;

const NOTE_EXTENSION_PATTERN = /\.md$/i;
const MEDIA_EXTENSION_PATTERN = /\.(?:png|jpe?g|gif|webp|svg|avif|bmp|ico|mp4|webm|mov|m4v)$/i;
const HTML_IMAGE_SOURCE_PATTERN = /\bsrc\s*=\s*(?:"([^"]*)"|'([^']*)')/i;

export interface VaultRenderLink {
  readonly kind: "wiki" | "markdown";
  /** A wiki link's body, or a Markdown link's relative path. */
  readonly target: string;
}

export interface VaultRenderImage {
  /**
   * `markdown`: a path relative to the note's folder. `embed`: what an
   * `![[…]]` names, which is a path from the vault root or a bare file name
   * that may live anywhere in the vault.
   */
  readonly kind: "markdown" | "embed";
  readonly destination: string;
}

type VaultRenderPart =
  | string
  | { readonly type: "link"; readonly link: number; readonly label: string }
  | {
      readonly type: "image";
      readonly image: number;
      /** Text before and after the URL in the rewritten image. */
      readonly before: string;
      readonly after: string;
      /** The source text, shown while no URL is known. */
      readonly original: string;
    };

export interface VaultRenderPlan {
  readonly parts: ReadonlyArray<VaultRenderPart>;
  readonly links: ReadonlyArray<VaultRenderLink>;
  readonly images: ReadonlyArray<VaultRenderImage>;
}

/** The index of the link a rendered anchor points at, null for any other href. */
export function parseVaultLinkFragment(href: string | null | undefined): number | null {
  if (typeof href !== "string") return null;
  const marker = href.lastIndexOf(`#${VAULT_LINK_FRAGMENT_PREFIX}`);
  if (marker < 0) return null;
  const digits = href.slice(marker + 1 + VAULT_LINK_FRAGMENT_PREFIX.length);
  if (!/^\d{1,6}$/.test(digits)) return null;
  return Number(digits);
}

function escapeLinkLabel(label: string): string {
  return label.replace(/[\\[\]*_`~$<>]/g, "\\$&");
}

/** Index of the `]` closing the `[` at `open`, or -1. */
function closingBracket(line: string, open: number): number {
  let depth = 0;
  const end = Math.min(line.length, open + VAULT_RENDER_LIMITS.maximumLabelLength);
  for (let index = open; index < end; index += 1) {
    const character = line.charAt(index);
    if (character === "\\") index += 1;
    else if (character === "[") depth += 1;
    else if (character === "]") {
      depth -= 1;
      if (depth === 0) return index;
    }
  }
  return -1;
}

interface ParsedDestination {
  readonly destination: string;
  /** Where the destination sits in the line, so it alone can be replaced. */
  readonly from: number;
  readonly to: number;
  /** Index just past the closing `)`. */
  readonly end: number;
}

/** Reads `(destination "title")` starting at the `(` at `open`. */
function parseDestination(line: string, open: number): ParsedDestination | null {
  let index = open + 1;
  while (line.charAt(index) === " ") index += 1;
  const from = index;
  if (line.charAt(index) === "<") {
    const close = line.indexOf(">", index);
    if (close < 0) return null;
    index = close + 1;
  } else {
    let depth = 0;
    for (; index < line.length; index += 1) {
      const character = line.charAt(index);
      if (character === "\\") index += 1;
      else if (character === " " || character === "\t") break;
      else if (character === "(") depth += 1;
      else if (character === ")") {
        if (depth === 0) break;
        depth -= 1;
      }
    }
  }
  const to = index;
  if (to === from) return null;
  while (line.charAt(index) === " ") index += 1;
  const quote = line.charAt(index);
  if (quote === '"' || quote === "'") {
    const close = line.indexOf(quote, index + 1);
    if (close < 0) return null;
    index = close + 1;
    while (line.charAt(index) === " ") index += 1;
  }
  if (line.charAt(index) !== ")") return null;
  return { destination: line.slice(from, to), from, to, end: index + 1 };
}

/** Index just past the inline code or math that starts at `index`, or -1 when none does. */
function skipVerbatim(line: string, index: number): number {
  const character = line.charAt(index);
  if (character === "`") {
    let run = 1;
    while (line.charAt(index + run) === "`") run += 1;
    const fence = "`".repeat(run);
    let close = line.indexOf(fence, index + run);
    while (close >= 0 && line.charAt(close + run) === "`") {
      // A longer run is not this span's closer.
      let longer = close + run;
      while (line.charAt(longer) === "`") longer += 1;
      close = line.indexOf(fence, longer);
    }
    return close < 0 ? index + run : close + run;
  }
  if (character !== "$") return -1;
  if (line.startsWith("$$", index)) {
    const close = line.indexOf("$$", index + 2);
    return close < 0 ? line.length : close + 2;
  }
  if (/\s/.test(line.charAt(index + 1)) || index + 1 >= line.length) return -1;
  for (let close = line.indexOf("$", index + 1); close >= 0; close = line.indexOf("$", close + 1)) {
    if (line.charAt(close - 1) === "\\") continue;
    if (!/\s/.test(line.charAt(close - 1))) return close + 1;
  }
  return -1;
}

/**
 * Finds what a note's preview has to rewrite. Code, math and escaped
 * characters are left alone. Past a bound, the rest of the note is left as
 * written rather than half-rewritten.
 */
export function planVaultMarkdown(text: string): VaultRenderPlan {
  const parts: Array<VaultRenderPart> = [];
  const links: Array<VaultRenderLink> = [];
  const images: Array<VaultRenderImage> = [];
  let flushed = 0;
  const replace = (from: number, to: number, part: VaultRenderPart) => {
    if (from > flushed) parts.push(text.slice(flushed, from));
    parts.push(part);
    flushed = to;
  };
  const addLink = (from: number, to: number, link: VaultRenderLink, label: string): boolean => {
    if (links.length >= VAULT_RENDER_LIMITS.maximumLinks) return false;
    replace(from, to, { type: "link", link: links.length, label });
    links.push(link);
    return true;
  };
  const addImage = (
    from: number,
    to: number,
    image: VaultRenderImage,
    before: string,
    after: string,
  ): boolean => {
    if (images.length >= VAULT_RENDER_LIMITS.maximumImages) return false;
    replace(from, to, {
      type: "image",
      image: images.length,
      before,
      after,
      original: text.slice(from, to),
    });
    images.push(image);
    return true;
  };

  const scanLine = (line: string, base: number) => {
    let index = 0;
    while (index < line.length) {
      const character = line.charAt(index);
      if (character === "\\") {
        index += 2;
        continue;
      }
      if (character === "`" || character === "$") {
        const next = skipVerbatim(line, index);
        index = next < 0 ? index + 1 : next;
        continue;
      }
      const embed = character === "!" && line.startsWith("[[", index + 1);
      if (embed || (character === "[" && line.charAt(index + 1) === "[")) {
        const bodyStart = index + (embed ? 3 : 2);
        const close = line.indexOf("]]", bodyStart);
        const body = close < 0 ? "" : line.slice(bodyStart, close);
        if (body.trim().length === 0 || body.length > 512 || /[[\]]/.test(body)) {
          index += 1;
          continue;
        }
        const wiki = parseVaultWikiLinkBody(body);
        const from = base + index;
        const to = base + close + 2;
        const added =
          embed && MEDIA_EXTENSION_PATTERN.test(wiki.target)
            ? addImage(
                from,
                to,
                { kind: "embed", destination: wiki.target },
                `![${escapeLinkLabel(wiki.target)}](`,
                ")",
              )
            : addLink(
                from,
                to,
                { kind: "wiki", target: body },
                escapeLinkLabel(vaultWikiLinkLabel(wiki)),
              );
        index = added ? close + 2 : index + 1;
        continue;
      }
      const image = character === "!" && line.charAt(index + 1) === "[";
      if (image || character === "[") {
        const open = image ? index + 1 : index;
        const labelEnd = closingBracket(line, open);
        const parsed =
          labelEnd >= 0 && line.charAt(labelEnd + 1) === "("
            ? parseDestination(line, labelEnd + 1)
            : null;
        const destination =
          parsed === null ? null : vaultRelativeLinkDestination(parsed.destination);
        if (parsed === null || destination === null) {
          index += 1;
          continue;
        }
        const added = image
          ? addImage(
              base + index,
              base + parsed.end,
              { kind: "markdown", destination },
              line.slice(index, parsed.from),
              line.slice(parsed.to, parsed.end),
            )
          : NOTE_EXTENSION_PATTERN.test(destination) &&
            addLink(
              base + index,
              base + parsed.end,
              { kind: "markdown", target: destination },
              line.slice(open + 1, labelEnd),
            );
        index = added ? parsed.end : index + 1;
        continue;
      }
      if (character === "<" && /^<img\s/i.test(line.slice(index, index + 5))) {
        const close = line.indexOf(">", index);
        const tag = close < 0 ? "" : line.slice(index, close + 1);
        const source = HTML_IMAGE_SOURCE_PATTERN.exec(tag);
        const value = source?.[1] ?? source?.[2];
        const destination = value === undefined ? null : vaultRelativeLinkDestination(value);
        if (source === null || value === undefined || destination === null) {
          index += 1;
          continue;
        }
        const valueStart = source.index + source[0].lastIndexOf(value);
        const added = addImage(
          base + index,
          base + close + 1,
          { kind: "markdown", destination },
          tag.slice(0, valueStart),
          tag.slice(valueStart + value.length),
        );
        index = added ? close + 1 : index + 1;
        continue;
      }
      index += 1;
    }
  };

  let lineStart = 0;
  let lineNumber = 0;
  let fence: { readonly marker: string; readonly length: number } | null = null;
  let mathBlock = false;
  let frontMatter: "none" | "open" = "none";
  while (lineStart <= text.length) {
    const newline = text.indexOf("\n", lineStart);
    const lineEnd = newline < 0 ? text.length : newline;
    const contentEnd =
      lineEnd > lineStart && text.charAt(lineEnd - 1) === "\r" ? lineEnd - 1 : lineEnd;
    const line = text.slice(lineStart, contentEnd);

    if (lineNumber === 0 && line === "---" && hasFrontMatterEnd(text, lineEnd + 1)) {
      replace(lineStart, contentEnd, "````yaml");
      frontMatter = "open";
    } else if (frontMatter === "open") {
      if (line === "---" || line === "...") {
        replace(lineStart, contentEnd, "````");
        frontMatter = "none";
      }
    } else {
      const fenceMatch = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
      const fenceRun = fenceMatch?.[1] ?? "";
      if (fence !== null) {
        if (
          fenceRun.charAt(0) === fence.marker &&
          fenceRun.length >= fence.length &&
          (fenceMatch?.[2] ?? "").trim().length === 0
        ) {
          fence = null;
        }
      } else if (fenceRun.length > 0) {
        fence = { marker: fenceRun.charAt(0), length: fenceRun.length };
      } else {
        const wasMath = mathBlock;
        if ((line.split("$$").length - 1) % 2 === 1) mathBlock = !mathBlock;
        if (!wasMath && !(mathBlock && line.trimStart().startsWith("$$"))) {
          scanLine(line, lineStart);
        }
      }
    }

    if (newline < 0) break;
    lineStart = newline + 1;
    lineNumber += 1;
  }
  if (flushed < text.length) parts.push(text.slice(flushed));
  return { parts, links, images };
}

function hasFrontMatterEnd(text: string, from: number): boolean {
  let lineStart = from;
  for (let count = 0; count < VAULT_RENDER_LIMITS.maximumFrontMatterLines; count += 1) {
    if (lineStart > text.length) return false;
    const newline = text.indexOf("\n", lineStart);
    const line = text.slice(lineStart, newline < 0 ? text.length : newline).replace(/\r$/, "");
    if (line === "---" || line === "...") return true;
    if (newline < 0) return false;
    lineStart = newline + 1;
  }
  return false;
}

/**
 * The Markdown to hand the renderer. `imageUrl` gives the loadable URL of
 * each planned image; one without a URL yet keeps its source text.
 */
export function renderVaultMarkdown(
  plan: VaultRenderPlan,
  imageUrl: (index: number) => string | null,
): string {
  return plan.parts
    .map((part) => {
      if (typeof part === "string") return part;
      if (part.type === "link") {
        return `[${part.label}](#${VAULT_LINK_FRAGMENT_PREFIX}${part.link})`;
      }
      const url = imageUrl(part.image);
      if (url === null || /[\r\n<>"]/.test(url)) return part.original;
      // A destination without brackets ends at the first space or unbalanced
      // parenthesis, and an HTML attribute at its quote.
      const destination = url
        .replaceAll("(", "%28")
        .replaceAll(")", "%29")
        .replaceAll(" ", "%20")
        .replaceAll("'", "%27");
      return `${part.before}${destination}${part.after}`;
    })
    .join("");
}
