import { PROVIDER_SEND_TURN_MAX_INPUT_CHARS, type Note, type NotePage } from "@t3tools/contracts";
import { noteDisplayTitle } from "@t3tools/shared/baseNotes";
import * as Schema from "effect/Schema";

/**
 * What a note looks like to an agent: the files of its bundle and the one
 * message a handoff sends. Pure text; `NotesService` writes the files.
 */

export const BUNDLE_NOTE_FILE = "note.md";
export const BUNDLE_MANIFEST_FILE = "manifest.json";
export const BUNDLE_PAGES_DIRECTORY = "pages";

/** One page of a bundle. `image` is relative to the bundle directory, empty for a page with no render. */
export interface BundlePage {
  readonly number: number;
  readonly image: string;
}

const BundleManifestPage = Schema.Struct({
  number: Schema.Number,
  id: Schema.String,
  index: Schema.Number,
  paper: Schema.String,
  width: Schema.Number,
  height: Schema.Number,
  image: Schema.String,
  image_sha256: Schema.String,
});

/** `manifest.json`: what the bundle is a copy of, and where each page's image is. */
export const BundleManifest = Schema.Struct({
  version: Schema.Literal(1),
  note_id: Schema.String,
  revision: Schema.Number,
  title: Schema.String,
  created: Schema.String,
  updated: Schema.String,
  device: Schema.String,
  materialised: Schema.String,
  note: Schema.String,
  pages: Schema.Array(BundleManifestPage),
});
export type BundleManifest = typeof BundleManifest.Type;

const encodeManifest = Schema.encodeSync(BundleManifest);

/** `manifest.json` as written: indented, since an agent reads it as text. */
export function bundleManifestJson(manifest: BundleManifest): string {
  return `${JSON.stringify(encodeManifest(manifest), null, 2)}\n`;
}

/** The bundle's page list for pages already in reading order. The slash is literal: the name is a Markdown link target too. */
export function bundlePages(pages: ReadonlyArray<NotePage>): ReadonlyArray<BundlePage> {
  return pages.map((page, position) => ({
    number: position + 1,
    image:
      page.imageSha256.length === 0
        ? ""
        : `${BUNDLE_PAGES_DIRECTORY}/page-${String(position + 1).padStart(3, "0")}.png`,
  }));
}

export function bundleManifest(input: {
  readonly note: Note;
  readonly pages: ReadonlyArray<NotePage>;
  readonly files: ReadonlyArray<BundlePage>;
  readonly materialised: string;
}): BundleManifest {
  const { note } = input;
  return {
    version: 1,
    note_id: note.id,
    revision: note.revision,
    title: note.title,
    created: note.created,
    updated: note.updated,
    device: note.device,
    materialised: input.materialised,
    note: BUNDLE_NOTE_FILE,
    pages: input.pages.map((page, position) => ({
      number: position + 1,
      id: page.id,
      index: page.index,
      paper: page.paper,
      width: page.width,
      height: page.height,
      image: input.files[position]?.image ?? "",
      image_sha256: page.imageSha256,
    })),
  };
}

/**
 * `note.md`, written for a reader with no other context: what the note is, the
 * typed text, then every page with its image and recognized handwriting.
 */
export function renderNoteMarkdown(
  note: Note,
  pages: ReadonlyArray<NotePage>,
  files: ReadonlyArray<BundlePage>,
): string {
  const lines: Array<string> = [`# ${noteDisplayTitle(note)}`, ""];
  let summary = `_Base note ${note.id}, revision ${note.revision}, last edited ${note.updated}`;
  if (note.device.length > 0) summary += ` on ${note.device}`;
  if (pages.length === 0) {
    summary += ". It has no handwritten pages._";
  } else if (pages.length === 1) {
    summary += ". It has 1 handwritten page; its image is linked below, relative to this file._";
  } else {
    summary += `. It has ${pages.length} handwritten pages; their images are linked below, relative to this file._`;
  }
  lines.push(summary);
  const text = note.text.trim();
  if (text.length > 0) lines.push("", text);
  for (const [position, page] of pages.entries()) {
    const file = files[position];
    if (file === undefined) continue;
    lines.push("", `## Page ${file.number}`, "");
    const recognized = page.recognizedText.trim();
    if (file.image.length === 0) {
      if (recognized.length === 0) {
        lines.push("This page is empty.");
        continue;
      }
    } else {
      lines.push(`![Page ${file.number}](${file.image})`, "");
      if (recognized.length === 0) {
        lines.push("No handwriting was recognized on this page. Read the image.");
        continue;
      }
    }
    lines.push("Recognized handwriting:", "", recognized);
  }
  return `${lines.join("\n")}\n`;
}

/**
 * Text a thread message may carry: line endings become `\n` and every other
 * control character a space, so nothing in a note can steer a terminal-backed
 * provider.
 */
function handoffPlainText(text: string): string {
  let plain = "";
  for (const character of text.replaceAll("\r\n", "\n")) {
    const code = character.codePointAt(0) ?? 0;
    if (character === "\n" || character === "\t") plain += character;
    else if (character === "\r" || code === 0x85) plain += "\n";
    else if (code < 0x20 || (code >= 0x7f && code <= 0x9f)) plain += " ";
    else plain += character;
  }
  return plain;
}

/** The longest prefix of at most `length` UTF-16 units that does not split a surrogate pair. */
function prefixWithin(text: string, length: number): string {
  if (text.length <= length) return text;
  const end = length > 0 && /[\uD800-\uDBFF]/.test(text.charAt(length - 1)) ? length - 1 : length;
  return text.slice(0, Math.max(0, end));
}

/**
 * The one message a handoff sends: the owner's instruction, where the bundle
 * is, its page images, then the note itself. A note too long for a message is
 * cut and says so; the bundle always holds all of it. Null when even the
 * instruction and page list do not fit.
 */
export function handoffMessage(input: {
  readonly instruction: string;
  readonly directory: string;
  readonly pages: ReadonlyArray<BundlePage>;
  readonly markdown: string;
  readonly maximumLength?: number;
}): string | null {
  const maximumLength = input.maximumLength ?? PROVIDER_SEND_TURN_MAX_INPUT_CHARS;
  const instruction = handoffPlainText(input.instruction).trim() || "Work through this note.";
  const directory = handoffPlainText(input.directory);
  const noteFile = `${directory}/${BUNDLE_NOTE_FILE}`;
  const images = input.pages
    .filter((page) => page.image.length > 0)
    .map((page) => `- ${directory}/${page.image} (page ${page.number})`);
  const head = [
    instruction,
    "",
    "This is a note handed to you from the Base app. It is saved on this machine in:",
    directory,
    `${BUNDLE_NOTE_FILE} there holds the full text and ${BUNDLE_MANIFEST_FILE} describes the pages.`,
    ...(images.length === 0
      ? []
      : [
          "",
          "Page images, as the owner drew them:",
          ...images,
          "",
          "Read the whole note before acting, and read the page images: the handwriting is the note, and its recognized text is only a convenience. Open a page image whenever its recognized text is unclear or the page holds a drawing.",
        ]),
    "",
  ].join("\n");
  const note = handoffPlainText(input.markdown).trim();
  const whole = `${head}\nThe note follows, as in ${BUNDLE_NOTE_FILE}.\n\n${note}`;
  if (whole.length <= maximumLength) return whole;
  const cutHead = `${head}\nThe note is too long for one message. Its beginning follows; read all of it in ${noteFile}.\n\n`;
  const cutTail = `\n\n[Cut here. The note continues in ${noteFile}.]`;
  const room = maximumLength - cutHead.length - cutTail.length;
  if (room < 0) return null;
  return `${cutHead}${prefixWithin(note, room)}${cutTail}`;
}
