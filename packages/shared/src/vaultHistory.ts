/**
 * Undo history of the vault's source editor. The editor owns its text, so
 * edits it makes itself (list continuation, indentation, completion) undo
 * exactly like typed ones, which a browser's own history does not do for
 * text set from script.
 */

export interface VaultEditState {
  readonly text: string;
  readonly selectionStart: number;
  readonly selectionEnd: number;
}

export interface VaultEditHistory {
  readonly past: ReadonlyArray<VaultEditState>;
  readonly present: VaultEditState;
  readonly future: ReadonlyArray<VaultEditState>;
  /** When the present state was last typed into, for joining a run of typing into one step. */
  readonly typedAt: number | null;
}

export const VAULT_HISTORY_LIMITS = {
  maximumSteps: 300,
  /** Characters held across all past states; the oldest steps go first. */
  maximumCharacters: 16 * 1024 * 1024,
  /** Typing separated by less than this joins the step before it. */
  typingJoinMs: 700,
} as const;

export function createVaultEditHistory(present: VaultEditState): VaultEditHistory {
  return { past: [], present, future: [], typedAt: null };
}

function boundedPast(past: ReadonlyArray<VaultEditState>): ReadonlyArray<VaultEditState> {
  let start = Math.max(0, past.length - VAULT_HISTORY_LIMITS.maximumSteps);
  let characters = 0;
  for (let index = past.length - 1; index >= start; index -= 1) {
    characters += past[index]?.text.length ?? 0;
    // The newest step is always kept, whatever its size.
    if (characters > VAULT_HISTORY_LIMITS.maximumCharacters && index < past.length - 1) {
      start = index + 1;
      break;
    }
  }
  return start === 0 ? past : past.slice(start);
}

/**
 * Records an edit. `typing` edits made in quick succession, without the user
 * ending a word or a line, join into one undo step; `command` edits are always
 * their own step.
 */
export function pushVaultEdit(
  history: VaultEditHistory,
  next: VaultEditState,
  kind: "typing" | "command",
  now: number,
): VaultEditHistory {
  if (next.text === history.present.text) {
    return { ...history, present: next };
  }
  const delta = next.text.length - history.present.text.length;
  const typedCharacter = delta === 1 ? next.text.charAt(next.selectionStart - 1) : "";
  const joins =
    kind === "typing" &&
    history.typedAt !== null &&
    now - history.typedAt < VAULT_HISTORY_LIMITS.typingJoinMs &&
    Math.abs(delta) === 1 &&
    !/\s/.test(typedCharacter);
  return {
    past: joins ? history.past : boundedPast([...history.past, history.present]),
    present: next,
    future: [],
    typedAt: kind === "typing" ? now : null,
  };
}

export function undoVaultEdit(history: VaultEditHistory): VaultEditHistory {
  const previous = history.past.at(-1);
  if (previous === undefined) return history;
  return {
    past: history.past.slice(0, -1),
    present: previous,
    future: [history.present, ...history.future],
    typedAt: null,
  };
}

export function redoVaultEdit(history: VaultEditHistory): VaultEditHistory {
  const next = history.future[0];
  if (next === undefined) return history;
  return {
    past: [...history.past, history.present],
    present: next,
    future: history.future.slice(1),
    typedAt: null,
  };
}
