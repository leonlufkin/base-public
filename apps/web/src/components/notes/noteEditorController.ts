import {
  NOTE_LIMITS,
  NoteBlobDigest,
  NoteId,
  type EnvironmentId,
  type Note,
  type NotePagePicture,
  type NotePaperStyle,
} from "@t3tools/contracts";
import { recolorStrokes, removeStrokes } from "@t3tools/shared/baseInk/edit";
import {
  EMPTY_INK_DOCUMENT,
  INK_LIMITS,
  type InkColor,
  type InkDocument,
  type InkStroke,
} from "@t3tools/shared/baseInk/format";

import {
  NoteBlobError,
  PICTURE_TOO_LARGE_MESSAGE,
  getNoteBlob,
  pictureRefusal,
  sha256Hex,
  sniffPicture,
} from "./noteBlobs";
import {
  NOTE_LINE_SPACING_MAXIMUM,
  conflictCopyTitle,
  deleteDocPage,
  draftAsNewNote,
  duplicateDocPage,
  emptyDocPage,
  insertDocPageAfter,
  moveDocPage,
  noteBaselineOf,
  noteCanAddPage,
  noteTextFits,
  pageLoosePictures,
  pictureIsBackdrop,
  truncateUtf8,
  updateDocPage,
  type EditableDocPage,
  type NoteBaseline,
  type NoteDoc,
  type NoteDraft,
} from "./noteDocument";
import {
  noteHistoryOf,
  noteHistoryPush,
  noteHistoryRedo,
  noteHistoryUndo,
  type NoteHistory,
} from "./noteHistory";
import { placedStrokeCopies } from "./noteInkSelection";
import type { NotePoint } from "./noteLayout";
import { NotePictureCache } from "./notePictureCache";
import {
  decideNoteSave,
  initialNoteSaveState,
  noteSaveAllowsReload,
  noteSaveHasUnsavedEdits,
  reduceNoteSave,
  type NoteSaveEvent,
  type NoteSaveState,
} from "./noteSaveMachine";
import {
  NoteRequestError,
  inkByDigest,
  loadNoteDoc,
  supplyMissingBlobs,
  writeNoteDraft,
  type NoteEnvironmentIo,
} from "./noteSync";
import { placePictureFrame } from "./pictureGeometry";
import { UnsavedInkJournal, restoreUnsavedInk } from "./unsavedInkJournal";
import type { UnsavedInkStore } from "./unsavedInkStore";

/** What is selected: strokes the lasso caught on one page, or one picture. */
export type NoteSelection =
  | { readonly kind: "strokes"; readonly pageId: string; readonly ids: ReadonlySet<string> }
  | { readonly kind: "picture"; readonly pageId: string; readonly pictureId: string };

export type NoteLoadState =
  | { readonly status: "loading" }
  | { readonly status: "ready" }
  /** The environment does not hold the note. */
  | { readonly status: "missing" }
  | { readonly status: "failed"; readonly message: string };

export interface NoteEditorSnapshot {
  readonly load: NoteLoadState;
  readonly title: string;
  readonly text: string;
  readonly history: NoteHistory<NoteDoc>;
  readonly selection: NoteSelection | null;
  readonly save: NoteSaveState;
  /** The note as the environment last acknowledged it. */
  readonly note: Note | null;
  readonly readOnly: boolean;
  /** Whether strokes were copied and can be pasted. */
  readonly canPaste: boolean;
}

/** Things the owner is told once, as they happen. */
export type NoteEditorNotice =
  | { readonly type: "restored"; readonly pages: number }
  | { readonly type: "conflict"; readonly copyId: NoteId; readonly copyTitle: string }
  | { readonly type: "blobs-unresolved"; readonly count: number }
  | { readonly type: "ink-limit" };

export interface NoteEditorOptions {
  readonly environmentId: EnvironmentId;
  readonly noteId: NoteId;
  readonly io: NoteEnvironmentIo;
  readonly unsavedInk: UnsavedInkStore;
  /** A new lowercase UUID. */
  readonly mintId: () => string;
  readonly now?: () => number;
  readonly onNotice: (notice: NoteEditorNotice) => void;
}

/** Offset of pasted and duplicated strokes from their source, in page points. */
const PASTE_OFFSET = 16;
/** How long a closed editor keeps retrying a save the environment has not taken. */
const CLOSING_GRACE_MS = 5 * 60_000;

/** The copy that keeps an edit the environment refused, while it is being written. */
interface ConflictCopy {
  readonly id: NoteId;
  readonly title: string;
  /** Identifiers of the copy's pages and pictures by the ones they were copied from. */
  readonly ids: Map<string, string>;
  /** The copy as the environment holds it, null until its first write. */
  baseline: NoteBaseline | null;
}

function failureMessage(cause: unknown): string {
  return cause instanceof Error && cause.message.trim().length > 0
    ? cause.message
    : "The environment request failed.";
}

function failureIsOffline(cause: unknown): boolean {
  // Compared with false: outside a browser the property is absent, which is not offline.
  if (typeof navigator !== "undefined" && navigator.onLine === false) return true;
  if (cause instanceof NoteRequestError) return cause.offline;
  return cause instanceof NoteBlobError && cause.status === null;
}

/**
 * The open note: its pages and undo history, the selection, and the save that
 * follows every change. It outlives renders and is not React state: canvases
 * read it directly while the owner draws, and components subscribe to the
 * snapshot for everything else.
 */
export class NoteEditorController {
  readonly environmentId: EnvironmentId;
  readonly noteId: NoteId;
  readonly pictures: NotePictureCache;

  readonly #io: NoteEnvironmentIo;
  readonly #journal: UnsavedInkJournal;
  readonly #mintId: () => string;
  readonly #now: () => number;
  readonly #onNotice: (notice: NoteEditorNotice) => void;
  readonly #listeners = new Set<() => void>();
  #snapshot: NoteEditorSnapshot;
  #baseline: NoteBaseline | null = null;
  #saving: Promise<void> | null = null;
  #saveTimer: ReturnType<typeof setTimeout> | undefined;
  #loadGeneration = 0;
  #reloading = false;
  #restorePending = false;
  /** The note's revision in the environment's list: undefined before the list arrives, null when it lacks the note. */
  #listedRevision: number | null | undefined;
  /** Pages whose image the environment lost; the next save renders them again. */
  readonly #rerender = new Set<string>();
  #copy: ConflictCopy | null = null;
  #clipboard: { readonly strokes: ReadonlyArray<InkStroke>; pastes: number } | null = null;
  /** When the closed editor gives up on an unsaved edit; null while open. */
  #closingDeadline: number | null = null;
  #released = false;

  constructor(options: NoteEditorOptions) {
    this.environmentId = options.environmentId;
    this.noteId = options.noteId;
    this.#io = options.io;
    this.#mintId = options.mintId;
    this.#now = options.now ?? Date.now;
    this.#onNotice = options.onNotice;
    this.#journal = new UnsavedInkJournal(
      options.unsavedInk,
      options.environmentId,
      options.noteId,
      () => (this.#baseline === null ? null : { doc: this.doc, baseline: this.#baseline }),
      this.#now,
    );
    this.pictures = new NotePictureCache((digest) =>
      getNoteBlob(options.io.readGrant, options.noteId, digest, NOTE_LIMITS.maximumBlobBytes),
    );
    this.#snapshot = {
      load: { status: "loading" },
      title: "",
      text: "",
      history: noteHistoryOf<NoteDoc>([]),
      selection: null,
      save: initialNoteSaveState(0),
      note: null,
      readOnly: true,
      canPaste: false,
    };
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  };

  readonly getSnapshot = (): NoteEditorSnapshot => this.#snapshot;

  get doc(): NoteDoc {
    return this.#snapshot.history.present;
  }

  /** Whether the owner's input may change the note right now. */
  get editable(): boolean {
    const { load, readOnly, save } = this.#snapshot;
    return (
      load.status === "ready" &&
      !readOnly &&
      save.phase !== "deleted" &&
      this.#closingDeadline === null
    );
  }

  editablePage(pageId: string): EditableDocPage | null {
    const page = this.doc.find((entry) => entry.id === pageId);
    return page === undefined || page.frozen !== null ? null : page;
  }

  /** Without write access the note is shown and nothing is ever saved. */
  setReadOnly(readOnly: boolean): void {
    if (this.#snapshot.readOnly === readOnly) return;
    this.#set({ readOnly });
    if (readOnly) return;
    void this.#restoreUnsavedInk();
    this.#arm();
  }

  // MARK: Loading

  /** Fetches the note and its ink, then puts back any ink this device never got saved. */
  async load(): Promise<void> {
    const generation = (this.#loadGeneration += 1);
    if (this.#snapshot.load.status !== "ready") this.#set({ load: { status: "loading" } });
    try {
      const note = await this.#io.getNote(this.noteId);
      if (generation !== this.#loadGeneration) return;
      if (note === null) {
        this.#set({ load: { status: "missing" } });
        return;
      }
      const doc = await loadNoteDoc(this.#io, note, this.#knownInk());
      if (generation !== this.#loadGeneration) return;
      this.#adopt(note, doc);
      this.#restorePending = true;
      await this.#restoreUnsavedInk();
    } catch (cause) {
      if (generation !== this.#loadGeneration) return;
      this.#set({ load: { status: "failed", message: failureMessage(cause) } });
    }
  }

  /**
   * Tells the editor what the environment's list says of this note. A newer
   * revision replaces the open note in place when nothing local would be lost.
   */
  observeListedRevision(revision: number | null): void {
    this.#listedRevision = revision;
    void this.#followEnvironment(false);
  }

  #knownInk(): ReadonlyMap<string, InkDocument> {
    return this.#baseline === null ? new Map() : inkByDigest(this.#baseline);
  }

  #adopt(note: Note, doc: NoteDoc): void {
    const before = this.doc;
    this.#baseline = noteBaselineOf(note, doc);
    this.#set({
      load: { status: "ready" },
      title: note.title,
      text: note.text,
      history: noteHistoryOf(doc),
      selection: null,
      note,
    });
    this.#dispatch({ type: "loaded", revision: note.revision });
    // The pages now are what the environment holds: records of the ones replaced are done with.
    this.#journal.write(before.map((page) => page.id));
  }

  /**
   * Replaces the open note with the environment's when that one is newer and
   * nothing local would be lost. `force` asks the environment even when its
   * list has not shown a newer revision.
   */
  async #followEnvironment(force: boolean): Promise<void> {
    const listed = this.#listedRevision;
    const baseline = this.#baseline;
    if (
      this.#reloading ||
      this.#closingDeadline !== null ||
      baseline === null ||
      this.#snapshot.load.status !== "ready" ||
      !noteSaveAllowsReload(this.#snapshot.save)
    ) {
      return;
    }
    if (!force && (listed === undefined || (listed !== null && listed <= baseline.note.revision))) {
      return;
    }
    this.#reloading = true;
    try {
      const note = await this.#io.getNote(this.noteId);
      if (!noteSaveAllowsReload(this.#snapshot.save) || this.#baseline !== baseline) return;
      if (note === null) {
        this.#set({ load: { status: "missing" } });
        return;
      }
      // The list can trail a note this editor just wrote; take the note's word.
      if (this.#listedRevision === null) this.#listedRevision = note.revision;
      if (note.revision === baseline.note.revision) return;
      const doc = await loadNoteDoc(this.#io, note, this.#knownInk());
      // Ink drawn while the pages loaded stays: its save is refused and kept as a copy.
      if (noteSaveAllowsReload(this.#snapshot.save) && this.#baseline === baseline) {
        this.#adopt(note, doc);
      }
    } catch {
      // A failed background reload leaves the open note as it is; the next list update tries again.
    } finally {
      this.#reloading = false;
    }
  }

  async #restoreUnsavedInk(): Promise<void> {
    if (!this.#restorePending || this.#snapshot.readOnly || this.#baseline === null) return;
    this.#restorePending = false;
    const records = await this.#journal.records();
    const baseline = this.#baseline;
    if (records.length === 0 || baseline === null || !this.editable) return;
    const result = restoreUnsavedInk(this.doc, baseline, records);
    this.#journal.write(result.settled);
    if (result.restored === 0) return;
    if (result.staleRevision !== null) {
      this.#baseline = {
        ...baseline,
        note: { ...baseline.note, revision: result.staleRevision },
      };
    }
    this.#set({ history: noteHistoryPush(this.#snapshot.history, result.doc) });
    this.#dispatch({ type: "edited", at: this.#now() });
    this.#onNotice({ type: "restored", pages: result.restored });
  }

  // MARK: Editing

  /** Records `doc` as the next undo step and schedules its save. */
  commit(doc: NoteDoc, selection?: NoteSelection | null): void {
    if (!this.editable) return;
    const before = this.doc;
    if (doc === before) {
      if (selection !== undefined) this.select(selection);
      return;
    }
    this.#journal.track(before, doc);
    this.#set({ history: noteHistoryPush(this.#snapshot.history, doc) });
    this.#set({ selection: selection === undefined ? this.#keptSelection() : selection });
    this.#dispatch({ type: "edited", at: this.#now() });
  }

  undo(): void {
    this.#travel(noteHistoryUndo(this.#snapshot.history));
  }

  redo(): void {
    this.#travel(noteHistoryRedo(this.#snapshot.history));
  }

  #travel(history: NoteHistory<NoteDoc>): void {
    if (!this.editable || history === this.#snapshot.history) return;
    this.#journal.track(this.doc, history.present);
    this.#set({ history, selection: null });
    this.#dispatch({ type: "edited", at: this.#now() });
  }

  /** Selects strokes or a picture. A page's backdrop is the page itself and is never selected. */
  select(selection: NoteSelection | null): void {
    const page =
      selection?.kind === "picture"
        ? this.doc.find((entry) => entry.id === selection.pageId)
        : undefined;
    const next =
      selection?.kind === "picture" &&
      page !== undefined &&
      pictureIsBackdrop(page, selection.pictureId)
        ? null
        : selection;
    if (this.#snapshot.selection !== next) this.#set({ selection: next });
  }

  /** The selection, or null when the pages no longer have what it names. */
  #keptSelection(): NoteSelection | null {
    const { selection } = this.#snapshot;
    if (selection === null) return null;
    const page = this.editablePage(selection.pageId);
    if (page === null) return null;
    if (selection.kind === "picture") {
      return pageLoosePictures(page).some((picture) => picture.id === selection.pictureId)
        ? selection
        : null;
    }
    return page.ink.strokes.some((stroke) => selection.ids.has(stroke.id)) ? selection : null;
  }

  setTitle(title: string): void {
    if (!this.editable) return;
    const bounded = truncateUtf8(title.replaceAll(/[\r\n]+/g, " "), NOTE_LIMITS.maximumTitleBytes);
    if (bounded === this.#snapshot.title) return;
    this.#set({ title: bounded });
    this.#dispatch({ type: "edited", at: this.#now() });
  }

  /** False when the note cannot take the text: it is read-only, or the text is larger than a note holds. */
  setText(text: string): boolean {
    if (!this.editable || !noteTextFits(text)) return false;
    if (text === this.#snapshot.text) return true;
    this.#set({ text });
    this.#dispatch({ type: "edited", at: this.#now() });
    return true;
  }

  /** Adds strokes on top of a page's ink. False when the page cannot take them. */
  addStrokes(pageId: string, strokes: ReadonlyArray<InkStroke>, select: boolean): boolean {
    const page = this.editablePage(pageId);
    if (!this.editable || page === null || strokes.length === 0) return false;
    if (page.ink.strokes.length + strokes.length > INK_LIMITS.maximumStrokes) {
      this.#onNotice({ type: "ink-limit" });
      return false;
    }
    const ink = { ...page.ink, strokes: [...page.ink.strokes, ...strokes] };
    this.commit(
      updateDocPage(this.doc, pageId, (entry) => ({ ...entry, ink })),
      select
        ? { kind: "strokes", pageId, ids: new Set(strokes.map((stroke) => stroke.id)) }
        : undefined,
    );
    return true;
  }

  /** Replaces a page's ink, as an eraser pass or a moved selection does. */
  setInk(pageId: string, ink: InkDocument, selection?: NoteSelection | null): void {
    this.commit(
      updateDocPage(this.doc, pageId, (page) => (page.ink === ink ? page : { ...page, ink })),
      selection,
    );
  }

  deleteSelection(): void {
    const { selection } = this.#snapshot;
    if (selection === null) return;
    this.commit(
      updateDocPage(this.doc, selection.pageId, (page) =>
        selection.kind === "picture"
          ? pictureIsBackdrop(page, selection.pictureId)
            ? page
            : {
                ...page,
                pictures: page.pictures.filter((picture) => picture.id !== selection.pictureId),
              }
          : { ...page, ink: removeStrokes(page.ink, selection.ids) },
      ),
      null,
    );
  }

  recolorSelection(color: InkColor): void {
    const { selection } = this.#snapshot;
    if (selection?.kind !== "strokes") return;
    const page = this.editablePage(selection.pageId);
    if (page !== null) this.setInk(page.id, recolorStrokes(page.ink, selection.ids, color));
  }

  #selectedStrokes(): ReadonlyArray<InkStroke> {
    const { selection } = this.#snapshot;
    if (selection?.kind !== "strokes") return [];
    const page = this.editablePage(selection.pageId);
    return page === null ? [] : page.ink.strokes.filter((stroke) => selection.ids.has(stroke.id));
  }

  duplicateSelection(): void {
    const { selection } = this.#snapshot;
    if (selection === null) return;
    const page = this.editablePage(selection.pageId);
    if (page === null) return;
    if (selection.kind === "strokes") {
      this.addStrokes(
        page.id,
        placedStrokeCopies(this.#selectedStrokes(), PASTE_OFFSET, page, this.#mintId),
        true,
      );
      return;
    }
    const source = pageLoosePictures(page).find((picture) => picture.id === selection.pictureId);
    if (source === undefined || page.pictures.length >= NOTE_LIMITS.maximumPicturesPerPage) return;
    const copy = {
      ...source,
      id: this.#mintId(),
      x: source.x + PASTE_OFFSET,
      y: source.y + PASTE_OFFSET,
    };
    this.commit(
      updateDocPage(this.doc, page.id, (entry) => ({
        ...entry,
        pictures: [...entry.pictures, copy],
      })),
      { kind: "picture", pageId: page.id, pictureId: copy.id },
    );
  }

  /** Remembers the selected strokes for `paste`. False when no strokes are selected. */
  copySelection(): boolean {
    const strokes = this.#selectedStrokes();
    if (strokes.length === 0) return false;
    this.#clipboard = { strokes, pastes: 0 };
    if (!this.#snapshot.canPaste) this.#set({ canPaste: true });
    return true;
  }

  cutSelection(): boolean {
    if (!this.editable || !this.copySelection()) return false;
    // The first paste after a cut lands where the strokes were.
    if (this.#clipboard !== null) this.#clipboard.pastes = -1;
    this.deleteSelection();
    return true;
  }

  /** Puts the copied strokes on a page, each paste a step further from the original. */
  paste(pageId: string): boolean {
    const page = this.editablePage(pageId);
    if (!this.editable || page === null || this.#clipboard === null) return false;
    this.#clipboard.pastes += 1;
    return this.addStrokes(
      pageId,
      placedStrokeCopies(
        this.#clipboard.strokes,
        this.#clipboard.pastes * PASTE_OFFSET,
        page,
        this.#mintId,
      ),
      true,
    );
  }

  // MARK: Pages

  canAddPage(): boolean {
    return noteCanAddPage(this.doc);
  }

  /** Adds an empty page with the same paper after `pageId` and returns its id. */
  addPageAfter(pageId: string | null): string | null {
    if (!this.editable || !this.canAddPage()) return null;
    const index =
      pageId === null ? this.doc.length - 1 : this.doc.findIndex((page) => page.id === pageId);
    const page = emptyDocPage(
      this.#mintId(),
      EMPTY_INK_DOCUMENT,
      this.doc[index] ?? this.doc.at(-1),
    );
    this.commit(insertDocPageAfter(this.doc, index, page));
    return page.id;
  }

  duplicatePage(pageId: string): void {
    this.commit(duplicateDocPage(this.doc, pageId, this.#mintId));
  }

  /** Removes a page. A note keeps at least one: the last is replaced by an empty page of the same paper. */
  deletePage(pageId: string): void {
    const page = this.doc.find((entry) => entry.id === pageId);
    if (page === undefined) return;
    const rest = deleteDocPage(this.doc, pageId);
    this.commit(
      rest.length > 0 ? rest : [emptyDocPage(this.#mintId(), EMPTY_INK_DOCUMENT, page)],
      null,
    );
  }

  movePage(pageId: string, offset: number): void {
    const index = this.doc.findIndex((page) => page.id === pageId);
    if (index !== -1) this.commit(moveDocPage(this.doc, index, index + offset));
  }

  setPaper(
    pageId: string,
    paper: {
      readonly paper?: NotePaperStyle;
      readonly paperColor?: string;
      readonly lineSpacing?: number;
    },
  ): void {
    this.commit(
      updateDocPage(this.doc, pageId, (page) => {
        const lineSpacing =
          paper.lineSpacing === undefined || !Number.isFinite(paper.lineSpacing)
            ? page.lineSpacing
            : Math.min(NOTE_LINE_SPACING_MAXIMUM, Math.max(0, paper.lineSpacing));
        const next = {
          ...page,
          paper: paper.paper ?? page.paper,
          paperColor: paper.paperColor ?? page.paperColor,
          lineSpacing,
        };
        return next.paper === page.paper &&
          next.paperColor === page.paperColor &&
          next.lineSpacing === page.lineSpacing
          ? page
          : next;
      }),
    );
  }

  // MARK: Pictures

  /**
   * Places a picture file on a page, centred on `center` or on the page.
   * Resolves with the reason when it cannot be added, null when it was.
   */
  async addPicture(pageId: string, file: Blob, center?: NotePoint): Promise<string | null> {
    if (!this.editable) return "This note cannot be edited right now.";
    if (file.size > NOTE_LIMITS.maximumBlobBytes) return PICTURE_TOO_LARGE_MESSAGE;
    const bytes = new Uint8Array(await file.arrayBuffer());
    const refusal = pictureRefusal(bytes);
    if (refusal !== null) return refusal;
    const digest = await sha256Hex(bytes);
    if (!this.pictures.hold(digest, bytes)) {
      return "Too many pictures are waiting to be saved. Try again once the note has saved.";
    }
    await this.pictures.ensure(digest);
    const page = this.editablePage(pageId);
    if (!this.editable || page === null) return "This page cannot be edited here.";
    if (page.pictures.length >= NOTE_LIMITS.maximumPicturesPerPage) {
      return `A page holds at most ${NOTE_LIMITS.maximumPicturesPerPage} pictures.`;
    }
    const natural = this.pictures.get(digest) ??
      sniffPicture(bytes)?.size ?? { width: 320, height: 240 };
    const picture: NotePagePicture = {
      id: this.#mintId(),
      sha256: NoteBlobDigest.make(digest),
      ...placePictureFrame(natural, page, center),
    };
    this.commit(
      updateDocPage(this.doc, pageId, (entry) => ({
        ...entry,
        pictures: [...entry.pictures, picture],
      })),
      { kind: "picture", pageId, pictureId: picture.id },
    );
    return null;
  }

  /**
   * Replaces one picture's frame, as a finished move, resize or rotation does.
   * A backdrop keeps the frame it has.
   */
  setPicture(pageId: string, picture: NotePagePicture): void {
    this.commit(
      updateDocPage(this.doc, pageId, (page) =>
        pictureIsBackdrop(page, picture.id)
          ? page
          : {
              ...page,
              pictures: page.pictures.map((entry) => (entry.id === picture.id ? picture : entry)),
            },
      ),
    );
  }

  // MARK: Saving

  /**
   * Saves now instead of after the usual pause. Resolves true once the
   * environment holds everything, false when the save failed or was refused.
   */
  async flush(): Promise<boolean> {
    this.#journal.write();
    // A save already in flight may have started before the latest edit.
    if (this.#saving !== null) await this.#saving;
    this.#dispatch({ type: "flush", at: this.#now() });
    if (this.#saving !== null) await this.#saving;
    const { save } = this.#snapshot;
    return save.phase === "idle" && !noteSaveHasUnsavedEdits(save);
  }

  /** The environment is reachable again: retry a failed save now, and pictures that failed to load. */
  online(): void {
    this.pictures.retryFailed();
    this.#dispatch({ type: "online", at: this.#now() });
  }

  /**
   * Saves, then takes the environment's version when it holds another one.
   * Resolves with the revision both now agree on, null when they do not.
   */
  async reconcile(): Promise<number | null> {
    if (!(await this.flush())) return null;
    await this.#followEnvironment(true);
    const { save } = this.#snapshot;
    return this.#baseline !== null && noteSaveAllowsReload(save)
      ? this.#baseline.note.revision
      : null;
  }

  /**
   * Supplies blobs the environment reports missing for the open note, saving
   * a new revision when a page image has to be rendered again. False when the
   * editor could not supply every one.
   */
  async supplyMissing(missing: ReadonlyArray<string>): Promise<boolean> {
    const baseline = this.#baseline;
    if (baseline === null || !this.editable) return false;
    try {
      const supplied = await supplyMissingBlobs(this.#io, this.pictures, baseline, missing);
      if (supplied.rerender.size > 0) {
        for (const pageId of supplied.rerender) this.#rerender.add(pageId);
        this.#dispatch({ type: "edited", at: this.#now() });
        if (!(await this.flush())) return false;
      }
      return supplied.unresolved.length === 0;
    } catch {
      return false;
    }
  }

  /**
   * Keeps the edit of a note that was deleted on the environment as a new
   * note, and resolves with its id. Rejects when the environment did not store it.
   */
  async keepAsNewNote(): Promise<NoteId> {
    const copy = (this.#copy ??= this.#newCopy(this.#snapshot.title));
    await this.#writeCopy(copy);
    this.#copy = null;
    await this.#journal.clear();
    return copy.id;
  }

  /** Drops the edit of a note that was deleted on the environment. */
  async discardLocalEdit(): Promise<void> {
    await this.#journal.clear();
  }

  #draft(): NoteDraft {
    return { title: this.#snapshot.title, text: this.#snapshot.text, doc: this.doc };
  }

  #set(patch: Partial<NoteEditorSnapshot>): void {
    this.#snapshot = { ...this.#snapshot, ...patch };
    for (const listener of this.#listeners) listener();
  }

  #apply(event: NoteSaveEvent): void {
    const save = reduceNoteSave(this.#snapshot.save, event);
    if (save !== this.#snapshot.save) this.#set({ save });
  }

  #dispatch(event: NoteSaveEvent): void {
    this.#apply(event);
    this.#arm();
  }

  /** Starts the save that is due, or wakes up when the next one is. */
  #arm(): void {
    clearTimeout(this.#saveTimer);
    this.#saveTimer = undefined;
    if (
      this.#released ||
      this.#saving !== null ||
      this.#baseline === null ||
      this.#snapshot.readOnly
    ) {
      return;
    }
    const decision = decideNoteSave(this.#snapshot.save, this.#now());
    if (decision.type === "wait") {
      this.#saveTimer = setTimeout(() => this.#arm(), decision.milliseconds);
    } else if (decision.type === "save") {
      this.#apply({ type: "started" });
      this.#saving = this.#save().finally(() => {
        this.#saving = null;
        this.#arm();
        this.#releaseWhenSettled();
        void this.#followEnvironment(false);
      });
    }
  }

  async #save(): Promise<void> {
    const baseline = this.#baseline;
    if (baseline === null) return;
    const draft = this.#draft();
    const rerender = new Set(this.#rerender);
    try {
      const outcome = await writeNoteDraft(this.#io, this.pictures, {
        baseline,
        draft,
        sourceNoteId: this.noteId,
        now: new Date(this.#now()),
        rerender,
      });
      if (outcome.type === "deleted") {
        this.#apply({ type: "deleted" });
        return;
      }
      if (outcome.type === "conflict") {
        this.#apply({ type: "conflict" });
        await this.#keepConflictCopy(outcome.note);
        return;
      }
      const acknowledged = outcome.type === "stored" ? outcome.baseline : baseline;
      for (const pageId of rerender) this.#rerender.delete(pageId);
      this.#baseline = acknowledged;
      if (this.#snapshot.note !== acknowledged.note) this.#set({ note: acknowledged.note });
      // Ink the environment now holds no longer needs its copy on this device.
      this.#journal.write(draft.doc.map((page) => page.id));
      this.#apply({ type: "stored", revision: acknowledged.note.revision, at: this.#now() });
      if (outcome.type === "stored" && outcome.unresolved.length > 0) {
        this.#onNotice({ type: "blobs-unresolved", count: outcome.unresolved.length });
      }
    } catch (cause) {
      this.#apply({
        type: "failed",
        reason: failureMessage(cause),
        offline: failureIsOffline(cause),
        at: this.#now(),
      });
    }
  }

  /**
   * The environment holds another version: keeps the local edit as a note of
   * its own, then continues on the environment's. The owner can keep writing
   * meanwhile; the copy is written again until it has everything.
   */
  async #keepConflictCopy(held: Note): Promise<void> {
    const heldDoc = await loadNoteDoc(this.#io, held, this.#knownInk());
    const copy = (this.#copy ??= this.#newCopy(conflictCopyTitle(this.#snapshot.title)));
    for (;;) {
      const version = this.#snapshot.save.editVersion;
      await this.#writeCopy(copy);
      if (this.#snapshot.save.editVersion === version) break;
    }
    this.#copy = null;
    this.#rerender.clear();
    this.#adopt(held, heldDoc);
    this.#onNotice({ type: "conflict", copyId: copy.id, copyTitle: copy.title });
  }

  #newCopy(title: string): ConflictCopy {
    return { id: NoteId.make(this.#mintId()), title, ids: new Map(), baseline: null };
  }

  /** Writes the pages as they are now to a copy; a write that failed can be repeated. */
  async #writeCopy(copy: ConflictCopy): Promise<void> {
    const now = new Date(this.#now());
    const fresh = draftAsNewNote(this.#draft(), {
      id: copy.id,
      title: copy.title,
      device: this.#io.deviceName(),
      now,
      copyId: (sourceId) => {
        const known = copy.ids.get(sourceId) ?? this.#mintId();
        copy.ids.set(sourceId, known);
        return known;
      },
    });
    const outcome = await writeNoteDraft(this.#io, this.pictures, {
      baseline: copy.baseline ?? fresh.baseline,
      draft: fresh.draft,
      sourceNoteId: this.noteId,
      now,
    });
    if (outcome.type === "stored") {
      copy.baseline = outcome.baseline;
      if (outcome.unresolved.length > 0) {
        this.#onNotice({ type: "blobs-unresolved", count: outcome.unresolved.length });
      }
    } else if (outcome.type !== "unchanged") {
      throw new NoteRequestError("The environment did not keep the copy of this edit.", false);
    }
  }

  /** Saves what is unsaved, then releases the editor's timers and pictures. */
  dispose(): void {
    if (this.#closingDeadline !== null) return;
    this.#closingDeadline = this.#now() + CLOSING_GRACE_MS;
    this.#listeners.clear();
    void this.flush().finally(() => this.#releaseWhenSettled());
  }

  /** A closed editor lets go once the environment has its edits, or after the grace period. */
  #releaseWhenSettled(): void {
    if (this.#closingDeadline === null || this.#released || this.#saving !== null) return;
    const { save, readOnly } = this.#snapshot;
    const unsaved = !readOnly && this.#baseline !== null && noteSaveHasUnsavedEdits(save);
    if (unsaved && save.phase !== "deleted" && this.#now() < this.#closingDeadline) return;
    this.#released = true;
    clearTimeout(this.#saveTimer);
    this.#journal.dispose();
    this.pictures.dispose();
  }
}
