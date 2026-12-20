// @effect-diagnostics nodeBuiltinImport:off - joins the vault's real root with a walked path.
import * as NodePath from "node:path";

import { VAULT_LIMITS, type VaultSearchMatch, type VaultSearchResult } from "@t3tools/contracts";

import { decodeUtf8, inBatches, readRegularFile, type BeforeUse } from "./vaultFiles.ts";
import type { VaultScan } from "./vaultScan.ts";
import { clipText, splitLines } from "./vaultText.ts";

const MAXIMUM_EXCERPT_LENGTH = 240;
/** How much of a line an excerpt shows before the match. */
const EXCERPT_LEAD = 60;
/** One note cannot fill the results on its own. */
const MAXIMUM_LINE_MATCHES_PER_NOTE = 20;
const PREVIEW_BYTES = 4_096;
const READ_BATCH = 16;

/** The part of `line` around a match at `at`, with an ellipsis wherever it was cut. */
function excerptAround(line: string, at: number): string {
  let start = at <= EXCERPT_LEAD ? 0 : at - EXCERPT_LEAD;
  const first = line.charCodeAt(start);
  if (first >= 0xdc00 && first <= 0xdfff) start += 1;
  const shown = clipText(line.slice(start), MAXIMUM_EXCERPT_LENGTH);
  return `${start > 0 ? "…" : ""}${shown.trim()}${start + shown.length < line.length ? "…" : ""}`;
}

/** A note's first line of content after any front matter, shown when its title matched. */
function previewLine(text: string): string {
  const lines = splitLines(text.slice(0, PREVIEW_BYTES).replace(/^\uFEFF/, ""));
  let index = 0;
  if (lines[0]?.trim() === "---") {
    const close = lines.findIndex(
      (line, position) => position > 0 && (line.trim() === "---" || line.trim() === "..."),
    );
    index = close === -1 ? lines.length : close + 1;
  }
  for (; index < lines.length; index += 1) {
    const line = lines[index]?.trim() ?? "";
    if (line.length > 0) return clipText(line, MAXIMUM_EXCERPT_LENGTH);
  }
  return "";
}

/**
 * Finds `query` in the titles and lines of the notes a scan listed, ignoring
 * case. Notes whose title matches come first, then matching lines in path
 * order. `truncated` says matches may have been left out: by `limit`, by the
 * per-note bound, or because the scan itself was cut short.
 */
export async function searchVault(
  realRoot: string,
  scan: VaultScan,
  query: string,
  limit: number,
  signal: AbortSignal,
  beforeUse?: BeforeUse,
): Promise<VaultSearchResult> {
  const pattern = new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "iu");
  const readText = async (path: string) => {
    const read = await readRegularFile(
      realRoot,
      NodePath.join(realRoot, path),
      VAULT_LIMITS.maximumNoteBytes,
      beforeUse,
    );
    return read.kind === "read" ? decodeUtf8(read.bytes) : null;
  };
  const matches: Array<VaultSearchMatch> = [];
  let truncated = scan.truncated;

  const titled = scan.summaries.filter((note) => pattern.test(note.title));
  if (titled.length > limit) truncated = true;
  const shown = titled.slice(0, limit);
  const previews = await inBatches(shown, READ_BATCH, signal, (note) => readText(note.path));
  for (const [index, note] of shown.entries()) {
    matches.push({
      path: note.path,
      title: note.title,
      line: null,
      excerpt: previewLine(previews[index] ?? ""),
    });
  }

  for (let start = 0; start < scan.summaries.length; start += READ_BATCH) {
    if (matches.length >= limit) {
      // Whatever the unread notes hold no longer fits.
      truncated = true;
      break;
    }
    const batch = scan.summaries.slice(start, start + READ_BATCH);
    const texts = await inBatches(batch, READ_BATCH, signal, (note) => readText(note.path));
    for (const [index, note] of batch.entries()) {
      let found = 0;
      for (const [lineIndex, line] of splitLines(texts[index] ?? "").entries()) {
        const match = pattern.exec(line);
        if (match === null) continue;
        if (matches.length >= limit || found >= MAXIMUM_LINE_MATCHES_PER_NOTE) {
          truncated = true;
          break;
        }
        found += 1;
        matches.push({
          path: note.path,
          title: note.title,
          line: lineIndex + 1,
          excerpt: excerptAround(line, match.index),
        });
      }
    }
  }
  return { matches, truncated };
}
