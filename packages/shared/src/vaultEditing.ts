/**
 * Editing behaviour of the vault's Markdown source editor, as functions from
 * text and selection to text and selection so every client types the same.
 * None of them reformat: they only insert or remove what the key asked for.
 */

export interface VaultTextEdit {
  readonly text: string;
  readonly selectionStart: number;
  readonly selectionEnd: number;
}

const INDENT = "\t";
const LIST_LINE_PATTERN =
  /^([ \t]*)((?:>[ \t]?)*)(?:([-*+])|(\d{1,9})([.)]))([ \t]+)(\[[ xX]\][ \t]+)?(.*)$/;
const QUOTE_LINE_PATTERN = /^([ \t]*)((?:>[ \t]?)+)(.*)$/;
const TASK_LINE_PATTERN = /^[ \t]*(?:>[ \t]?)*(?:[-*+]|\d{1,9}[.)])[ \t]+\[([ xX])\][ \t]+(.*)$/;

/** One-based line holding a character offset. */
export function vaultLineOfOffset(text: string, offset: number): number {
  let line = 1;
  const end = Math.max(0, Math.min(offset, text.length));
  for (
    let index = text.indexOf("\n");
    index >= 0 && index < end;
    index = text.indexOf("\n", index + 1)
  ) {
    line += 1;
  }
  return line;
}

/** Offset where a one-based line starts; the end of the text for a line past the last. */
export function vaultOffsetOfLine(text: string, line: number): number {
  let offset = 0;
  for (let current = 1; current < line; current += 1) {
    const newline = text.indexOf("\n", offset);
    if (newline < 0) return text.length;
    offset = newline + 1;
  }
  return offset;
}

/**
 * What Enter does at the end of a list item, task or quote: start the next
 * one, or end the list when the current item is empty. Null when Enter should
 * just insert a newline, which leaves the keystroke to the editor.
 */
export function continueVaultList(
  text: string,
  selectionStart: number,
  selectionEnd: number,
): VaultTextEdit | null {
  const lineStart = text.lastIndexOf("\n", selectionStart - 1) + 1;
  const newline = text.indexOf("\n", selectionStart);
  const lineEnd = newline < 0 ? text.length : newline;
  if (selectionEnd > lineEnd) return null;
  const line = text.slice(lineStart, lineEnd);
  const cursor = selectionStart - lineStart;

  const list = LIST_LINE_PATTERN.exec(line);
  const quote = list === null ? QUOTE_LINE_PATTERN.exec(line) : null;
  let prefixLength: number;
  let content: string;
  let nextPrefix: string;
  if (list !== null) {
    const [, indent = "", quotes = "", bullet, number, delimiter = "", gap = " ", task] = list;
    content = list[8] ?? "";
    prefixLength = line.length - content.length;
    const marker = bullet ?? `${Number(number) + 1}${delimiter}`;
    nextPrefix = `${indent}${quotes}${marker}${gap}${task === undefined ? "" : "[ ] "}`;
  } else if (quote !== null) {
    content = quote[3] ?? "";
    prefixLength = line.length - content.length;
    nextPrefix = `${quote[1] ?? ""}${quote[2] ?? ""}`;
  } else {
    const indent = /^[ \t]*/.exec(line)?.[0] ?? "";
    if (indent.length === 0 || cursor < indent.length) return null;
    content = line.slice(indent.length);
    prefixLength = indent.length;
    nextPrefix = indent;
  }
  if (cursor < prefixLength) return null;

  if (content.trim().length === 0 && (list !== null || quote !== null)) {
    // An empty item ends the list: the marker goes, the cursor stays on the line.
    return {
      text: `${text.slice(0, lineStart)}${text.slice(lineEnd)}`,
      selectionStart: lineStart,
      selectionEnd: lineStart,
    };
  }
  const inserted = `\n${nextPrefix}`;
  const position = selectionStart + inserted.length;
  return {
    text: `${text.slice(0, selectionStart)}${inserted}${text.slice(selectionEnd)}`,
    selectionStart: position,
    selectionEnd: position,
  };
}

/**
 * Tab and Shift-Tab. With a selection across lines, or a cursor on a list
 * item, the lines move one level; otherwise Tab inserts a tab at the cursor.
 */
export function indentVaultSelection(
  text: string,
  selectionStart: number,
  selectionEnd: number,
  direction: "indent" | "outdent",
): VaultTextEdit {
  const blockStart = text.lastIndexOf("\n", selectionStart - 1) + 1;
  // A selection that ends at the start of a line does not include that line.
  const lastSelected =
    selectionEnd > selectionStart && text.charAt(selectionEnd - 1) === "\n"
      ? selectionEnd - 1
      : selectionEnd;
  const newline = text.indexOf("\n", lastSelected);
  const blockEnd = newline < 0 ? text.length : newline;
  const block = text.slice(blockStart, blockEnd);
  const singleLine = !block.includes("\n");

  if (
    direction === "indent" &&
    singleLine &&
    selectionStart === selectionEnd &&
    !LIST_LINE_PATTERN.test(block)
  ) {
    const position = selectionStart + INDENT.length;
    return {
      text: `${text.slice(0, selectionStart)}${INDENT}${text.slice(selectionEnd)}`,
      selectionStart: position,
      selectionEnd: position,
    };
  }

  let firstDelta = 0;
  let totalDelta = 0;
  const lines = block.split("\n").map((line, index) => {
    let next = line;
    if (direction === "indent") {
      if (line.length > 0 || singleLine) next = `${INDENT}${line}`;
    } else if (line.startsWith("\t")) {
      next = line.slice(1);
    } else {
      next = line.replace(/^ {1,4}/, "");
    }
    const delta = next.length - line.length;
    if (index === 0) firstDelta = delta;
    totalDelta += delta;
    return next;
  });
  const shift = (offset: number, delta: number) => Math.max(blockStart, offset + delta);
  return {
    text: `${text.slice(0, blockStart)}${lines.join("\n")}${text.slice(blockEnd)}`,
    selectionStart: shift(selectionStart, firstDelta),
    selectionEnd:
      selectionStart === selectionEnd
        ? shift(selectionEnd, firstDelta)
        : Math.max(shift(selectionStart, firstDelta), selectionEnd + totalDelta),
  };
}

export interface VaultTextTask {
  /** One-based source line. */
  readonly line: number;
  readonly text: string;
  readonly completed: boolean;
}

/** The checkbox lines of a note as it is typed, outside code blocks, up to `limit`. */
export function vaultTasksInText(text: string, limit: number): ReadonlyArray<VaultTextTask> {
  const tasks: Array<VaultTextTask> = [];
  let fence: string | null = null;
  let lineStart = 0;
  for (let line = 1; lineStart <= text.length && tasks.length < limit; line += 1) {
    const newline = text.indexOf("\n", lineStart);
    const content = text.slice(lineStart, newline < 0 ? text.length : newline).replace(/\r$/, "");
    const fenceRun = /^ {0,3}(`{3,}|~{3,})/.exec(content)?.[1];
    if (fenceRun !== undefined) {
      if (fence === null) fence = fenceRun;
      else if (fenceRun.charAt(0) === fence.charAt(0) && fenceRun.length >= fence.length) {
        fence = null;
      }
    } else if (fence === null) {
      const task = TASK_LINE_PATTERN.exec(content);
      if (task !== null) {
        tasks.push({ line, text: (task[2] ?? "").trim(), completed: task[1] !== " " });
      }
    }
    if (newline < 0) break;
    lineStart = newline + 1;
  }
  return tasks;
}

/**
 * One-based line a `[[Note#Heading]]` or `[[Note#^block]]` link points at in
 * the note's text, null when the note has no such heading or block.
 */
export function vaultLineOfHeading(text: string, heading: string): number | null {
  const wanted = heading.trim().toLowerCase();
  if (wanted.length === 0) return null;
  const block = wanted.startsWith("^") ? ` ${wanted}` : null;
  let lineStart = 0;
  for (let line = 1; lineStart <= text.length; line += 1) {
    const newline = text.indexOf("\n", lineStart);
    const content = text.slice(lineStart, newline < 0 ? text.length : newline).trimEnd();
    if (block !== null) {
      if (content.toLowerCase().endsWith(block)) return line;
    } else {
      const title = /^ {0,3}#{1,6}[ \t]+(.*?)(?:[ \t]+#+)?$/.exec(content)?.[1];
      if (title !== undefined && title.trim().toLowerCase() === wanted) return line;
    }
    if (newline < 0) break;
    lineStart = newline + 1;
  }
  return null;
}

const LINE_ENDING_PATTERN = /\r\n|\r|\n/g;

/**
 * A note's text as a text field holds it: every line ending a line feed. A
 * field normalises endings on its own, so the editor shows this and
 * `restoreVaultLineEndings` undoes it before anything is saved.
 */
export function normalizeVaultLineEndings(text: string): string {
  return text.includes("\r") ? text.replace(LINE_ENDING_PATTERN, "\n") : text;
}

/**
 * The edited text with the file's own line endings put back: lines the edit
 * left alone or changed in place keep the ending each had, and lines it added
 * get the ending the file uses most. A file written on Windows therefore stays byte for byte the
 * same outside what was typed. `edited` uses line feeds only.
 */
export function restoreVaultLineEndings(original: string, edited: string): string {
  if (!original.includes("\r")) return edited;
  const lines: Array<string> = [];
  const endings: Array<string> = [];
  const counts = new Map<string, number>();
  let from = 0;
  for (const match of original.matchAll(LINE_ENDING_PATTERN)) {
    lines.push(original.slice(from, match.index));
    endings.push(match[0]);
    counts.set(match[0], (counts.get(match[0]) ?? 0) + 1);
    from = match.index + match[0].length;
  }
  lines.push(original.slice(from));
  let dominant = "\n";
  for (const [ending, count] of counts) {
    if (count > (counts.get(dominant) ?? 0)) dominant = ending;
  }

  const editedLines = edited.split("\n");
  const shorter = Math.min(lines.length, editedLines.length);
  let prefix = 0;
  while (prefix < shorter && lines[prefix] === editedLines[prefix]) prefix += 1;
  let suffix = 0;
  while (
    suffix < shorter - prefix &&
    lines[lines.length - 1 - suffix] === editedLines[editedLines.length - 1 - suffix]
  ) {
    suffix += 1;
  }
  const last = editedLines.length - 1;
  return editedLines
    .map((line, index) => {
      if (index === last) return line;
      // A line after the edit takes the ending of the line that was there: counted
      // from the end below the edit, from the start above and inside it.
      const kept =
        index > last - suffix
          ? endings[lines.length - 1 - (last - index)]
          : index < lines.length - suffix
            ? endings[index]
            : undefined;
      return `${line}${kept ?? dominant}`;
    })
    .join("");
}
