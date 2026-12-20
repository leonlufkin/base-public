import { describe, expect, it } from "vite-plus/test";

import {
  createVaultEditHistory,
  pushVaultEdit,
  redoVaultEdit,
  undoVaultEdit,
  VAULT_HISTORY_LIMITS,
  type VaultEditHistory,
} from "./vaultHistory.ts";

const state = (text: string) => ({ text, selectionStart: text.length, selectionEnd: text.length });

/** Types `text` one character at a time, `gapMs` apart, starting at `at`. */
const type = (history: VaultEditHistory, text: string, at: number, gapMs = 50) => {
  let next = history;
  let now = at;
  for (const character of text) {
    next = pushVaultEdit(next, state(`${next.present.text}${character}`), "typing", now);
    now += gapMs;
  }
  return next;
};

describe("vault edit history", () => {
  it("undoes a run of typing one word at a time", () => {
    let history = type(createVaultEditHistory(state("")), "hello world", 0);
    expect(history.present.text).toBe("hello world");
    history = undoVaultEdit(history);
    expect(history.present.text).toBe("hello");
    history = undoVaultEdit(history);
    expect(history.present.text).toBe("");
    expect(undoVaultEdit(history)).toBe(history);
  });

  it("starts a new step after a pause", () => {
    let history = type(createVaultEditHistory(state("")), "ab", 0);
    history = type(history, "cd", VAULT_HISTORY_LIMITS.typingJoinMs + 1_000);
    expect(undoVaultEdit(history).present.text).toBe("ab");
  });

  it("keeps editor commands as their own steps and restores their selection", () => {
    let history = type(createVaultEditHistory(state("")), "- a", 0);
    history = pushVaultEdit(
      history,
      { text: "- a\n- ", selectionStart: 6, selectionEnd: 6 },
      "command",
      200,
    );
    history = type(history, "b", 210);
    expect(history.present.text).toBe("- a\n- b");
    history = undoVaultEdit(history);
    expect(history.present).toEqual({ text: "- a\n- ", selectionStart: 6, selectionEnd: 6 });
    history = undoVaultEdit(history);
    expect(history.present.text).toBe("- a");
  });

  it("redoes what was undone until a new edit is made", () => {
    let history = type(createVaultEditHistory(state("")), "one two", 0);
    history = undoVaultEdit(history);
    history = redoVaultEdit(history);
    expect(history.present.text).toBe("one two");
    expect(redoVaultEdit(history)).toBe(history);
    history = undoVaultEdit(history);
    history = pushVaultEdit(history, state("one 2"), "command", 5_000);
    expect(history.future).toEqual([]);
    expect(undoVaultEdit(history).present.text).toBe("one");
  });

  it("records a moved cursor without adding a step", () => {
    const history = createVaultEditHistory(state("abc"));
    const moved = pushVaultEdit(
      history,
      { text: "abc", selectionStart: 1, selectionEnd: 1 },
      "typing",
      0,
    );
    expect(moved.past).toEqual([]);
    expect(moved.present.selectionStart).toBe(1);
  });

  it("forgets the oldest steps past its bounds", () => {
    let history = createVaultEditHistory(state(""));
    for (let step = 0; step < VAULT_HISTORY_LIMITS.maximumSteps + 25; step += 1) {
      history = pushVaultEdit(history, state(`v${step}`), "command", step);
    }
    expect(history.past).toHaveLength(VAULT_HISTORY_LIMITS.maximumSteps);

    const large = "x".repeat(VAULT_HISTORY_LIMITS.maximumCharacters / 2 + 1);
    let heavy = createVaultEditHistory(state(`${large}0`));
    for (let step = 1; step <= 4; step += 1) {
      heavy = pushVaultEdit(heavy, state(`${large}${step}`), "command", step);
    }
    expect(heavy.past).toHaveLength(1);
    expect(undoVaultEdit(heavy).present.text).toBe(`${large}3`);
  });
});
