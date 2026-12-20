// @effect-diagnostics nodeBuiltinImport:off - FileSystem.watch stats every renamed
// path, drops events that carry no file name, and dies where recursive watching is
// unsupported. This only needs to hear that something changed, and to fall back.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { HostProcessPlatform } from "@t3tools/shared/hostProcess";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";

/** How long events are gathered before the vault is read, so one save is one index. */
const DEBOUNCE = "250 millis";
/** How often the vault is read when nothing reports its changes. */
const POLL_INTERVAL = "750 millis";
/** A watched vault is still read this often, for a change the watcher did not report. */
const WATCHED_INTERVAL = "10 seconds";
/**
 * The most folders watched one by one, each of which costs the account a
 * system watch. Changes in the folders past it wait for the timed read.
 */
const MAXIMUM_WATCHED_FOLDERS = 1_024;

/** Changes under a dot-folder (`.obsidian`, `.git`, a write being staged) are not vault changes. */
const isVisible = (filename: string) =>
  filename.split(/[\\/]/).every((segment) => !segment.startsWith("."));

/** A running watch of one folder: as much of `fs.FSWatcher` as is used here. */
interface FolderWatch {
  readonly close: () => void;
  readonly on: (event: "error", listener: () => void) => unknown;
}

/**
 * Watches one folder, or with `recursive` everything below it, and calls
 * `onChange` with the changed path relative to it where the platform tells.
 */
export type WatchFolder = (
  folder: string,
  recursive: boolean,
  onChange: (filename: string | null) => void,
) => FolderWatch;

const watchWithNode: WatchFolder = (folder, recursive, onChange) =>
  NodeFS.watch(folder, { recursive, persistent: false }, (_event, filename) => onChange(filename));

/**
 * Says when to read a vault again. `watch`, which is `fs.watch` unless a test
 * stands in for it, reports changes: to the whole tree at once where the
 * system does that and else to each folder named to `watchFolders`; where it
 * cannot, or once it fails, the vault is polled. Dot-folders are never
 * watched one by one, and what a whole-tree watch reports from inside one is
 * ignored. The watches live as long as the scope.
 */
export const makeChangeSignal = Effect.fn("VaultService.makeChangeSignal")(function* (
  realRoot: string,
  watch: WatchFolder = watchWithNode,
) {
  const platform = yield* HostProcessPlatform;
  // On these one `fs.watch` of the root hears the whole tree from the system.
  // Elsewhere Node walks every folder to place a watch on each, dot-folders
  // such as `.git` included and with no limit, so there the folders the vault
  // shows are watched one by one instead.
  const recursive = platform === "darwin" || platform === "win32";
  const events = yield* Queue.sliding<void>(1);
  const state = { watching: false, waits: 0 };
  /** The watch of each watched folder by its vault-relative path, the root's being "". */
  const watches = new Map<string, FolderWatch>();

  /** False when the folder cannot be watched: it is gone, or the system has no watch left. */
  const attach = (folder: string): boolean => {
    try {
      const watcher = watch(NodePath.join(realRoot, folder), recursive, (filename) => {
        if (filename === null || isVisible(filename)) Queue.offerUnsafe(events, undefined);
      });
      watcher.on("error", () => {
        watcher.close();
        if (watches.get(folder) === watcher) watches.delete(folder);
        if (folder === "") state.watching = false;
        Queue.offerUnsafe(events, undefined);
      });
      watches.set(folder, watcher);
      return true;
    } catch {
      return false;
    }
  };

  yield* Effect.acquireRelease(
    Effect.sync(() => {
      state.watching = attach("");
    }),
    () =>
      Effect.sync(() => {
        for (const watcher of watches.values()) watcher.close();
        watches.clear();
      }),
  );

  /**
   * Names the vault's folders as its last index lists them, which leaves out
   * dot-folders, packages and symbolic links. Where the root's watch does not
   * cover them, each gets its own and a folder no longer listed loses its.
   */
  const watchFolders = (folders: ReadonlyArray<string>) =>
    Effect.sync(() => {
      if (recursive || !state.watching) return;
      const wanted = new Set(folders.slice(0, MAXIMUM_WATCHED_FOLDERS));
      for (const [folder, watcher] of watches) {
        if (folder === "" || wanted.has(folder)) continue;
        watcher.close();
        watches.delete(folder);
      }
      let attached = false;
      for (const folder of wanted) {
        if (watches.has(folder)) continue;
        // The timed read covers what is not watched; the next index tries again.
        if (!attach(folder)) break;
        attached = true;
      }
      // A folder may have been filled between the read that listed it and its watch.
      if (attached) Queue.offerUnsafe(events, undefined);
    });

  /** Completes when the vault may have changed since the last wait began. */
  const wait = Effect.suspend(() => {
    // A watcher can miss what happens while it attaches, so the first wait is a short one.
    const interval = state.watching && state.waits > 0 ? WATCHED_INTERVAL : POLL_INTERVAL;
    state.waits += 1;
    return Effect.race(
      Queue.take(events).pipe(
        Effect.andThen(Effect.sleep(DEBOUNCE)),
        Effect.andThen(Queue.clear(events)),
      ),
      Effect.sleep(interval),
    );
  }).pipe(Effect.asVoid);

  return { wait, watchFolders };
});
