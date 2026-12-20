import { NOTE_PAPER_COLORS, type NotePaperStyle } from "@t3tools/contracts";
import {
  ArrowDownIcon,
  ArrowUpIcon,
  CopyPlusIcon,
  FilesIcon,
  ImagePlusIcon,
  PlusIcon,
  Trash2Icon,
} from "lucide-react";

import { Button } from "../ui/button";
import {
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
  MenuSub,
  MenuSubPopup,
  MenuSubTrigger,
  MenuTrigger,
} from "../ui/menu";
import type { DocPage } from "./noteDocument";

const PAPER_STYLE_LABELS: Record<NotePaperStyle, string> = {
  blank: "Blank",
  ruled: "Ruled",
  grid: "Grid",
  dots: "Dotted",
};

/** Distances between lines in points; 0 is the paper style's own. */
const LINE_SPACINGS = [
  { value: 0, label: "Standard" },
  { value: 24, label: "Narrow (24 pt)" },
  { value: 28, label: "College (28 pt)" },
  { value: 36, label: "Wide (36 pt)" },
  { value: 48, label: "Extra wide (48 pt)" },
] as const;

function capitalized(name: string): string {
  return name.slice(0, 1).toUpperCase() + name.slice(1);
}

/**
 * Controls for the page in the middle of the viewport: add, duplicate,
 * reorder and delete it, set its paper, and put a picture on it.
 */
export function NotePageMenu(props: {
  /** The page the controls act on, null for a note that is still loading. */
  readonly page: DocPage | null;
  readonly pageIndex: number;
  readonly pageCount: number;
  readonly editable: boolean;
  readonly canAddPage: boolean;
  readonly onAddPage: () => void;
  readonly onDuplicatePage: () => void;
  readonly onMovePage: (offset: number) => void;
  readonly onDeletePage: () => void;
  readonly onPaperChange: (paper: {
    readonly paper?: NotePaperStyle;
    readonly paperColor?: string;
    readonly lineSpacing?: number;
  }) => void;
  readonly onAddPicture: () => void;
}) {
  const { page, pageIndex, pageCount } = props;
  const changeable = props.editable && page !== null && page.frozen === null;
  // A colour or spacing another client chose stays selectable next to this build's own.
  const paperColors: ReadonlyArray<string> =
    page === null || NOTE_PAPER_COLORS.some((color) => color === page.paperColor)
      ? NOTE_PAPER_COLORS
      : [...NOTE_PAPER_COLORS, page.paperColor];
  const lineSpacings =
    page === null || LINE_SPACINGS.some((entry) => entry.value === page.lineSpacing)
      ? LINE_SPACINGS
      : [
          ...LINE_SPACINGS,
          { value: page.lineSpacing, label: `${Math.round(page.lineSpacing * 10) / 10} pt` },
        ];

  return (
    <Menu>
      <MenuTrigger
        render={
          <Button aria-label="Page controls" size="xs" variant="ghost" disabled={page === null} />
        }
      >
        <FilesIcon />
        <span className="tabular-nums">
          Page {pageCount === 0 ? 0 : pageIndex + 1} of {pageCount}
        </span>
      </MenuTrigger>
      <MenuPopup align="end">
        <MenuItem disabled={!props.editable || !props.canAddPage} onClick={props.onAddPage}>
          <PlusIcon />
          Add page after
        </MenuItem>
        <MenuItem
          disabled={!props.editable || !props.canAddPage || page === null}
          onClick={props.onDuplicatePage}
        >
          <CopyPlusIcon />
          Duplicate page
        </MenuItem>
        <MenuItem disabled={!props.editable || pageIndex <= 0} onClick={() => props.onMovePage(-1)}>
          <ArrowUpIcon />
          Move page up
        </MenuItem>
        <MenuItem
          disabled={!props.editable || pageIndex >= pageCount - 1}
          onClick={() => props.onMovePage(1)}
        >
          <ArrowDownIcon />
          Move page down
        </MenuItem>
        <MenuSeparator />
        <MenuItem disabled={!changeable} onClick={props.onAddPicture}>
          <ImagePlusIcon />
          Add picture…
        </MenuItem>
        <MenuSub>
          <MenuSubTrigger disabled={!changeable}>Paper</MenuSubTrigger>
          <MenuSubPopup>
            <MenuGroup>
              <MenuGroupLabel>Style</MenuGroupLabel>
              <MenuRadioGroup
                value={page?.paper ?? "blank"}
                onValueChange={(value) => {
                  if (
                    value === "blank" ||
                    value === "ruled" ||
                    value === "grid" ||
                    value === "dots"
                  ) {
                    props.onPaperChange({ paper: value });
                  }
                }}
              >
                {Object.entries(PAPER_STYLE_LABELS).map(([style, label]) => (
                  <MenuRadioItem key={style} value={style}>
                    {label}
                  </MenuRadioItem>
                ))}
              </MenuRadioGroup>
            </MenuGroup>
            <MenuSeparator />
            <MenuGroup>
              <MenuGroupLabel>Colour</MenuGroupLabel>
              <MenuRadioGroup
                value={page?.paperColor ?? "white"}
                onValueChange={(value) => {
                  if (typeof value === "string") props.onPaperChange({ paperColor: value });
                }}
              >
                {paperColors.map((color) => (
                  <MenuRadioItem key={color} value={color}>
                    {capitalized(color)}
                  </MenuRadioItem>
                ))}
              </MenuRadioGroup>
            </MenuGroup>
            <MenuSeparator />
            <MenuGroup>
              <MenuGroupLabel>Line spacing</MenuGroupLabel>
              <MenuRadioGroup
                value={String(page?.lineSpacing ?? 0)}
                onValueChange={(value) => {
                  const lineSpacing = Number(value);
                  if (Number.isFinite(lineSpacing)) props.onPaperChange({ lineSpacing });
                }}
              >
                {lineSpacings.map((entry) => (
                  <MenuRadioItem key={entry.value} value={String(entry.value)}>
                    {entry.label}
                  </MenuRadioItem>
                ))}
              </MenuRadioGroup>
            </MenuGroup>
          </MenuSubPopup>
        </MenuSub>
        <MenuSeparator />
        <MenuItem
          variant="destructive"
          disabled={!props.editable || page === null}
          onClick={props.onDeletePage}
        >
          <Trash2Icon />
          Delete page
        </MenuItem>
      </MenuPopup>
    </Menu>
  );
}
