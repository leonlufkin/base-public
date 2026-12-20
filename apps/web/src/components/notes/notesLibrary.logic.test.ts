import { NoteId, type NoteSummary } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { filterAndSortNotes } from "./notesLibrary.logic";

function summary(suffix: string, overrides: Partial<Omit<NoteSummary, "id">> = {}): NoteSummary {
  return {
    id: NoteId.make(`00000000-0000-4000-8000-0000000000${suffix}`),
    title: "",
    created: "2026-01-01T00:00:00.000Z",
    updated: "2026-01-01T00:00:00.000Z",
    revision: 1,
    device: "iPad",
    pageCount: 1,
    previewText: "",
    coverImageSha256: "",
    lastHandoff: null,
    ...overrides,
  };
}

const physics = summary("01", {
  title: "Physics 10",
  previewText: "free energy and entropy",
  created: "2026-01-03T00:00:00.000Z",
  updated: "2026-02-01T00:00:00.000Z",
});
const groceries = summary("02", {
  title: "groceries",
  previewText: "Milk, eggs",
  created: "2026-01-05T00:00:00.000Z",
  updated: "2026-01-20T00:00:00.000Z",
});
const untitled = summary("03", {
  previewText: "sketch of the Energy landscape",
  created: "2026-01-01T00:00:00.000Z",
  updated: "2026-03-01T00:00:00.000Z",
});
const physicsTwo = summary("04", {
  title: "physics 2",
  created: "2026-01-04T00:00:00.000Z",
  updated: "2026-01-10T00:00:00.000Z",
});
const notes = [physics, groceries, untitled, physicsTwo];

function titles(result: ReadonlyArray<NoteSummary>) {
  return result.map((note) => note.id.slice(-2));
}

describe("filterAndSortNotes", () => {
  it("orders by last edit, newest first", () => {
    expect(titles(filterAndSortNotes(notes, "", "edited"))).toEqual(["03", "01", "02", "04"]);
  });

  it("orders by creation, newest first", () => {
    expect(titles(filterAndSortNotes(notes, "", "created"))).toEqual(["02", "04", "01", "03"]);
  });

  it("orders by title without regard to case, numbers by value, unnamed notes by their shown title", () => {
    expect(titles(filterAndSortNotes(notes, "", "title"))).toEqual(["02", "04", "01", "03"]);
  });

  it("searches titles and previews for every word, ignoring case", () => {
    expect(titles(filterAndSortNotes(notes, "ENERGY", "edited"))).toEqual(["03", "01"]);
    expect(titles(filterAndSortNotes(notes, "energy physics", "edited"))).toEqual(["01"]);
    expect(titles(filterAndSortNotes(notes, "  untitled ", "edited"))).toEqual(["03"]);
    expect(filterAndSortNotes(notes, "nothing matches", "edited")).toEqual([]);
  });

  it("breaks ties by the most recent edit", () => {
    const twin = summary("05", { title: "Groceries", updated: "2026-02-20T00:00:00.000Z" });
    expect(titles(filterAndSortNotes([groceries, twin], "", "title"))).toEqual(["05", "02"]);
  });

  it("leaves the list it was given untouched", () => {
    const before = [...notes];
    filterAndSortNotes(notes, "", "title");
    expect(notes).toEqual(before);
  });
});
