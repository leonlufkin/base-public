import { VAULT_LIMITS } from "@t3tools/contracts";

const MAXIMUM_NAME_BYTES = 255;
const MARKDOWN_NAME = /\.(?:md|markdown)$/i;

/** Folders macOS presents as one file. What is inside one is not a note. */
const PACKAGE_EXTENSIONS = new Set([
  "app",
  "band",
  "bundle",
  "framework",
  "key",
  "kext",
  "logicx",
  "numbers",
  "pages",
  "photoslibrary",
  "playground",
  "plugin",
  "rtfd",
  "sparsebundle",
  "xcodeproj",
  "xcworkspace",
]);

/**
 * Names the vault never lists or opens: dot-files and dot-folders (`.obsidian`,
 * `.trash`, `.git`) and a `credentials` entry.
 */
export function isReservedName(name: string): boolean {
  return name.startsWith(".") || name.toLowerCase() === "credentials";
}

/** Whether `name` can be one segment of a vault path. */
export function isSafeName(name: string): boolean {
  if (name.length === 0 || isReservedName(name)) return false;
  if (Buffer.byteLength(name, "utf8") > MAXIMUM_NAME_BYTES) return false;
  for (const character of name) {
    const code = character.codePointAt(0) ?? 0;
    if (
      character === "/" ||
      character === "\\" ||
      character === ":" ||
      code < 0x20 ||
      (code >= 0x7f && code <= 0x9f) ||
      code === 0x2028 ||
      code === 0x2029 ||
      code === 0xfffd ||
      (code >= 0xd800 && code <= 0xdfff) ||
      (code >= 0xfdd0 && code <= 0xfdef) ||
      (code & 0xffff) >= 0xfffe
    ) {
      return false;
    }
  }
  return true;
}

export function isMarkdownName(name: string): boolean {
  return MARKDOWN_NAME.test(name);
}

export function isPackageName(name: string): boolean {
  const dot = name.lastIndexOf(".");
  return dot > 0 && PACKAGE_EXTENSIONS.has(name.slice(dot + 1).toLowerCase());
}

/** A note's title: its file name without the Markdown extension. */
export function noteTitle(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1).replace(MARKDOWN_NAME, "");
}

/** The form names are compared in: Obsidian and macOS ignore case and Unicode composition. */
export function foldName(name: string): string {
  return name.normalize("NFC").toLowerCase();
}

/**
 * The segments of a vault-relative POSIX path, or null when the path is not
 * one the vault serves: an empty, reserved or unsafe segment (which covers
 * `.`, `..`, absolute paths and backslashes), a folder inside a package, or a
 * path past the length and depth limits.
 */
export function parseVaultPath(path: string): ReadonlyArray<string> | null {
  if (path.length === 0 || path.length > VAULT_LIMITS.maximumPathLength) return null;
  const segments = path.split("/");
  if (segments.length > VAULT_LIMITS.maximumDepth + 1) return null;
  for (const [index, segment] of segments.entries()) {
    if (!isSafeName(segment)) return null;
    if (index < segments.length - 1 && isPackageName(segment)) return null;
  }
  return segments;
}
