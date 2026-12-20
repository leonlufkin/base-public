// @effect-diagnostics nodeBuiltinImport:off - FileSystem has no lstat, no-follow open,
// hard link or exclusive create, which keep vault access off symbolic links and
// make a write appear whole or not at all.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import { VAULT_LIMITS } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";

import { foldName } from "./vaultPaths.ts";

const isErrorCode = (cause: unknown, ...codes: ReadonlyArray<string>) =>
  cause instanceof Error &&
  "code" in cause &&
  typeof cause.code === "string" &&
  codes.includes(cause.code);

/**
 * A test seam. It is awaited where a path has been checked and is about to be
 * used, named by that use, so a test can change the disk in exactly that
 * window. The server passes none.
 */
export type BeforeUse = (
  use: "open" | "read" | "list" | "stage" | "mkdir" | "place",
  absolutePath: string,
) => Promise<void>;

/** `lstat`, with a missing entry as null instead of a rejection. */
export const inspect = (absolutePath: string) =>
  NodeFSP.lstat(absolutePath, { bigint: true }).catch((cause: unknown) => {
    if (isErrorCode(cause, "ENOENT", "ENOTDIR")) return null;
    throw cause;
  });

/** What tells one file from every other, whatever path leads to it. */
type FileIdentity = Pick<NodeFS.BigIntStats, "dev" | "ino">;

const sameFile = (left: FileIdentity, right: FileIdentity) =>
  left.ino === right.ino && left.dev === right.dev;

/** Whether two stat readings show the same file with the same contents. */
export const sameFileState = (left: NodeFS.BigIntStats, right: NodeFS.BigIntStats) =>
  sameFile(left, right) && left.size === right.size && left.mtimeNs === right.mtimeNs;

/** When a file was last modified, as the ISO timestamp a note summary carries. */
export const modifiedAtOf = (info: NodeFS.BigIntStats) =>
  DateTime.formatIso(DateTime.makeUnsafe(Number(info.mtimeMs)));

/**
 * Whether resolving `absolutePath`, a path under `realRoot`, follows no
 * symbolic link, so that its real path is the path itself. A disk that
 * ignores case or Unicode composition reports the spelling it stores, so the
 * part below the root is compared folded; a link to another spelling of the
 * same vault path still ends at that path. False when nothing is there.
 */
export async function isRealPath(realRoot: string, absolutePath: string): Promise<boolean> {
  let real: string;
  try {
    real = await NodeFSP.realpath(absolutePath);
  } catch (cause) {
    if (isErrorCode(cause, "ENOENT", "ENOTDIR", "ELOOP")) return false;
    throw cause;
  }
  if (real === absolutePath) return true;
  const prefix = realRoot.endsWith(NodePath.sep) ? realRoot : `${realRoot}${NodePath.sep}`;
  return (
    real.startsWith(prefix) &&
    absolutePath.startsWith(prefix) &&
    foldName(real.slice(prefix.length)) === foldName(absolutePath.slice(prefix.length))
  );
}

/**
 * Whether `absolutePath` is `file` at its own place in the vault: no link
 * leads there and the entry there is that very file. The path walks that
 * opened, linked or renamed `file` are separate from any check before them;
 * this ties their result to the vault. The real path is taken first and the
 * entry second, so a folder swapped for a link when the file was reached has
 * to be swapped back and then again to pass.
 */
async function isFileAt(
  realRoot: string,
  absolutePath: string,
  file: FileIdentity,
): Promise<boolean> {
  if (!(await isRealPath(realRoot, absolutePath))) return false;
  const info = await inspect(absolutePath);
  return info !== null && sameFile(info, file);
}

export type LocatedPath =
  /** A symbolic link, or something that is not a folder where a folder must be. */
  | { readonly kind: "refused" }
  | {
      readonly kind: "located";
      readonly absolutePath: string;
      readonly parent: string;
      /** The entry itself, null when nothing is there. */
      readonly info: NodeFS.BigIntStats | null;
      /** How many of the path's folders exist; the rest a create must make. */
      readonly existingFolders: number;
    };

/**
 * Finds a vault path on disk one segment at a time without following a
 * symbolic link anywhere along it. Since `realRoot` is itself a real path,
 * whatever this locates lay inside the vault when it looked. The functions
 * below that read or write the path check it again as they use it.
 */
export async function locatePath(
  realRoot: string,
  segments: ReadonlyArray<string>,
): Promise<LocatedPath> {
  const absolutePath = NodePath.join(realRoot, ...segments);
  const parent = NodePath.dirname(absolutePath);
  let current = realRoot;
  for (let index = 0; index < segments.length - 1; index += 1) {
    current = NodePath.join(current, segments[index] ?? "");
    const info = await inspect(current);
    if (info === null) {
      return { kind: "located", absolutePath, parent, info: null, existingFolders: index };
    }
    if (!info.isDirectory()) return { kind: "refused" };
  }
  const info = await inspect(absolutePath);
  if (info?.isSymbolicLink()) return { kind: "refused" };
  return { kind: "located", absolutePath, parent, info, existingFolders: segments.length - 1 };
}

/**
 * Makes the folders of a located path that do not exist yet. False when one
 * of them, or a folder above them, is not a folder of the vault itself: a
 * symbolic link was put in its place, or something else has its name.
 */
export async function makeFolders(
  realRoot: string,
  segments: ReadonlyArray<string>,
  existingFolders: number,
  beforeUse?: BeforeUse,
): Promise<boolean> {
  let current = NodePath.join(realRoot, ...segments.slice(0, existingFolders));
  if (!(await isRealPath(realRoot, current))) return false;
  for (let index = existingFolders; index < segments.length - 1; index += 1) {
    current = NodePath.join(current, segments[index] ?? "");
    await beforeUse?.("mkdir", current);
    let made = true;
    try {
      await NodeFSP.mkdir(current);
    } catch (cause) {
      if (!isErrorCode(cause, "EEXIST")) throw cause;
      // Someone made it first; it must still be a real folder.
      made = false;
    }
    if ((await isRealPath(realRoot, current)) && (await inspect(current))?.isDirectory()) continue;
    // Made through a link swapped in above it, so it lies outside the vault.
    // It is empty; if it is gone or no longer empty, it stays as it is.
    if (made) await NodeFSP.rmdir(current).catch(() => undefined);
    return false;
  }
  return true;
}

/**
 * Whether `directory` holds an entry whose name differs from `name` only by
 * case or Unicode composition. Obsidian and a case-insensitive disk would
 * treat the two as one note.
 */
export async function holdsFoldedName(
  directory: string,
  name: string,
  ignoredName?: string,
): Promise<boolean> {
  const folded = foldName(name);
  let seen = 0;
  for await (const entry of await NodeFSP.opendir(directory)) {
    seen += 1;
    if (seen > VAULT_LIMITS.maximumEntries) return false;
    if (entry.name !== ignoredName && foldName(entry.name) === folded) return true;
  }
  return false;
}

/** What reading one path came to. */
export type FileRead =
  | { readonly kind: "missing" }
  /**
   * A symbolic link here or above, a folder, a device: anything but a regular
   * file at its own place in the vault.
   */
  | { readonly kind: "refused" }
  | { readonly kind: "too_large" }
  | { readonly kind: "read"; readonly bytes: Buffer; readonly info: NodeFS.BigIntStats };

/** A file that was read, with the stat reading its bytes belong to. */
export type ReadFile = Extract<FileRead, { readonly kind: "read" }>;

const FIRST_READ_BYTES = 64 * 1024;

/**
 * Reads a file from its start into at most `maximumBytes + 1` bytes of memory,
 * whatever size it has grown to since `expectedBytes` was read from its stat.
 * Null when it holds more than `maximumBytes`.
 */
async function readBounded(
  handle: NodeFSP.FileHandle,
  expectedBytes: number,
  maximumBytes: number,
): Promise<Buffer | null> {
  const ceiling = maximumBytes + 1;
  // One byte past the expected size shows the end of a file that did not grow.
  let buffer = Buffer.allocUnsafe(Math.min(expectedBytes + 1, ceiling));
  let length = 0;
  for (;;) {
    if (length === buffer.length) {
      if (length === ceiling) return null;
      const grown = Buffer.allocUnsafe(
        Math.min(Math.max(buffer.length * 2, FIRST_READ_BYTES), ceiling),
      );
      buffer.copy(grown, 0, 0, length);
      buffer = grown;
    }
    const { bytesRead } = await handle.read(buffer, length, buffer.length - length, length);
    if (bytesRead === 0) return buffer.subarray(0, length);
    length += bytesRead;
  }
}

/**
 * Reads a whole regular file of at most `maximumBytes` at a path under
 * `realRoot`. A symbolic link in its place, or in place of a folder above it,
 * is refused and none of what it leads to is read.
 */
export async function readRegularFile(
  realRoot: string,
  absolutePath: string,
  maximumBytes: number,
  beforeUse?: BeforeUse,
): Promise<FileRead> {
  await beforeUse?.("open", absolutePath);
  let handle: NodeFSP.FileHandle;
  try {
    // Non-blocking so a FIFO cannot hang the open; the stat below refuses it.
    // Windows lacks both flags.
    handle = await NodeFSP.open(
      absolutePath,
      NodeFS.constants.O_RDONLY |
        (NodeFS.constants.O_NOFOLLOW ?? 0) |
        (NodeFS.constants.O_NONBLOCK ?? 0),
    );
  } catch (cause) {
    if (isErrorCode(cause, "ENOENT", "ENOTDIR")) return { kind: "missing" };
    if (isErrorCode(cause, "ELOOP", "EMLINK")) return { kind: "refused" };
    throw cause;
  }
  try {
    const info = await handle.stat({ bigint: true });
    if (!info.isFile()) return { kind: "refused" };
    // `O_NOFOLLOW` covers the last segment only, and the open walked the
    // folders above it by itself.
    if (!(await isFileAt(realRoot, absolutePath, info))) return { kind: "refused" };
    if (info.size > BigInt(maximumBytes)) return { kind: "too_large" };
    await beforeUse?.("read", absolutePath);
    const bytes = await readBounded(handle, Number(info.size), maximumBytes);
    return bytes === null ? { kind: "too_large" } : { kind: "read", bytes, info };
  } finally {
    await handle.close();
  }
}

/** A file's revision: SHA-256 of its exact bytes, lowercase hex. */
export const revisionOf = (bytes: Uint8Array) =>
  NodeCrypto.createHash("sha256").update(bytes).digest("hex");

// `ignoreBOM` keeps a byte order mark in the text, so text and bytes convert both ways exactly.
const strictDecoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

/** The text of UTF-8 bytes, or null when they are not UTF-8. */
export function decodeUtf8(bytes: Uint8Array): string | null {
  try {
    return strictDecoder.decode(bytes);
  } catch {
    return null;
  }
}

/**
 * Writes `bytes` to a new dot-file in `directory`, the folder of their
 * destination, and returns its path and identity. A dot-file never shows in
 * the vault, and being in the same folder it can be renamed or linked into
 * place in one step. Null, with nothing written, when `directory` is not a
 * folder of the vault itself.
 */
async function stageFile(
  realRoot: string,
  directory: string,
  bytes: Uint8Array,
  mode: number | undefined,
  beforeUse: BeforeUse | undefined,
): Promise<{ readonly path: string; readonly file: FileIdentity } | null> {
  if (!(await isRealPath(realRoot, directory))) return null;
  const staged = NodePath.join(directory, `.base-vault-${NodeCrypto.randomUUID()}.tmp`);
  await beforeUse?.("stage", staged);
  let handle: NodeFSP.FileHandle;
  try {
    handle = await NodeFSP.open(staged, "wx", mode ?? 0o666);
  } catch (cause) {
    // A link swapped in for the folder can lead where nothing can be made.
    if (!(await isRealPath(realRoot, directory))) return null;
    throw cause;
  }
  let file: FileIdentity | null;
  try {
    const info = await handle.stat({ bigint: true });
    // Checked while the file is still empty, so a folder swapped for a link
    // since the check above gets none of the bytes.
    file = (await isFileAt(realRoot, staged, info)) ? info : null;
    if (file !== null) {
      await handle.writeFile(bytes);
      // The create mode passes through the umask; a replaced file keeps its own.
      if (mode !== undefined) await handle.chmod(mode);
      await handle.sync();
    }
  } catch (cause) {
    await handle.close();
    await NodeFSP.rm(staged, { force: true });
    throw cause;
  }
  await handle.close();
  if (file !== null) return { path: staged, file };
  await NodeFSP.rm(staged, { force: true });
  return null;
}

/**
 * Gives `file`, at `source`, the name `target` unless something already has
 * it; `source` is then left where it was. A hard link fails on an existing
 * name where a rename would replace it. Refused, with both names as they
 * were, when `source` is no longer `file` in the vault or a folder of either
 * path turns out to be a symbolic link.
 */
export async function moveToFreeName(
  realRoot: string,
  source: string,
  target: string,
  file: FileIdentity,
  beforeUse?: BeforeUse,
): Promise<"moved" | "taken" | "refused"> {
  const checked = async () =>
    (await isFileAt(realRoot, source, file)) &&
    (await isRealPath(realRoot, NodePath.dirname(target)));
  if (!(await checked())) return "refused";
  // The window from this check to the link cannot be closed: without `openat`
  // (and `linkat`, `renameat`), which Node lacks, the system walks the path again.
  // So the file is checked once more in its place.
  await beforeUse?.("place", target);
  let linked = true;
  try {
    await NodeFSP.link(source, target);
  } catch (cause) {
    if (isErrorCode(cause, "EEXIST")) return "taken";
    // A filesystem without hard links: check, then rename. A folder swapped
    // since the check above fails the link in the same way.
    if (!(await checked())) return "refused";
    if ((await inspect(target)) !== null) return "taken";
    await NodeFSP.rename(source, target);
    linked = false;
  }
  if (!linked) {
    if (await isFileAt(realRoot, target, file)) return "moved";
    // Put back, unless something has taken the old name since.
    if ((await inspect(target)) !== null && (await inspect(source)) === null) {
      await NodeFSP.rename(target, source);
    }
    return "refused";
  }
  // The old name goes only while it is still this file's name in the vault.
  if ((await isFileAt(realRoot, target, file)) && (await isFileAt(realRoot, source, file))) {
    await NodeFSP.unlink(source);
    return "moved";
  }
  // The name just made is taken back. Wherever a swapped folder put it, it is
  // a second name of a file that keeps its first: of `file`, or of whatever
  // stood in for `source`. An entry that is neither is removed only from a
  // folder that is the vault's own, so that a path swapped once more cannot
  // name a stranger's file.
  const placed = await inspect(target);
  const standIn = placed === null ? null : await inspect(source);
  if (
    placed !== null &&
    (sameFile(placed, file) ||
      (standIn !== null && sameFile(placed, standIn)) ||
      (await isRealPath(realRoot, NodePath.dirname(target))))
  ) {
    await NodeFSP.unlink(target);
  }
  return "refused";
}

/** Creates `target` holding `bytes`. Nothing is written when the name is taken or refused. */
export async function createFile(
  realRoot: string,
  target: string,
  bytes: Uint8Array,
  beforeUse?: BeforeUse,
): Promise<"created" | "taken" | "refused"> {
  const staged = await stageFile(realRoot, NodePath.dirname(target), bytes, undefined, beforeUse);
  if (staged === null) return "refused";
  try {
    const moved = await moveToFreeName(realRoot, staged.path, target, staged.file, beforeUse);
    return moved === "moved" ? "created" : moved;
  } finally {
    await NodeFSP.rm(staged.path, { force: true });
  }
}

/**
 * Replaces the contents of `target` with `bytes` in one rename. `changed`,
 * and nothing written, when the file is no longer the one `expected`
 * describes: something else wrote or removed it since it was read. `refused`
 * when its folder turns out to be a symbolic link.
 */
export async function replaceFile(
  realRoot: string,
  target: string,
  bytes: Uint8Array,
  expected: NodeFS.BigIntStats,
  beforeUse?: BeforeUse,
): Promise<"replaced" | "changed" | "refused"> {
  const directory = NodePath.dirname(target);
  const staged = await stageFile(
    realRoot,
    directory,
    bytes,
    Number(expected.mode) & 0o777,
    beforeUse,
  );
  if (staged === null) return "refused";
  try {
    if (!(await isRealPath(realRoot, directory))) return "refused";
    // In a real folder, an entry that is the regular file `expected` is no link.
    const current = await inspect(target);
    if (current === null || !sameFileState(current, expected)) return "changed";
    // As in `moveToFreeName`: without `renameat` a folder swapped from here to
    // the rename is found only by checking the file in its place afterwards.
    await beforeUse?.("place", target);
    try {
      await NodeFSP.rename(staged.path, target);
    } catch (cause) {
      // The staged file is not in the folder a link swapped in leads to.
      if (!(await isRealPath(realRoot, directory))) return "refused";
      throw cause;
    }
    if (await isFileAt(realRoot, target, staged.file)) return "replaced";
    // Another writer may have saved the note since; only the staged file is taken back.
    const placed = await inspect(target);
    if (placed !== null && sameFile(placed, staged.file)) await NodeFSP.unlink(target);
    return "refused";
  } finally {
    await NodeFSP.rm(staged.path, { force: true });
  }
}

/**
 * Renames `file` to another spelling of the name the disk already knows it
 * by, as when only letter case changes. False, and the name as it was, when
 * its folder turns out to be a symbolic link.
 */
export async function respellFile(
  realRoot: string,
  source: string,
  target: string,
  file: FileIdentity,
  beforeUse?: BeforeUse,
): Promise<boolean> {
  if (!(await isFileAt(realRoot, source, file))) return false;
  await beforeUse?.("place", target);
  try {
    await NodeFSP.rename(source, target);
  } catch (cause) {
    // A link swapped in for the folder leads where the file is not.
    if (!(await isRealPath(realRoot, NodePath.dirname(source)))) return false;
    throw cause;
  }
  if (await isFileAt(realRoot, target, file)) return true;
  // Whatever a swapped folder made this rename gets its name back.
  if ((await inspect(target)) !== null) await NodeFSP.rename(target, source);
  return false;
}

const TRASH_FOLDER = ".trash";
const MAXIMUM_TRASH_NAMES = 100;

/**
 * Moves `file` into the vault's `.trash`, where Obsidian puts deleted notes,
 * under the first name free there: `Note.md`, `Note 2.md`, … Returns the
 * vault-relative path it now has, `no_trash` when `.trash` is not a folder,
 * or `refused` when a folder of the file turns out to be a symbolic link.
 */
export async function moveToTrash(
  realRoot: string,
  absolutePath: string,
  name: string,
  file: FileIdentity,
  beforeUse?: BeforeUse,
): Promise<{ readonly trashedPath: string } | "no_trash" | "refused"> {
  const trash = NodePath.join(realRoot, TRASH_FOLDER);
  try {
    await NodeFSP.mkdir(trash);
  } catch (cause) {
    if (!isErrorCode(cause, "EEXIST")) throw cause;
    if (!(await inspect(trash))?.isDirectory()) return "no_trash";
  }
  const extension = NodePath.extname(name);
  const stem = name.slice(0, name.length - extension.length);
  for (let attempt = 1; attempt <= MAXIMUM_TRASH_NAMES + 1; attempt += 1) {
    const candidate =
      attempt === 1
        ? name
        : attempt <= MAXIMUM_TRASH_NAMES
          ? `${stem} ${attempt}${extension}`
          : // Past that many deleted notes of one name, a unique suffix ends the search.
            `${stem} ${NodeCrypto.randomUUID()}${extension}`;
    const moved = await moveToFreeName(
      realRoot,
      absolutePath,
      NodePath.join(trash, candidate),
      file,
      beforeUse,
    );
    if (moved === "moved") return { trashedPath: `${TRASH_FOLDER}/${candidate}` };
    if (moved === "refused") return "refused";
  }
  return "no_trash";
}

/** The real path of a folder, or null when nothing is there or it is not a folder. */
export async function realDirectory(path: string): Promise<string | null> {
  try {
    const real = await NodeFSP.realpath(path);
    return (await NodeFSP.stat(real)).isDirectory() ? real : null;
  } catch (cause) {
    if (isErrorCode(cause, "ENOENT", "ENOTDIR")) return null;
    throw cause;
  }
}

/** Runs `run` over `items`, `size` at a time, stopping between batches once `signal` aborts. */
export async function inBatches<A, B>(
  items: ReadonlyArray<A>,
  size: number,
  signal: AbortSignal,
  run: (item: A) => Promise<B>,
): Promise<Array<B>> {
  const results: Array<B> = [];
  for (let start = 0; start < items.length; start += size) {
    signal.throwIfAborted();
    results.push(...(await Promise.all(items.slice(start, start + size).map(run))));
  }
  return results;
}
