import {
  ClipboardPasteIcon,
  CopyIcon,
  CopyPlusIcon,
  EraserIcon,
  HandIcon,
  HighlighterIcon,
  LassoIcon,
  PenLineIcon,
  PencilIcon,
  PlusIcon,
  Redo2Icon,
  Trash2Icon,
  Undo2Icon,
  ZoomInIcon,
  ZoomOutIcon,
} from "lucide-react";
import { useState, type ReactNode } from "react";

import { hexToHsv, hsvToHex } from "~/lib/color";
import { cn } from "~/lib/utils";

import { Button } from "../ui/button";
import { ColorHueSlider, ColorSaturationValuePlane } from "../ui/color-picker";
import { Input } from "../ui/input";
import { Popover, PopoverClose, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { Separator } from "../ui/separator";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import type { NoteSelection } from "./noteEditorController";
import {
  NOTE_ERASER_SIZES,
  NOTE_INK_SWATCHES,
  NOTE_INK_WIDTHS,
  NOTE_MARKER_SWATCHES,
  NOTE_TOOLS,
  isNoteInkTool,
  rememberCustomColor,
  type NoteTool,
  type NoteToolSettings,
} from "./noteTools";

const TOOL_BUTTONS: Record<NoteTool, { readonly label: string; readonly icon: ReactNode }> = {
  pen: { label: "Pen (P)", icon: <PenLineIcon /> },
  pencil: { label: "Pencil (N)", icon: <PencilIcon /> },
  marker: { label: "Highlighter (H)", icon: <HighlighterIcon /> },
  eraser: { label: "Eraser (E)", icon: <EraserIcon /> },
  lasso: { label: "Lasso select (L)", icon: <LassoIcon /> },
  pan: { label: "Pan (hold Space)", icon: <HandIcon /> },
};

/** A colour the owner can pick. A swatch is its colour, so it is a plain button, not a `Button`. */
function Swatch(props: {
  readonly color: string;
  readonly selected: boolean;
  readonly onPick: (color: string) => void;
}) {
  return (
    <button
      type="button"
      aria-label={`Colour ${props.color}`}
      aria-pressed={props.selected}
      className={cn(
        "size-5 shrink-0 cursor-pointer rounded-full border border-border outline-none ring-offset-2 ring-offset-background focus-visible:ring-2 focus-visible:ring-ring",
        props.selected && "ring-2 ring-foreground/70",
      )}
      style={{ backgroundColor: props.color }}
      onClick={() => props.onPick(props.color)}
    />
  );
}

/** Mixes a colour that is not among the swatches. The colour is used when the owner confirms it. */
function CustomColorPopover(props: {
  readonly initial: string;
  readonly onPick: (color: string) => void;
}) {
  const [hsv, setHsv] = useState(() => hexToHsv(props.initial));
  const [hexDraft, setHexDraft] = useState<string | null>(null);
  const color = hsvToHex(hsv.h, hsv.s, hsv.v);
  return (
    <Popover
      onOpenChange={(open) => {
        if (!open) return;
        setHsv(hexToHsv(props.initial));
        setHexDraft(null);
      }}
    >
      <PopoverTrigger
        render={<Button aria-label="Custom colour" size="icon-xs" variant="outline" />}
      >
        <PlusIcon />
      </PopoverTrigger>
      <PopoverPopup align="start" padding="none">
        <div className="w-56">
          <ColorSaturationValuePlane
            label="Ink colour"
            value={hsv}
            onChange={setHsv}
            variant="edge"
          />
          <div className="grid gap-3 p-3">
            <ColorHueSlider
              label="Ink colour hue"
              value={hsv.h}
              onChange={(h) => setHsv((current) => ({ ...current, h }))}
            />
            <Input
              nativeInput
              size="compact"
              font="mono"
              aria-label="Hex ink colour"
              spellCheck={false}
              value={hexDraft ?? color}
              onChange={(event) => {
                const next = event.currentTarget.value;
                setHexDraft(next);
                if (/^#[\da-f]{6}$/i.test(next)) setHsv(hexToHsv(next));
              }}
              onBlur={() => setHexDraft(null)}
            />
            <PopoverClose
              render={<Button size="compact" onClick={() => props.onPick(color.toLowerCase())} />}
            >
              Use colour
            </PopoverClose>
          </div>
        </div>
      </PopoverPopup>
    </Popover>
  );
}

/** A size preset shown as a dot of that size. `shown` is the dot's diameter in pixels. */
function SizePresets(props: {
  readonly label: string;
  readonly sizes: ReadonlyArray<number>;
  readonly value: number;
  readonly shown: (size: number) => number;
  readonly onChange: (size: number) => void;
}) {
  return (
    <ToggleGroup
      aria-label={props.label}
      variant="default"
      size="xs"
      value={[String(props.value)]}
      onValueChange={(values) => {
        const next = Number(values[0]);
        if (values[0] !== undefined && Number.isFinite(next)) props.onChange(next);
      }}
    >
      {props.sizes.map((size) => (
        <Toggle key={size} value={String(size)} aria-label={`${size} pt`} title={`${size} pt`}>
          <span
            className="rounded-full bg-foreground"
            style={{ width: props.shown(size), height: props.shown(size) }}
          />
        </Toggle>
      ))}
    </ToggleGroup>
  );
}

/**
 * The editor's tool row: the tools, what the active one draws with, what can
 * be done with the selection, undo and redo, and zoom.
 */
export function NoteToolbar(props: {
  readonly tools: NoteToolSettings;
  readonly onToolsChange: (update: (settings: NoteToolSettings) => NoteToolSettings) => void;
  /** False while the note cannot be edited; only panning and zoom stay available. */
  readonly editable: boolean;
  readonly selection: NoteSelection | null;
  readonly canPaste: boolean;
  readonly canUndo: boolean;
  readonly canRedo: boolean;
  readonly zoom: number;
  readonly onUndo: () => void;
  readonly onRedo: () => void;
  readonly onCopy: () => void;
  readonly onPaste: () => void;
  readonly onDuplicate: () => void;
  readonly onDelete: () => void;
  /** Recolours the selected strokes. */
  readonly onRecolor: (color: string) => void;
  readonly onZoomIn: () => void;
  readonly onZoomOut: () => void;
  readonly onFitWidth: () => void;
  /** Page controls, placed before the zoom controls. */
  readonly children?: ReactNode;
}) {
  const { tools, onToolsChange, editable, selection } = props;
  const tool = editable ? tools.tool : "pan";
  const inkTool = isNoteInkTool(tool) ? tool : null;
  const recoloring = tool === "lasso" && selection?.kind === "strokes";
  const swatches = inkTool === "marker" ? NOTE_MARKER_SWATCHES : NOTE_INK_SWATCHES;
  const activeColor = inkTool === null ? null : tools[inkTool].color;

  const pickColor = (color: string) => {
    if (recoloring) props.onRecolor(color);
    if (inkTool !== null) {
      onToolsChange((settings) => ({
        ...settings,
        [inkTool]: { ...settings[inkTool], color },
      }));
    }
  };
  const pickCustomColor = (color: string) => {
    onToolsChange((settings) => rememberCustomColor(settings, color));
    pickColor(color);
  };

  return (
    <div
      role="toolbar"
      aria-label="Note tools"
      className="flex min-h-10 shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-b border-border/60 px-3 py-1"
    >
      <ToggleGroup
        aria-label="Tool"
        variant="default"
        size="sm"
        disabled={!editable}
        value={[tool]}
        onValueChange={(values) => {
          const next = NOTE_TOOLS.find((entry) => entry === values[0]);
          if (next !== undefined) onToolsChange((settings) => ({ ...settings, tool: next }));
        }}
      >
        {NOTE_TOOLS.map((entry) => (
          <Toggle
            key={entry}
            value={entry}
            aria-label={TOOL_BUTTONS[entry].label}
            title={TOOL_BUTTONS[entry].label}
          >
            {TOOL_BUTTONS[entry].icon}
          </Toggle>
        ))}
      </ToggleGroup>

      {inkTool !== null || recoloring ? (
        <div className="flex items-center gap-1.5" role="group" aria-label="Colour">
          {[...swatches, ...tools.customColors].map((color) => (
            <Swatch key={color} color={color} selected={color === activeColor} onPick={pickColor} />
          ))}
          <CustomColorPopover initial={activeColor ?? "#1a73e8"} onPick={pickCustomColor} />
        </div>
      ) : null}

      {inkTool === null ? null : (
        <SizePresets
          label="Width"
          sizes={NOTE_INK_WIDTHS[inkTool]}
          value={tools[inkTool].width}
          shown={(size) => Math.min(16, Math.max(3, inkTool === "marker" ? size / 2 : size * 2))}
          onChange={(width) =>
            onToolsChange((settings) => ({
              ...settings,
              [inkTool]: { ...settings[inkTool], width },
            }))
          }
        />
      )}

      {tool === "eraser" ? (
        <>
          <ToggleGroup
            aria-label="Eraser mode"
            value={[tools.eraser.mode]}
            onValueChange={(values) => {
              const mode = values[0];
              if (mode !== "stroke" && mode !== "partial") return;
              onToolsChange((settings) => ({ ...settings, eraser: { ...settings.eraser, mode } }));
            }}
          >
            <Toggle value="stroke" title="Removes every stroke it touches">
              Stroke
            </Toggle>
            <Toggle value="partial" title="Rubs out only what it passes over">
              Partial
            </Toggle>
          </ToggleGroup>
          <SizePresets
            label="Eraser size"
            sizes={NOTE_ERASER_SIZES}
            value={tools.eraser.size}
            shown={(size) => Math.min(16, Math.max(4, size / 1.5))}
            onChange={(size) =>
              onToolsChange((settings) => ({ ...settings, eraser: { ...settings.eraser, size } }))
            }
          />
        </>
      ) : null}

      {tool === "lasso" ? (
        <div className="flex items-center gap-0.5" role="group" aria-label="Selection">
          <Button
            aria-label="Copy selection"
            title="Copy"
            size="icon-sm"
            variant="ghost"
            disabled={selection?.kind !== "strokes"}
            onClick={props.onCopy}
          >
            <CopyIcon />
          </Button>
          <Button
            aria-label="Paste"
            title="Paste"
            size="icon-sm"
            variant="ghost"
            disabled={!props.canPaste}
            onClick={props.onPaste}
          >
            <ClipboardPasteIcon />
          </Button>
          <Button
            aria-label="Duplicate selection"
            title="Duplicate"
            size="icon-sm"
            variant="ghost"
            disabled={selection === null}
            onClick={props.onDuplicate}
          >
            <CopyPlusIcon />
          </Button>
          <Button
            aria-label="Delete selection"
            title="Delete"
            size="icon-sm"
            variant="ghost-destructive"
            disabled={selection === null}
            onClick={props.onDelete}
          >
            <Trash2Icon />
          </Button>
        </div>
      ) : null}

      <div className="ms-auto flex items-center gap-2">
        <div className="flex items-center gap-0.5">
          <Button
            aria-label="Undo"
            title="Undo"
            size="icon-sm"
            variant="ghost"
            disabled={!editable || !props.canUndo}
            onClick={props.onUndo}
          >
            <Undo2Icon />
          </Button>
          <Button
            aria-label="Redo"
            title="Redo"
            size="icon-sm"
            variant="ghost"
            disabled={!editable || !props.canRedo}
            onClick={props.onRedo}
          >
            <Redo2Icon />
          </Button>
        </div>
        <Separator orientation="vertical" className="h-5" />
        {props.children}
        <div className="flex items-center gap-0.5">
          <Button
            aria-label="Zoom out"
            title="Zoom out (−)"
            size="icon-sm"
            variant="ghost"
            onClick={props.onZoomOut}
          >
            <ZoomOutIcon />
          </Button>
          <Button
            aria-label="Fit page width"
            title="Fit page width (0)"
            size="xs"
            variant="ghost"
            className="w-12"
            onClick={props.onFitWidth}
          >
            <span className="tabular-nums">{Math.round(props.zoom * 100)}%</span>
          </Button>
          <Button
            aria-label="Zoom in"
            title="Zoom in (+)"
            size="icon-sm"
            variant="ghost"
            onClick={props.onZoomIn}
          >
            <ZoomInIcon />
          </Button>
        </div>
      </div>
    </div>
  );
}
