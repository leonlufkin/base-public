import type { VaultDocument, VaultErrorCode } from "@t3tools/contracts";
import type { VaultDraftStore } from "@t3tools/shared/vaultDrafts";
import {
  createVaultEditHistory,
  pushVaultEdit,
  redoVaultEdit,
  undoVaultEdit,
  type VaultEditHistory,
  type VaultEditState,
} from "@t3tools/shared/vaultHistory";

/** How long after the last keystroke the note is saved. */
export const VAULT_AUTOSAVE_DELAY_MS = 1_000;
/** How long after the last keystroke the unsaved text is copied to storage. */
const VAULT_DRAFT_PERSIST_DELAY_MS = 400;

export interface VaultRequestFailure {
  readonly ok: false;
  /** Null when the request failed before the vault answered. */
  readonly code: VaultErrorCode | null;
  readonly message: string;
}

export type VaultRequestResult<A> = { readonly ok: true; readonly value: A } | VaultRequestFailure;

/**
 * The file and the buffer disagree and a save would lose one of them.
 * `changed`: the file has another revision than the buffer was edited from;
 * `diskText` is null when that revision could not be read. `deleted`: the
 * file is gone.
 */
export type VaultNoteConflict =
  | {
      readonly kind: "changed";
      readonly diskText: string | null;
      readonly diskRevision: string | null;
    }
  | { readonly kind: "deleted" };

export interface VaultNoteSessionSnapshot {
  readonly phase: "loading" | "ready" | "failed";
  readonly loadFailure: VaultRequestFailure | null;
  /** The buffer: exactly what a save writes. */
  readonly text: string;
  /** The file as the environment last returned it; its links and backlinks are of that revision. */
  readonly document: VaultDocument | null;
  /** Revision the buffer was edited from; null when the file does not exist. */
  readonly baseRevision: string | null;
  readonly dirty: boolean;
  readonly saving: boolean;
  /** Why the last save was refused, other than a conflict. Cleared by the next save that works. */
  readonly saveFailure: string | null;
  readonly conflict: VaultNoteConflict | null;
  readonly canUndo: boolean;
  readonly canRedo: boolean;
  /** Counts each time the buffer was replaced from outside the editor. */
  readonly bufferEpoch: number;
}

export interface VaultNoteSessionPorts {
  readonly read: () => Promise<VaultRequestResult<VaultDocument>>;
  readonly write: (input: {
    readonly text: string;
    readonly baseRevision: string | null;
  }) => Promise<VaultRequestResult<VaultDocument>>;
  readonly drafts: VaultDraftStore;
  readonly draftKey: string;
  readonly now: () => number;
  /** Runs `task` after `delayMs`; the returned function cancels it. */
  readonly schedule: (task: () => void, delayMs: number) => () => void;
}

/**
 * One open vault note: its buffer, undo history, saves and conflicts. Reads
 * and writes run one at a time, so a file read never races a save of the
 * same note.
 */
export interface VaultNoteSession {
  readonly subscribe: (listener: () => void) => () => void;
  readonly getSnapshot: () => VaultNoteSessionSnapshot;
  /** Loads the file, or the unsaved text a previous session left for it. */
  readonly start: () => void;
  readonly edit: (next: VaultEditState, kind: "typing" | "command") => void;
  /** The state to show after undoing, null when there is nothing to undo. */
  readonly undo: () => VaultEditState | null;
  readonly redo: () => VaultEditState | null;
  /** Saves now. Resolves true when nothing is left unsaved. */
  readonly flush: () => Promise<boolean>;
  /** Reads the file again: reloads a clean buffer, raises a conflict on a dirty one. */
  readonly checkDisk: () => Promise<void>;
  /**
   * Runs a request that changes the saved file in place, such as ticking a
   * task: the buffer is saved first, `request` gets the revision it saved, and
   * the file it returns is taken the way `checkDisk` would. Null when the
   * buffer could not be saved first.
   */
  readonly changeOnDisk: (
    request: (revision: string) => Promise<VaultRequestResult<VaultDocument>>,
  ) => Promise<VaultRequestResult<VaultDocument> | null>;
  /** Resolves a conflict by writing the buffer over the file as it is now. */
  readonly overwriteWithMine: () => Promise<boolean>;
  /** Resolves a conflict by taking the file; the buffer stays one undo away. */
  readonly keepTheirs: () => void;
  /** Gives up unsaved text and its draft, for a note that was just deleted on purpose. */
  readonly discard: () => void;
  /** Copies unsaved text to storage now, for when the page is about to go away. */
  readonly persistDraft: () => void;
  /** Stops timers, keeps unsaved text as a draft and starts one last save. */
  readonly dispose: () => void;
}

const EMPTY_STATE: VaultEditState = { text: "", selectionStart: 0, selectionEnd: 0 };

export const EMPTY_VAULT_NOTE_SNAPSHOT: VaultNoteSessionSnapshot = {
  phase: "loading",
  loadFailure: null,
  text: "",
  document: null,
  baseRevision: null,
  dirty: false,
  saving: false,
  saveFailure: null,
  conflict: null,
  canUndo: false,
  canRedo: false,
  bufferEpoch: 0,
};

export function createVaultNoteSession(ports: VaultNoteSessionPorts): VaultNoteSession {
  const listeners = new Set<() => void>();
  let snapshot = EMPTY_VAULT_NOTE_SNAPSHOT;
  let history: VaultEditHistory = createVaultEditHistory(EMPTY_STATE);
  /** The file's text at `baseRevision` as far as this session knows; null when there is no file. */
  let savedText: string | null = null;
  let queue: Promise<unknown> = Promise.resolve();
  let cancelAutosave: (() => void) | null = null;
  let cancelDraftPersist: (() => void) | null = null;
  let disposed = false;

  const isDirty = () => snapshot.phase === "ready" && history.present.text !== savedText;

  const publish = (patch: Partial<VaultNoteSessionSnapshot> = {}) => {
    snapshot = { ...snapshot, ...patch };
    snapshot = {
      ...snapshot,
      text: history.present.text,
      dirty: isDirty(),
      canUndo: history.past.length > 0,
      canRedo: history.future.length > 0,
    };
    for (const listener of listeners) listener();
  };

  const enqueue = <A>(task: () => Promise<A>): Promise<A> => {
    const next = queue.then(task, task);
    queue = next.catch(() => undefined);
    return next;
  };

  const stopTimers = () => {
    cancelAutosave?.();
    cancelAutosave = null;
    cancelDraftPersist?.();
    cancelDraftPersist = null;
  };

  const rememberDraft = () => {
    ports.drafts.remember(ports.draftKey, {
      text: history.present.text,
      baseRevision: snapshot.baseRevision,
      updatedAt: ports.now(),
    });
  };

  const scheduleAutosave = () => {
    cancelAutosave?.();
    cancelAutosave = null;
    if (disposed || snapshot.conflict !== null) return;
    cancelAutosave = ports.schedule(() => {
      cancelAutosave = null;
      void enqueue(save);
    }, VAULT_AUTOSAVE_DELAY_MS);
  };

  /** Keeps the draft and the timers in step with a buffer that just changed. */
  const afterBufferChange = () => {
    if (!isDirty()) {
      stopTimers();
      ports.drafts.clear(ports.draftKey);
      return;
    }
    rememberDraft();
    if (!disposed && cancelDraftPersist === null) {
      cancelDraftPersist = ports.schedule(() => {
        cancelDraftPersist = null;
        ports.drafts.persist(ports.draftKey);
      }, VAULT_DRAFT_PERSIST_DELAY_MS);
    }
    scheduleAutosave();
  };

  /** Replaces the buffer with the file. The selection survives where the text still reaches it. */
  const loadFromDisk = (document: VaultDocument, keepHistory: boolean) => {
    const clamp = (offset: number) => Math.min(offset, document.text.length);
    const next = {
      text: document.text,
      selectionStart: clamp(history.present.selectionStart),
      selectionEnd: clamp(history.present.selectionEnd),
    };
    history = keepHistory
      ? pushVaultEdit(history, next, "command", ports.now())
      : createVaultEditHistory(next);
    savedText = document.text;
    stopTimers();
    ports.drafts.clear(ports.draftKey);
    publish({
      phase: "ready",
      loadFailure: null,
      document,
      baseRevision: document.revision,
      conflict: null,
      saveFailure: null,
      bufferEpoch: snapshot.bufferEpoch + 1,
    });
  };

  /**
   * Brings the session in line with the file as the environment just returned
   * it. `keepHistory` is for a change this client asked for, which the user
   * expects to be able to undo.
   */
  const reconcile = (document: VaultDocument, keepHistory = false) => {
    if (snapshot.phase !== "ready") return;
    if (document.revision === snapshot.baseRevision || document.text === history.present.text) {
      // The same file, or one that already says what the buffer says.
      const sameText = document.text === history.present.text;
      if (sameText) savedText = document.text;
      publish({ document, baseRevision: document.revision, conflict: null });
      // Without a conflict in the way, text still unsaved is due for a save again.
      afterBufferChange();
      return;
    }
    if (!isDirty()) {
      loadFromDisk(document, keepHistory);
      return;
    }
    stopTimers();
    rememberDraft();
    ports.drafts.persist(ports.draftKey);
    publish({
      conflict: { kind: "changed", diskText: document.text, diskRevision: document.revision },
    });
  };

  const fileIsGone = () => {
    if (isDirty()) {
      savedText = null;
      stopTimers();
      rememberDraft();
      ports.drafts.persist(ports.draftKey);
      publish({ document: null, conflict: { kind: "deleted" } });
      return;
    }
    ports.drafts.clear(ports.draftKey);
    publish({
      phase: "failed",
      loadFailure: { ok: false, code: "not_found", message: "This note no longer exists." },
      document: null,
      conflict: null,
    });
  };

  const load = async () => {
    const result = await ports.read();
    if (disposed) return;
    const draft = ports.drafts.read(ports.draftKey);
    if (result.ok) {
      const document = result.value;
      if (draft === null || draft.text === document.text) {
        loadFromDisk(document, false);
        return;
      }
      history = createVaultEditHistory({ text: draft.text, selectionStart: 0, selectionEnd: 0 });
      savedText = document.text;
      const sameBase = draft.baseRevision === document.revision;
      publish({
        phase: "ready",
        loadFailure: null,
        document,
        baseRevision: sameBase ? document.revision : draft.baseRevision,
        conflict: sameBase
          ? null
          : { kind: "changed", diskText: document.text, diskRevision: document.revision },
        bufferEpoch: snapshot.bufferEpoch + 1,
      });
      afterBufferChange();
      return;
    }
    if (result.code === "not_found" && draft !== null) {
      history = createVaultEditHistory({ text: draft.text, selectionStart: 0, selectionEnd: 0 });
      savedText = null;
      publish({
        phase: "ready",
        loadFailure: null,
        document: null,
        baseRevision: null,
        conflict: { kind: "deleted" },
        bufferEpoch: snapshot.bufferEpoch + 1,
      });
      return;
    }
    publish({ phase: "failed", loadFailure: result });
  };

  const save = async (): Promise<boolean> => {
    if (snapshot.phase !== "ready") return false;
    if (!isDirty()) return true;
    if (snapshot.conflict !== null) return false;
    const text = history.present.text;
    const baseRevision = snapshot.baseRevision;
    publish({ saving: true });
    const result = await ports.write({ text, baseRevision });
    if (result.ok) {
      savedText = text;
      publish({
        saving: false,
        saveFailure: null,
        document: result.value,
        baseRevision: result.value.revision,
      });
      // Text typed while the save ran is still unsaved, now against the new revision.
      afterBufferChange();
      return !isDirty();
    }
    if (result.code === "conflict" || result.code === "already_exists") {
      const disk = await ports.read();
      stopTimers();
      rememberDraft();
      ports.drafts.persist(ports.draftKey);
      if (!disk.ok && disk.code === "not_found") {
        savedText = null;
        publish({ saving: false, document: null, conflict: { kind: "deleted" } });
        return false;
      }
      publish({
        saving: false,
        conflict: {
          kind: "changed",
          diskText: disk.ok ? disk.value.text : null,
          diskRevision: disk.ok ? disk.value.revision : null,
        },
      });
      return false;
    }
    if (result.code === "not_found" && baseRevision !== null) {
      publish({ saving: false });
      fileIsGone();
      return false;
    }
    ports.drafts.persist(ports.draftKey);
    publish({ saving: false, saveFailure: result.message });
    return false;
  };

  return {
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    getSnapshot: () => snapshot,
    start() {
      void enqueue(load);
    },
    edit(next, kind) {
      if (snapshot.phase !== "ready") return;
      history = pushVaultEdit(history, next, kind, ports.now());
      publish();
      afterBufferChange();
    },
    undo() {
      const next = undoVaultEdit(history);
      if (next === history || snapshot.phase !== "ready") return null;
      history = next;
      publish();
      afterBufferChange();
      return history.present;
    },
    redo() {
      const next = redoVaultEdit(history);
      if (next === history || snapshot.phase !== "ready") return null;
      history = next;
      publish();
      afterBufferChange();
      return history.present;
    },
    flush() {
      cancelAutosave?.();
      cancelAutosave = null;
      return enqueue(save);
    },
    checkDisk() {
      return enqueue(async () => {
        if (snapshot.phase === "loading") return;
        if (snapshot.phase === "failed") {
          // Through the same door as the first load, so a draft left for the note is found.
          await load();
          return;
        }
        const result = await ports.read();
        if (disposed) return;
        if (result.ok) reconcile(result.value);
        else if (result.code === "not_found") fileIsGone();
      });
    },
    changeOnDisk(request) {
      cancelAutosave?.();
      cancelAutosave = null;
      return enqueue(async () => {
        if (!(await save()) || snapshot.baseRevision === null) return null;
        const result = await request(snapshot.baseRevision);
        if (result.ok && !disposed) reconcile(result.value, true);
        return result;
      });
    },
    overwriteWithMine() {
      return enqueue(async () => {
        const conflict = snapshot.conflict;
        if (conflict === null) return save();
        let revision: string | null = null;
        if (conflict.kind === "changed") {
          revision = conflict.diskRevision;
          if (revision === null) {
            const disk = await ports.read();
            if (!disk.ok && disk.code !== "not_found") {
              publish({ saveFailure: disk.message });
              return false;
            }
            revision = disk.ok ? disk.value.revision : null;
          }
          savedText = revision === null ? null : conflict.diskText;
        } else {
          savedText = null;
        }
        publish({ conflict: null, baseRevision: revision });
        const saved = await save();
        if (!isDirty()) ports.drafts.clear(ports.draftKey);
        return saved;
      });
    },
    keepTheirs() {
      const conflict = snapshot.conflict;
      if (conflict === null) return;
      if (conflict.kind === "deleted" || conflict.diskText === null) {
        // Nothing to take: the text on screen is dropped, as asked.
        savedText = history.present.text;
        publish({ conflict: null });
        afterBufferChange();
        void enqueue(async () => {
          const result = await ports.read();
          if (disposed) return;
          if (result.ok) reconcile(result.value);
          else if (result.code === "not_found") fileIsGone();
        });
        return;
      }
      const next = { text: conflict.diskText, selectionStart: 0, selectionEnd: 0 };
      history = pushVaultEdit(history, next, "command", ports.now());
      savedText = conflict.diskText;
      stopTimers();
      ports.drafts.clear(ports.draftKey);
      publish({
        baseRevision: conflict.diskRevision,
        conflict: null,
        saveFailure: null,
        bufferEpoch: snapshot.bufferEpoch + 1,
      });
    },
    discard() {
      stopTimers();
      savedText = history.present.text;
      ports.drafts.clear(ports.draftKey);
      publish({ conflict: null, saveFailure: null });
    },
    persistDraft() {
      if (!isDirty()) return;
      rememberDraft();
      ports.drafts.persist(ports.draftKey);
    },
    dispose() {
      if (disposed) return;
      stopTimers();
      if (isDirty()) {
        rememberDraft();
        ports.drafts.persist(ports.draftKey);
        // Leaving the note is a reason to save it; the draft covers a save that fails.
        if (snapshot.conflict === null) void enqueue(save);
      }
      disposed = true;
      listeners.clear();
    },
  };
}
