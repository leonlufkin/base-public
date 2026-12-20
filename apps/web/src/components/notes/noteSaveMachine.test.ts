import { describe, expect, it } from "vite-plus/test";

import {
  NOTE_SAVE_DELAY_MS,
  NOTE_SAVE_RETRY_MAXIMUM_MS,
  decideNoteSave,
  initialNoteSaveState,
  noteSaveAllowsReload,
  noteSaveHasUnsavedEdits,
  noteSaveIndicator,
  noteSaveRetryDelay,
  reduceNoteSave,
  type NoteSaveEvent,
  type NoteSaveState,
} from "./noteSaveMachine";

function run(state: NoteSaveState, ...events: ReadonlyArray<NoteSaveEvent>): NoteSaveState {
  return events.reduce(reduceNoteSave, state);
}

const clean = initialNoteSaveState(4);

describe("note save machine", () => {
  it("starts saved with nothing to do", () => {
    expect(noteSaveIndicator(clean)).toBe("saved");
    expect(decideNoteSave(clean, 0)).toEqual({ type: "rest" });
    expect(noteSaveAllowsReload(clean)).toBe(true);
  });

  it("waits for quiet after the last edit, then saves", () => {
    const edited = run(clean, { type: "edited", at: 1_000 }, { type: "edited", at: 1_400 });
    expect(noteSaveIndicator(edited)).toBe("unsaved");
    expect(decideNoteSave(edited, 1_400)).toEqual({
      type: "wait",
      milliseconds: NOTE_SAVE_DELAY_MS,
    });
    expect(decideNoteSave(edited, 1_400 + NOTE_SAVE_DELAY_MS)).toEqual({ type: "save" });
    expect(noteSaveAllowsReload(edited)).toBe(false);
  });

  it("saves at once when flushed, and has nothing to flush when clean", () => {
    const edited = run(clean, { type: "edited", at: 1_000 }, { type: "flush", at: 1_010 });
    expect(decideNoteSave(edited, 1_010)).toEqual({ type: "save" });
    expect(run(clean, { type: "flush", at: 5 })).toBe(clean);
  });

  it("acknowledges the edits a save carried and the revision it produced", () => {
    const saved = run(
      clean,
      { type: "edited", at: 0 },
      { type: "started" },
      { type: "stored", revision: 5, at: 2_000 },
    );
    expect(saved.ackRevision).toBe(5);
    expect(noteSaveHasUnsavedEdits(saved)).toBe(false);
    expect(noteSaveIndicator(saved)).toBe("saved");
    expect(decideNoteSave(saved, 10_000)).toEqual({ type: "rest" });
  });

  it("stays unsaved and schedules again when edits arrive during a save", () => {
    const saving = run(clean, { type: "edited", at: 0 }, { type: "started" });
    expect(noteSaveIndicator(saving)).toBe("saving");
    expect(decideNoteSave(saving, 99_999)).toEqual({ type: "rest" });
    const after = run(
      saving,
      { type: "edited", at: 500 },
      { type: "stored", revision: 5, at: 900 },
    );
    expect(noteSaveHasUnsavedEdits(after)).toBe(true);
    expect(decideNoteSave(after, 900)).toEqual({ type: "wait", milliseconds: NOTE_SAVE_DELAY_MS });
  });

  it("keeps the edits of a failed save and retries with backoff", () => {
    let state = run(
      clean,
      { type: "edited", at: 0 },
      { type: "started" },
      { type: "failed", reason: "boom", offline: false, at: 100 },
    );
    expect(noteSaveIndicator(state)).toBe("error");
    expect(state.error).toBe("boom");
    expect(noteSaveHasUnsavedEdits(state)).toBe(true);
    expect(decideNoteSave(state, 100)).toEqual({ type: "wait", milliseconds: 1_000 });
    state = run(
      state,
      { type: "started" },
      { type: "failed", reason: "boom", offline: false, at: 2_000 },
    );
    expect(decideNoteSave(state, 2_000)).toEqual({ type: "wait", milliseconds: 2_000 });
    expect(state.ackRevision).toBe(4);
  });

  it("does not let further edits pull a retry forward", () => {
    const retrying = run(
      clean,
      { type: "edited", at: 0 },
      { type: "started" },
      { type: "failed", reason: "x", offline: true, at: 0 },
    );
    const typed = run(retrying, { type: "edited", at: 10 });
    expect(typed.dueAt).toBe(retrying.dueAt);
    expect(noteSaveIndicator(typed)).toBe("offline");
  });

  it("retries at once when the environment is reachable again or the owner asks", () => {
    const retrying = run(
      clean,
      { type: "edited", at: 0 },
      { type: "started" },
      { type: "failed", reason: "x", offline: true, at: 0 },
    );
    expect(decideNoteSave(run(retrying, { type: "online", at: 5 }), 5)).toEqual({ type: "save" });
    expect(decideNoteSave(run(retrying, { type: "flush", at: 7 }), 7)).toEqual({ type: "save" });
  });

  it("clears the error once a retry is stored", () => {
    const state = run(
      clean,
      { type: "edited", at: 0 },
      { type: "started" },
      { type: "failed", reason: "x", offline: true, at: 0 },
      { type: "started" },
      { type: "stored", revision: 5, at: 3_000 },
    );
    expect(state).toMatchObject({ failures: 0, error: null, offline: false, phase: "idle" });
  });

  it("stops saving on a conflict until the environment's version is loaded", () => {
    const conflict = run(
      clean,
      { type: "edited", at: 0 },
      { type: "started" },
      { type: "conflict" },
    );
    expect(conflict.phase).toBe("conflict");
    expect(decideNoteSave(conflict, 99_999)).toEqual({ type: "rest" });
    expect(noteSaveAllowsReload(conflict)).toBe(false);
    const loaded = run(conflict, { type: "loaded", revision: 9 });
    expect(loaded).toMatchObject({ phase: "idle", ackRevision: 9 });
    expect(noteSaveHasUnsavedEdits(loaded)).toBe(false);
    const edited = run(loaded, { type: "edited", at: 50 });
    expect(decideNoteSave(edited, 50 + NOTE_SAVE_DELAY_MS)).toEqual({ type: "save" });
  });

  it("retries when keeping the refused edit as a copy fails", () => {
    const failed = run(
      clean,
      { type: "edited", at: 0 },
      { type: "started" },
      { type: "conflict" },
      { type: "edited", at: 10 },
      { type: "failed", reason: "offline", offline: true, at: 20 },
    );
    expect(failed.phase).toBe("retrying");
    expect(noteSaveHasUnsavedEdits(failed)).toBe(true);
    expect(decideNoteSave(failed, 20 + 1_000)).toEqual({ type: "save" });
  });

  it("stops saving a note deleted on the environment and shows it", () => {
    const deleted = run(clean, { type: "edited", at: 0 }, { type: "started" }, { type: "deleted" });
    expect(deleted.phase).toBe("deleted");
    expect(noteSaveIndicator(deleted)).toBe("error");
    expect(decideNoteSave(run(deleted, { type: "edited", at: 1 }), 99_999)).toEqual({
      type: "rest",
    });
  });

  it("ignores answers that no save is waiting for", () => {
    expect(run(clean, { type: "stored", revision: 99, at: 0 })).toBe(clean);
    expect(run(clean, { type: "failed", reason: "x", offline: false, at: 0 })).toBe(clean);
    expect(run(clean, { type: "conflict" })).toBe(clean);
    expect(run(clean, { type: "deleted" })).toBe(clean);
  });

  it("bounds the retry delay", () => {
    expect(noteSaveRetryDelay(1)).toBe(1_000);
    expect(noteSaveRetryDelay(3)).toBe(4_000);
    expect(noteSaveRetryDelay(40)).toBe(NOTE_SAVE_RETRY_MAXIMUM_MS);
  });
});
