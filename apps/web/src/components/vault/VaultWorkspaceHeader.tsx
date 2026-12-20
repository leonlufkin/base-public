import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { Link } from "@tanstack/react-router";
import {
  ChevronRightIcon,
  LibraryBigIcon,
  MessagesSquareIcon,
  MoreHorizontalIcon,
  PanelRightIcon,
} from "lucide-react";

import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import {
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuPopup,
  MenuSeparator,
  MenuTrigger,
} from "~/components/ui/menu";
import { Toggle, ToggleGroup } from "~/components/ui/toggle-group";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { WorkspacePageHeader } from "~/components/WorkspacePageHeader";
import { isElectron } from "~/env";
import { formatRelativeTimeLabel } from "~/timestampFormat";

import { VAULT_VIEW_MODES, type VaultViewMode } from "./vaultClientState";

/** Threads of the vault's project listed in the header menu. */
const MAXIMUM_LISTED_THREADS = 12;

const VIEW_MODE_LABEL: Readonly<Record<VaultViewMode, string>> = {
  source: "Source",
  split: "Split",
  preview: "Preview",
};

export type VaultCompactPane = "tree" | "note" | "inspector";

const COMPACT_PANE_LABEL: Readonly<Record<VaultCompactPane, string>> = {
  tree: "Notes",
  note: "Note",
  inspector: "Links",
};
const COMPACT_PANES = ["tree", "note", "inspector"] as const;

export type VaultSaveStatus =
  | "saved"
  | "unsaved"
  | "saving"
  | "not-saved"
  | "conflict"
  | "read-only";

const SAVE_STATUS: Readonly<
  Record<
    VaultSaveStatus,
    { readonly label: string; readonly variant: "outline" | "warning" | "error" }
  >
> = {
  saved: { label: "Saved", variant: "outline" },
  unsaved: { label: "Unsaved", variant: "outline" },
  saving: { label: "Saving…", variant: "outline" },
  "not-saved": { label: "Not saved", variant: "error" },
  conflict: { label: "Changed on disk", variant: "warning" },
  "read-only": { label: "Read-only", variant: "outline" },
};

/** The vault's top bar: where you are, whether it is saved, and what you can do with the note. */
export function VaultWorkspaceHeader(props: {
  readonly vaultTitle: string;
  readonly notePath: string | null;
  /** Null while no note is open or it is still loading. */
  readonly saveStatus: VaultSaveStatus | null;
  readonly canWrite: boolean;
  readonly viewMode: VaultViewMode;
  readonly onViewModeChange: (mode: VaultViewMode) => void;
  /** Set when the page is too narrow for its panes side by side: which one shows. */
  readonly compactPane: VaultCompactPane | null;
  readonly onCompactPaneChange: (pane: VaultCompactPane) => void;
  readonly inspectorOpen: boolean;
  readonly onToggleInspector: () => void;
  /** Threads of the vault's project, newest first. */
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
  readonly onAskAgent: () => void;
  readonly onCopyMention: () => void;
  readonly onSave: () => void;
  readonly onRename: () => void;
  readonly onDelete: () => void;
}) {
  const { notePath, saveStatus, compactPane } = props;
  const status = saveStatus === null ? null : SAVE_STATUS[saveStatus];
  return (
    <WorkspacePageHeader className="border-b border-border" electron={isElectron}>
      <div className="flex min-w-0 flex-1 items-center gap-1.5 text-sm">
        <LibraryBigIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
        <Link
          to="/vault"
          search={{ manage: true }}
          className="max-w-48 shrink-0 truncate font-medium text-foreground hover:underline"
          aria-label={`${props.vaultTitle}: all vaults`}
        >
          {props.vaultTitle}
        </Link>
        {notePath === null ? null : (
          <>
            <ChevronRightIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
            <h1 className="min-w-0 truncate text-muted-foreground">{notePath}</h1>
          </>
        )}
        {status === null ? null : (
          <Badge variant={status.variant} className="shrink-0" aria-live="polite">
            {status.label}
          </Badge>
        )}
      </div>

      <div className="flex shrink-0 items-center gap-1.5">
        {compactPane === null ? null : (
          <ToggleGroup
            aria-label="Shown pane"
            value={[compactPane]}
            onValueChange={(next) => {
              const pane = COMPACT_PANES.find((candidate) => candidate === next[0]);
              if (pane !== undefined) props.onCompactPaneChange(pane);
            }}
          >
            {COMPACT_PANES.map((pane) => (
              <Toggle key={pane} value={pane}>
                {COMPACT_PANE_LABEL[pane]}
              </Toggle>
            ))}
          </ToggleGroup>
        )}
        {notePath === null || compactPane === "tree" || compactPane === "inspector" ? null : (
          <ToggleGroup
            aria-label="View mode"
            value={[props.viewMode]}
            onValueChange={(next) => {
              const mode = VAULT_VIEW_MODES.find((candidate) => candidate === next[0]);
              if (mode !== undefined) props.onViewModeChange(mode);
            }}
          >
            {VAULT_VIEW_MODES.map((mode) => (
              <Toggle key={mode} value={mode}>
                {VIEW_MODE_LABEL[mode]}
              </Toggle>
            ))}
          </ToggleGroup>
        )}

        {props.threads.length === 0 ? null : (
          <Menu>
            <MenuTrigger
              render={
                <Button
                  size="sm"
                  variant="ghost"
                  aria-label={`Threads in ${props.vaultTitle} (${props.threads.length})`}
                />
              }
            >
              <MessagesSquareIcon />
              <span className="max-lg:hidden">Threads</span>
            </MenuTrigger>
            <MenuPopup align="end" className="max-w-80">
              <MenuGroup>
                <MenuGroupLabel>Threads in this vault</MenuGroupLabel>
                {props.threads.slice(0, MAXIMUM_LISTED_THREADS).map((thread) => (
                  <MenuItem
                    key={thread.id}
                    render={
                      <Link
                        to="/$environmentId/$threadId"
                        params={{ environmentId: thread.environmentId, threadId: thread.id }}
                      />
                    }
                  >
                    <span className="min-w-0 flex-1 truncate">
                      {thread.title.trim().length === 0
                        ? "Untitled thread"
                        : thread.title.slice(0, 120)}
                    </span>
                    <span className="shrink-0 text-xs text-muted-foreground">
                      {formatRelativeTimeLabel(thread.updatedAt)}
                    </span>
                  </MenuItem>
                ))}
              </MenuGroup>
              {props.threads.length > MAXIMUM_LISTED_THREADS ? (
                <p className="px-2 py-1 text-xs text-muted-foreground">
                  {props.threads.length - MAXIMUM_LISTED_THREADS} older threads are in the sidebar.
                </p>
              ) : null}
            </MenuPopup>
          </Menu>
        )}

        {notePath === null ? null : (
          <Menu>
            <MenuTrigger
              render={<Button size="icon-sm" variant="ghost" aria-label="Note actions" />}
            >
              <MoreHorizontalIcon />
            </MenuTrigger>
            <MenuPopup align="end">
              <MenuItem onClick={props.onAskAgent}>Ask an agent about this note</MenuItem>
              <MenuItem onClick={props.onCopyMention}>Copy mention</MenuItem>
              {props.canWrite ? (
                <>
                  <MenuSeparator />
                  <MenuItem onClick={props.onSave}>Save now</MenuItem>
                  <MenuItem onClick={props.onRename}>Rename or move…</MenuItem>
                  <MenuItem variant="destructive" onClick={props.onDelete}>
                    Delete…
                  </MenuItem>
                </>
              ) : null}
            </MenuPopup>
          </Menu>
        )}

        {compactPane !== null ? null : (
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  size="icon-sm"
                  variant="ghost"
                  aria-label={props.inspectorOpen ? "Hide links and tasks" : "Show links and tasks"}
                  aria-pressed={props.inspectorOpen}
                  onClick={props.onToggleInspector}
                />
              }
            >
              <PanelRightIcon />
            </TooltipTrigger>
            <TooltipPopup side="bottom">
              {props.inspectorOpen ? "Hide links and tasks" : "Show links and tasks"}
            </TooltipPopup>
          </Tooltip>
        )}
      </div>
    </WorkspacePageHeader>
  );
}
