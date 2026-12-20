// @effect-diagnostics nodeBuiltinImport:off - the walk reads directory entries
// without following symbolic links, which FileSystem cannot do.
import type * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import { VAULT_LIMITS, type VaultNoteSummary, type VaultTask } from "@t3tools/contracts";

import {
  decodeUtf8,
  inBatches,
  inspect,
  isRealPath,
  modifiedAtOf,
  readRegularFile,
  revisionOf,
  sameFileState,
  type BeforeUse,
  type FileRead,
} from "./vaultFiles.ts";
import { MAXIMUM_NOTE_LINKS, parseVaultLinks, type ParsedVaultLink } from "./vaultLinks.ts";
import {
  isMarkdownName,
  isPackageName,
  isReservedName,
  isSafeName,
  noteTitle,
} from "./vaultPaths.ts";
import { collectCheckboxes, type VaultCheckbox } from "./vaultTasks.ts";
import { clipText } from "./vaultText.ts";

const MAXIMUM_WARNINGS = 31;
const MAXIMUM_WARNING_LENGTH = 512;
const STAT_BATCH = 64;
const READ_BATCH = 16;
/**
 * The most links one scan keeps across all notes. Each is an object held for
 * as long as the vault's cache, so without a total a vault of small crafted
 * notes holds many times its own size in memory.
 */
export const MAXIMUM_SCAN_LINKS = 200_000;

/** One note as the index and the link graph need it; its text is not kept. */
interface ScannedNote {
  readonly summary: VaultNoteSummary;
  readonly revision: string;
  readonly checkboxes: ReadonlyArray<VaultCheckbox>;
  /** True when the note holds more tasks than were kept. */
  readonly checkboxesTruncated: boolean;
  readonly links: ReadonlyArray<ParsedVaultLink>;
  /** True when the note holds more links than were kept. */
  readonly linksTruncated: boolean;
}

/** What one bounded walk of a vault found. */
export interface VaultScan {
  /** In path order. */
  readonly notes: ReadonlyArray<ScannedNote>;
  readonly summaries: ReadonlyArray<VaultNoteSummary>;
  readonly folders: ReadonlyArray<string>;
  readonly tasks: ReadonlyArray<VaultTask>;
  readonly warnings: ReadonlyArray<string>;
  readonly truncated: boolean;
}

interface CachedFile {
  readonly info: NodeFS.BigIntStats;
  /** Null for a file the index leaves out, with `warning` saying why. */
  readonly note: ScannedNote | null;
  readonly warning: string | null;
}

/**
 * What the last scan of one vault read, so the next reads only files whose
 * size or modification time changed. A scan that finds nothing changed
 * returns the previous `VaultScan` object itself, which lets a caller tell
 * "unchanged" by identity.
 */
export interface VaultScanCache {
  files: ReadonlyMap<string, CachedFile>;
  last: VaultScan | null;
}

export const makeVaultScanCache = (): VaultScanCache => ({ files: new Map(), last: null });

/** Collects the explanations a scan reports, bounded in number and length. */
class ScanWarnings {
  readonly #details: Array<string> = [];
  #omitted = 0;

  add(message: string): void {
    if (this.#details.length < MAXIMUM_WARNINGS) {
      this.#details.push(clipText(message, MAXIMUM_WARNING_LENGTH));
    } else {
      this.#omitted += 1;
    }
  }

  get messages(): ReadonlyArray<string> {
    return this.#omitted === 0
      ? this.#details
      : [...this.#details, `${this.#omitted} more vault warnings are not shown.`];
  }
}

interface WalkResult {
  /** Vault-relative paths of the Markdown files, sorted. */
  readonly files: ReadonlyArray<string>;
  readonly folders: ReadonlyArray<string>;
  readonly truncated: boolean;
}

/**
 * Lists the vault's Markdown files and folders. Dot-entries, symbolic links
 * and packages are left out, never entered. Stops at the entry, note and
 * depth limits.
 */
async function walkVault(
  realRoot: string,
  warnings: ScanWarnings,
  signal: AbortSignal,
  beforeUse: BeforeUse | undefined,
): Promise<WalkResult> {
  const files: Array<string> = [];
  const folders: Array<string> = [];
  let entries = 0;
  let skippedLinks = 0;
  let truncated = false;

  /** False once a limit ends the whole walk. */
  const visit = async (directory: string, prefix: string, depth: number): Promise<boolean> => {
    signal.throwIfAborted();
    const listed: Array<NodeFS.Dirent> = [];
    let overflowed = false;
    try {
      await beforeUse?.("list", directory);
      for await (const entry of await NodeFSP.opendir(directory)) {
        if (entries + listed.length >= VAULT_LIMITS.maximumEntries) {
          overflowed = true;
          break;
        }
        listed.push(entry);
      }
    } catch (cause) {
      // A vault whose root cannot be listed is unavailable; a folder inside it is skipped.
      if (depth === 0) throw cause;
      // Unless it is gone, or a link has taken its place, since its entry was seen.
      if (await isRealPath(realRoot, directory)) {
        warnings.add(`Skipped ${prefix}: the folder could not be read.`);
        folders.push(prefix);
      }
      return true;
    }
    if (depth > 0) {
      // The folder was listed by path after its entry was seen to be a folder.
      // One swapped for a link in between was listed through the link, and
      // nothing it named is kept.
      if (!(await isRealPath(realRoot, directory))) {
        skippedLinks += 1;
        return true;
      }
      folders.push(prefix);
    }
    entries += listed.length;
    listed.sort((left, right) => (left.name < right.name ? -1 : left.name > right.name ? 1 : 0));

    for (const entry of listed) {
      const name = entry.name;
      if (isReservedName(name)) continue;
      const path = prefix === "" ? name : `${prefix}/${name}`;
      if (!isSafeName(name) || path.length > VAULT_LIMITS.maximumPathLength) {
        // The name itself may hold control characters, so it is not repeated.
        const folder = prefix === "" ? "the vault's top folder" : prefix;
        warnings.add(`Skipped an entry in ${folder}: its name is unsafe or its path too long.`);
        continue;
      }
      if (entry.isSymbolicLink()) {
        skippedLinks += 1;
      } else if (entry.isDirectory()) {
        if (isPackageName(name)) {
          skippedLinks += 1;
        } else if (depth >= VAULT_LIMITS.maximumDepth) {
          warnings.add(`Skipped ${path}: deeper than ${VAULT_LIMITS.maximumDepth} folders.`);
          truncated = true;
        } else if (!(await visit(NodePath.join(directory, name), path, depth + 1))) {
          return false;
        }
      } else if (entry.isFile() && isMarkdownName(name)) {
        if (files.length >= VAULT_LIMITS.maximumNotes) {
          warnings.add(`The vault index stopped at ${VAULT_LIMITS.maximumNotes} notes.`);
          truncated = true;
          return false;
        }
        files.push(path);
      }
    }
    if (overflowed) {
      warnings.add(`The vault index stopped at ${VAULT_LIMITS.maximumEntries} files and folders.`);
      truncated = true;
      return false;
    }
    return true;
  };

  await visit(realRoot, "", 0);
  if (skippedLinks > 0) {
    warnings.add(`Left out ${skippedLinks} symbolic links and packages.`);
  }
  return { files: files.toSorted(), folders: folders.toSorted(), truncated };
}

/** How many more links and checkboxes a scan may keep. Notes take from it in path order. */
interface ScanRoom {
  links: number;
  checkboxes: number;
}

/** The note in what was read of a file, keeping no more of it than `room` allows. */
function loadFile(
  path: string,
  info: NodeFS.BigIntStats,
  read: FileRead,
  room: ScanRoom,
): CachedFile {
  if (read.kind === "too_large") {
    return { info, note: null, warning: `Skipped ${path}: larger than the note size limit.` };
  }
  // Removed or replaced since the walk listed it; the next scan sees what it became.
  if (read.kind !== "read") return { info, note: null, warning: null };
  const text = decodeUtf8(read.bytes);
  if (text === null) {
    return { info, note: null, warning: `Skipped ${path}: it is not a UTF-8 file.` };
  }
  const { checkboxes, truncated } = collectCheckboxes(read.bytes, room.checkboxes);
  const linkLimit = Math.min(MAXIMUM_NOTE_LINKS, room.links);
  // One past the limit tells a note that holds more from one that just fits.
  const links = parseVaultLinks(text, linkLimit + 1);
  return {
    info,
    warning: null,
    note: {
      summary: {
        path,
        title: noteTitle(path),
        modifiedAt: modifiedAtOf(info),
        sizeBytes: read.bytes.length,
      },
      revision: revisionOf(read.bytes),
      checkboxes,
      checkboxesTruncated: truncated,
      links: links.length > linkLimit ? links.slice(0, linkLimit) : links,
      linksTruncated: links.length > linkLimit,
    },
  };
}

/**
 * Whether a cached note holds as much as `room` lets a scan keep of it. One
 * an earlier scan cut short is read again once there is room for more.
 */
const holdsAllowed = (note: ScannedNote, room: ScanRoom) =>
  (!note.linksTruncated || note.links.length >= Math.min(MAXIMUM_NOTE_LINKS, room.links)) &&
  (!note.checkboxesTruncated || note.checkboxes.length >= room.checkboxes);

/** `note` cut to what `room` allows. The same object when all of it fits. */
const fitNote = (note: ScannedNote, room: ScanRoom): ScannedNote =>
  note.links.length <= room.links && note.checkboxes.length <= room.checkboxes
    ? note
    : {
        ...note,
        links: note.links.slice(0, room.links),
        linksTruncated: note.linksTruncated || note.links.length > room.links,
        checkboxes: note.checkboxes.slice(0, room.checkboxes),
        checkboxesTruncated: note.checkboxesTruncated || note.checkboxes.length > room.checkboxes,
      };

const sameItems = <A>(left: ReadonlyArray<A>, right: ReadonlyArray<A>) =>
  left.length === right.length && left.every((item, index) => item === right[index]);

/**
 * Walks the vault at `realRoot` within `VAULT_LIMITS` and reads the notes
 * `cache` does not already hold at their current size and modification time.
 * A vault past a limit is indexed up to it, with a warning and `truncated`.
 */
export async function scanVault(
  realRoot: string,
  cache: VaultScanCache,
  signal: AbortSignal,
  beforeUse?: BeforeUse,
): Promise<VaultScan> {
  const warnings = new ScanWarnings();
  const walked = await walkVault(realRoot, warnings, signal, beforeUse);
  let truncated = walked.truncated;

  const infos = await inBatches(walked.files, STAT_BATCH, signal, (path) =>
    inspect(NodePath.join(realRoot, path)),
  );
  const files = new Map<string, CachedFile>();
  const accepted: Array<string> = [];
  const readable: Array<{ readonly path: string; readonly info: NodeFS.BigIntStats }> = [];
  let scannedBytes = 0;
  for (const [index, path] of walked.files.entries()) {
    const info = infos[index];
    if (info === undefined || info === null || !info.isFile()) continue;
    const size = Number(info.size);
    if (size > VAULT_LIMITS.maximumNoteBytes) {
      // Kept as a file without a note so its warning comes in path order with the rest.
      files.set(path, {
        info,
        note: null,
        warning: `Skipped ${path}: larger than the note size limit.`,
      });
      accepted.push(path);
      continue;
    }
    if (scannedBytes + size > VAULT_LIMITS.maximumScanBytes) {
      warnings.add(
        `The vault index stopped at ${VAULT_LIMITS.maximumScanBytes / (1024 * 1024)} MiB of notes.`,
      );
      truncated = true;
      break;
    }
    scannedBytes += size;
    accepted.push(path);
    readable.push({ path, info });
  }

  const room: ScanRoom = { links: MAXIMUM_SCAN_LINKS, checkboxes: VAULT_LIMITS.maximumTasks };
  const read = (path: string) =>
    readRegularFile(
      realRoot,
      NodePath.join(realRoot, path),
      VAULT_LIMITS.maximumNoteBytes,
      beforeUse,
    );
  for (let start = 0; start < readable.length; start += READ_BATCH) {
    signal.throwIfAborted();
    const batch = readable.slice(start, start + READ_BATCH);
    // New and changed files are read together; what room each note finds
    // depends on the notes before it, so they are taken in one at a time.
    const found = await Promise.all(
      batch.map(({ path, info }) => {
        const cached = cache.files.get(path);
        return cached !== undefined && sameFileState(cached.info, info) ? cached : read(path);
      }),
    );
    for (const [index, { path, info }] of batch.entries()) {
      let held = found[index];
      if (held === undefined) continue;
      if (!("kind" in held) && held.note !== null && !holdsAllowed(held.note, room)) {
        held = await read(path);
      }
      const file = "kind" in held ? loadFile(path, info, held, room) : held;
      const note = file.note === null ? null : fitNote(file.note, room);
      if (note !== null) {
        room.links -= note.links.length;
        room.checkboxes -= note.checkboxes.length;
      }
      // The cut note is what the cache keeps, so an unchanged vault scans to the same notes.
      files.set(path, note === file.note ? file : { ...file, note });
    }
  }

  const notes: Array<ScannedNote> = [];
  const tasks: Array<VaultTask> = [];
  let tasksTruncated = false;
  let linksTruncated = false;
  for (const path of accepted) {
    const file = files.get(path);
    if (file === undefined) continue;
    if (file.warning !== null) warnings.add(file.warning);
    if (file.note === null) continue;
    const note = file.note;
    notes.push(note);
    if (note.checkboxesTruncated) tasksTruncated = true;
    // A note cut at its own limit holds exactly that many; fewer means the scan's total ran out.
    if (note.linksTruncated && note.links.length < MAXIMUM_NOTE_LINKS) linksTruncated = true;
    for (const checkbox of note.checkboxes) {
      tasks.push({
        path,
        noteTitle: note.summary.title,
        line: checkbox.line,
        text: checkbox.text,
        completed: checkbox.completed,
        revision: note.revision,
      });
    }
  }
  if (tasksTruncated) {
    warnings.add(`The task list stopped at ${VAULT_LIMITS.maximumTasks} tasks.`);
    truncated = true;
  }
  if (linksTruncated) {
    warnings.add(`The vault index stopped at ${MAXIMUM_SCAN_LINKS} links between notes.`);
    truncated = true;
  }

  cache.files = files;
  const last = cache.last;
  const messages = warnings.messages;
  if (
    last !== null &&
    last.truncated === truncated &&
    sameItems(last.notes, notes) &&
    sameItems(last.folders, walked.folders) &&
    sameItems(last.warnings, messages)
  ) {
    return last;
  }
  const scan: VaultScan = {
    notes,
    summaries: notes.map((note) => note.summary),
    folders: walked.folders,
    tasks,
    warnings: messages,
    truncated,
  };
  cache.last = scan;
  return scan;
}
