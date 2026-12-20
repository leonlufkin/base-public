/**
 * When the open note is saved. The machine counts local edits, decides when a
 * save is due and remembers what the environment answered; the editor performs
 * the save and reports back with events. Nothing here does I/O.
 */

/** Quiet time after the last edit before a save starts. */
export const NOTE_SAVE_DELAY_MS = 1_500;
const NOTE_SAVE_RETRY_MINIMUM_MS = 1_000;
export const NOTE_SAVE_RETRY_MAXIMUM_MS = 30_000;

export type NoteSavePhase =
  /** Nothing to do, or waiting for `dueAt`. */
  | "idle"
  | "saving"
  /** The last save failed; another is due at `dueAt`. */
  | "retrying"
  /** The environment holds another version; the editor is keeping the local edit as a copy. Edits still count. */
  | "conflict"
  /** The note was deleted on the environment; the owner decides what happens to the edit. */
  | "deleted";

export interface NoteSaveState {
  readonly phase: NoteSavePhase;
  /** Counts local edits. */
  readonly editVersion: number;
  /** The edit count the environment has acknowledged. */
  readonly savedVersion: number;
  /** The edit count the save in flight will acknowledge. */
  readonly savingVersion: number | null;
  /** When the next save may start; null when none is waiting. */
  readonly dueAt: number | null;
  /** Consecutive failed saves. */
  readonly failures: number;
  readonly error: string | null;
  /** Whether the last failure was the environment being out of reach. */
  readonly offline: boolean;
  /** The revision the environment last acknowledged to this editor. */
  readonly ackRevision: number;
}

export type NoteSaveEvent =
  | { readonly type: "edited"; readonly at: number }
  /** Save now: the window lost focus, the tab was hidden, or the route is closing. */
  | { readonly type: "flush"; readonly at: number }
  | { readonly type: "started" }
  | { readonly type: "stored"; readonly revision: number; readonly at: number }
  | {
      readonly type: "failed";
      readonly reason: string;
      readonly offline: boolean;
      readonly at: number;
    }
  | { readonly type: "conflict" }
  | { readonly type: "deleted" }
  /** The editor now shows `revision` as the environment holds it, with no local edits. */
  | { readonly type: "loaded"; readonly revision: number }
  /** The environment is reachable again. */
  | { readonly type: "online"; readonly at: number };

export function initialNoteSaveState(ackRevision: number): NoteSaveState {
  return {
    phase: "idle",
    editVersion: 0,
    savedVersion: 0,
    savingVersion: null,
    dueAt: null,
    failures: 0,
    error: null,
    offline: false,
    ackRevision,
  };
}

/** Delay before retry number `failures`, doubling up to a ceiling. */
export function noteSaveRetryDelay(failures: number): number {
  const exponent = Math.max(0, Math.min(16, failures - 1));
  return Math.min(NOTE_SAVE_RETRY_MAXIMUM_MS, NOTE_SAVE_RETRY_MINIMUM_MS * 2 ** exponent);
}

export function noteSaveHasUnsavedEdits(state: NoteSaveState): boolean {
  return state.editVersion !== state.savedVersion;
}

export function reduceNoteSave(state: NoteSaveState, event: NoteSaveEvent): NoteSaveState {
  switch (event.type) {
    case "edited": {
      const next = { ...state, editVersion: state.editVersion + 1 };
      // A retry keeps its own schedule: typing must not hammer an environment that is failing.
      return state.phase === "idle" ? { ...next, dueAt: event.at + NOTE_SAVE_DELAY_MS } : next;
    }
    case "flush":
      if (!noteSaveHasUnsavedEdits(state)) return state;
      return state.phase === "idle" || state.phase === "retrying"
        ? { ...state, dueAt: event.at }
        : state;
    case "started":
      if (state.phase !== "idle" && state.phase !== "retrying") return state;
      return { ...state, phase: "saving", savingVersion: state.editVersion, dueAt: null };
    case "stored": {
      if (state.phase !== "saving") return state;
      const savedVersion = state.savingVersion ?? state.savedVersion;
      return {
        ...state,
        phase: "idle",
        savedVersion,
        savingVersion: null,
        dueAt: state.editVersion === savedVersion ? null : event.at + NOTE_SAVE_DELAY_MS,
        failures: 0,
        error: null,
        offline: false,
        ackRevision: event.revision,
      };
    }
    case "failed": {
      // Keeping a refused edit as a copy is part of the save and can fail like the rest of it.
      if (state.phase !== "saving" && state.phase !== "conflict") return state;
      const failures = state.failures + 1;
      return {
        ...state,
        phase: "retrying",
        savingVersion: null,
        dueAt: event.at + noteSaveRetryDelay(failures),
        failures,
        error: event.reason,
        offline: event.offline,
      };
    }
    case "conflict":
      return state.phase === "saving"
        ? { ...state, phase: "conflict", savingVersion: null, dueAt: null }
        : state;
    case "deleted":
      return state.phase === "saving"
        ? { ...state, phase: "deleted", savingVersion: null, dueAt: null }
        : state;
    case "loaded":
      return {
        ...initialNoteSaveState(event.revision),
        editVersion: state.editVersion,
        savedVersion: state.editVersion,
      };
    case "online":
      return state.phase === "retrying" ? { ...state, dueAt: event.at } : state;
  }
}

export type NoteSaveDecision =
  | { readonly type: "rest" }
  | { readonly type: "wait"; readonly milliseconds: number }
  | { readonly type: "save" };

/** What the editor should do now: nothing, wake up later, or start a save. */
export function decideNoteSave(state: NoteSaveState, now: number): NoteSaveDecision {
  if (state.phase !== "idle" && state.phase !== "retrying") return { type: "rest" };
  if (!noteSaveHasUnsavedEdits(state) || state.dueAt === null) return { type: "rest" };
  return state.dueAt <= now ? { type: "save" } : { type: "wait", milliseconds: state.dueAt - now };
}

/** The environment's newer revision may replace the open note only when nothing local would be lost. */
export function noteSaveAllowsReload(state: NoteSaveState): boolean {
  return state.phase === "idle" && !noteSaveHasUnsavedEdits(state);
}

export type NoteSaveIndicator = "saved" | "saving" | "unsaved" | "offline" | "error";

/** The one word the top bar always shows. */
export function noteSaveIndicator(state: NoteSaveState): NoteSaveIndicator {
  switch (state.phase) {
    case "saving":
    case "conflict":
      return "saving";
    case "deleted":
      return "error";
    case "retrying":
      return state.offline ? "offline" : "error";
    case "idle":
      return noteSaveHasUnsavedEdits(state) ? "unsaved" : "saved";
  }
}
