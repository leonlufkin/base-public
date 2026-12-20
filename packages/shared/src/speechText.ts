// Turns assistant Markdown replies into clean spoken prose segments for TTS.
// Code blocks, tables, display math, images, URLs, and Markdown formatting are
// dropped rather than spelled aloud; prose is capped and split on natural
// sentence/clause boundaries so streaming TTS starts promptly.

export const MAX_SPEECH_CHARS = 4_000;
export const MAX_SPEECH_SEGMENT_CHARS = 320;
const MAX_CODE_SPAN_TICKS = 8;

const SENTENCE_ENDS = ".!?…";
const LINE_ENDS = ".!?:;,…";
const CLOSING_MARKS = `"')]}”’»`;
const URL_TRAILERS = `.,;:!?)]}'"`;
const ESCAPABLE_CHARS = `!"#$%&'()*+,-./:;<=>?@[\\]^_\`{|}~`;

function normalizeSpeechText(markdown: string): string {
  let out = "";
  for (let i = 0; i < markdown.length; i++) {
    const code = markdown.charCodeAt(i);
    if (code === 0x0d) {
      if (i + 1 === markdown.length || markdown.charCodeAt(i + 1) !== 0x0a) {
        out += "\n";
      }
    } else if (code === 0x0a || code === 0x09 || (code >= 0x20 && code !== 0x7f)) {
      out += markdown[i]!;
    }
  }
  return out;
}

function dropSpeechFences(text: string): string {
  const lines = text.split("\n");
  const out: string[] = [];
  let fence = "";
  let width = 0;
  for (const line of lines) {
    const marker = line.replace(/^[ \t]+/, "");
    let run = 0;
    if (marker.length > 0 && (marker[0] === "`" || marker[0] === "~")) {
      while (run < marker.length && marker[run] === marker[0]) {
        run++;
      }
    }
    if (width > 0) {
      if (run >= width && marker[0] === fence && marker.slice(run).trim() === "") {
        width = 0;
      }
    } else if (run >= 3 && (marker[0] === "~" || !marker.slice(run).includes("`"))) {
      fence = marker[0]!;
      width = run;
    } else {
      out.push(line);
    }
  }
  return out.join("\n");
}

function tickRun(line: string, start: number): number {
  let run = 0;
  while (start + run < line.length && line[start + run] === "`") {
    run++;
  }
  return run;
}

function codeSpanEnd(line: string, start: number, run: number, noCloser: boolean[]): number {
  if (run > MAX_CODE_SPAN_TICKS || noCloser[run]) {
    return 0;
  }
  for (let j = start + run; j < line.length;) {
    if (line[j] !== "`") {
      j++;
      continue;
    }
    const width = tickRun(line, j);
    if (width === run) {
      return j + width;
    }
    j += width;
  }
  noCloser[run] = true;
  return 0;
}

function dropSpeechSpans(text: string): string {
  let out = "";
  let noDollar = false;
  let noBracket = false;
  let lineEnd = -1;
  let noCloser: boolean[] = Array<boolean>(MAX_CODE_SPAN_TICKS + 1).fill(false);

  for (let i = 0; i < text.length;) {
    if (i > lineEnd) {
      const nl = text.indexOf("\n", i);
      lineEnd = nl >= 0 ? nl : text.length;
      noCloser = Array<boolean>(MAX_CODE_SPAN_TICKS + 1).fill(false);
    }
    if (text[i] === "`") {
      const run = tickRun(text, i);
      const end = codeSpanEnd(text.slice(0, lineEnd), i, run, noCloser) || i + run;
      out += text.slice(i, end);
      i = end;
      continue;
    }
    if (text.startsWith("<!--", i)) {
      const end = text.indexOf("-->", i + 4);
      if (end < 0) return out;
      out += " ";
      i = end + 3;
      continue;
    }
    if (!noDollar && text.startsWith("$$", i)) {
      const end = text.indexOf("$$", i + 2);
      if (end < 0) {
        noDollar = true;
        out += "$$";
        i += 2;
        continue;
      }
      out += " ";
      i = end + 2;
      continue;
    }
    if (!noBracket && text.startsWith("\\[", i)) {
      const end = text.indexOf("\\]", i + 2);
      if (end < 0) {
        noBracket = true;
        out += "\\[";
        i += 2;
        continue;
      }
      out += " ";
      i = end + 2;
      continue;
    }
    out += text[i]!;
    i++;
  }
  return out;
}

function isSpeechRule(line: string): boolean {
  const mark = line[0];
  if (mark !== "-" && mark !== "*" && mark !== "_" && mark !== "=") {
    return false;
  }
  let count = 0;
  for (let i = 0; i < line.length; i++) {
    const c = line[i]!;
    if (c === mark) count++;
    else if (c !== " " && c !== "\t") return false;
  }
  return count >= 3;
}

function isBlank(c: string | undefined): boolean {
  return c === " " || c === "\t";
}

function isAsciiDigit(c: string | undefined): boolean {
  return c !== undefined && c >= "0" && c <= "9";
}

function isAsciiLetter(c: string | undefined): boolean {
  return c !== undefined && ((c >= "a" && c <= "z") || (c >= "A" && c <= "Z"));
}

function isWordChar(c: string | undefined): boolean {
  if (!c) return false;
  const code = c.charCodeAt(0);
  return isAsciiLetter(c) || isAsciiDigit(c) || code >= 0x80;
}

function listMarkerLength(line: string): number {
  if (
    line.length >= 2 &&
    (line[0] === "-" || line[0] === "*" || line[0] === "+") &&
    isBlank(line[1])
  ) {
    return 1;
  }
  let digits = 0;
  while (digits < line.length && digits < 9 && isAsciiDigit(line[digits])) {
    digits++;
  }
  if (
    digits > 0 &&
    digits + 1 < line.length &&
    (line[digits] === "." || line[digits] === ")") &&
    isBlank(line[digits + 1])
  ) {
    return digits + 1;
  }
  return 0;
}

function stripSpeechMarkers(rawLine: string): string {
  let line = rawLine.replace(/^[ \t]+/, "");
  while (line.startsWith(">")) {
    line = line.slice(1).replace(/^[ \t]+/, "");
  }
  const marker = listMarkerLength(line);
  if (marker > 0) {
    line = line.slice(marker).replace(/^[ \t]+/, "");
    for (const box of ["[ ]", "[x]", "[X]"]) {
      if (line.startsWith(box)) {
        line = line.slice(box.length).replace(/^[ \t]+/, "");
        break;
      }
    }
  }
  let hashes = 0;
  while (hashes < line.length && line[hashes] === "#") {
    hashes++;
  }
  if (hashes >= 1 && hashes <= 6 && (hashes === line.length || isBlank(line[hashes]))) {
    line = line.slice(hashes);
  }
  return line;
}

function endsSpeechLine(line: string): boolean {
  const chars = Array.from(line);
  if (chars.length === 0) return false;
  let last = chars[chars.length - 1]!;
  if (CLOSING_MARKS.includes(last) && chars.length >= 2) {
    last = chars[chars.length - 2]!;
  }
  return LINE_ENDS.includes(last);
}

function isUrlStop(c: string): boolean {
  return c === " " || c === "\t" || c === "<" || c === ">" || c === '"' || c === "`";
}

function speechTagEnd(line: string, start: number): number {
  let j = start + 1;
  if (j < line.length && line[j] === "/") {
    j++;
  }
  const nameStart = j;
  while (
    j < line.length &&
    (isAsciiLetter(line[j]) || (j > nameStart && (isAsciiDigit(line[j]) || line[j] === "-")))
  ) {
    j++;
  }
  if (j === nameStart || j === line.length) {
    return 0;
  }
  const c = line[j]!;
  if (c === ">") {
    return j + 1;
  }
  if (c === ":") {
    for (; j < line.length && !isBlank(line[j]) && line[j] !== "<"; j++) {
      if (line[j] === ">") return j + 1;
    }
    return 0;
  }
  if (c === "/" || isBlank(c)) {
    let assigned = false;
    let bare = true;
    for (; j < line.length && line[j] !== "<"; j++) {
      const ch = line[j]!;
      if (ch === ">") {
        return assigned || bare ? j + 1 : 0;
      }
      if (ch === "=") assigned = true;
      else if (ch !== "/" && ch !== " " && ch !== "\t") bare = false;
    }
  }
  return 0;
}

function stripInlineMarkdown(line: string): string {
  const closer = new Int32Array(line.length);
  const brackets: number[] = [];
  const parens: number[] = [];
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (ch === "[") brackets.push(i);
    else if (ch === "]") {
      const open = brackets.pop();
      if (open !== undefined) closer[open] = i;
    } else if (ch === "(") parens.push(i);
    else if (ch === ")") {
      const open = parens.pop();
      if (open !== undefined) closer[open] = i;
    }
  }

  const linkEnd = (i: number): number => {
    if (i >= line.length || line[i] !== "[") return 0;
    const label = closer[i]!;
    if (label === 0 || label + 1 >= line.length || line[label + 1] !== "(") return 0;
    const dest = closer[label + 1]!;
    return dest > 0 ? dest + 1 : 0;
  };

  let out = "";
  let skipAt = -1;
  let skipTo = -1;
  const noCloser: boolean[] = Array<boolean>(MAX_CODE_SPAN_TICKS + 1).fill(false);

  for (let i = 0; i < line.length;) {
    if (skipAt >= 0 && i >= skipAt) {
      i = Math.max(i, skipTo);
      skipAt = -1;
      continue;
    }
    const c = line[i]!;
    if (c === "\\") {
      if (i + 1 < line.length && ESCAPABLE_CHARS.includes(line[i + 1]!)) {
        out += line[i + 1]!;
        i += 2;
        continue;
      }
    } else if (c === "`") {
      const run = tickRun(line, i);
      const end = codeSpanEnd(line, i, run, noCloser);
      if (end > 0) {
        out += line.slice(i + run, end - run);
        i = end;
      } else {
        i += run;
      }
      continue;
    } else if (c === "!") {
      const end = linkEnd(i + 1);
      if (end > 0) {
        i = end;
        continue;
      }
    } else if (c === "[") {
      const end = linkEnd(i);
      if (end > 0 && skipAt < 0) {
        skipAt = closer[i]!;
        skipTo = end;
        i++;
        continue;
      }
    } else if (c === "<") {
      const end = speechTagEnd(line, i);
      if (end > 0) {
        out += " ";
        i = end;
        continue;
      }
    } else if (c === "h") {
      if (
        (i === 0 || !isWordChar(line[i - 1])) &&
        (line.startsWith("http://", i) || line.startsWith("https://", i))
      ) {
        const limit = skipAt >= 0 ? skipAt : line.length;
        let end = i;
        while (end < limit && !isUrlStop(line[end]!)) {
          end++;
        }
        while (end > i && URL_TRAILERS.includes(line[end - 1]!)) {
          end--;
        }
        if (end > i) {
          i = end;
          continue;
        }
      }
    } else if (c === "*") {
      i++;
      continue;
    } else if (c === "~" && i + 1 < line.length && line[i + 1] === "~") {
      while (i < line.length && line[i] === "~") i++;
      continue;
    } else if (c === "_") {
      let run = 1;
      while (i + run < line.length && line[i + run] === "_") run++;
      if (i > 0 && isWordChar(line[i - 1]) && i + run < line.length && isWordChar(line[i + run])) {
        out += line.slice(i, i + run);
      }
      i += run;
      continue;
    }
    out += c;
    i++;
  }
  return out;
}

export function hasSpokenCharacter(text: string): boolean {
  return /[\p{L}\p{N}]/u.test(text);
}

/**
 * Flattens Markdown into single-spaced spoken prose, dropping code blocks,
 * display math, tables, images, URLs, and formatting markers.
 */
export function speakableText(markdown: string): string {
  const cleaned = dropSpeechSpans(dropSpeechFences(normalizeSpeechText(markdown)));
  const parts: string[] = [];
  for (const rawLine of cleaned.split("\n")) {
    const line = rawLine.trim();
    if (!line || line[0] === "|" || isSpeechRule(line)) {
      continue;
    }
    const spoken = stripInlineMarkdown(stripSpeechMarkers(line)).trim().replace(/\s+/g, " ");
    if (!hasSpokenCharacter(spoken)) {
      continue;
    }
    parts.push(endsSpeechLine(spoken) ? spoken : `${spoken}.`);
  }
  return parts.join(" ");
}

function speechCut(text: string, limit: number, clauses: boolean): number {
  let sentence = 0;
  let clause = 0;
  let space = 0;
  let count = 0;

  for (let i = 0; i < text.length;) {
    const cp = text.codePointAt(i)!;
    const width = cp > 0xffff ? 2 : 1;
    const ch = text.slice(i, i + width);
    if (count === limit) {
      if (sentence > 0) return sentence;
      if (clauses && clause > 0) return clause;
      if (space > 0) return space;
      return i;
    }
    count++;
    const next = i + width;
    const followed = next === text.length || text[next] === " ";
    if (ch === " ") {
      space = i;
    } else if (followed && SENTENCE_ENDS.includes(ch)) {
      sentence = next;
    } else if (followed && (ch === "," || ch === ";" || ch === ":")) {
      clause = next;
    }
    i = next;
  }
  return text.length;
}

/**
 * Converts Markdown into bounded prose segments suitable for streaming TTS.
 */
export function speechSegments(
  markdown: string,
  options?: {
    readonly maxChars?: number;
    readonly maxSegmentChars?: number;
  },
): string[] {
  const maxChars = options?.maxChars ?? MAX_SPEECH_CHARS;
  const maxSegmentChars = options?.maxSegmentChars ?? MAX_SPEECH_SEGMENT_CHARS;
  const full = speakableText(markdown);
  let remaining = full.slice(0, speechCut(full, maxChars, false)).trim();
  const segments: string[] = [];
  while (remaining.length > 0) {
    const cut = speechCut(remaining, maxSegmentChars, true);
    const segment = remaining.slice(0, cut).trim();
    if (hasSpokenCharacter(segment)) {
      segments.push(segment);
    }
    remaining = remaining.slice(cut).trim();
  }
  return segments;
}
