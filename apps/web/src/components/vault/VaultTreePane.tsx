import { LegendList, type LegendListRef } from "@legendapp/list/react";
import type { VaultIndex, VaultNoteSummary, VaultSearchMatch } from "@t3tools/contracts";
import {
  buildVaultTree,
  flattenVaultTree,
  rankVaultNotes,
  vaultAncestorFolders,
  vaultParentFolder,
  type VaultTreeRow,
} from "@t3tools/shared/vaultTree";
import {
  ChevronRightIcon,
  ChevronsDownUpIcon,
  FileTextIcon,
  FolderIcon,
  MoreHorizontalIcon,
  PlusIcon,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";

import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "~/components/ui/menu";
import { ScrollArea } from "~/components/ui/scroll-area";
import { Spinner } from "~/components/ui/spinner";
import { Toggle, ToggleGroup } from "~/components/ui/toggle-group";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { cn } from "~/lib/utils";

import type { VaultRequests } from "./vaultRequests";

/** Title matches listed while the filter has text. */
const MAXIMUM_FILTER_MATCHES = 200;
const SEARCH_DEBOUNCE_MS = 250;
const MINIMUM_SEARCH_CHARACTERS = 2;
/** Indentation stops growing here so a deep folder keeps room for its name. */
const MAXIMUM_INDENT_LEVELS = 10;
const ROW_HEIGHT = 28;
/** Skipped files named when the index says some were. */
const MAXIMUM_SHOWN_WARNINGS = 8;

export type VaultTreePaneMode = "notes" | "search";

/** Asks the pane to show a mode and put the caret in its field; a new `id` asks again. */
export interface VaultTreeFocusRequest {
  readonly mode: VaultTreePaneMode;
  readonly id: number;
}

type ListRow = VaultTreeRow | { readonly kind: "match"; readonly note: VaultNoteSummary };

const rowKey = (row: ListRow) =>
  row.kind === "match" ? `m:${row.note.path}` : `${row.kind}:${row.path}`;

function NoteRowMenu(props: {
  readonly title: string;
  readonly canWrite: boolean;
  readonly onRename: () => void;
  readonly onDelete: () => void;
  readonly onCopyMention: () => void;
  readonly onAskAgent: () => void;
}) {
  return (
    <Menu>
      <MenuTrigger
        render={<Button size="icon-xs" variant="ghost" aria-label={`Actions for ${props.title}`} />}
      >
        <MoreHorizontalIcon />
      </MenuTrigger>
      <MenuPopup align="start">
        <MenuItem onClick={props.onAskAgent}>Ask an agent about this note</MenuItem>
        <MenuItem onClick={props.onCopyMention}>Copy mention</MenuItem>
        {props.canWrite ? (
          <>
            <MenuSeparator />
            <MenuItem onClick={props.onRename}>Rename or move…</MenuItem>
            <MenuItem variant="destructive" onClick={props.onDelete}>
              Delete…
            </MenuItem>
          </>
        ) : null}
      </MenuPopup>
    </Menu>
  );
}

function SearchResults(props: {
  readonly query: string;
  readonly state: SearchState;
  readonly onOpen: (match: VaultSearchMatch) => void;
}) {
  const { state } = props;
  if (props.query.trim().length < MINIMUM_SEARCH_CHARACTERS) {
    return (
      <p className="px-3 py-2 text-xs text-muted-foreground">
        Type at least {MINIMUM_SEARCH_CHARACTERS} characters to search the text of every note.
      </p>
    );
  }
  if (state.status === "failed") {
    return (
      <p role="alert" className="px-3 py-2 text-xs text-destructive-foreground">
        {state.message}
      </p>
    );
  }
  if (state.status !== "done") {
    return (
      <p className="flex items-center gap-2 px-3 py-2 text-xs text-muted-foreground">
        <Spinner size="xs" /> Searching…
      </p>
    );
  }
  if (state.matches.length === 0) {
    return <p className="px-3 py-2 text-xs text-muted-foreground">No note contains that.</p>;
  }
  return (
    <ScrollArea className="min-h-0 flex-1">
      <ul className="flex flex-col gap-0.5 p-1.5">
        {state.matches.map((match) => (
          <li key={`${match.path}:${match.line ?? 0}`}>
            <button
              type="button"
              className="flex w-full min-w-0 cursor-pointer flex-col gap-0.5 rounded-md px-2 py-1 text-left outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring"
              onClick={() => props.onOpen(match)}
            >
              <span className="flex min-w-0 items-baseline gap-2">
                <span className="min-w-0 flex-1 truncate text-sm text-foreground">
                  {match.title}
                </span>
                {match.line === null ? null : (
                  <span className="shrink-0 text-xs text-muted-foreground">line {match.line}</span>
                )}
              </span>
              {match.excerpt.length === 0 ? null : (
                <span className="line-clamp-2 text-xs text-muted-foreground">
                  {match.excerpt.slice(0, 240)}
                </span>
              )}
            </button>
          </li>
        ))}
        {state.truncated ? (
          <li className="px-2 py-1 text-xs text-muted-foreground">
            More notes match; narrow the search to see them.
          </li>
        ) : null}
      </ul>
    </ScrollArea>
  );
}

type SearchState =
  | { readonly status: "idle" | "searching" }
  | { readonly status: "failed"; readonly message: string }
  | {
      readonly status: "done";
      readonly matches: ReadonlyArray<VaultSearchMatch>;
      readonly truncated: boolean;
    };

/**
 * The left side of the vault: its folders and notes, a filter that doubles as
 * quick-open by title, and a search through the text of every note.
 */
export function VaultTreePane(props: {
  readonly index: VaultIndex | null;
  readonly indexError: string | null;
  readonly activePath: string | null;
  /** Folder a new note goes into: the last folder or note the user picked. */
  readonly selectedFolder: string;
  readonly expanded: ReadonlySet<string>;
  readonly requests: VaultRequests;
  readonly focusRequest: VaultTreeFocusRequest | null;
  readonly onSetExpanded: (folder: string, expanded: boolean) => void;
  readonly onExpandFolders: (folders: ReadonlyArray<string>) => void;
  readonly onCollapseAll: () => void;
  readonly onSelectFolder: (folder: string) => void;
  readonly onOpenNote: (path: string, line?: number) => void;
  readonly onNewNote: (folder: string) => void;
  readonly onRenameNote: (path: string) => void;
  readonly onDeleteNote: (path: string) => void;
  readonly onCopyMention: (path: string) => void;
  readonly onAskAgent: (path: string) => void;
}) {
  const { index, activePath, expanded, requests, focusRequest, onExpandFolders } = props;
  const canWrite = requests.canWrite;
  const [mode, setMode] = useState<VaultTreePaneMode>("notes");
  const [filter, setFilter] = useState("");
  const [highlighted, setHighlighted] = useState(0);
  const [query, setQuery] = useState("");
  const [search, setSearch] = useState<SearchState>({ status: "idle" });
  const filterRef = useRef<HTMLInputElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<LegendListRef | null>(null);

  const tree = useMemo(
    () => (index === null ? null : buildVaultTree({ notes: index.notes, folders: index.folders })),
    [index],
  );
  const filtering = filter.trim().length > 0;
  const rows = useMemo<ReadonlyArray<ListRow>>(() => {
    if (index === null || tree === null) return [];
    if (filtering) {
      return rankVaultNotes(filter, index.notes, MAXIMUM_FILTER_MATCHES).map((note) => ({
        kind: "match" as const,
        note,
      }));
    }
    return flattenVaultTree(tree, expanded);
  }, [expanded, filter, filtering, index, tree]);
  const highlightedIndex = Math.min(highlighted, Math.max(0, rows.length - 1));

  // Opening a note from anywhere opens the folders above it, so the tree shows where it is.
  useEffect(() => {
    if (activePath === null) return;
    const ancestors = vaultAncestorFolders(activePath);
    if (ancestors.length > 0) onExpandFolders(ancestors);
  }, [activePath, onExpandFolders]);

  const activeIndex = useMemo(
    () =>
      activePath === null || filtering
        ? -1
        : rows.findIndex((row) => row.kind === "note" && row.path === activePath),
    [activePath, filtering, rows],
  );
  // Follows the open note into view, not every change to the rows around it.
  const activeIndexRef = useRef(activeIndex);
  useEffect(() => {
    activeIndexRef.current = activeIndex;
  }, [activeIndex]);
  const activeVisible = activeIndex >= 0;
  useEffect(() => {
    if (!activeVisible) return;
    void listRef.current?.scrollIndexIntoView?.({
      index: activeIndexRef.current,
      animated: false,
    });
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- Another note opening is what scrolls the list.
  }, [activePath, activeVisible]);

  const [handledFocusId, setHandledFocusId] = useState<number | null>(null);
  if (focusRequest !== null && focusRequest.id !== handledFocusId) {
    setHandledFocusId(focusRequest.id);
    setMode(focusRequest.mode);
  }
  const focusId = focusRequest?.id;
  const modeRef = useRef(mode);
  useEffect(() => {
    modeRef.current = mode;
  }, [mode]);
  // Only a new request moves the caret; switching modes by hand does not.
  useEffect(() => {
    if (focusId === undefined) return;
    const field = modeRef.current === "notes" ? filterRef.current : searchRef.current;
    field?.focus();
    field?.select();
  }, [focusId]);

  const runSearch = requests.search;
  useEffect(() => {
    const text = query.trim().slice(0, 256);
    if (text.length < MINIMUM_SEARCH_CHARACTERS) return;
    let current = true;
    const timer = window.setTimeout(() => {
      void runSearch(text).then((result) => {
        // A slower answer to an older query must not replace a newer one.
        if (!current) return;
        setSearch(
          result.ok
            ? { status: "done", matches: result.value.matches, truncated: result.value.truncated }
            : { status: "failed", message: result.message },
        );
      });
    }, SEARCH_DEBOUNCE_MS);
    return () => {
      current = false;
      window.clearTimeout(timer);
    };
  }, [query, runSearch]);

  const openRow = (row: ListRow) => {
    if (row.kind === "folder") {
      props.onSelectFolder(row.path);
      props.onSetExpanded(row.path, !row.expanded);
      return;
    }
    const path = row.kind === "match" ? row.note.path : row.path;
    props.onSelectFolder(vaultParentFolder(path));
    props.onOpenNote(path);
  };

  const renderRow = (row: ListRow, rowIndex: number) => {
    const path = row.kind === "match" ? row.note.path : row.path;
    const isFolder = row.kind === "folder";
    const isActive = !isFolder && path === activePath;
    const isHighlighted = filtering && rowIndex === highlightedIndex;
    const depth = row.kind === "match" ? 0 : Math.min(row.depth, MAXIMUM_INDENT_LEVELS);
    const name = row.kind === "match" ? row.note.title : row.name;
    return (
      <div
        className="group/row flex h-7 min-w-0 items-center gap-0.5 pr-1.5"
        style={{ paddingLeft: 6 + depth * 14 }}
      >
        <button
          type="button"
          aria-current={isActive ? "page" : undefined}
          aria-expanded={isFolder ? row.expanded : undefined}
          className={cn(
            "flex h-full min-w-0 flex-1 cursor-pointer items-center gap-1.5 rounded-md px-1.5 text-left text-sm text-foreground outline-none hover:bg-accent/60 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
            (isActive || isHighlighted) && "bg-accent text-accent-foreground",
            isFolder && !filtering && path === props.selectedFolder && "font-medium",
          )}
          onClick={() => openRow(row)}
        >
          {isFolder ? (
            <ChevronRightIcon
              aria-hidden
              className={cn(
                "size-3.5 shrink-0 text-muted-foreground motion-safe:transition-transform",
                row.expanded && "rotate-90",
              )}
            />
          ) : (
            <FileTextIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
          )}
          <span className="min-w-0 truncate">{name}</span>
          {row.kind === "match" ? (
            <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
              {vaultParentFolder(path)}
            </span>
          ) : isFolder ? (
            <span className="ml-auto shrink-0 pl-2 text-xs text-muted-foreground">
              {row.noteCount}
            </span>
          ) : null}
        </button>
        {isFolder ? (
          canWrite ? (
            <span className="shrink-0 opacity-0 group-focus-within/row:opacity-100 group-hover/row:opacity-100">
              <Tooltip>
                <TooltipTrigger
                  render={
                    <Button
                      size="icon-xs"
                      variant="ghost"
                      aria-label={`New note in ${name}`}
                      onClick={() => props.onNewNote(path)}
                    />
                  }
                >
                  <PlusIcon />
                </TooltipTrigger>
                <TooltipPopup>New note here</TooltipPopup>
              </Tooltip>
            </span>
          ) : null
        ) : (
          <span className="shrink-0 opacity-0 group-focus-within/row:opacity-100 group-hover/row:opacity-100 has-[[data-popup-open]]:opacity-100">
            <NoteRowMenu
              title={name}
              canWrite={canWrite}
              onRename={() => props.onRenameNote(path)}
              onDelete={() => props.onDeleteNote(path)}
              onCopyMention={() => props.onCopyMention(path)}
              onAskAgent={() => props.onAskAgent(path)}
            />
          </span>
        )}
      </div>
    );
  };

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <div className="flex shrink-0 items-center gap-1.5 px-2 pt-2">
        <ToggleGroup
          aria-label="Browse or search the vault"
          className="min-w-0 flex-1 *:flex-1"
          value={[mode]}
          onValueChange={(next) => {
            const value = next[0];
            if (value === "notes" || value === "search") setMode(value);
          }}
        >
          <Toggle value="notes">Notes</Toggle>
          <Toggle value="search">Search</Toggle>
        </ToggleGroup>
        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                size="icon-xs"
                variant="ghost"
                aria-label="Collapse all folders"
                onClick={props.onCollapseAll}
              />
            }
          >
            <ChevronsDownUpIcon />
          </TooltipTrigger>
          <TooltipPopup>Collapse all folders</TooltipPopup>
        </Tooltip>
        {canWrite ? (
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  size="icon-xs"
                  variant="ghost"
                  aria-label="New note"
                  onClick={() => props.onNewNote(props.selectedFolder)}
                />
              }
            >
              <PlusIcon />
            </TooltipTrigger>
            <TooltipPopup>
              New note in{" "}
              {props.selectedFolder.length === 0 ? "the vault root" : props.selectedFolder}
            </TooltipPopup>
          </Tooltip>
        ) : null}
      </div>

      {mode === "notes" ? (
        <>
          <div className="shrink-0 px-2 py-2">
            <Input
              ref={filterRef}
              type="search"
              size="sm"
              name="vault-note-filter"
              aria-label="Filter notes by title"
              placeholder="Filter notes by title"
              spellCheck={false}
              value={filter}
              onChange={(event) => {
                setFilter(event.target.value.slice(0, 256));
                setHighlighted(0);
              }}
              onKeyDown={(event) => {
                if (event.key === "Escape" && filter.length > 0) {
                  event.preventDefault();
                  setFilter("");
                  return;
                }
                if (!filtering || rows.length === 0) return;
                if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                  event.preventDefault();
                  const next =
                    (highlightedIndex + (event.key === "ArrowDown" ? 1 : rows.length - 1)) %
                    rows.length;
                  setHighlighted(next);
                  void listRef.current?.scrollIndexIntoView?.({ index: next, animated: false });
                  return;
                }
                const row = rows[highlightedIndex];
                if (event.key === "Enter" && row !== undefined) {
                  event.preventDefault();
                  openRow(row);
                }
              }}
            />
          </div>
          {index === null ? (
            props.indexError === null ? (
              <p className="flex items-center gap-2 px-3 py-2 text-xs text-muted-foreground">
                <Spinner size="xs" /> Reading the vault…
              </p>
            ) : (
              <p role="alert" className="px-3 py-2 text-xs text-destructive-foreground">
                {props.indexError}
              </p>
            )
          ) : rows.length === 0 ? (
            <p className="flex items-center gap-2 px-3 py-2 text-xs text-muted-foreground">
              <FolderIcon aria-hidden className="size-3.5" />
              {filtering ? "No note has that in its title." : "This vault has no notes yet."}
            </p>
          ) : (
            <div className="relative min-h-0 flex-1">
              <LegendList<ListRow>
                ref={listRef}
                data={rows}
                keyExtractor={rowKey}
                getItemType={(row) => row.kind}
                extraData={`${activePath}\n${props.selectedFolder}\n${highlightedIndex}\n${canWrite}`}
                renderItem={({ item, index: rowIndex }) => renderRow(item, rowIndex)}
                estimatedItemSize={ROW_HEIGHT}
                drawDistance={ROW_HEIGHT * 16}
                className="absolute inset-0 overflow-x-hidden overscroll-y-contain pb-2"
              />
            </div>
          )}
          {index !== null && (index.truncated || index.warnings.length > 0) ? (
            <Tooltip>
              <TooltipTrigger
                render={
                  <p className="shrink-0 border-t border-border/60 px-3 py-1.5 text-xs text-muted-foreground" />
                }
              >
                {index.truncated
                  ? "This vault is larger than the index holds; some notes are not listed."
                  : `${index.warnings.length} ${index.warnings.length === 1 ? "file was" : "files were"} skipped.`}
              </TooltipTrigger>
              {index.warnings.length === 0 ? null : (
                <TooltipPopup side="top" className="max-w-80">
                  <ul className="flex flex-col gap-0.5">
                    {index.warnings.slice(0, MAXIMUM_SHOWN_WARNINGS).map((warning) => (
                      <li key={warning} className="break-words">
                        {warning.slice(0, 200)}
                      </li>
                    ))}
                  </ul>
                </TooltipPopup>
              )}
            </Tooltip>
          ) : null}
        </>
      ) : (
        <>
          <div className="shrink-0 px-2 py-2">
            <Input
              ref={searchRef}
              type="search"
              size="sm"
              name="vault-text-search"
              aria-label="Search the text of every note"
              placeholder="Search in all notes"
              spellCheck={false}
              value={query}
              onChange={(event) => {
                const next = event.target.value.slice(0, 256);
                setQuery(next);
                setSearch({
                  status: next.trim().length < MINIMUM_SEARCH_CHARACTERS ? "idle" : "searching",
                });
              }}
              onKeyDown={(event) => {
                if (event.key !== "Escape" || query.length === 0) return;
                event.preventDefault();
                setQuery("");
              }}
            />
          </div>
          <SearchResults
            query={query}
            state={search}
            onOpen={(match) => props.onOpenNote(match.path, match.line ?? undefined)}
          />
        </>
      )}
    </div>
  );
}
