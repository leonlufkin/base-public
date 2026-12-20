import type { VaultNoteSummary } from "@t3tools/contracts";
import {
  continueVaultList,
  indentVaultSelection,
  normalizeVaultLineEndings,
  restoreVaultLineEndings,
  vaultOffsetOfLine,
  type VaultTextEdit,
} from "@t3tools/shared/vaultEditing";
import type { VaultEditState } from "@t3tools/shared/vaultHistory";
import {
  applyVaultWikiCompletion,
  vaultLinkAtOffset,
  vaultWikiCompletionAt,
  type VaultLinkAtOffset,
  type VaultLinkResolver,
  type VaultWikiCompletion,
} from "@t3tools/shared/vaultLinks";
import { rankVaultNotes, vaultParentFolder } from "@t3tools/shared/vaultTree";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

import { cn } from "~/lib/utils";

import { measureTextareaHeightTo } from "./textareaMeasure";

const MAXIMUM_COMPLETIONS = 8;

/** A line to bring into view; a new `id` asks again for the same line. */
export interface VaultLineReveal {
  readonly line: number;
  readonly id: number;
}

/**
 * The note's exact text in a textarea. Nothing here reformats: what is typed
 * is what is saved. The editor adds only what a key asks for: indentation,
 * the next list marker, a completed `[[link]]`.
 */
export function VaultSourceEditor(props: {
  readonly text: string;
  readonly readOnly: boolean;
  readonly noteTitle: string;
  readonly notes: ReadonlyArray<VaultNoteSummary>;
  readonly resolver: VaultLinkResolver;
  readonly reveal: VaultLineReveal | null;
  readonly className?: string;
  readonly onEdit: (next: VaultEditState, kind: "typing" | "command") => void;
  readonly onUndo: () => VaultEditState | null;
  readonly onRedo: () => VaultEditState | null;
  readonly onBlur: () => void;
  readonly onFollowLink: (link: VaultLinkAtOffset) => void;
}) {
  const { text: fileText, readOnly, notes, resolver, reveal, onUndo, onRedo } = props;
  // A textarea holds line feeds only. The file's own endings go back on every edit, so a note
  // written on Windows is not rewritten line by line the first time it is typed in.
  const text = useMemo(() => normalizeVaultLineEndings(fileText), [fileText]);
  const onEdit = (next: VaultEditState, kind: "typing" | "command") =>
    props.onEdit({ ...next, text: restoreVaultLineEndings(fileText, next.text) }, kind);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  // A selection to put back once React has written the text an edit produced.
  const pendingSelection = useRef<{ readonly start: number; readonly end: number } | null>(null);
  const [completion, setCompletion] = useState<VaultWikiCompletion | null>(null);
  const [highlighted, setHighlighted] = useState(0);

  const matches = useMemo(
    () => (completion === null ? [] : rankVaultNotes(completion.query, notes, MAXIMUM_COMPLETIONS)),
    [completion, notes],
  );
  const highlightedIndex = Math.min(highlighted, Math.max(0, matches.length - 1));

  useLayoutEffect(() => {
    const pending = pendingSelection.current;
    if (pending === null) return;
    pendingSelection.current = null;
    textareaRef.current?.setSelectionRange(pending.start, pending.end);
  });

  const revealId = reveal?.id;
  const revealLine = reveal?.line;
  useEffect(() => {
    const textarea = textareaRef.current;
    if (textarea === null || revealLine === undefined) return;
    const offset = vaultOffsetOfLine(textarea.value, revealLine);
    textarea.focus({ preventScroll: true });
    textarea.setSelectionRange(offset, offset);
    if (textarea.clientHeight === 0) return;
    const lineBottom = measureTextareaHeightTo(textarea, offset);
    textarea.scrollTop = Math.max(0, lineBottom - textarea.clientHeight / 2);
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- A new request for the same line moves the view again.
  }, [revealId, revealLine]);

  // The list of notes opens under the caret's line, or above it near the bottom of the editor.
  const completionFrom = completion?.from;
  const [completionPlacement, setCompletionPlacement] = useState<
    { readonly top: number } | { readonly bottom: number }
  >({ bottom: 16 });
  useLayoutEffect(() => {
    const textarea = textareaRef.current;
    if (textarea === null || completionFrom === undefined) return;
    const lineBottom = measureTextareaHeightTo(textarea, completionFrom) - textarea.scrollTop;
    const lineHeight = Number.parseFloat(getComputedStyle(textarea).lineHeight) || 24;
    setCompletionPlacement(
      lineBottom > textarea.clientHeight / 2
        ? { bottom: textarea.clientHeight - lineBottom + lineHeight + 4 }
        : { top: lineBottom + 4 },
    );
  }, [completionFrom]);

  const undo = (redo: boolean) => {
    const state = redo ? onRedo() : onUndo();
    if (state !== null) {
      pendingSelection.current = { start: state.selectionStart, end: state.selectionEnd };
    }
    setCompletion(null);
  };
  // The Edit menu's Undo arrives as an input event, not a key.
  const undoRef = useRef(undo);
  useEffect(() => {
    undoRef.current = undo;
  });
  useEffect(() => {
    const textarea = textareaRef.current;
    if (textarea === null) return;
    const onBeforeInput = (event: InputEvent) => {
      if (event.inputType !== "historyUndo" && event.inputType !== "historyRedo") return;
      event.preventDefault();
      undoRef.current(event.inputType === "historyRedo");
    };
    textarea.addEventListener("beforeinput", onBeforeInput);
    return () => textarea.removeEventListener("beforeinput", onBeforeInput);
  }, []);

  const applyEdit = (edit: VaultTextEdit) => {
    pendingSelection.current = { start: edit.selectionStart, end: edit.selectionEnd };
    onEdit(edit, "command");
  };

  const syncCompletion = (value: string, selectionStart: number, selectionEnd: number) => {
    const next =
      readOnly || selectionStart !== selectionEnd
        ? null
        : vaultWikiCompletionAt(value, selectionStart);
    setCompletion((current) =>
      current?.from === next?.from && current?.to === next?.to && current?.query === next?.query
        ? current
        : next,
    );
    if (next?.query !== completion?.query) setHighlighted(0);
  };

  const acceptCompletion = (note: VaultNoteSummary) => {
    if (completion === null) return;
    const applied = applyVaultWikiCompletion(text, completion, resolver.linkTextFor(note));
    applyEdit({
      text: applied.text,
      selectionStart: applied.cursor,
      selectionEnd: applied.cursor,
    });
    setCompletion(null);
  };

  return (
    <div className={cn("relative flex min-h-0 min-w-0 flex-col", props.className)}>
      <textarea
        ref={textareaRef}
        aria-label={`Markdown source of ${props.noteTitle}`}
        aria-autocomplete="list"
        className="min-h-0 w-full flex-1 resize-none bg-transparent px-6 py-5 font-mono text-sm leading-6 break-words whitespace-pre-wrap text-foreground outline-none [tab-size:4]"
        value={text}
        readOnly={readOnly}
        wrap="soft"
        autoCapitalize="off"
        autoComplete="off"
        autoCorrect="off"
        onChange={(event) => {
          const { value, selectionStart, selectionEnd } = event.currentTarget;
          onEdit({ text: value, selectionStart, selectionEnd }, "typing");
          syncCompletion(value, selectionStart, selectionEnd);
        }}
        onSelect={(event) => {
          const { value, selectionStart, selectionEnd } = event.currentTarget;
          syncCompletion(value, selectionStart, selectionEnd);
        }}
        onBlur={() => {
          setCompletion(null);
          props.onBlur();
        }}
        onClick={(event) => {
          if (!(event.metaKey || event.ctrlKey)) return;
          const link = vaultLinkAtOffset(text, event.currentTarget.selectionStart);
          if (link === null) return;
          event.preventDefault();
          props.onFollowLink(link);
        }}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) return;
          const { selectionStart, selectionEnd } = event.currentTarget;
          const modifier = event.metaKey || event.ctrlKey;
          const key = event.key.toLowerCase();
          if (modifier && !event.altKey && (key === "z" || (key === "y" && !event.metaKey))) {
            event.preventDefault();
            undo(key === "y" || event.shiftKey);
            return;
          }
          if (modifier && event.key === "Enter") {
            const link = vaultLinkAtOffset(text, selectionStart);
            if (link === null) return;
            event.preventDefault();
            props.onFollowLink(link);
            return;
          }
          if (modifier || event.altKey) return;
          if (completion !== null && matches.length > 0) {
            if (event.key === "ArrowDown" || event.key === "ArrowUp") {
              event.preventDefault();
              const step = event.key === "ArrowDown" ? 1 : matches.length - 1;
              setHighlighted((highlightedIndex + step) % matches.length);
              return;
            }
            const match = matches[highlightedIndex];
            if ((event.key === "Enter" || event.key === "Tab") && match !== undefined) {
              event.preventDefault();
              acceptCompletion(match);
              return;
            }
          }
          if (event.key === "Escape" && completion !== null) {
            event.preventDefault();
            event.stopPropagation();
            setCompletion(null);
            return;
          }
          if (readOnly) return;
          if (event.key === "Tab") {
            event.preventDefault();
            applyEdit(
              indentVaultSelection(
                text,
                selectionStart,
                selectionEnd,
                event.shiftKey ? "outdent" : "indent",
              ),
            );
            return;
          }
          if (event.key === "Enter" && !event.shiftKey) {
            const edit = continueVaultList(text, selectionStart, selectionEnd);
            if (edit === null) return;
            event.preventDefault();
            applyEdit(edit);
          }
        }}
      />
      {completion !== null && matches.length > 0 ? (
        <div
          role="listbox"
          aria-label="Notes to link"
          className="absolute inset-x-4 z-10 flex max-w-md flex-col rounded-lg border border-border bg-popover p-1 text-popover-foreground shadow-lg"
          style={completionPlacement}
        >
          {matches.map((note, index) => (
            <button
              key={note.path}
              type="button"
              role="option"
              aria-selected={index === highlightedIndex}
              className={cn(
                "flex min-w-0 items-baseline gap-2 rounded-sm px-2 py-1 text-left text-sm outline-none",
                index === highlightedIndex && "bg-accent text-accent-foreground",
              )}
              // Keeps the caret in the editor: the click must not take focus.
              onMouseDown={(event) => event.preventDefault()}
              onMouseEnter={() => setHighlighted(index)}
              onClick={() => acceptCompletion(note)}
            >
              <span className="min-w-0 truncate">{note.title}</span>
              <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
                {vaultParentFolder(note.path)}
              </span>
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}
