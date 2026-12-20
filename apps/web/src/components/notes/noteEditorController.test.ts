import { EnvironmentId, NoteId, type Note, type NotesPutResult } from "@t3tools/contracts";
import { strokeFromInput } from "@t3tools/shared/baseInk/edit";
import {
  EMPTY_INK_DOCUMENT,
  serializeInkDocument,
  type InkStroke,
} from "@t3tools/shared/baseInk/format";
import { emptyNote } from "@t3tools/shared/baseNotes";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { NoteEditorController, type NoteEditorNotice } from "./noteEditorController";
import { NoteRequestError, type NoteEnvironmentIo } from "./noteSync";
import {
  createUnsavedInkStore,
  unsavedInkKey,
  unsavedInkNoteKey,
  type UnsavedInkBackend,
  type UnsavedInkRecord,
} from "./unsavedInkStore";

const environmentId = EnvironmentId.make("environment-1");
const noteId = NoteId.make("11111111-1111-4111-8111-111111111111");
const pageId = "22222222-2222-4222-8222-222222222222";

function stroke(id: string): InkStroke {
  const made = strokeFromInput({
    id,
    created: 1,
    pen: { ink: "pen", color: [0, 0, 0, 1], width: 2, pressureSensitive: true },
    points: [
      { x: 10, y: 10, pressure: 0.5, time: 0 },
      { x: 60, y: 40, pressure: 0.5, time: 16 },
      { x: 120, y: 20, pressure: 0.5, time: 32 },
    ],
  });
  if (made === null) throw new Error("no stroke");
  return made;
}

/** An environment that holds notes in memory and answers like the notes service. */
function fakeEnvironment(initial: Note | null) {
  const notes = new Map<string, Note>(initial === null ? [] : [[initial.id, initial]]);
  const deleted = new Set<string>();
  const state = { unreachable: false, puts: 0 };
  const grant = { baseUrl: () => "https://environment/grant", renew: async () => null };
  const io: NoteEnvironmentIo = {
    getNote: async (id) => {
      if (state.unreachable) throw new NoteRequestError("The environment is not connected.", true);
      return notes.get(id) ?? null;
    },
    putNote: async (note, baseRevision): Promise<NotesPutResult> => {
      if (state.unreachable) throw new NoteRequestError("The environment is not connected.", true);
      state.puts += 1;
      if (deleted.has(note.id)) return { status: "deleted" };
      const held = notes.get(note.id);
      if ((held?.revision ?? 0) !== baseRevision) {
        return held === undefined ? { status: "deleted" } : { status: "conflict", note: held };
      }
      notes.set(note.id, note);
      return { status: "stored", note, missing: [] };
    },
    readGrant: grant,
    writeGrant: grant,
    deviceName: () => "Web",
  };
  return { io, notes, deleted, state };
}

function memoryInkStore(records: ReadonlyArray<UnsavedInkRecord> = []) {
  const rows = new Map<string, UnsavedInkRecord>(records.map((record) => [record.key, record]));
  const backend: UnsavedInkBackend = {
    readAll: async () => [...rows.values()],
    readNote: async (noteKey) => [...rows.values()].filter((row) => row.noteKey === noteKey),
    write: async (record) => {
      rows.set(record.key, record);
    },
    remove: async (keys) => {
      for (const key of keys) rows.delete(key);
    },
  };
  return { store: createUnsavedInkStore(backend), rows };
}

function openEditor(environment: ReturnType<typeof fakeEnvironment>, ink = memoryInkStore()) {
  const notices: Array<NoteEditorNotice> = [];
  let minted = 0;
  const controller = new NoteEditorController({
    environmentId,
    noteId,
    io: environment.io,
    unsavedInk: ink.store,
    mintId: () => {
      minted += 1;
      return `00000000-0000-4000-8000-${String(minted).padStart(12, "0")}`;
    },
    onNotice: (notice) => notices.push(notice),
  });
  controller.setReadOnly(false);
  return { controller, notices, ink };
}

const stored = (): Note => ({
  ...emptyNote({ id: noteId, pageId, device: "iPad", now: new Date("2026-01-01T00:00:00.000Z") }),
  title: "Lecture",
  text: "typed on the iPad",
  revision: 3,
});

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("NoteEditorController", () => {
  it("loads a note and saves an edit as the next revision", async () => {
    const environment = fakeEnvironment(stored());
    const { controller } = openEditor(environment);
    await controller.load();
    expect(controller.getSnapshot()).toMatchObject({ load: { status: "ready" }, title: "Lecture" });

    controller.setTitle("Lecture 2");
    expect(controller.getSnapshot().save.dueAt).not.toBeNull();
    expect(await controller.flush()).toBe(true);
    expect(environment.notes.get(noteId)).toMatchObject({
      title: "Lecture 2",
      revision: 4,
      device: "Web",
      text: "typed on the iPad",
    });
    expect(controller.getSnapshot().note?.revision).toBe(4);
    controller.dispose();
  });

  it("saves after the usual pause without being asked", async () => {
    const environment = fakeEnvironment(stored());
    const { controller } = openEditor(environment);
    await controller.load();
    controller.setText("more");
    await vi.advanceTimersByTimeAsync(1_000);
    expect(environment.state.puts).toBe(0);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(environment.notes.get(noteId)?.text).toBe("more");
    controller.dispose();
  });

  it("sends nothing for an edit that was undone", async () => {
    const environment = fakeEnvironment(stored());
    const { controller } = openEditor(environment);
    await controller.load();
    controller.setPaper(pageId, { paper: "grid" });
    controller.undo();
    expect(await controller.flush()).toBe(true);
    expect(environment.state.puts).toBe(0);
    controller.dispose();
  });

  it("keeps a refused edit as a conflict copy and continues on the environment's version", async () => {
    const environment = fakeEnvironment(stored());
    const { controller, notices } = openEditor(environment);
    await controller.load();
    environment.notes.set(noteId, { ...stored(), revision: 4, text: "edited on the iPad" });

    controller.setText("edited on the desktop");
    expect(await controller.flush()).toBe(true);

    const notice = notices.find((entry) => entry.type === "conflict");
    if (notice?.type !== "conflict") throw new Error("no conflict notice");
    expect(notice.copyTitle).toBe("Lecture (conflict copy)");
    expect(environment.notes.get(notice.copyId)).toMatchObject({
      title: "Lecture (conflict copy)",
      text: "edited on the desktop",
      revision: 1,
    });
    expect(environment.notes.get(noteId)?.text).toBe("edited on the iPad");
    expect(controller.getSnapshot()).toMatchObject({
      text: "edited on the iPad",
      note: { revision: 4 },
      save: { phase: "idle" },
    });

    // The editor goes on from the version it adopted.
    controller.setText("edited again");
    expect(await controller.flush()).toBe(true);
    expect(environment.notes.get(noteId)).toMatchObject({ text: "edited again", revision: 5 });
    controller.dispose();
  });

  it("offers to keep the edit of a note that was deleted elsewhere", async () => {
    const environment = fakeEnvironment(stored());
    const { controller } = openEditor(environment);
    await controller.load();
    environment.deleted.add(noteId);
    environment.notes.delete(noteId);

    controller.setText("still wanted");
    expect(await controller.flush()).toBe(false);
    expect(controller.getSnapshot().save.phase).toBe("deleted");
    expect(controller.editable).toBe(false);

    const keptId = await controller.keepAsNewNote();
    expect(keptId).not.toBe(noteId);
    expect(environment.notes.get(keptId)).toMatchObject({ text: "still wanted", title: "Lecture" });
    controller.dispose();
  });

  it("keeps the edit when a save fails and saves it once the environment is back", async () => {
    const environment = fakeEnvironment(stored());
    const { controller } = openEditor(environment);
    await controller.load();
    environment.state.unreachable = true;
    controller.setText("written offline");
    expect(await controller.flush()).toBe(false);
    expect(controller.getSnapshot().save).toMatchObject({ phase: "retrying", offline: true });
    expect(controller.getSnapshot().text).toBe("written offline");

    environment.state.unreachable = false;
    controller.online();
    await vi.advanceTimersByTimeAsync(0);
    expect(environment.notes.get(noteId)?.text).toBe("written offline");
    expect(controller.getSnapshot().save).toMatchObject({ phase: "idle", error: null });
    controller.dispose();
  });

  it("retries a failed save by itself, with backoff", async () => {
    const environment = fakeEnvironment(stored());
    const { controller } = openEditor(environment);
    await controller.load();
    environment.state.unreachable = true;
    controller.setText("later");
    await controller.flush();
    environment.state.unreachable = false;
    await vi.advanceTimersByTimeAsync(900);
    expect(environment.notes.get(noteId)?.text).toBe("typed on the iPad");
    await vi.advanceTimersByTimeAsync(200);
    expect(environment.notes.get(noteId)?.text).toBe("later");
    controller.dispose();
  });

  it("takes a newer revision from the environment only when nothing local would be lost", async () => {
    const environment = fakeEnvironment(stored());
    const { controller } = openEditor(environment);
    await controller.load();

    environment.notes.set(noteId, { ...stored(), revision: 4, text: "from the iPad" });
    controller.observeListedRevision(4);
    await vi.advanceTimersByTimeAsync(0);
    expect(controller.getSnapshot()).toMatchObject({
      text: "from the iPad",
      note: { revision: 4 },
    });

    controller.setText("mine, unsaved");
    environment.notes.set(noteId, { ...stored(), revision: 5, text: "from the iPad again" });
    controller.observeListedRevision(5);
    await vi.advanceTimersByTimeAsync(0);
    expect(controller.getSnapshot().text).toBe("mine, unsaved");
    controller.dispose();
  });

  it("changes and saves nothing while read-only", async () => {
    const environment = fakeEnvironment(stored());
    const { controller } = openEditor(environment);
    controller.setReadOnly(true);
    await controller.load();
    controller.setTitle("Changed");
    expect(controller.setText("changed")).toBe(false);
    controller.addStrokes(pageId, [stroke("33333333-3333-4333-8333-333333333333")], false);
    expect(await controller.flush()).toBe(true);
    expect(controller.getSnapshot()).toMatchObject({ title: "Lecture", text: "typed on the iPad" });
    expect(environment.state.puts).toBe(0);
    controller.dispose();
  });

  it("reports a note the environment does not hold", async () => {
    const { controller } = openEditor(fakeEnvironment(null));
    await controller.load();
    expect(controller.getSnapshot().load.status).toBe("missing");
    controller.dispose();
  });

  it("undoes and redoes page and ink operations", async () => {
    const { controller } = openEditor(fakeEnvironment(stored()));
    await controller.load();
    const added = controller.addPageAfter(pageId);
    controller.addStrokes(pageId, [stroke("33333333-3333-4333-8333-333333333333")], false);
    expect(controller.doc.map((page) => page.id)).toEqual([pageId, added]);
    expect(controller.editablePage(pageId)?.ink.strokes).toHaveLength(1);
    controller.undo();
    expect(controller.editablePage(pageId)?.ink.strokes).toHaveLength(0);
    controller.undo();
    expect(controller.doc.map((page) => page.id)).toEqual([pageId]);
    controller.redo();
    controller.redo();
    expect(controller.editablePage(pageId)?.ink.strokes).toHaveLength(1);
    controller.dispose();
  });

  it("copies, pastes, recolours and deletes a selection", async () => {
    const { controller } = openEditor(fakeEnvironment(stored()));
    await controller.load();
    const first = stroke("33333333-3333-4333-8333-333333333333");
    controller.addStrokes(pageId, [first], true);
    expect(controller.copySelection()).toBe(true);
    expect(controller.paste(pageId)).toBe(true);
    const strokes = controller.editablePage(pageId)?.ink.strokes ?? [];
    expect(strokes).toHaveLength(2);
    expect(strokes[1]?.id).not.toBe(first.id);

    controller.recolorSelection([1, 0, 0, 1]);
    const recolored = controller.editablePage(pageId)?.ink.strokes ?? [];
    expect(recolored[0]?.color).toEqual([0, 0, 0, 1]);
    expect(recolored[1]?.color).toEqual([1, 0, 0, 1]);

    controller.deleteSelection();
    expect(controller.editablePage(pageId)?.ink.strokes.map((entry) => entry.id)).toEqual([
      first.id,
    ]);
    expect(controller.getSnapshot().selection).toBeNull();
    controller.dispose();
  });

  it("keeps a last page when the only one is deleted", async () => {
    const { controller } = openEditor(fakeEnvironment(stored()));
    await controller.load();
    controller.setPaper(pageId, { paper: "dots", paperColor: "cream" });
    controller.deletePage(pageId);
    expect(controller.doc).toHaveLength(1);
    expect(controller.doc[0]).toMatchObject({ paper: "dots", paperColor: "cream" });
    expect(controller.doc[0]?.id).not.toBe(pageId);
    controller.dispose();
  });

  it("writes unsaved ink to the device and restores it in the next session", async () => {
    // The upload of the ink succeeds and rendering the page fails, as it does
    // without a canvas: the save cannot complete, which is the case that matters.
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(null, { status: 200 })),
    );
    const environment = fakeEnvironment(stored());
    const first = openEditor(environment);
    await first.controller.load();
    const drawn = stroke("33333333-3333-4333-8333-333333333333");
    first.controller.addStrokes(pageId, [drawn], false);
    expect(await first.controller.flush()).toBe(false);
    await vi.advanceTimersByTimeAsync(0);
    const record = first.ink.rows.get(unsavedInkKey(environmentId, noteId, pageId));
    expect(record).toMatchObject({ pageId, baseRevision: 3 });

    const second = openEditor(environment, first.ink);
    await second.controller.load();
    expect(second.controller.editablePage(pageId)?.ink.strokes.map((entry) => entry.id)).toEqual([
      drawn.id,
    ]);
    expect(second.notices).toContainEqual({ type: "restored", pages: 1 });
    expect(second.controller.getSnapshot().save.editVersion).toBeGreaterThan(
      second.controller.getSnapshot().save.savedVersion,
    );
  });

  it("drops a device record the environment already has", async () => {
    const environment = fakeEnvironment(stored());
    const ink = memoryInkStore([
      {
        key: unsavedInkKey(environmentId, noteId, pageId),
        noteKey: unsavedInkNoteKey(environmentId, noteId),
        pageId,
        baseRevision: 2,
        updatedAt: 1,
        index: 0,
        paper: { paper: "ruled", paperColor: "white", width: 768, height: 1024, lineSpacing: 0 },
        ink: serializeInkDocument(EMPTY_INK_DOCUMENT),
      },
    ]);
    const { controller, notices } = openEditor(environment, ink);
    await controller.load();
    await vi.advanceTimersByTimeAsync(0);
    expect(notices).toEqual([]);
    expect(ink.rows.size).toBe(0);
    expect(await controller.flush()).toBe(true);
    expect(environment.state.puts).toBe(0);
    controller.dispose();
  });
});
