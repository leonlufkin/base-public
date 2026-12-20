import type { EnvironmentId } from "@t3tools/contracts";
import { Columns2Icon, FileTextIcon, SearchIcon } from "lucide-react";
import { useMemo, useState } from "react";

import { Button } from "~/components/ui/button";
import { Popover, PopoverPopup, PopoverTrigger } from "~/components/ui/popover";
import { Spinner } from "~/components/ui/spinner";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { useProjectPathSearch } from "~/state/queries";

import { isPdfPreviewFile } from "./BrowserDocumentFrame";

function fileBasename(path: string): string {
  const index = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  return index >= 0 ? path.slice(index + 1) : path;
}

function fileDirname(path: string): string {
  const index = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  return index > 0 ? path.slice(0, index) : "";
}

export function PdfSplitPicker(props: {
  readonly environmentId: EnvironmentId;
  readonly cwd: string;
  readonly activePaths: ReadonlyArray<string>;
  readonly openPdfPaths: ReadonlyArray<string>;
  readonly disabled?: boolean;
  readonly onSelectPdf: (relativePath: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");

  const activeSet = useMemo(() => new Set(props.activePaths), [props.activePaths]);
  const normalizedQuery = query.trim().toLowerCase();

  const searchResult = useProjectPathSearch(
    {
      environmentId: open && props.cwd ? props.environmentId : null,
      cwd: open && props.cwd ? props.cwd : null,
      query: open && props.cwd ? query.trim() || ".pdf" : null,
      kind: "file",
    },
    120,
  );

  const openCandidates = useMemo(
    () =>
      props.openPdfPaths.filter(
        (path) =>
          !activeSet.has(path) &&
          isPdfPreviewFile(path) &&
          (normalizedQuery.length === 0 || path.toLowerCase().includes(normalizedQuery)),
      ),
    [activeSet, normalizedQuery, props.openPdfPaths],
  );

  const openCandidateSet = useMemo(() => new Set(openCandidates), [openCandidates]);

  const workspaceCandidates = useMemo(
    () =>
      searchResult.entries
        .filter(
          (entry) =>
            entry.kind === "file" &&
            isPdfPreviewFile(entry.path) &&
            !activeSet.has(entry.path) &&
            !openCandidateSet.has(entry.path) &&
            (normalizedQuery.length === 0 || entry.path.toLowerCase().includes(normalizedQuery)),
        )
        .map((entry) => entry.path),
    [activeSet, normalizedQuery, openCandidateSet, searchResult.entries],
  );

  const handleSelect = (relativePath: string) => {
    setOpen(false);
    setQuery("");
    props.onSelectPdf(relativePath);
  };

  return (
    <Popover
      open={open}
      onOpenChange={(nextOpen) => {
        setOpen(nextOpen);
        if (!nextOpen) setQuery("");
      }}
    >
      <Tooltip>
        <TooltipTrigger
          render={
            <PopoverTrigger
              render={
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  disabled={props.disabled ?? false}
                  aria-label="Open another PDF side by side"
                >
                  <Columns2Icon className="size-3.5" />
                </Button>
              }
            />
          }
        />
        <TooltipPopup side="bottom">
          {props.disabled ? "Maximum side-by-side PDFs open" : "Open another PDF side by side"}
        </TooltipPopup>
      </Tooltip>
      <PopoverPopup side="bottom" align="end" padding="compact" className="w-72">
        <div className="flex flex-col gap-1.5">
          <div className="flex items-center gap-1.5 rounded-md border border-border/60 bg-background/80 px-2 py-1">
            <SearchIcon className="size-3.5 shrink-0 text-muted-foreground" />
            <input
              type="text"
              value={query}
              onChange={(event) => setQuery(event.currentTarget.value)}
              placeholder="Open PDF side by side…"
              aria-label="Filter workspace PDFs"
              autoFocus
              className="h-5 min-w-0 flex-1 bg-transparent text-xs text-foreground placeholder:text-muted-foreground/70 outline-none"
            />
          </div>
          <div className="flex max-h-64 flex-col gap-1 overflow-y-auto py-0.5">
            {openCandidates.length > 0 ? (
              <div className="flex flex-col gap-0.5">
                <div className="px-1.5 py-0.5 text-2xs font-medium text-muted-foreground">
                  Open PDF tabs
                </div>
                {openCandidates.map((path) => {
                  const dir = fileDirname(path);
                  return (
                    <button
                      key={`open:${path}`}
                      type="button"
                      onClick={() => handleSelect(path)}
                      className="flex w-full cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs text-foreground hover:bg-accent"
                    >
                      <FileTextIcon className="size-3.5 shrink-0 text-muted-foreground" />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate font-medium">{fileBasename(path)}</span>
                        {dir ? (
                          <span className="block truncate text-2xs text-muted-foreground">
                            {dir}
                          </span>
                        ) : null}
                      </span>
                    </button>
                  );
                })}
              </div>
            ) : null}

            <div className="flex flex-col gap-0.5">
              {openCandidates.length > 0 && workspaceCandidates.length > 0 ? (
                <div className="px-1.5 py-0.5 text-2xs font-medium text-muted-foreground">
                  Workspace PDFs
                </div>
              ) : null}
              {searchResult.isPending && workspaceCandidates.length === 0 ? (
                <div className="flex items-center justify-center gap-2 py-4 text-xs text-muted-foreground">
                  <Spinner size="sm" />
                  Searching PDFs…
                </div>
              ) : workspaceCandidates.length > 0 ? (
                workspaceCandidates.map((path) => {
                  const dir = fileDirname(path);
                  return (
                    <button
                      key={`ws:${path}`}
                      type="button"
                      onClick={() => handleSelect(path)}
                      className="flex w-full cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs text-foreground hover:bg-accent"
                    >
                      <FileTextIcon className="size-3.5 shrink-0 text-muted-foreground" />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate font-medium">{fileBasename(path)}</span>
                        {dir ? (
                          <span className="block truncate text-2xs text-muted-foreground">
                            {dir}
                          </span>
                        ) : null}
                      </span>
                    </button>
                  );
                })
              ) : openCandidates.length === 0 ? (
                <p className="px-2 py-4 text-center text-xs text-muted-foreground">
                  No other PDFs found in this workspace.
                </p>
              ) : null}
            </div>
          </div>
        </div>
      </PopoverPopup>
    </Popover>
  );
}
