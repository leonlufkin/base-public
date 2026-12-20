/**
 * Undo and redo as a bounded stack of whole values. The editor's pages are
 * immutable and share structure between edits, so keeping each state costs
 * little and undo cannot disagree with what was on screen.
 */
export interface NoteHistory<T> {
  /** Oldest first. */
  readonly past: ReadonlyArray<T>;
  readonly present: T;
  /** Next redo first. */
  readonly future: ReadonlyArray<T>;
}

const NOTE_HISTORY_LIMIT = 100;

export function noteHistoryOf<T>(present: T): NoteHistory<T> {
  return { past: [], present, future: [] };
}

/** Records `next` as a step that undo returns from. Redo is no longer possible. */
export function noteHistoryPush<T>(
  history: NoteHistory<T>,
  next: T,
  limit = NOTE_HISTORY_LIMIT,
): NoteHistory<T> {
  if (Object.is(next, history.present)) return history;
  const past = [...history.past, history.present];
  return { past: past.slice(Math.max(0, past.length - limit)), present: next, future: [] };
}

/** Swaps the current value without a step of its own, keeping undo and redo. */
export function noteHistoryReplace<T>(history: NoteHistory<T>, present: T): NoteHistory<T> {
  return Object.is(present, history.present) ? history : { ...history, present };
}

export function noteHistoryCanUndo(history: NoteHistory<unknown>): boolean {
  return history.past.length > 0;
}

export function noteHistoryCanRedo(history: NoteHistory<unknown>): boolean {
  return history.future.length > 0;
}

export function noteHistoryUndo<T>(history: NoteHistory<T>): NoteHistory<T> {
  const previous = history.past.at(-1);
  if (history.past.length === 0) return history;
  return {
    past: history.past.slice(0, -1),
    present: previous as T,
    future: [history.present, ...history.future],
  };
}

export function noteHistoryRedo<T>(history: NoteHistory<T>): NoteHistory<T> {
  if (history.future.length === 0) return history;
  return {
    past: [...history.past, history.present],
    present: history.future[0] as T,
    future: history.future.slice(1),
  };
}
