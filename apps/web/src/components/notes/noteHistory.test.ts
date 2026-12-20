import { describe, expect, it } from "vite-plus/test";

import {
  noteHistoryCanRedo,
  noteHistoryCanUndo,
  noteHistoryOf,
  noteHistoryPush,
  noteHistoryRedo,
  noteHistoryReplace,
  noteHistoryUndo,
} from "./noteHistory";

describe("note history", () => {
  it("undoes and redoes in order", () => {
    let history = noteHistoryOf("a");
    history = noteHistoryPush(history, "b");
    history = noteHistoryPush(history, "c");
    expect(noteHistoryCanUndo(history)).toBe(true);
    history = noteHistoryUndo(history);
    expect(history.present).toBe("b");
    history = noteHistoryUndo(history);
    expect(history.present).toBe("a");
    expect(noteHistoryCanUndo(history)).toBe(false);
    expect(noteHistoryUndo(history)).toBe(history);
    history = noteHistoryRedo(noteHistoryRedo(history));
    expect(history.present).toBe("c");
    expect(noteHistoryCanRedo(history)).toBe(false);
    expect(noteHistoryRedo(history)).toBe(history);
  });

  it("drops redo when a new step is recorded", () => {
    let history = noteHistoryPush(noteHistoryOf(1), 2);
    history = noteHistoryUndo(history);
    history = noteHistoryPush(history, 3);
    expect(noteHistoryCanRedo(history)).toBe(false);
    expect(noteHistoryUndo(history).present).toBe(1);
  });

  it("ignores a step that changes nothing", () => {
    const value = { pages: 1 };
    const history = noteHistoryOf(value);
    expect(noteHistoryPush(history, value)).toBe(history);
    expect(noteHistoryReplace(history, value)).toBe(history);
  });

  it("forgets the oldest steps past its limit", () => {
    let history = noteHistoryOf(0);
    for (let step = 1; step <= 10; step += 1) history = noteHistoryPush(history, step, 3);
    expect(history.past).toEqual([7, 8, 9]);
    expect(history.present).toBe(10);
  });

  it("replaces the current value without a step", () => {
    let history = noteHistoryPush(noteHistoryOf("a"), "b");
    history = noteHistoryUndo(history);
    history = noteHistoryReplace(history, "a2");
    expect(history.past).toEqual([]);
    expect(noteHistoryRedo(history).present).toBe("b");
  });

  it("keeps a state whose value is undefined distinct from having none", () => {
    let history = noteHistoryPush(noteHistoryOf<string | undefined>(undefined), "a");
    history = noteHistoryUndo(history);
    expect(history.present).toBeUndefined();
    expect(noteHistoryCanRedo(history)).toBe(true);
  });
});
