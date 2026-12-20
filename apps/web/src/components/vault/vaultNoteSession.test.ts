import type { VaultDocument } from "@t3tools/contracts";
import { createVaultDraftStore } from "@t3tools/shared/vaultDrafts";
import { describe, expect, it } from "vite-plus/test";

import {
  createVaultNoteSession,
  VAULT_AUTOSAVE_DELAY_MS,
  type VaultRequestResult,
} from "./vaultNoteSession";

/** A stand-in revision: unique per text, like the hash the environment uses. */
const revisionOf = (text: string) =>
  Array.from(text)
    .reduce((hash, character) => (hash * 31 + character.charCodeAt(0)) >>> 0, 7)
    .toString(16)
    .padStart(64, "0");

const documentOf = (text: string): VaultDocument =>
  ({
    note: { path: "note.md", title: "note", modifiedAt: null, sizeBytes: text.length },
    text,
    revision: revisionOf(text),
    links: [],
    backlinks: [],
  }) as unknown as VaultDocument;

const refused = (code: "conflict" | "not_found" | "too_large", message: string) =>
  ({ ok: false, code, message }) as const;

/** An environment holding one file, with the revision check the real one makes. */
const makeHarness = (initial: string | null) => {
  const storage = new Map<string, string>();
  const drafts = createVaultDraftStore({
    getItem: (key) => storage.get(key) ?? null,
    setItem: (key, value) => void storage.set(key, value),
    removeItem: (key) => void storage.delete(key),
  });
  const disk = { text: initial };
  const writes: Array<string> = [];
  const timers = new Map<number, { readonly task: () => void; readonly delayMs: number }>();
  let nextTimer = 0;
  let now = 0;
  let refuseWrites: string | null = null;
  const open = () => {
    const session = createVaultNoteSession({
      read: async (): Promise<VaultRequestResult<VaultDocument>> =>
        disk.text === null
          ? refused("not_found", "No such note.")
          : { ok: true, value: documentOf(disk.text) },
      write: async ({ text, baseRevision }) => {
        if (refuseWrites !== null) return refused("too_large", refuseWrites);
        if (disk.text === null && baseRevision !== null)
          return refused("not_found", "No such note.");
        const current = disk.text === null ? null : revisionOf(disk.text);
        if (current !== baseRevision) return refused("conflict", "The note changed on disk.");
        disk.text = text;
        writes.push(text);
        return { ok: true, value: documentOf(text) };
      },
      drafts,
      draftKey: "draft",
      now: () => (now += 10_000),
      schedule: (task, delayMs) => {
        const id = (nextTimer += 1);
        timers.set(id, { task, delayMs });
        return () => void timers.delete(id);
      },
    });
    session.start();
    return session;
  };
  return {
    disk,
    drafts,
    writes,
    open,
    /** Fires the pending timers of one delay, as if that much time had passed. */
    fire: (delayMs: number) => {
      for (const [id, timer] of Array.from(timers)) {
        if (timer.delayMs !== delayMs) continue;
        timers.delete(id);
        timer.task();
      }
    },
    pendingTimers: () => [...timers.values()].map((timer) => timer.delayMs),
    refuseWritesWith: (message: string | null) => {
      refuseWrites = message;
    },
  };
};

const typed = (text: string) => ({ text, selectionStart: text.length, selectionEnd: text.length });

/** Lets queued reads and writes finish. */
const settle = async (session: { flush: () => Promise<boolean> }) => {
  await session.flush();
};

describe("vault note session", () => {
  it("loads the file clean and saves an edit against the revision it loaded", async () => {
    const harness = makeHarness("one");
    const session = harness.open();
    await session.checkDisk();
    expect(session.getSnapshot()).toMatchObject({ phase: "ready", text: "one", dirty: false });

    session.edit(typed("one two"), "typing");
    expect(session.getSnapshot().dirty).toBe(true);
    expect(harness.drafts.read("draft")?.text).toBe("one two");
    expect(await session.flush()).toBe(true);
    expect(harness.disk.text).toBe("one two");
    expect(session.getSnapshot()).toMatchObject({
      dirty: false,
      baseRevision: revisionOf("one two"),
    });
    // Saved text needs no draft.
    expect(harness.drafts.read("draft")).toBeNull();

    session.edit(typed("one two three"), "typing");
    expect(await session.flush()).toBe(true);
    expect(harness.writes).toEqual(["one two", "one two three"]);
  });

  it("autosaves a second after typing stops, once", async () => {
    const harness = makeHarness("a");
    const session = harness.open();
    await session.checkDisk();
    session.edit(typed("ab"), "typing");
    session.edit(typed("abc"), "typing");
    expect(
      harness.pendingTimers().filter((delayMs) => delayMs === VAULT_AUTOSAVE_DELAY_MS),
    ).toHaveLength(1);
    harness.fire(VAULT_AUTOSAVE_DELAY_MS);
    await settle(session);
    expect(harness.writes).toEqual(["abc"]);
  });

  it("keeps the buffer and raises a conflict when the file changed under a dirty buffer", async () => {
    const harness = makeHarness("base");
    const session = harness.open();
    await session.checkDisk();
    session.edit(typed("base mine"), "typing");
    harness.disk.text = "base theirs";
    expect(await session.flush()).toBe(false);
    expect(session.getSnapshot()).toMatchObject({
      text: "base mine",
      dirty: true,
      conflict: {
        kind: "changed",
        diskText: "base theirs",
        diskRevision: revisionOf("base theirs"),
      },
    });
    expect(harness.disk.text).toBe("base theirs");
    // Typing on does not save over the other change.
    session.edit(typed("base mine more"), "typing");
    expect(harness.pendingTimers()).not.toContain(VAULT_AUTOSAVE_DELAY_MS);
    expect(await session.flush()).toBe(false);
    expect(harness.writes).toEqual([]);
  });

  it("overwrites with mine from the file's current revision", async () => {
    const harness = makeHarness("base");
    const session = harness.open();
    await session.checkDisk();
    session.edit(typed("mine"), "typing");
    harness.disk.text = "theirs";
    await session.flush();
    expect(await session.overwriteWithMine()).toBe(true);
    expect(harness.disk.text).toBe("mine");
    expect(session.getSnapshot()).toMatchObject({ conflict: null, dirty: false, text: "mine" });
    expect(harness.drafts.read("draft")).toBeNull();
  });

  it("keeps theirs and leaves mine one undo away", async () => {
    const harness = makeHarness("base");
    const session = harness.open();
    await session.checkDisk();
    session.edit(typed("mine"), "typing");
    harness.disk.text = "theirs";
    await session.flush();
    session.keepTheirs();
    expect(session.getSnapshot()).toMatchObject({
      text: "theirs",
      dirty: false,
      conflict: null,
      baseRevision: revisionOf("theirs"),
    });
    expect(session.undo()?.text).toBe("mine");
    expect(session.getSnapshot().dirty).toBe(true);
  });

  it("reloads a clean buffer silently when the file changes, and raises a conflict on a dirty one", async () => {
    const harness = makeHarness("v1");
    const session = harness.open();
    await session.checkDisk();
    harness.disk.text = "v2";
    await session.checkDisk();
    expect(session.getSnapshot()).toMatchObject({ text: "v2", dirty: false, conflict: null });

    session.edit(typed("v2 mine"), "typing");
    harness.disk.text = "v3";
    await session.checkDisk();
    expect(session.getSnapshot()).toMatchObject({
      text: "v2 mine",
      conflict: { kind: "changed", diskText: "v3" },
    });
    expect(harness.writes).toEqual([]);
  });

  it("does not raise a conflict when the file was changed to what the buffer already says", async () => {
    const harness = makeHarness("v1");
    const session = harness.open();
    await session.checkDisk();
    session.edit(typed("v2"), "typing");
    harness.disk.text = "v2";
    await session.checkDisk();
    expect(session.getSnapshot()).toMatchObject({
      dirty: false,
      conflict: null,
      baseRevision: revisionOf("v2"),
    });
  });

  it("restores unsaved text after a reload and saves it when the file is unchanged", async () => {
    const harness = makeHarness("base");
    const first = harness.open();
    await first.checkDisk();
    harness.refuseWritesWith("The note is larger than 1 MB.");
    first.edit(typed("base and unsaved"), "typing");
    first.dispose();
    await settle(first);
    expect(harness.disk.text).toBe("base");

    harness.refuseWritesWith(null);
    const second = harness.open();
    await second.checkDisk();
    expect(second.getSnapshot()).toMatchObject({
      text: "base and unsaved",
      dirty: true,
      conflict: null,
    });
    expect(await second.flush()).toBe(true);
    expect(harness.disk.text).toBe("base and unsaved");
  });

  it("raises a conflict for a draft whose file changed while the page was away", async () => {
    const harness = makeHarness("base");
    const first = harness.open();
    await first.checkDisk();
    harness.refuseWritesWith("offline");
    first.edit(typed("mine"), "typing");
    first.dispose();
    await settle(first);
    harness.refuseWritesWith(null);
    harness.disk.text = "theirs";

    const second = harness.open();
    await second.checkDisk();
    expect(second.getSnapshot()).toMatchObject({
      text: "mine",
      conflict: { kind: "changed", diskText: "theirs" },
    });
    expect(harness.disk.text).toBe("theirs");
  });

  it("saves on leaving the note and clears the draft once that save lands", async () => {
    const harness = makeHarness("base");
    const session = harness.open();
    await session.checkDisk();
    session.edit(typed("base edited"), "typing");
    session.dispose();
    await settle(session);
    expect(harness.disk.text).toBe("base edited");
    expect(harness.drafts.read("draft")).toBeNull();
  });

  it("shows the environment's reason when a save is refused, and keeps the text", async () => {
    const harness = makeHarness("base");
    const session = harness.open();
    await session.checkDisk();
    harness.refuseWritesWith("The note is larger than 1 MB.");
    session.edit(typed("base and far too much"), "typing");
    expect(await session.flush()).toBe(false);
    expect(session.getSnapshot()).toMatchObject({
      saveFailure: "The note is larger than 1 MB.",
      dirty: true,
      text: "base and far too much",
    });
    harness.refuseWritesWith(null);
    expect(await session.flush()).toBe(true);
    expect(session.getSnapshot().saveFailure).toBeNull();
  });

  it("keeps typed text when the file is deleted and can write it back", async () => {
    const harness = makeHarness("base");
    const session = harness.open();
    await session.checkDisk();
    session.edit(typed("mine"), "typing");
    harness.disk.text = null;
    expect(await session.flush()).toBe(false);
    expect(session.getSnapshot()).toMatchObject({ text: "mine", conflict: { kind: "deleted" } });
    expect(await session.overwriteWithMine()).toBe(true);
    expect(harness.disk.text).toBe("mine");
  });

  it("reports a missing note and loads it when it appears", async () => {
    const harness = makeHarness(null);
    const session = harness.open();
    await session.checkDisk();
    expect(session.getSnapshot()).toMatchObject({
      phase: "failed",
      loadFailure: { code: "not_found" },
    });
    harness.disk.text = "now here";
    await session.checkDisk();
    expect(session.getSnapshot()).toMatchObject({ phase: "ready", text: "now here" });
  });

  it("saves the buffer before a change made on disk and takes the result with undo intact", async () => {
    const harness = makeHarness("- [ ] task");
    const session = harness.open();
    await session.checkDisk();
    session.edit(typed("- [ ] task\nmore"), "typing");
    const result = await session.changeOnDisk(async (revision) => {
      expect(revision).toBe(revisionOf("- [ ] task\nmore"));
      harness.disk.text = "- [x] task\nmore";
      return { ok: true, value: documentOf("- [x] task\nmore") };
    });
    expect(result?.ok).toBe(true);
    expect(session.getSnapshot()).toMatchObject({
      text: "- [x] task\nmore",
      dirty: false,
      conflict: null,
    });
    expect(session.undo()?.text).toBe("- [ ] task\nmore");
  });
});
