import { clipText } from "./vaultText.ts";

const MAXIMUM_TASK_TEXT_LENGTH = 1_000;

const TAB = 9;
const LF = 10;
const CR = 13;
const SPACE = 32;
const BANG = 33;
const CLOSE_PAREN = 41;
const STAR = 42;
const PLUS = 43;
const DASH = 45;
const DOT = 46;
const ZERO = 48;
const NINE = 57;
const LESS_THAN = 60;
const GREATER_THAN = 62;
const UPPER_X = 88;
const OPEN_BRACKET = 91;
const CLOSE_BRACKET = 93;
const BACKTICK = 96;
const LOWER_X = 120;
const TILDE = 126;

const textDecoder = new TextDecoder("utf-8");

/** A GitHub-style task list item found in a note's bytes. */
export interface VaultCheckbox {
  /** One-based source line. */
  readonly line: number;
  /** Byte offset of the character between the brackets, the one byte a toggle rewrites. */
  readonly offset: number;
  readonly text: string;
  readonly completed: boolean;
}

interface ListMarker {
  readonly content: number;
  readonly contentColumn: number;
}

interface Fence {
  readonly byte: number;
  readonly count: number;
  readonly indentation: number;
}

const isSpace = (byte: number | undefined) => byte === SPACE || byte === TAB;

const nextColumn = (column: number, byte: number | undefined) =>
  byte === TAB ? column + 4 - (column % 4) : column + 1;

function listMarker(
  bytes: Uint8Array,
  start: number,
  end: number,
  column: number,
): ListMarker | null {
  let cursor = start;
  const first = bytes[cursor];
  if (first === DASH || first === PLUS || first === STAR) {
    cursor += 1;
  } else {
    let digits = 0;
    while (cursor < end && (bytes[cursor] ?? 0) >= ZERO && (bytes[cursor] ?? 0) <= NINE) {
      digits += 1;
      cursor += 1;
    }
    if (digits === 0 || digits > 9 || cursor >= end) return null;
    if (bytes[cursor] !== DOT && bytes[cursor] !== CLOSE_PAREN) return null;
    cursor += 1;
  }
  if (cursor >= end || !isSpace(bytes[cursor])) return null;
  const markerColumn = column + cursor - start;
  let contentColumn = markerColumn;
  while (cursor < end && isSpace(bytes[cursor])) {
    contentColumn = nextColumn(contentColumn, bytes[cursor]);
    cursor += 1;
  }
  // Five or more columns after a list marker start an indented code block.
  if (contentColumn - markerColumn > 4) return null;
  return { content: cursor, contentColumn };
}

function fenceRun(bytes: Uint8Array, start: number, end: number) {
  const byte = bytes[start];
  if (start >= end || (byte !== BACKTICK && byte !== TILDE)) return null;
  let cursor = start;
  while (cursor < end && bytes[cursor] === byte) cursor += 1;
  return cursor - start >= 3 ? { byte, count: cursor - start } : null;
}

function containsCommentEnd(bytes: Uint8Array, start: number, end: number): boolean {
  for (let index = start; index < end - 2; index += 1) {
    if (bytes[index] === DASH && bytes[index + 1] === DASH && bytes[index + 2] === GREATER_THAN) {
      return true;
    }
  }
  return false;
}

/**
 * Visits each task list item up to `throughLine`, until `visit` returns false.
 * It reads bytes, not decoded text, so the offset it reports is the exact byte
 * a toggle must rewrite whatever the file's line endings are. Front matter,
 * fenced and indented code, and HTML comments hold no tasks.
 */
function walkCheckboxes(
  bytes: Uint8Array,
  throughLine: number,
  visit: (checkbox: VaultCheckbox) => boolean,
): void {
  const hasByteOrderMark = bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf;
  let start = 0;
  let line = 0;
  let frontMatter = false;
  let commentIndent: number | null = null;
  let fence: Fence | null = null;
  const listIndents: Array<number> = [];

  while (start < bytes.length && line < throughLine) {
    line += 1;
    let end = start;
    while (end < bytes.length && bytes[end] !== LF && bytes[end] !== CR) end += 1;
    const lineStart = start;
    start = end;
    if (start < bytes.length) start += bytes[start] === CR && bytes[start + 1] === LF ? 2 : 1;

    let content = lineStart;
    if (line === 1 && hasByteOrderMark) content += 3;
    let indentation = 0;
    while (content < end && isSpace(bytes[content])) {
      indentation = nextColumn(indentation, bytes[content]);
      content += 1;
    }
    let trimmedEnd = end;
    while (trimmedEnd > content && isSpace(bytes[trimmedEnd - 1])) trimmedEnd -= 1;
    const isRule = (byte: number) =>
      trimmedEnd - content === 3 &&
      bytes[content] === byte &&
      bytes[content + 1] === byte &&
      bytes[content + 2] === byte;

    if (line === 1 && indentation === 0 && isRule(DASH)) {
      frontMatter = true;
      continue;
    }
    if (frontMatter) {
      if (indentation === 0 && (isRule(DASH) || isRule(DOT))) frontMatter = false;
      continue;
    }
    // A nonblank line outside a list item ends that item's blocks before the
    // line is read again in the parent container, even when it is a fence.
    if (content !== end) {
      while (listIndents.length > 0 && indentation < (listIndents.at(-1) ?? 0)) listIndents.pop();
      if (fence !== null && indentation < fence.indentation) fence = null;
      if (commentIndent !== null && indentation < commentIndent) commentIndent = null;
    }
    if (fence !== null) {
      const run =
        indentation <= fence.indentation + 3 ? fenceRun(bytes, content, trimmedEnd) : null;
      if (
        run !== null &&
        run.byte === fence.byte &&
        run.count >= fence.count &&
        content + run.count === trimmedEnd
      ) {
        fence = null;
      }
      continue;
    }
    if (commentIndent !== null) {
      if (containsCommentEnd(bytes, content, end)) commentIndent = null;
      continue;
    }
    if (content === end) continue;
    const containerIndent = listIndents.at(-1) ?? 0;
    // Four columns past the current list container are indented code, not a nested list.
    if (indentation >= containerIndent + 4) continue;
    const marker = listMarker(bytes, content, end, indentation);
    const body = marker?.content ?? content;
    if (marker !== null) listIndents.push(marker.contentColumn);
    if (
      bytes[body] === LESS_THAN &&
      bytes[body + 1] === BANG &&
      bytes[body + 2] === DASH &&
      bytes[body + 3] === DASH &&
      body + 4 <= end
    ) {
      if (!containsCommentEnd(bytes, body + 4, end)) {
        commentIndent = marker?.contentColumn ?? containerIndent;
      }
      continue;
    }
    const run = fenceRun(bytes, body, end);
    if (run !== null) {
      // A backtick fence's info string holds no backtick; one that does is inline code.
      const infoHoldsBacktick =
        run.byte === BACKTICK && bytes.subarray(body + run.count, end).includes(BACKTICK);
      if (!infoHoldsBacktick) {
        fence = {
          byte: run.byte,
          count: run.count,
          indentation: marker?.contentColumn ?? containerIndent,
        };
        continue;
      }
    }
    if (marker === null) continue;
    const mark = bytes[body + 1];
    if (
      body + 3 > end ||
      bytes[body] !== OPEN_BRACKET ||
      bytes[body + 2] !== CLOSE_BRACKET ||
      (mark !== SPACE && mark !== LOWER_X && mark !== UPPER_X) ||
      (body + 3 !== end && !isSpace(bytes[body + 3]))
    ) {
      continue;
    }
    let textStart = body + 3;
    while (textStart < end && isSpace(bytes[textStart])) textStart += 1;
    const text = textDecoder.decode(bytes.subarray(textStart, Math.max(textStart, trimmedEnd)));
    const proceed = visit({
      line,
      offset: body + 1,
      text: clipText(text, MAXIMUM_TASK_TEXT_LENGTH),
      completed: mark !== SPACE,
    });
    if (!proceed) return;
  }
}

/** The first `limit` task list items of a note. */
export function collectCheckboxes(
  bytes: Uint8Array,
  limit: number,
): { readonly checkboxes: ReadonlyArray<VaultCheckbox>; readonly truncated: boolean } {
  const checkboxes: Array<VaultCheckbox> = [];
  let truncated = false;
  walkCheckboxes(bytes, Number.POSITIVE_INFINITY, (checkbox) => {
    if (checkboxes.length >= limit) {
      truncated = true;
      return false;
    }
    checkboxes.push(checkbox);
    return true;
  });
  return { checkboxes, truncated };
}

/** The task list item on one source line, or null when that line is not one. */
export function checkboxAtLine(bytes: Uint8Array, line: number): VaultCheckbox | null {
  let found: VaultCheckbox | null = null;
  walkCheckboxes(bytes, line, (checkbox) => {
    if (checkbox.line === line) found = checkbox;
    return found === null;
  });
  return found;
}
