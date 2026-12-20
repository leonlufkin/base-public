import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { VAULT_LIMITS, type EnvironmentId, type ProjectId } from "@t3tools/contracts";
import { vaultDraftKey } from "@t3tools/shared/vaultDrafts";
import { vaultLineOfHeading, vaultTasksInText } from "@t3tools/shared/vaultEditing";
import {
  createVaultLinkResolver,
  parseVaultWikiLinkBody,
  vaultNewNoteLocationForLink,
  type VaultLinkAtOffset,
} from "@t3tools/shared/vaultLinks";
import { vaultNotePathIn, vaultNoteTitle, vaultParentFolder } from "@t3tools/shared/vaultTree";
import { Link, useNavigate } from "@tanstack/react-router";
import { LibraryBigIcon } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { RightPanelResizeHandle } from "~/components/preview/RightPanelResizeHandle";
import { Button } from "~/components/ui/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "~/components/ui/empty";
import { SidebarInset } from "~/components/ui/sidebar";
import { toastManager } from "~/components/ui/toast";
import { useResizableWidth } from "~/hooks/useResizableWidth";
import { baseEnvironment } from "~/state/base";
import { useProject, useThreadShellsForProjectRefs } from "~/state/entities";
import { useEnvironmentQuery } from "~/state/query";

import { useVaultAgentActions } from "./useVaultAgentActions";
import { useVaultNoteSession } from "./useVaultNoteSession";
import { useVaultPageShortcuts } from "./useVaultPageShortcuts";
import {
  useVaultExpandedFolders,
  useVaultInspectorOpen,
  useVaultLastNote,
  useVaultViewMode,
  VAULT_INSPECTOR_WIDTH_KEY,
  VAULT_TREE_WIDTH_KEY,
  VAULT_VIEW_MODES,
  vaultDrafts,
  vaultStateKey,
} from "./vaultClientState";
import type { VaultConflictChoice } from "./VaultConflictBanner";
import { VaultInspectorPane } from "./VaultInspectorPane";
import type { VaultPreviewLinkTarget } from "./VaultMarkdownPreview";
import { VaultDeleteNoteDialog, VaultNoteNameDialog } from "./VaultNoteDialogs";
import { VaultNotePane } from "./VaultNotePane";
import { useVaultRequests } from "./vaultRequests";
import { VaultTreePane, type VaultTreeFocusRequest } from "./VaultTreePane";
import {
  VaultWorkspaceHeader,
  type VaultCompactPane,
  type VaultSaveStatus,
} from "./VaultWorkspaceHeader";

/** Below this width the three panes show one at a time. */
const COMPACT_WIDTH = 760;

type VaultDialog =
  | { readonly kind: "create"; readonly folder: string; readonly name: string }
  | { readonly kind: "rename"; readonly path: string }
  | { readonly kind: "delete"; readonly path: string };

let lastRequestId = 0;
/** Ids for "do it again" requests (reveal a line, focus a field) that may repeat with equal values. */
const nextRequestId = () => (lastRequestId += 1);

const pad = (value: number) => String(value).padStart(2, "0");

/** The name a refused edit is saved under when the user keeps both versions. */
function conflictCopyTitle(path: string, now: Date): string {
  const stamp = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}.${pad(now.getMinutes())}.${pad(now.getSeconds())}`;
  return `${vaultNoteTitle(path).slice(0, 150)} (conflict ${stamp})`;
}

/**
 * One vault: its notes on the left, the open note in the centre, what links
 * to and from it on the right. `path` and `line` come from the URL, so a note
 * is a place the app can link to and the browser can go back to.
 */
export function VaultWorkspace(props: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly path: string | null;
  readonly line: number | null;
}) {
  const { environmentId, projectId, path, line } = props;
  const navigate = useNavigate();
  const projectRef = useMemo(
    () => scopeProjectRef(environmentId, projectId),
    [environmentId, projectId],
  );
  const project = useProject(projectRef);
  const projectRefs = useMemo(() => [projectRef], [projectRef]);
  const threadShells = useThreadShellsForProjectRefs(projectRefs);
  const threads = useMemo(
    () => threadShells.toSorted((left, right) => right.updatedAt.localeCompare(left.updatedAt)),
    [threadShells],
  );

  const index = useEnvironmentQuery(
    baseEnvironment.vault.index({ environmentId, input: { projectId } }),
  );
  const indexData = index.data;
  const notes = indexData?.notes;
  const resolver = useMemo(() => createVaultLinkResolver(notes ?? []), [notes]);
  const requests = useVaultRequests(environmentId, projectId);
  const { session, snapshot } = useVaultNoteSession({ environmentId, projectId, path, requests });
  const { askAgent, copyMention } = useVaultAgentActions(environmentId, projectId);
  const ready = snapshot.phase === "ready";

  const vaultKey = vaultStateKey(environmentId, projectId);
  const { expanded, setExpanded, expandAll, collapseAll } = useVaultExpandedFolders(vaultKey);
  const { lastNotePath, rememberNote } = useVaultLastNote(vaultKey);
  const [viewMode, setViewMode] = useVaultViewMode();
  const [inspectorOpen, setInspectorOpen] = useVaultInspectorOpen();
  const treeWidth = useResizableWidth({
    storageKey: VAULT_TREE_WIDTH_KEY,
    defaultWidth: 264,
    minWidth: 180,
    maxWidth: 480,
    edge: "right",
  });
  const inspectorWidth = useResizableWidth({
    storageKey: VAULT_INSPECTOR_WIDTH_KEY,
    defaultWidth: 296,
    minWidth: 220,
    maxWidth: 520,
    edge: "left",
  });

  const [compact, setCompact] = useState(false);
  const [compactPane, setCompactPane] = useState<VaultCompactPane>(path === null ? "tree" : "note");
  const measureCompact = useCallback((host: HTMLDivElement | null) => {
    if (host === null) return;
    const measure = () => setCompact(host.clientWidth < COMPACT_WIDTH);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(host);
    return () => observer.disconnect();
  }, []);

  const [dialog, setDialog] = useState<VaultDialog | null>(null);
  const [pickedFolder, setPickedFolder] = useState<string | null>(null);
  const selectedFolder = pickedFolder ?? (path === null ? "" : vaultParentFolder(path));
  const [treeFocus, setTreeFocus] = useState<VaultTreeFocusRequest | null>(null);
  const [reveal, setReveal] = useState<{
    readonly path: string;
    readonly line: number;
    readonly id: number;
  } | null>(null);
  const [conflictBusy, setConflictBusy] = useState(false);
  const [pendingTaskLine, setPendingTaskLine] = useState<number | null>(null);
  // A heading to bring into view once the note a link pointed at has loaded.
  const pendingHeading = useRef<{ readonly path: string; readonly heading: string } | null>(null);

  const openNote = useCallback(
    (nextPath: string, atLine?: number) => {
      setCompactPane("note");
      setPickedFolder(null);
      if (nextPath === path) {
        if (atLine !== undefined) setReveal({ path: nextPath, line: atLine, id: nextRequestId() });
        return;
      }
      void navigate({
        to: "/vault/$environmentId/$projectId",
        params: { environmentId, projectId },
        search: { path: nextPath, ...(atLine === undefined ? {} : { line: atLine }) },
      });
    },
    [environmentId, navigate, path, projectId],
  );
  const closeNote = useCallback(() => {
    setCompactPane("tree");
    void navigate({
      to: "/vault/$environmentId/$projectId",
      params: { environmentId, projectId },
      search: {},
      replace: true,
    });
  }, [environmentId, navigate, projectId]);

  // The line the URL names, and the heading a followed link named, once the note is there.
  useEffect(() => {
    if (!ready || path === null || session === null) return;
    const heading = pendingHeading.current;
    pendingHeading.current = null;
    const headingLine =
      heading !== null && heading.path === path
        ? vaultLineOfHeading(session.getSnapshot().text, heading.heading)
        : null;
    const target = line ?? headingLine;
    if (target !== null) setReveal({ path, line: target, id: nextRequestId() });
  }, [line, path, ready, session]);

  // A change anywhere in the vault may be a change to the open note, or to what links to it.
  const indexSeen = useRef<{ session: typeof session; index: typeof indexData } | null>(null);
  useEffect(() => {
    if (session === null) return;
    if (indexSeen.current?.session !== session) {
      indexSeen.current = { session, index: indexData };
      return;
    }
    if (indexSeen.current.index === indexData) return;
    indexSeen.current.index = indexData;
    void session.checkDisk();
  }, [indexData, session]);

  useEffect(() => {
    if (path !== null && ready) rememberNote(path);
  }, [path, ready, rememberNote]);
  // Coming back to a vault returns to the note that was open, once per visit.
  const reopened = useRef(false);
  useEffect(() => {
    if (reopened.current || notes === undefined) return;
    reopened.current = true;
    if (path !== null || compact || lastNotePath === null) return;
    if (!notes.some((note) => note.path === lastNotePath)) return;
    void navigate({
      to: "/vault/$environmentId/$projectId",
      params: { environmentId, projectId },
      search: { path: lastNotePath },
      replace: true,
    });
  }, [compact, environmentId, lastNotePath, navigate, notes, path, projectId]);

  const focusTree = (mode: VaultTreeFocusRequest["mode"]) => {
    setCompactPane("tree");
    setTreeFocus({ mode, id: nextRequestId() });
  };
  useVaultPageShortcuts({
    save: () => void session?.flush(),
    quickOpen: () => focusTree("notes"),
    searchText: () => focusTree("search"),
    cycleViewMode: () => {
      const next =
        VAULT_VIEW_MODES[(VAULT_VIEW_MODES.indexOf(viewMode) + 1) % VAULT_VIEW_MODES.length];
      if (next !== undefined) setViewMode(next);
    },
  });

  /** Opens what a link points at, or offers to create it when nothing is there. */
  const openLinkTarget = (link: VaultPreviewLinkTarget) => {
    if (path === null) return;
    if (link.path === null) {
      if (!requests.canWrite) {
        toastManager.add({
          type: "info",
          title: "No such note",
          description: link.target.slice(0, 200),
        });
        return;
      }
      const location = vaultNewNoteLocationForLink(link.target, path);
      setDialog({ kind: "create", folder: location.folder, name: location.title });
      return;
    }
    const heading = parseVaultWikiLinkBody(link.target).heading;
    if (link.path === path) {
      const headingLine = heading === null ? null : vaultLineOfHeading(snapshot.text, heading);
      if (headingLine !== null) openNote(path, headingLine);
      return;
    }
    pendingHeading.current = heading === null ? null : { path: link.path, heading };
    openNote(link.path);
  };
  const followLink = (link: VaultLinkAtOffset) => {
    if (path === null) return;
    const known = snapshot.document?.links.find((candidate) => candidate.target === link.target);
    openLinkTarget({
      path: known?.path ?? resolver.resolve(link.target, path),
      target: link.target,
    });
  };

  const toggleTask = async (taskLine: number, completed: boolean) => {
    if (session === null || path === null || pendingTaskLine !== null) return;
    const isTask = vaultTasksInText(session.getSnapshot().text, VAULT_LIMITS.maximumTasks).some(
      (task) => task.line === taskLine,
    );
    if (!isTask) return;
    setPendingTaskLine(taskLine);
    const result = await session.changeOnDisk((revision) =>
      requests.setTask({ path, line: taskLine, completed, revision }),
    );
    setPendingTaskLine(null);
    if (result === null) {
      toastManager.add({
        type: "warning",
        title: "Task not changed",
        description: "This note has unsaved text that could not be saved first.",
      });
    } else if (!result.ok) {
      toastManager.add({ type: "error", title: "Task not changed", description: result.message });
    }
  };

  const chooseConflict = async (choice: VaultConflictChoice) => {
    if (session === null || path === null || conflictBusy) return;
    if (choice === "keep-theirs") {
      session.keepTheirs();
      return;
    }
    setConflictBusy(true);
    if (choice === "overwrite") {
      await session.overwriteWithMine();
      setConflictBusy(false);
      return;
    }
    const copy = await requests.createNote({
      folder: vaultParentFolder(path),
      title: conflictCopyTitle(path, new Date()),
      text: session.getSnapshot().text,
    });
    setConflictBusy(false);
    if (!copy.ok) {
      toastManager.add({ type: "error", title: "Copy not saved", description: copy.message });
      return;
    }
    // The text is safe in the copy, so this note can follow the file.
    session.keepTheirs();
    toastManager.add({
      type: "success",
      title: "Saved your text as a copy",
      description: copy.value.note.path,
    });
    openNote(copy.value.note.path);
  };

  const submitCreate = async (input: { readonly name: string; readonly folder: string }) => {
    const created = await requests.createNote({ folder: input.folder, title: input.name });
    if (!created.ok) return created.message;
    setDialog(null);
    openNote(created.value.note.path);
    return null;
  };
  const createMissingNote = async () => {
    if (path === null) return;
    const created = await requests.createNote({
      folder: vaultParentFolder(path),
      title: vaultNoteTitle(path),
    });
    if (!created.ok) {
      toastManager.add({ type: "error", title: "Note not created", description: created.message });
      return;
    }
    if (created.value.note.path === path) void session?.checkDisk();
    else openNote(created.value.note.path);
  };
  const submitRename = async (
    from: string,
    input: { readonly name: string; readonly folder: string },
  ) => {
    const newPath = vaultNotePathIn(input.folder, input.name);
    if (newPath === from) {
      setDialog(null);
      return null;
    }
    if (from === path && session !== null && !(await session.flush())) {
      return "This note has unsaved text that could not be saved. Resolve that first.";
    }
    const renamed = await requests.renameNote({ path: from, newPath });
    if (!renamed.ok) return renamed.message;
    // Unsaved text left for the note under its old name follows it to the new one.
    const oldDraftKey = vaultDraftKey(environmentId, projectId, from);
    const draft = from === path ? null : vaultDrafts.read(oldDraftKey);
    if (draft !== null) {
      const newDraftKey = vaultDraftKey(environmentId, projectId, renamed.value.note.path);
      vaultDrafts.remember(newDraftKey, draft);
      vaultDrafts.persist(newDraftKey);
    }
    vaultDrafts.clear(oldDraftKey);
    setDialog(null);
    if (from === path) {
      void navigate({
        to: "/vault/$environmentId/$projectId",
        params: { environmentId, projectId },
        search: { path: renamed.value.note.path },
        replace: true,
      });
    }
    return null;
  };
  const confirmDelete = async (target: string) => {
    const current = await requests.readNote(target);
    if (!current.ok) return current.message;
    const deleted = await requests.deleteNote({ path: target, revision: current.value.revision });
    if (!deleted.ok) return deleted.message;
    if (target === path) session?.discard();
    else vaultDrafts.clear(vaultDraftKey(environmentId, projectId, target));
    setDialog(null);
    toastManager.add({
      type: "success",
      title: "Moved to trash",
      description: deleted.value.trashedPath.slice(0, 300),
    });
    if (target === path) closeNote();
    return null;
  };

  const saveStatus: VaultSaveStatus | null =
    path === null || !ready
      ? null
      : snapshot.conflict !== null
        ? "conflict"
        : snapshot.saving
          ? "saving"
          : snapshot.saveFailure !== null
            ? "not-saved"
            : snapshot.dirty
              ? "unsaved"
              : requests.canWrite
                ? "saved"
                : "read-only";

  if (indexData === null && index.error !== null) {
    const notAVault =
      typeof index.failure === "object" &&
      index.failure !== null &&
      "code" in index.failure &&
      index.failure.code === "not_a_vault";
    return (
      <SidebarInset className="h-dvh min-h-0 overflow-hidden overscroll-y-none">
        <Empty>
          <EmptyMedia variant="icon">
            <LibraryBigIcon />
          </EmptyMedia>
          <EmptyHeader>
            <EmptyTitle>
              {notAVault ? "This project is not a vault" : "The vault could not be read"}
            </EmptyTitle>
            <EmptyDescription>{index.error}</EmptyDescription>
          </EmptyHeader>
          <EmptyContent>
            <Button render={<Link to="/vault" search={{ manage: true }} />} size="sm">
              Choose a vault
            </Button>
          </EmptyContent>
        </Empty>
      </SidebarInset>
    );
  }

  const showTree = !compact || compactPane === "tree";
  const showNote = !compact || compactPane === "note";
  const showInspector = compact ? compactPane === "inspector" : inspectorOpen && path !== null;
  const dialogNote = dialog !== null && dialog.kind !== "create" ? dialog.path : null;

  return (
    <SidebarInset className="h-dvh min-h-0 overflow-hidden overscroll-y-none isolate">
      <div
        ref={measureCompact}
        className="flex min-h-0 min-w-0 flex-1 flex-col bg-background text-foreground"
      >
        <VaultWorkspaceHeader
          vaultTitle={project?.title ?? "Vault"}
          notePath={path}
          saveStatus={saveStatus}
          canWrite={requests.canWrite}
          viewMode={viewMode}
          onViewModeChange={setViewMode}
          compactPane={compact ? compactPane : null}
          onCompactPaneChange={setCompactPane}
          inspectorOpen={inspectorOpen}
          onToggleInspector={() => setInspectorOpen(!inspectorOpen)}
          threads={threads}
          onAskAgent={() => {
            if (path !== null) void askAgent(path);
          }}
          onCopyMention={() => {
            if (path !== null) void copyMention(path);
          }}
          onSave={() => void session?.flush()}
          onRename={() => {
            if (path !== null) setDialog({ kind: "rename", path });
          }}
          onDelete={() => {
            if (path !== null) setDialog({ kind: "delete", path });
          }}
        />

        <div className="flex min-h-0 min-w-0 flex-1">
          {showTree ? (
            <aside
              aria-label="Notes in this vault"
              className="relative flex min-h-0 min-w-0 shrink-0 flex-col border-r border-border/60 data-[compact=true]:flex-1 data-[compact=true]:border-r-0"
              data-compact={compact}
              style={compact ? undefined : { width: `${treeWidth.width}px` }}
            >
              <VaultTreePane
                index={indexData}
                indexError={index.error}
                activePath={path}
                selectedFolder={selectedFolder}
                expanded={expanded}
                requests={requests}
                focusRequest={treeFocus}
                onSetExpanded={setExpanded}
                onExpandFolders={expandAll}
                onCollapseAll={collapseAll}
                onSelectFolder={setPickedFolder}
                onOpenNote={openNote}
                onNewNote={(folder) => setDialog({ kind: "create", folder, name: "" })}
                onRenameNote={(target) => setDialog({ kind: "rename", path: target })}
                onDeleteNote={(target) => setDialog({ kind: "delete", path: target })}
                onCopyMention={(target) => void copyMention(target)}
                onAskAgent={(target) => void askAgent(target)}
              />
              {compact ? null : (
                <RightPanelResizeHandle
                  handlers={treeWidth.handlers}
                  label="Resize the list of notes"
                  className="-right-1 left-auto"
                />
              )}
            </aside>
          ) : null}

          {showNote ? (
            <section aria-label="Note" className="flex min-h-0 min-w-0 flex-1 flex-col">
              {path === null ? (
                <Empty size="compact">
                  <EmptyMedia variant="icon">
                    <LibraryBigIcon />
                  </EmptyMedia>
                  <EmptyHeader>
                    <EmptyTitle>No note open</EmptyTitle>
                    <EmptyDescription>
                      Pick a note from the list, or find one by its title or its text.
                    </EmptyDescription>
                  </EmptyHeader>
                  {requests.canWrite ? (
                    <EmptyContent>
                      <Button
                        size="sm"
                        onClick={() =>
                          setDialog({ kind: "create", folder: selectedFolder, name: "" })
                        }
                      >
                        New note
                      </Button>
                    </EmptyContent>
                  ) : null}
                </Empty>
              ) : (
                <VaultNotePane
                  environmentId={environmentId}
                  root={indexData?.root ?? null}
                  path={path}
                  session={session}
                  snapshot={snapshot}
                  viewMode={viewMode}
                  canWrite={requests.canWrite}
                  notes={notes ?? []}
                  resolver={resolver}
                  reveal={reveal !== null && reveal.path === path ? reveal : null}
                  conflictBusy={conflictBusy}
                  onChooseConflict={(choice) => void chooseConflict(choice)}
                  onFollowLink={followLink}
                  onOpenPreviewLink={openLinkTarget}
                  onToggleTask={(taskLine, completed) => void toggleTask(taskLine, completed)}
                  onCreateMissingNote={() => void createMissingNote()}
                />
              )}
            </section>
          ) : null}

          {showInspector ? (
            <aside
              aria-label="Links and tasks"
              className="relative flex min-h-0 min-w-0 shrink-0 flex-col border-l border-border/60 data-[compact=true]:flex-1 data-[compact=true]:border-l-0"
              data-compact={compact}
              style={compact ? undefined : { width: `${inspectorWidth.width}px` }}
            >
              {compact ? null : (
                <RightPanelResizeHandle
                  handlers={inspectorWidth.handlers}
                  label="Resize links and tasks"
                />
              )}
              {path === null || !ready ? (
                <p className="p-3 text-xs text-muted-foreground">
                  Open a note to see what links to it.
                </p>
              ) : (
                <VaultInspectorPane
                  document={snapshot.document}
                  text={snapshot.text}
                  canWrite={requests.canWrite && snapshot.conflict === null}
                  pendingTaskLine={pendingTaskLine}
                  onOpenNote={openNote}
                  onRevealLine={(target) => openNote(path, target)}
                  onCreateNote={(target) => openLinkTarget({ path: null, target })}
                  onToggleTask={(taskLine, completed) => void toggleTask(taskLine, completed)}
                />
              )}
            </aside>
          ) : null}
        </div>
      </div>

      {dialog?.kind === "create" ? (
        <VaultNoteNameDialog
          heading="New note"
          description="The note is created as a Markdown file in this vault."
          submitLabel="Create"
          initialName={dialog.name}
          initialFolder={dialog.folder}
          onSubmit={submitCreate}
          onClose={() => setDialog(null)}
        />
      ) : null}
      {dialog?.kind === "rename" && dialogNote !== null ? (
        <VaultNoteNameDialog
          heading="Rename or move"
          description="Links to this note in other notes are left as they are."
          submitLabel="Rename"
          initialName={vaultNoteTitle(dialogNote)}
          initialFolder={vaultParentFolder(dialogNote)}
          onSubmit={(input) => submitRename(dialogNote, input)}
          onClose={() => setDialog(null)}
        />
      ) : null}
      {dialog?.kind === "delete" && dialogNote !== null ? (
        <VaultDeleteNoteDialog
          title={vaultNoteTitle(dialogNote)}
          onConfirm={() => confirmDelete(dialogNote)}
          onClose={() => setDialog(null)}
        />
      ) : null}
    </SidebarInset>
  );
}
