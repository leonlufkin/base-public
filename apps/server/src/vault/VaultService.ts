import {
  NOTE_LIMITS,
  VAULT_LIMITS,
  type ProjectId,
  type VaultBacklink,
  type VaultCreateNoteInput,
  type VaultDeleteNoteInput,
  type VaultDeleteNoteResult,
  type VaultDocument,
  type VaultError,
  type VaultIndex,
  type VaultIndexInput,
  type VaultReadNoteInput,
  type VaultRenameNoteInput,
  type VaultSearchInput,
  type VaultSearchResult,
  type VaultSetTaskInput,
  type VaultWriteNoteInput,
} from "@t3tools/contracts";
import * as KeyedLock from "@t3tools/shared/KeyedLock";
import * as Context from "effect/Context";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as RcMap from "effect/RcMap";
import * as Stream from "effect/Stream";

import * as ProjectService from "../project/ProjectService.ts";
import * as ServerSettings from "../serverSettings.ts";
import { vaultFailure } from "./vaultErrors.ts";
import {
  createFile,
  decodeUtf8,
  holdsFoldedName,
  locatePath,
  makeFolders,
  modifiedAtOf,
  moveToFreeName,
  moveToTrash,
  readRegularFile,
  realDirectory,
  replaceFile,
  respellFile,
  revisionOf,
  type BeforeUse,
  type LocatedPath,
  type ReadFile,
} from "./vaultFiles.ts";
import {
  collectBacklinks,
  makeNoteLookup,
  parseVaultLinks,
  resolveVaultLink,
  type VaultNoteLookup,
} from "./vaultLinks.ts";
import { foldName, isMarkdownName, isSafeName, noteTitle, parseVaultPath } from "./vaultPaths.ts";
import { makeVaultScanCache, scanVault, type VaultScan, type VaultScanCache } from "./vaultScan.ts";
import { searchVault } from "./vaultSearch.ts";
import { checkboxAtLine } from "./vaultTasks.ts";
import { makeChangeSignal, type WatchFolder } from "./vaultWatcher.ts";

const DEFAULT_SEARCH_RESULTS = 50;
const LOWER_X = 120;
const SPACE = 32;

/**
 * Markdown notes in the projects the `vaultProjectIds` setting names. Every
 * method fails with `not_a_vault` for any other project.
 */
export class VaultService extends Context.Service<
  VaultService,
  {
    /** Notes, folders and tasks of one vault, read from disk now. */
    readonly index: (input: VaultIndexInput) => Effect.Effect<VaultIndex, VaultError>;
    /** The index now, then again each time a file in the vault changes. */
    readonly subscribeIndex: (input: VaultIndexInput) => Stream.Stream<VaultIndex, VaultError>;
    readonly readNote: (input: VaultReadNoteInput) => Effect.Effect<VaultDocument, VaultError>;
    /** Refused with `conflict` when the file is not at `baseRevision`. */
    readonly writeNote: (input: VaultWriteNoteInput) => Effect.Effect<VaultDocument, VaultError>;
    readonly createNote: (input: VaultCreateNoteInput) => Effect.Effect<VaultDocument, VaultError>;
    readonly renameNote: (input: VaultRenameNoteInput) => Effect.Effect<VaultDocument, VaultError>;
    /** Moves the file into the vault's `.trash`, as Obsidian does. */
    readonly deleteNote: (
      input: VaultDeleteNoteInput,
    ) => Effect.Effect<VaultDeleteNoteResult, VaultError>;
    readonly search: (input: VaultSearchInput) => Effect.Effect<VaultSearchResult, VaultError>;
    readonly setTask: (input: VaultSetTaskInput) => Effect.Effect<VaultDocument, VaultError>;
    /**
     * Writes a file that is not a note (an image a note embeds) at a
     * vault-relative path, creating its folders. Refused with `already_exists`
     * when a file with other bytes is there; the same bytes are a no-op.
     */
    readonly writeAttachment: (input: {
      readonly projectId: ProjectId;
      readonly path: string;
      readonly bytes: Uint8Array;
    }) => Effect.Effect<void, VaultError>;
  }
>()("t3/vault/VaultService") {}

/** A vault project and where it really is on disk. */
interface Vault {
  readonly projectId: ProjectId;
  /** The project's workspace root as the project records it. */
  readonly root: string;
  readonly realRoot: string;
}

/** A validated vault-relative path. */
interface VaultTarget {
  readonly path: string;
  readonly segments: ReadonlyArray<string>;
}

type Located = Extract<LocatedPath, { readonly kind: "located" }>;

/** A note read from disk: its bytes, their text and the revision they are. */
interface LoadedNote extends ReadFile {
  readonly text: string;
  readonly revision: string;
}

/** What a scan's notes link to, built once per distinct scan. */
interface VaultGraph {
  readonly lookup: VaultNoteLookup;
  readonly backlinks: ReadonlyMap<string, ReadonlyArray<VaultBacklink>>;
}

/** One watcher per vault root; a project moved to another folder gets a new one. */
class WatchedVault extends Data.Class<Vault> {}

/**
 * Where a test steps in: between a disk check and the use it guards, and in
 * place of `fs.watch`. The server sets neither.
 */
interface Seams {
  readonly beforeUse?: BeforeUse;
  readonly watch?: WatchFolder;
}

const make = Effect.fn("VaultService.make")(function* ({ beforeUse, watch }: Seams) {
  const serverSettings = yield* ServerSettings.ServerSettingsService;
  const projects = yield* ProjectService.ProjectService;
  const pathLocks = yield* KeyedLock.make<string>();
  const scanLocks = yield* KeyedLock.make<string>();
  const scanCaches = new Map<string, VaultScanCache>();
  const graphs = new WeakMap<VaultScan, VaultGraph>();

  /** Runs disk work, reporting whatever it throws as `unavailable`. */
  const attempt = <A>(path: string | undefined, run: (signal: AbortSignal) => Promise<A>) =>
    Effect.tryPromise({
      try: run,
      catch: (cause) => vaultFailure("unavailable", { path, cause }),
    });

  const resolveVault = Effect.fn("VaultService.resolveVault")(function* (projectId: ProjectId) {
    const settings = yield* serverSettings.getSettings.pipe(
      Effect.mapError((cause) => vaultFailure("unavailable", { cause })),
    );
    if (!settings.vaultProjectIds.includes(projectId)) return yield* vaultFailure("not_a_vault");
    const project = yield* projects
      .getById(projectId)
      .pipe(Effect.mapError((cause) => vaultFailure("unavailable", { cause })));
    if (Option.isNone(project)) return yield* vaultFailure("not_a_vault");
    const root = project.value.workspaceRoot;
    const realRoot = yield* attempt(undefined, () => realDirectory(root));
    if (realRoot === null) return yield* vaultFailure("unavailable");
    return { projectId, root, realRoot } satisfies Vault;
  });

  /** One scan of a vault at a time, so concurrent callers share the files it reads. */
  const scanOf = (vault: Vault) =>
    scanLocks.withLock(
      vault.realRoot,
      attempt(undefined, (signal) => {
        let cache = scanCaches.get(vault.realRoot);
        if (cache === undefined) {
          cache = makeVaultScanCache();
          scanCaches.set(vault.realRoot, cache);
        }
        return scanVault(vault.realRoot, cache, signal, beforeUse);
      }),
    );

  const indexOf = (vault: Vault, scan: VaultScan): VaultIndex => ({
    projectId: vault.projectId,
    root: vault.root,
    notes: scan.summaries,
    folders: scan.folders,
    tasks: scan.tasks,
    warnings: scan.warnings,
    truncated: scan.truncated,
  });

  const graphOf = (scan: VaultScan): VaultGraph => {
    let graph = graphs.get(scan);
    if (graph === undefined) {
      const lookup = makeNoteLookup(scan.summaries.map((note) => note.path));
      graph = {
        lookup,
        backlinks: collectBacklinks(
          scan.notes.map((note) => ({ path: note.summary.path, links: note.links })),
          lookup,
        ),
      };
      graphs.set(scan, graph);
    }
    return graph;
  };

  const noteTarget = (path: string): Effect.Effect<VaultTarget, VaultError> => {
    const segments = parseVaultPath(path);
    return segments === null || !isMarkdownName(path)
      ? Effect.fail(vaultFailure("invalid_path", { path }))
      : Effect.succeed({ path, segments });
  };

  const locate = Effect.fn("VaultService.locate")(function* (vault: Vault, target: VaultTarget) {
    const located = yield* attempt(target.path, () => locatePath(vault.realRoot, target.segments));
    if (located.kind === "refused") {
      return yield* vaultFailure("invalid_path", { path: target.path });
    }
    return located;
  });

  /** The note at a located path, null when nothing is there. */
  const readLocated = Effect.fn("VaultService.readLocated")(function* (
    vault: Vault,
    target: VaultTarget,
    located: Located,
  ) {
    if (located.info === null) return null;
    if (!located.info.isFile()) return yield* vaultFailure("invalid_path", { path: target.path });
    const read = yield* attempt(target.path, () =>
      readRegularFile(
        vault.realRoot,
        located.absolutePath,
        VAULT_LIMITS.maximumNoteBytes,
        beforeUse,
      ),
    );
    if (read.kind === "missing") return null;
    if (read.kind === "refused") return yield* vaultFailure("invalid_path", { path: target.path });
    if (read.kind === "too_large") return yield* vaultFailure("too_large", { path: target.path });
    const text = decodeUtf8(read.bytes);
    if (text === null) return yield* vaultFailure("not_utf8", { path: target.path });
    return { ...read, text, revision: revisionOf(read.bytes) } satisfies LoadedNote;
  });

  const documentOf = Effect.fn("VaultService.documentOf")(function* (
    vault: Vault,
    target: VaultTarget,
    note: LoadedNote,
  ) {
    const graph = graphOf(yield* scanOf(vault));
    return {
      note: {
        path: target.path,
        title: noteTitle(target.path),
        modifiedAt: modifiedAtOf(note.info),
        sizeBytes: note.bytes.length,
      },
      text: note.text,
      revision: note.revision,
      links: parseVaultLinks(note.text).map((link) => ({
        target: link.target,
        path: resolveVaultLink(graph.lookup, target.path, link),
        line: link.line,
      })),
      backlinks: graph.backlinks.get(foldName(target.path)) ?? [],
    } satisfies VaultDocument;
  });

  const readDocument = Effect.fn("VaultService.readDocument")(function* (
    vault: Vault,
    target: VaultTarget,
  ) {
    const note = yield* readLocated(vault, target, yield* locate(vault, target));
    if (note === null) return yield* vaultFailure("not_found", { path: target.path });
    return yield* documentOf(vault, target, note);
  });

  /** The exact bytes a note's text is stored as. */
  const encodeText = (path: string, text: string): Effect.Effect<Uint8Array, VaultError> => {
    // An unpaired surrogate has no UTF-8 form; encoding would silently replace it.
    if (!text.isWellFormed()) return Effect.fail(vaultFailure("not_utf8", { path }));
    const bytes = Buffer.from(text, "utf8");
    return bytes.length > VAULT_LIMITS.maximumNoteBytes
      ? Effect.fail(vaultFailure("too_large", { path }))
      : Effect.succeed(bytes);
  };

  /**
   * Runs `effect` holding the lock of each path, so two writers of one file
   * go one after the other. Paths that differ only by case share a lock, as
   * they share a file on a case-insensitive disk.
   */
  const withPathLocks = <A, E>(
    vault: Vault,
    paths: ReadonlyArray<string>,
    effect: Effect.Effect<A, E>,
  ) =>
    [...new Set(paths.map((path) => `${vault.realRoot}\n${foldName(path)}`))]
      .toSorted()
      .reduceRight((inner, key) => pathLocks.withLock(key, inner), effect);

  /** Creates a file at a located path, with its folders; refused when its name is taken. */
  const createAt = Effect.fn("VaultService.createAt")(function* (
    vault: Vault,
    target: VaultTarget,
    located: Located,
    bytes: Uint8Array,
  ) {
    const taken = vaultFailure("already_exists", { path: target.path });
    const refused = vaultFailure("invalid_path", { path: target.path });
    if (located.info !== null) return yield* taken;
    const madeFolders = yield* attempt(target.path, () =>
      makeFolders(vault.realRoot, target.segments, located.existingFolders, beforeUse),
    );
    if (!madeFolders) return yield* refused;
    const name = target.segments.at(-1) ?? "";
    // A folder made just now holds no other spelling of the name.
    if (
      located.existingFolders === target.segments.length - 1 &&
      (yield* attempt(target.path, () => holdsFoldedName(located.parent, name)))
    ) {
      return yield* taken;
    }
    const created = yield* attempt(target.path, () =>
      createFile(vault.realRoot, located.absolutePath, bytes, beforeUse),
    );
    if (created === "taken") return yield* taken;
    if (created === "refused") return yield* refused;
  });

  /**
   * Replaces a note that is still at `revision` with what `transform` makes
   * of it. A note that is gone or at another revision is a conflict.
   */
  const replaceAt = Effect.fn("VaultService.replaceAt")(function* (
    vault: Vault,
    target: VaultTarget,
    revision: string,
    transform: (note: LoadedNote) => Effect.Effect<Uint8Array, VaultError>,
  ) {
    const located = yield* locate(vault, target);
    const current = yield* readLocated(vault, target, located);
    if (current === null) return yield* vaultFailure("conflict", { path: target.path });
    if (current.revision !== revision) {
      return yield* vaultFailure("conflict", {
        path: target.path,
        currentRevision: current.revision,
      });
    }
    const bytes = yield* transform(current);
    if (current.bytes.equals(bytes)) return;
    const replaced = yield* attempt(target.path, () =>
      replaceFile(vault.realRoot, located.absolutePath, bytes, current.info, beforeUse),
    );
    if (replaced === "replaced") return;
    if (replaced === "refused") return yield* vaultFailure("invalid_path", { path: target.path });
    // Something else wrote the file between the read and the rename.
    const latest = yield* locate(vault, target).pipe(
      Effect.flatMap((relocated) => readLocated(vault, target, relocated)),
      Effect.orElseSucceed(() => null),
    );
    return yield* vaultFailure("conflict", {
      path: target.path,
      currentRevision: latest?.revision,
    });
  });

  const createNoteAt = (vault: Vault, target: VaultTarget, text: string) =>
    encodeText(target.path, text).pipe(
      Effect.flatMap((bytes) =>
        withPathLocks(
          vault,
          [target.path],
          Effect.gen(function* () {
            yield* createAt(vault, target, yield* locate(vault, target), bytes);
            return yield* readDocument(vault, target);
          }),
        ),
      ),
    );

  const index: VaultService["Service"]["index"] = Effect.fn("VaultService.index")(
    function* (input) {
      const vault = yield* resolveVault(input.projectId);
      return indexOf(vault, yield* scanOf(vault));
    },
  );

  /**
   * Reads a vault again whenever its change signal fires and hands each new
   * index to its subscribers. A vault that stops being one, or whose project
   * moves, ends their streams with the reason; they subscribe again to the
   * vault as it then is. The loop keeps reporting that until the last of them
   * has left, so one that joined in between is not left waiting.
   */
  const watchVault = Effect.fn("VaultService.watchVault")(function* (watched: WatchedVault) {
    const changes = yield* PubSub.sliding<Effect.Effect<VaultIndex, VaultError>>(8);
    const signal = yield* makeChangeSignal(watched.realRoot, watch);
    let published = yield* scanOf(watched);
    yield* signal.watchFolders(published.folders);

    const recheck = resolveVault(watched.projectId).pipe(
      Effect.filterOrFail(
        (vault) => vault.realRoot === watched.realRoot && vault.root === watched.root,
        () => vaultFailure("unavailable"),
      ),
      Effect.matchEffect({
        onFailure: (error) => PubSub.publish(changes, Effect.fail(error)),
        onSuccess: (vault) =>
          scanOf(vault).pipe(
            Effect.flatMap((scan) => {
              // An unchanged vault scans to the same object.
              if (scan === published) return Effect.void;
              published = scan;
              return Effect.andThen(
                signal.watchFolders(scan.folders),
                PubSub.publish(changes, Effect.succeed(indexOf(vault, scan))),
              );
            }),
            // A scan that fails while the root still exists may succeed next time.
            Effect.ignore,
          ),
      }),
    );
    yield* Effect.forkScoped(Effect.forever(Effect.andThen(signal.wait, recheck)));
    return changes;
  });

  // No idle time: the watcher closes with its last subscriber.
  const watchers = yield* RcMap.make({ lookup: watchVault });

  const subscribeIndex: VaultService["Service"]["subscribeIndex"] = (input) =>
    Stream.unwrap(
      Effect.gen(function* () {
        const vault = yield* resolveVault(input.projectId);
        const changes = yield* RcMap.get(watchers, new WatchedVault(vault));
        // Subscribe before reading so a change between the two is buffered, not lost.
        const subscription = yield* PubSub.subscribe(changes);
        const scan = yield* scanOf(vault);
        return Stream.concat(
          Stream.make(indexOf(vault, scan)),
          Stream.fromSubscription(subscription).pipe(Stream.mapEffect((update) => update)),
        );
      }),
    );

  const readNote: VaultService["Service"]["readNote"] = Effect.fn("VaultService.readNote")(
    function* (input) {
      const vault = yield* resolveVault(input.projectId);
      return yield* readDocument(vault, yield* noteTarget(input.path));
    },
  );

  const writeNote: VaultService["Service"]["writeNote"] = Effect.fn("VaultService.writeNote")(
    function* (input) {
      const vault = yield* resolveVault(input.projectId);
      const target = yield* noteTarget(input.path);
      const baseRevision = input.baseRevision;
      if (baseRevision === null) return yield* createNoteAt(vault, target, input.text);
      const bytes = yield* encodeText(target.path, input.text);
      return yield* withPathLocks(
        vault,
        [target.path],
        Effect.gen(function* () {
          yield* replaceAt(vault, target, baseRevision, () => Effect.succeed(bytes));
          return yield* readDocument(vault, target);
        }),
      );
    },
  );

  const createNote: VaultService["Service"]["createNote"] = Effect.fn("VaultService.createNote")(
    function* (input) {
      const vault = yield* resolveVault(input.projectId);
      if (!isSafeName(input.title)) return yield* vaultFailure("invalid_name");
      const name = isMarkdownName(input.title) ? input.title : `${input.title}.md`;
      if (!isSafeName(name)) return yield* vaultFailure("invalid_name");
      const path = input.folder === "" ? name : `${input.folder}/${name}`;
      const target = yield* noteTarget(path);
      return yield* createNoteAt(vault, target, input.text ?? `# ${noteTitle(name)}\n`);
    },
  );

  const renameNote: VaultService["Service"]["renameNote"] = Effect.fn("VaultService.renameNote")(
    function* (input) {
      const vault = yield* resolveVault(input.projectId);
      const from = yield* noteTarget(input.path);
      const to = yield* noteTarget(input.newPath);
      return yield* withPathLocks(
        vault,
        [from.path, to.path],
        Effect.gen(function* () {
          const source = yield* locate(vault, from);
          // Reading it first refuses a file that could not be returned once moved.
          const note = yield* readLocated(vault, from, source);
          if (note === null) return yield* vaultFailure("not_found", { path: from.path });
          const destination = yield* locate(vault, to);
          const taken = vaultFailure("already_exists", { path: to.path });
          const refused = vaultFailure("invalid_path", { path: to.path });
          // On a case-insensitive disk another spelling of the note's own name
          // finds the note itself.
          const respelled =
            destination.info !== null &&
            destination.info.ino === note.info.ino &&
            destination.info.dev === note.info.dev &&
            foldName(from.path) === foldName(to.path);
          if (destination.info !== null && !respelled) return yield* taken;
          const madeFolders = yield* attempt(to.path, () =>
            makeFolders(vault.realRoot, to.segments, destination.existingFolders, beforeUse),
          );
          if (!madeFolders) return yield* refused;
          if (respelled) {
            const renamed = yield* attempt(to.path, () =>
              respellFile(
                vault.realRoot,
                source.absolutePath,
                destination.absolutePath,
                note.info,
                beforeUse,
              ),
            );
            if (!renamed) return yield* refused;
          } else {
            const spelledAlike = yield* attempt(to.path, () =>
              holdsFoldedName(
                destination.parent,
                to.segments.at(-1) ?? "",
                source.parent === destination.parent ? from.segments.at(-1) : undefined,
              ),
            );
            if (spelledAlike) return yield* taken;
            const moved = yield* attempt(to.path, () =>
              moveToFreeName(
                vault.realRoot,
                source.absolutePath,
                destination.absolutePath,
                note.info,
                beforeUse,
              ),
            );
            if (moved === "taken") return yield* taken;
            if (moved === "refused") return yield* refused;
          }
          return yield* readDocument(vault, to);
        }),
      );
    },
  );

  const deleteNote: VaultService["Service"]["deleteNote"] = Effect.fn("VaultService.deleteNote")(
    function* (input) {
      const vault = yield* resolveVault(input.projectId);
      const target = yield* noteTarget(input.path);
      return yield* withPathLocks(
        vault,
        [target.path],
        Effect.gen(function* () {
          const located = yield* locate(vault, target);
          const note = yield* readLocated(vault, target, located);
          if (note === null) return yield* vaultFailure("not_found", { path: target.path });
          if (note.revision !== input.revision) {
            return yield* vaultFailure("conflict", {
              path: target.path,
              currentRevision: note.revision,
            });
          }
          const trashed = yield* attempt(target.path, () =>
            moveToTrash(
              vault.realRoot,
              located.absolutePath,
              target.segments.at(-1) ?? "",
              note.info,
              beforeUse,
            ),
          );
          if (trashed === "refused") {
            return yield* vaultFailure("invalid_path", { path: target.path });
          }
          if (trashed === "no_trash") {
            return yield* vaultFailure("unavailable", { path: target.path });
          }
          return trashed;
        }),
      );
    },
  );

  const search: VaultService["Service"]["search"] = Effect.fn("VaultService.search")(
    function* (input) {
      const vault = yield* resolveVault(input.projectId);
      const scan = yield* scanOf(vault);
      return yield* attempt(undefined, (signal) =>
        searchVault(
          vault.realRoot,
          scan,
          input.query,
          input.limit ?? DEFAULT_SEARCH_RESULTS,
          signal,
          beforeUse,
        ),
      );
    },
  );

  const setTask: VaultService["Service"]["setTask"] = Effect.fn("VaultService.setTask")(
    function* (input) {
      const vault = yield* resolveVault(input.projectId);
      const target = yield* noteTarget(input.path);
      return yield* withPathLocks(
        vault,
        [target.path],
        Effect.gen(function* () {
          yield* replaceAt(vault, target, input.revision, (note) => {
            const checkbox = checkboxAtLine(note.bytes, input.line);
            if (checkbox === null) {
              return Effect.fail(
                vaultFailure("conflict", { path: target.path, currentRevision: note.revision }),
              );
            }
            if (checkbox.completed === input.completed) return Effect.succeed(note.bytes);
            // One byte changes, so line endings and everything else stay as they were.
            const bytes = Buffer.from(note.bytes);
            bytes[checkbox.offset] = input.completed ? LOWER_X : SPACE;
            return Effect.succeed(bytes);
          });
          return yield* readDocument(vault, target);
        }),
      );
    },
  );

  const writeAttachment: VaultService["Service"]["writeAttachment"] = Effect.fn(
    "VaultService.writeAttachment",
  )(function* (input) {
    const vault = yield* resolveVault(input.projectId);
    const segments = parseVaultPath(input.path);
    // A Markdown file is a note, and notes are written with their revision.
    if (segments === null || isMarkdownName(input.path)) {
      return yield* vaultFailure("invalid_path", { path: input.path });
    }
    const target: VaultTarget = { path: input.path, segments };
    if (input.bytes.length > NOTE_LIMITS.maximumBlobBytes) {
      return yield* vaultFailure("too_large", { path: target.path });
    }
    return yield* withPathLocks(
      vault,
      [target.path],
      Effect.gen(function* () {
        const located = yield* locate(vault, target);
        if (located.info === null) {
          return yield* createAt(vault, target, located, input.bytes);
        }
        const taken = vaultFailure("already_exists", { path: target.path });
        if (!located.info.isFile() || located.info.size !== BigInt(input.bytes.length)) {
          return yield* taken;
        }
        const existing = yield* attempt(target.path, () =>
          readRegularFile(vault.realRoot, located.absolutePath, input.bytes.length, beforeUse),
        );
        if (existing.kind !== "read" || !existing.bytes.equals(input.bytes)) return yield* taken;
      }),
    );
  });

  return VaultService.of({
    index,
    subscribeIndex,
    readNote,
    writeNote,
    createNote,
    renameNote,
    deleteNote,
    search,
    setTask,
    writeAttachment,
  });
});

export const layer = Layer.effect(VaultService, make({}));

/** The service with a test's seams in place. */
export const layerTest = (seams: Seams) => Layer.effect(VaultService, make(seams));
