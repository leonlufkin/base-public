import {
  NOTE_LIMITS,
  NOTE_PAGE_DEFAULT_HEIGHT,
  NOTE_PAGE_DEFAULT_WIDTH,
  type Note,
  type NoteId,
  type NotePage,
  type NotePagePicture,
  type NotePageTextLine,
  type NotePaperStyle,
} from "@t3tools/contracts";
import type { InkDocument } from "@t3tools/shared/baseInk/format";
import { noteDisplayTitle, noteTimestamp } from "@t3tools/shared/baseNotes";

import { sanitizePicture } from "./pictureGeometry";

/**
 * The open note as the editor holds it: pages with their ink in memory, each
 * an immutable value. Comparing a page with the one the environment last
 * acknowledged, by identity, is how the editor knows what a save must write.
 */

const NOTE_PAGE_MINIMUM_SIDE = 64;
const NOTE_PAGE_MAXIMUM_SIDE = 4096;
export const NOTE_LINE_SPACING_MAXIMUM = 256;

/** Why a page cannot be edited here. Its blobs are carried through every save unchanged. */
export interface FrozenNotePage {
  /** `legacy`: PencilKit data without an ink document. `invalid`: the ink document was refused. */
  readonly kind: "legacy" | "invalid";
  readonly reason: string;
  readonly drawingSha256: string;
  readonly inkSha256: string;
  readonly imageSha256: string;
  readonly recognizedText: string;
}

interface DocPageSurface {
  readonly id: string;
  readonly paper: NotePaperStyle;
  readonly paperColor: string;
  readonly width: number;
  readonly height: number;
  readonly lineSpacing: number;
  /** Bottom first, under the ink. The backdrop is drawn under the rest wherever it is listed. */
  readonly pictures: ReadonlyArray<NotePagePicture>;
  /** The picture that is the page itself, as for a page of a PDF; empty for a page without one. */
  readonly backdropPictureId: string;
  /** Lines of printed text in the backdrop. The editor never changes them. */
  readonly textLines: ReadonlyArray<NotePageTextLine>;
}

export interface EditableDocPage extends DocPageSurface {
  readonly ink: InkDocument;
  readonly frozen: null;
}

export interface FrozenDocPage extends DocPageSurface {
  readonly ink: null;
  readonly frozen: FrozenNotePage;
}

export type DocPage = EditableDocPage | FrozenDocPage;
export type NoteDoc = ReadonlyArray<DocPage>;

/** What loading a page's ink gave. */
export type LoadedPageInk =
  | { readonly type: "ink"; readonly document: InkDocument }
  | { readonly type: "frozen"; readonly kind: FrozenNotePage["kind"]; readonly reason: string };

export const LEGACY_PAGE_REASON =
  "This page was written before handwriting could be edited outside the iPhone and iPad app. Open the note once there to make it editable here.";

/** A page with PencilKit data and no ink document predates ink documents. */
export function notePageIsLegacy(page: Pick<NotePage, "drawingSha256" | "inkSha256">): boolean {
  return page.drawingSha256.length > 0 && page.inkSha256.length === 0;
}

function boundedSide(value: number, fallback: number): number {
  if (!Number.isFinite(value)) return fallback;
  return Math.min(NOTE_PAGE_MAXIMUM_SIDE, Math.max(NOTE_PAGE_MINIMUM_SIDE, value));
}

type PagePictures = Pick<DocPageSurface, "pictures" | "backdropPictureId">;

/** Whether `pictureId` names the page's backdrop, which the picture tools leave alone. */
export function pictureIsBackdrop(page: PagePictures, pictureId: string): boolean {
  return page.backdropPictureId.length > 0 && page.backdropPictureId === pictureId;
}

/** The page's backdrop, null for a page without one. */
export function pageBackdrop(page: PagePictures): NotePagePicture | null {
  if (page.backdropPictureId.length === 0) return null;
  return page.pictures.find((picture) => picture.id === page.backdropPictureId) ?? null;
}

/** The pictures that can be selected and changed, bottom first: every one but the backdrop. */
export function pageLoosePictures(page: PagePictures): ReadonlyArray<NotePagePicture> {
  return page.backdropPictureId.length === 0
    ? page.pictures
    : page.pictures.filter((picture) => picture.id !== page.backdropPictureId);
}

/** The page's pictures in the order they are drawn: the backdrop, then the rest bottom first. */
export function picturesInDrawingOrder(page: PagePictures): ReadonlyArray<NotePagePicture> {
  const backdrop = pageBackdrop(page);
  return backdrop === null ? page.pictures : [backdrop, ...pageLoosePictures(page)];
}

/** A stored page with its ink, every number bounded before anything draws it. */
export function docPageFromNote(page: NotePage, loaded: LoadedPageInk): DocPage {
  const width = boundedSide(page.width, NOTE_PAGE_DEFAULT_WIDTH);
  const height = boundedSide(page.height, NOTE_PAGE_DEFAULT_HEIGHT);
  const pictures = page.pictures
    .slice(0, NOTE_LIMITS.maximumPicturesPerPage)
    .map((picture) => sanitizePicture(picture));
  const surface: DocPageSurface = {
    id: page.id,
    paper: page.paper,
    paperColor: page.paperColor,
    width,
    height,
    lineSpacing:
      Number.isFinite(page.lineSpacing) && page.lineSpacing > 0
        ? Math.min(NOTE_LINE_SPACING_MAXIMUM, page.lineSpacing)
        : 0,
    pictures,
    // An id that names no picture here would be refused by the environment on the next save.
    backdropPictureId: pictures.some((picture) => picture.id === page.backdropPictureId)
      ? page.backdropPictureId
      : "",
    textLines:
      page.textLines.length > NOTE_LIMITS.maximumTextLinesPerPage
        ? page.textLines.slice(0, NOTE_LIMITS.maximumTextLinesPerPage)
        : page.textLines,
  };
  if (loaded.type === "ink") return { ...surface, ink: loaded.document, frozen: null };
  return {
    ...surface,
    ink: null,
    frozen: {
      kind: loaded.kind,
      reason: loaded.reason,
      drawingSha256: page.drawingSha256,
      inkSha256: page.inkSha256,
      imageSha256: page.imageSha256,
      recognizedText: page.recognizedText,
    },
  };
}

/** A new empty page that takes its paper from `like`. */
export function emptyDocPage(
  id: string,
  ink: InkDocument,
  like?: Pick<DocPage, "paper" | "paperColor" | "width" | "height" | "lineSpacing">,
): EditableDocPage {
  return {
    id,
    paper: like?.paper ?? "ruled",
    paperColor: like?.paperColor ?? "white",
    width: like?.width ?? NOTE_PAGE_DEFAULT_WIDTH,
    height: like?.height ?? NOTE_PAGE_DEFAULT_HEIGHT,
    lineSpacing: like?.lineSpacing ?? 0,
    pictures: [],
    backdropPictureId: "",
    textLines: [],
    ink,
    frozen: null,
  };
}

export function noteCanAddPage(doc: NoteDoc): boolean {
  return doc.length < NOTE_LIMITS.maximumPages;
}

/** The document with `page` placed after position `index`; -1 puts it first. */
export function insertDocPageAfter(doc: NoteDoc, index: number, page: DocPage): NoteDoc {
  if (!noteCanAddPage(doc)) return doc;
  const position = Math.min(doc.length, Math.max(0, index + 1));
  return [...doc.slice(0, position), page, ...doc.slice(position)];
}

/** A copy of a page under new identifiers, placed right after it. */
export function duplicateDocPage(doc: NoteDoc, pageId: string, mintId: () => string): NoteDoc {
  const index = doc.findIndex((page) => page.id === pageId);
  const source = doc[index];
  if (source === undefined) return doc;
  const id = mintId();
  let backdropPictureId = "";
  const pictures = source.pictures.map((picture) => {
    const copied = { ...picture, id: mintId() };
    // The copy's backdrop is the copy of the source's, under its new identifier.
    if (backdropPictureId.length === 0 && pictureIsBackdrop(source, picture.id)) {
      backdropPictureId = copied.id;
    }
    return copied;
  });
  const copy: DocPage = { ...source, id, pictures, backdropPictureId };
  return insertDocPageAfter(doc, index, copy);
}

export function deleteDocPage(doc: NoteDoc, pageId: string): NoteDoc {
  return doc.some((page) => page.id === pageId) ? doc.filter((page) => page.id !== pageId) : doc;
}

/** The document with the page at `from` moved to position `to`. */
export function moveDocPage(doc: NoteDoc, from: number, to: number): NoteDoc {
  const page = doc[from];
  const target = Math.min(doc.length - 1, Math.max(0, to));
  if (page === undefined || target === from) return doc;
  const rest = [...doc.slice(0, from), ...doc.slice(from + 1)];
  return [...rest.slice(0, target), page, ...rest.slice(target)];
}

/** The document with one editable page replaced by `change`'s result; frozen pages never change. */
export function updateDocPage(
  doc: NoteDoc,
  pageId: string,
  change: (page: EditableDocPage) => EditableDocPage,
): NoteDoc {
  let changed = false;
  const next = doc.map((page) => {
    if (page.id !== pageId || page.frozen !== null) return page;
    const updated = change(page);
    if (updated !== page) changed = true;
    return updated;
  });
  return changed ? next : doc;
}

/** The note the environment last acknowledged, and the pages the editor showed for it. */
export interface NoteBaseline {
  readonly note: Note;
  readonly pages: ReadonlyMap<string, DocPage>;
}

export function noteBaselineOf(note: Note, doc: NoteDoc): NoteBaseline {
  return { note, pages: new Map(doc.map((page) => [page.id, page])) };
}

/** The typed parts of the note that are saved with its pages. */
export interface NoteDraft {
  readonly title: string;
  readonly text: string;
  readonly doc: NoteDoc;
}

export interface PageSavePlan {
  readonly page: DocPage;
  /** The page as the environment holds it, null for one it has never seen. */
  readonly base: NotePage | null;
  /** The ink differs from the stored ink document, which must be written again. */
  readonly writeInk: boolean;
  /** Something visible changed, so the page's image must be rendered again. */
  readonly renderImage: boolean;
}

export interface NoteSavePlan {
  readonly pages: ReadonlyArray<PageSavePlan>;
  /** False when the draft is exactly what the environment holds. */
  readonly changed: boolean;
}

function surfaceDiffers(left: DocPage, right: DocPage): boolean {
  return (
    left.paper !== right.paper ||
    left.paperColor !== right.paperColor ||
    left.width !== right.width ||
    left.height !== right.height ||
    left.lineSpacing !== right.lineSpacing ||
    left.pictures !== right.pictures
  );
}

/**
 * What saving `draft` over `baseline` has to write, page by page. `rerender`
 * names pages whose image is rendered again though nothing on them changed,
 * because the environment has lost it.
 */
export function planNoteSave(
  baseline: NoteBaseline,
  draft: NoteDraft,
  rerender?: ReadonlySet<string>,
): NoteSavePlan {
  const stored = new Map(baseline.note.pages.map((page) => [page.id, page]));
  const pages = draft.doc.map((page): PageSavePlan => {
    const base = stored.get(page.id) ?? null;
    const shown = baseline.pages.get(page.id);
    if (page.frozen !== null) return { page, base, writeInk: false, renderImage: false };
    if (base === null || shown === undefined) {
      return { page, base: null, writeInk: true, renderImage: true };
    }
    const writeInk = shown.ink !== page.ink;
    const renderImage = writeInk || surfaceDiffers(shown, page) || rerender?.has(page.id) === true;
    return { page, base, writeInk, renderImage };
  });
  const sameOrder =
    draft.doc.length === baseline.note.pages.length &&
    draft.doc.every((page, index) => baseline.note.pages[index]?.id === page.id);
  // Revision 0 is a note the environment has never stored: it is written even when empty.
  const changed =
    baseline.note.revision === 0 ||
    !sameOrder ||
    draft.title !== baseline.note.title ||
    draft.text !== baseline.note.text ||
    pages.some((plan) => plan.writeInk || plan.renderImage);
  return { pages, changed };
}

/** Digests of the blobs a save wrote for one page. Empty names no blob: a page with nothing on it. */
export interface PageSaveDigests {
  readonly inkSha256: string;
  readonly imageSha256: string;
}

/**
 * One page as the next revision stores it. A page whose ink was written here
 * loses its PencilKit cache and its recognised text: both described ink that
 * is no longer the page's.
 */
function notePageForSave(
  plan: PageSavePlan,
  index: number,
  digests: PageSaveDigests | undefined,
): NotePage {
  const { page, base } = plan;
  const surface = {
    id: page.id,
    index,
    paper: page.paper,
    paperColor: page.paperColor,
    width: page.width,
    height: page.height,
    lineSpacing: page.lineSpacing,
    pictures: page.pictures,
    backdropPictureId: page.backdropPictureId,
    textLines: page.textLines,
  };
  if (page.frozen !== null) {
    return {
      ...surface,
      drawingSha256: page.frozen.drawingSha256,
      inkSha256: page.frozen.inkSha256,
      imageSha256: page.frozen.imageSha256,
      recognizedText: page.frozen.recognizedText,
    };
  }
  return {
    ...surface,
    drawingSha256: plan.writeInk ? "" : (base?.drawingSha256 ?? ""),
    inkSha256: plan.writeInk ? (digests?.inkSha256 ?? "") : (base?.inkSha256 ?? ""),
    imageSha256: plan.renderImage ? (digests?.imageSha256 ?? "") : (base?.imageSha256 ?? ""),
    recognizedText: plan.writeInk ? "" : (base?.recognizedText ?? ""),
  };
}

/** The draft as a note at the baseline's revision, ready for `nextNoteRevision`. */
export function noteForSave(
  baseline: NoteBaseline,
  draft: NoteDraft,
  plan: NoteSavePlan,
  digests: ReadonlyMap<string, PageSaveDigests>,
): Note {
  return {
    ...baseline.note,
    title: draft.title,
    text: draft.text,
    pages: plan.pages.map((page, index) => notePageForSave(page, index, digests.get(page.page.id))),
  };
}

/**
 * Whether the note the environment holds is the edit this editor sent. A save
 * whose answer was lost is refused when it is sent again; this tells that
 * refusal from another device's edit. Page images are left out: rendering the
 * same page twice need not give the same bytes.
 */
export function sameCommittedEdit(sent: Note, held: Note): boolean {
  return (
    sent.revision === held.revision &&
    sent.device === held.device &&
    sent.title === held.title &&
    sent.text === held.text &&
    sent.pages.length === held.pages.length &&
    sent.pages.every((page, index) => {
      const other = held.pages[index];
      return (
        other !== undefined &&
        page.id === other.id &&
        page.inkSha256 === other.inkSha256 &&
        page.drawingSha256 === other.drawingSha256 &&
        page.paper === other.paper &&
        page.paperColor === other.paperColor &&
        page.lineSpacing === other.lineSpacing &&
        page.pictures.length === other.pictures.length &&
        page.pictures.every((picture, at) => {
          const match = other.pictures[at];
          return (
            match !== undefined &&
            picture.id === match.id &&
            picture.sha256 === match.sha256 &&
            picture.x === match.x &&
            picture.y === match.y &&
            picture.width === match.width &&
            picture.height === match.height &&
            picture.rotation === match.rotation
          );
        })
      );
    })
  );
}

function utf8Length(text: string): number {
  return new TextEncoder().encode(text).byteLength;
}

/** `text` cut to at most `maximumBytes` of UTF-8 without splitting a character. */
export function truncateUtf8(text: string, maximumBytes: number): string {
  if (utf8Length(text) <= maximumBytes) return text;
  let result = "";
  let used = 0;
  for (const character of text) {
    const size = utf8Length(character);
    if (used + size > maximumBytes) break;
    result += character;
    used += size;
  }
  return result;
}

export function noteTextFits(text: string): boolean {
  return utf8Length(text) <= NOTE_LIMITS.maximumTextBytes;
}

const CONFLICT_COPY_SUFFIX = " (conflict copy)";

/** The title of the note that keeps an edit the environment refused. */
export function conflictCopyTitle(title: string): string {
  const base = truncateUtf8(
    noteDisplayTitle({ title }),
    NOTE_LIMITS.maximumTitleBytes - utf8Length(CONFLICT_COPY_SUFFIX),
  );
  return `${base}${CONFLICT_COPY_SUFFIX}`;
}

/**
 * A draft as a note of its own, at revision 1, with new page and picture
 * identifiers. Its baseline is empty, so saving it writes every page.
 * `copyId` gives the identifier that replaces a page's or picture's own; it
 * answers the same for the same source when the copy is written more than once.
 */
export function draftAsNewNote(
  draft: NoteDraft,
  input: {
    readonly id: NoteId;
    readonly title: string;
    readonly device: string;
    readonly now: Date;
    readonly copyId: (sourceId: string) => string;
  },
): { readonly baseline: NoteBaseline; readonly draft: NoteDraft } {
  const timestamp = noteTimestamp(input.now);
  const doc = draft.doc.map((page): DocPage => {
    const backdrop = pageBackdrop(page);
    return {
      ...page,
      id: input.copyId(page.id),
      // A page without pictures keeps its list, so writing the copy again finds it unchanged.
      pictures:
        page.pictures.length === 0
          ? page.pictures
          : page.pictures.map((picture) => ({
              ...picture,
              id: input.copyId(`${page.id}/${picture.id}`),
            })),
      // `copyId` answers the same for the same source, so this is the copied backdrop's id.
      backdropPictureId: backdrop === null ? "" : input.copyId(`${page.id}/${backdrop.id}`),
    };
  });
  return {
    baseline: {
      note: {
        id: input.id,
        title: input.title,
        created: timestamp,
        updated: timestamp,
        revision: 0,
        device: input.device,
        text: draft.text,
        pages: [],
      },
      pages: new Map(),
    },
    draft: { title: input.title, text: draft.text, doc },
  };
}
