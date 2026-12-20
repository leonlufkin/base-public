import { NOTE_LIMITS, type EnvironmentId } from "@t3tools/contracts";
import { useState } from "react";

import ChatMarkdown from "~/components/ChatMarkdown";
import { useResizableWidth } from "~/hooks/useResizableWidth";

import { RightPanelResizeHandle } from "../preview/RightPanelResizeHandle";
import { Toggle, ToggleGroup } from "../ui/toggle-group";

const MINIMUM_WIDTH = 260;
const MAXIMUM_WIDTH = 720;
const NOTE_TEXT_PANE_WIDTH_STORAGE_KEY = "t3code:base-notes:text-pane-width:v1";

/**
 * The note's typed text beside its pages: Markdown source to edit, and the
 * same text rendered. `onChange` answers false when the note cannot take the
 * text, and the pane then keeps what the note has.
 */
export function NoteTextPane(props: {
  readonly environmentId: EnvironmentId;
  readonly text: string;
  readonly readOnly: boolean;
  readonly onChange: (text: string) => boolean;
}) {
  const [mode, setMode] = useState<"write" | "preview">("write");
  const [refused, setRefused] = useState(false);
  const { width, handlers } = useResizableWidth({
    storageKey: NOTE_TEXT_PANE_WIDTH_STORAGE_KEY,
    defaultWidth: 360,
    minWidth: MINIMUM_WIDTH,
    maxWidth: MAXIMUM_WIDTH,
    edge: "left",
  });

  return (
    <aside
      aria-label="Typed text"
      className="relative flex min-h-0 shrink-0 flex-col border-l border-border/60 bg-background"
      style={{ width }}
    >
      <RightPanelResizeHandle handlers={handlers} label="Resize typed text" />
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border/60 px-3 py-1.5">
        <span className="text-xs font-medium text-muted-foreground">Typed text</span>
        <ToggleGroup
          aria-label="Typed text view"
          value={[mode]}
          onValueChange={(values) => {
            if (values[0] === "write" || values[0] === "preview") setMode(values[0]);
          }}
        >
          <Toggle value="write">{props.readOnly ? "Source" : "Write"}</Toggle>
          <Toggle value="preview">Preview</Toggle>
        </ToggleGroup>
      </div>
      {mode === "write" ? (
        // The Markdown source is an editor surface that fills the pane, not a form field.
        <textarea
          aria-label="Markdown source of the note's typed text"
          className="min-h-0 w-full flex-1 resize-none bg-transparent px-4 py-3 font-mono text-sm leading-6 break-words whitespace-pre-wrap text-foreground outline-none placeholder:text-placeholder [tab-size:4]"
          placeholder={props.readOnly ? "This note has no typed text." : "Type Markdown here…"}
          value={props.text}
          readOnly={props.readOnly}
          wrap="soft"
          spellCheck
          onChange={(event) => setRefused(!props.onChange(event.currentTarget.value))}
        />
      ) : (
        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3">
          {props.text.trim().length === 0 ? (
            <p className="text-sm text-muted-foreground">This note has no typed text.</p>
          ) : (
            <ChatMarkdown text={props.text} cwd={undefined} environmentId={props.environmentId} />
          )}
        </div>
      )}
      {refused && !props.readOnly ? (
        <p
          role="alert"
          className="shrink-0 border-t border-border/60 px-3 py-1.5 text-xs text-destructive-foreground"
        >
          Typed text can be at most {Math.floor(NOTE_LIMITS.maximumTextBytes / 1024)} KB. The last
          change was not kept.
        </p>
      ) : null}
    </aside>
  );
}
