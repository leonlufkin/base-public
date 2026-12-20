/**
 * Save state of the vault note editor: what the owner typed, what the
 * environment last acknowledged, and where a save stands. Pure, so the rules
 * about what is written with which revision are testable without a device.
 */
export interface VaultEditorState {
  /** The editor's text now. */
  readonly text: string;
  /** The file's text at `baseRevision`. */
  readonly savedText: string;
  /** Revision of the file the text was edited from; a write names it. */
  readonly baseRevision: string;
  /** `conflict`: the environment refused a write because the file changed. Nothing saves until the owner chooses. */
  readonly phase: "idle" | "saving" | "conflict" | "failed";
  readonly failure: string | null;
}

interface VaultEditorDocument {
  readonly text: string;
  readonly revision: string;
}

export function vaultEditorOpened(document: VaultEditorDocument): VaultEditorState {
  return {
    text: document.text,
    savedText: document.text,
    baseRevision: document.revision,
    phase: "idle",
    failure: null,
  };
}

export function vaultEditorIsDirty(state: VaultEditorState): boolean {
  return state.text !== state.savedText;
}

/** A failed save is retried by the next edit; a conflict waits for the owner. */
export function vaultEditorEdited(state: VaultEditorState, text: string): VaultEditorState {
  if (text === state.text) return state;
  return state.phase === "failed"
    ? { ...state, text, phase: "idle", failure: null }
    : { ...state, text };
}

/** What to write now, or null when there is nothing to write or a save must not start. */
export function vaultEditorSaveRequest(
  state: VaultEditorState,
): { readonly text: string; readonly baseRevision: string } | null {
  if (!vaultEditorIsDirty(state)) return null;
  if (state.phase === "saving" || state.phase === "conflict") return null;
  return { text: state.text, baseRevision: state.baseRevision };
}

export function vaultEditorSaveStarted(state: VaultEditorState): VaultEditorState {
  return { ...state, phase: "saving", failure: null };
}

/** `sentText` is what the write carried; typing during the save leaves the editor dirty. */
export function vaultEditorSaveSucceeded(
  state: VaultEditorState,
  sentText: string,
  revision: string,
): VaultEditorState {
  return { ...state, savedText: sentText, baseRevision: revision, phase: "idle", failure: null };
}

export function vaultEditorSaveConflicted(state: VaultEditorState): VaultEditorState {
  return { ...state, phase: "conflict", failure: null };
}

export function vaultEditorSaveFailed(state: VaultEditorState, failure: string): VaultEditorState {
  return { ...state, phase: "failed", failure };
}

/**
 * The file changed on the environment (an agent, Obsidian, another device).
 * An editor with nothing unsaved follows it. One with unsaved text keeps that
 * text and its old base revision, so its next write is refused as a conflict
 * instead of silently replacing the other change.
 */
export function vaultEditorServerChanged(
  state: VaultEditorState,
  document: VaultEditorDocument,
): VaultEditorState {
  if (document.revision === state.baseRevision) return state;
  if (state.phase !== "idle" || vaultEditorIsDirty(state)) return state;
  return vaultEditorOpened(document);
}

/** The owner chose their text over the file's: write it from the revision the file has now. */
export function vaultEditorOverwriting(
  state: VaultEditorState,
  currentRevision: string,
): VaultEditorState {
  return { ...state, baseRevision: currentRevision, phase: "idle", failure: null };
}
