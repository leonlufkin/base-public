import {
  NOTE_LIMITS,
  NoteBlobDigest,
  NoteHandoffId,
  NoteId,
  type NoteHandoff,
  type NotesHandoffResult,
} from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";

import {
  filterHandoffThreads,
  handoffInstructionProblem,
  sendNoteHandoff,
} from "./noteHandoff.logic";

const handoff: NoteHandoff = {
  id: NoteHandoffId.make("33333333-3333-4333-8333-333333333333"),
  noteId: NoteId.make("11111111-1111-4111-8111-111111111111"),
  revision: 5,
  created: "2026-01-01T00:00:00.000Z",
  state: "sent",
  error: "",
  session: "thread-1",
  sessionName: "Physics",
  bundle: "/tmp/bundle",
};
const recorded: NotesHandoffResult = { status: "recorded", handoff };
const missingDigests = [NoteBlobDigest.make("a".repeat(64))];
const missing: NotesHandoffResult = { status: "missing_blobs", missing: missingDigests };
const mismatch: NotesHandoffResult = { status: "revision_mismatch", storedRevision: 7 };

function sender(...results: ReadonlyArray<NotesHandoffResult>) {
  const queue = [...results];
  return vi.fn(async (_revision: number) => queue.shift() ?? recorded);
}

describe("sendNoteHandoff", () => {
  it("returns what the environment recorded", async () => {
    const send = sender(recorded);
    const attempt = await sendNoteHandoff({
      revision: 5,
      send,
      supplyMissing: async () => null,
      reconcile: async () => null,
    });
    expect(attempt).toEqual({ type: "recorded", handoff });
    expect(send).toHaveBeenCalledWith(5);
  });

  it("supplies missing blobs and retries once with the revision that resulted", async () => {
    const send = sender(missing, recorded);
    const supplyMissing = vi.fn(async (_missing: ReadonlyArray<string>) => 6);
    const attempt = await sendNoteHandoff({
      revision: 5,
      send,
      supplyMissing,
      reconcile: async () => null,
    });
    expect(attempt.type).toBe("recorded");
    expect(supplyMissing).toHaveBeenCalledWith(missingDigests);
    expect(send.mock.calls.map(([revision]) => revision)).toEqual([5, 6]);
  });

  it("gives up when blobs are still missing after supplying them", async () => {
    const send = sender(missing, missing, recorded);
    const supplyMissing = vi.fn(async () => 5);
    const attempt = await sendNoteHandoff({
      revision: 5,
      send,
      supplyMissing,
      reconcile: async () => null,
    });
    expect(attempt.type).toBe("refused");
    expect(supplyMissing).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledTimes(2);
  });

  it("settles a revision mismatch by reconciling and retries once", async () => {
    const send = sender(mismatch, recorded);
    const attempt = await sendNoteHandoff({
      revision: 5,
      send,
      supplyMissing: async () => null,
      reconcile: async () => 7,
    });
    expect(attempt.type).toBe("recorded");
    expect(send.mock.calls.map(([revision]) => revision)).toEqual([5, 7]);
  });

  it("gives up on a second mismatch, and when the note cannot be reconciled", async () => {
    const twice = await sendNoteHandoff({
      revision: 5,
      send: sender(mismatch, mismatch),
      supplyMissing: async () => null,
      reconcile: async () => 7,
    });
    expect(twice.type).toBe("refused");
    const unsaved = await sendNoteHandoff({
      revision: 5,
      send: sender(mismatch),
      supplyMissing: async () => null,
      reconcile: async () => null,
    });
    expect(unsaved.type).toBe("refused");
  });

  it("recovers from both refusals in one handoff", async () => {
    const send = sender(mismatch, missing, recorded);
    const attempt = await sendNoteHandoff({
      revision: 5,
      send,
      supplyMissing: async () => 8,
      reconcile: async () => 7,
    });
    expect(attempt.type).toBe("recorded");
    expect(send.mock.calls.map(([revision]) => revision)).toEqual([5, 7, 8]);
  });
});

describe("handoffInstructionProblem", () => {
  it("wants an instruction within the limit", () => {
    expect(handoffInstructionProblem("  ")).toMatch(/what the agent should do/);
    expect(handoffInstructionProblem("Summarise this")).toBeNull();
    expect(
      handoffInstructionProblem("é".repeat(NOTE_LIMITS.maximumInstructionBytes / 2 + 1)),
    ).toMatch(/at most/);
  });
});

describe("filterHandoffThreads", () => {
  const threads = [
    { title: "Fix parser", projectTitle: "compiler", updatedAt: "2026-01-01T00:00:00.000Z" },
    { title: "Lecture notes", projectTitle: "Physics", updatedAt: "2026-03-01T00:00:00.000Z" },
    { title: "Homework", projectTitle: "physics", updatedAt: "2026-02-01T00:00:00.000Z" },
  ];

  it("lists the most recently updated first and honours the limit", () => {
    expect(filterHandoffThreads(threads, "", 2).map((thread) => thread.title)).toEqual([
      "Lecture notes",
      "Homework",
    ]);
  });

  it("matches every word against title and project, ignoring case", () => {
    expect(filterHandoffThreads(threads, "PHYSICS home", 10).map((thread) => thread.title)).toEqual(
      ["Homework"],
    );
    expect(filterHandoffThreads(threads, "nothing", 10)).toEqual([]);
  });
});
