import type { NoteSummary } from "@t3tools/contracts";
import { noteDisplayTitle } from "@t3tools/shared/baseNotes";

export const NOTE_LIBRARY_SORTS = ["edited", "created", "title"] as const;
export type NoteLibrarySort = (typeof NOTE_LIBRARY_SORTS)[number];

export const NOTE_LIBRARY_SORT_LABELS: Record<NoteLibrarySort, string> = {
  edited: "Last edited",
  created: "Date created",
  title: "Title",
};

/** Timestamps are RFC 3339 UTC, so their text orders the same as their time. */
function newestFirst(left: string, right: string): number {
  return left < right ? 1 : left > right ? -1 : 0;
}

/**
 * The notes a library shows: those whose title or preview contains every word
 * of `query`, in the chosen order. Ties keep the most recently edited first.
 */
export function filterAndSortNotes(
  notes: ReadonlyArray<NoteSummary>,
  query: string,
  sort: NoteLibrarySort,
): ReadonlyArray<NoteSummary> {
  const words = query.toLocaleLowerCase().split(/\s+/).filter(Boolean);
  const matching =
    words.length === 0
      ? notes
      : notes.filter((note) => {
          const haystack = `${noteDisplayTitle(note)}\n${note.previewText}`.toLocaleLowerCase();
          return words.every((word) => haystack.includes(word));
        });
  return matching.toSorted((left, right) => {
    const byEdit = newestFirst(left.updated, right.updated);
    if (sort === "created") return newestFirst(left.created, right.created) || byEdit;
    if (sort === "title") {
      return (
        noteDisplayTitle(left).localeCompare(noteDisplayTitle(right), undefined, {
          numeric: true,
          sensitivity: "base",
        }) || byEdit
      );
    }
    return byEdit;
  });
}
