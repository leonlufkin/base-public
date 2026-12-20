import type { Editor } from "@tiptap/core";
import { markAsClipboardEdit } from "./composer-undo-grouping";

/** Bind a dictated insert to the original document and selection, not the caret at decoder completion. */
export function captureDictationInsertion(editor: Editor) {
  const { doc, selection } = editor.state;
  return (transcript: string): boolean => {
    if (editor.isDestroyed || !editor.isEditable || editor.state.doc !== doc) return false;
    let text = transcript.trim();
    if (!text) return false;
    if (selection.empty) {
      const left = selection.$from.nodeBefore?.text?.at(-1) ?? "";
      const right = selection.$from.nodeAfter?.text?.at(0) ?? "";
      if (/[\w.!?,:;)]/.test(left) && (!right || /\s/.test(right)) && /^\w/.test(text)) {
        text = ` ${text}`;
      }
      if (/\w/.test(right) && (!left || /\s/.test(left))) text += " ";
    }
    const tr = editor.state.tr.setSelection(selection).insertText(text);
    // Like a paste, a dictated phrase should undo in one step, independently of typed text.
    editor.view.dispatch(markAsClipboardEdit(tr, "paste").scrollIntoView());
    editor.view.focus();
    return true;
  };
}
