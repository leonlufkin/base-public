import { useAtomValue } from "@effect/atom-react";
import { EnvironmentId, NoteId } from "@t3tools/contracts";
import { Link, useNavigate } from "@tanstack/react-router";
import * as Schema from "effect/Schema";
import { ChevronLeftIcon, FileUpIcon, PanelRightIcon, SendIcon } from "lucide-react";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";

import { isElectron } from "~/env";
import { useLocalStorage } from "~/hooks/useLocalStorage";
import { randomUUID } from "~/lib/utils";
import { baseEnvironment } from "~/state/base";
import { useBaseSurfaceEnvironmentIds } from "~/state/baseSurfaces";
import { useEnvironmentQuery } from "~/state/query";

import { WorkspacePageHeader } from "../WorkspacePageHeader";
import { Button } from "../ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "../ui/empty";
import { Input } from "../ui/input";
import { SidebarInset } from "../ui/sidebar";
import { Spinner } from "../ui/spinner";
import { toastManager } from "../ui/toast";
import { Toggle } from "../ui/toggle";
import { NoteCanvas, type NoteCanvasHandle } from "./NoteCanvas";
import { DeletedNoteDialog, NoteSaveStatus } from "./NoteEditorChrome";
import { NoteExportDialog } from "./NoteExportDialog";
import { NoteHandoffDialog } from "./NoteHandoffDialog";
import { NotePageMenu } from "./NotePageMenu";
import { NoteTextPane } from "./NoteTextPane";
import { NoteToolbar } from "./NoteToolbar";
import { NoteEditorController, type NoteEditorNotice } from "./noteEditorController";
import { NOTE_ZOOM_STEP, type NotePoint } from "./noteLayout";
import { noteSaveHasUnsavedEdits } from "./noteSaveMachine";
import { inkColorFromHex, useNoteToolSettings, type NoteTool } from "./noteTools";
import { unsavedInkStore } from "./unsavedInkDatabase";
import { useNoteEnvironmentIo } from "./useNoteEnvironmentIo";

const NOTE_TEXT_PANE_OPEN_STORAGE_KEY = "t3code:base-notes:text-pane-open:v1";
const PICTURE_TYPES = "image/png,image/jpeg,image/heic,image/heif,.heic,.heif";
const TOOL_KEYS: Record<string, NoteTool> = {
  p: "pen",
  n: "pencil",
  h: "marker",
  e: "eraser",
  l: "lasso",
};
const isNoteId = Schema.is(NoteId);

/** Whether a key or clipboard event belongs to a control that handles it itself. */
function belongsToControl(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLElement &&
    (target.isContentEditable ||
      target.closest(
        "input, textarea, select, [role=dialog], [role=alertdialog], [role=menu], [role=listbox]",
      ) !== null)
  );
}

function EditorShell(props: { readonly bar?: ReactNode; readonly children: ReactNode }) {
  return (
    <SidebarInset className="isolate h-dvh min-h-0 overflow-hidden overscroll-y-none">
      <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-background text-foreground">
        <WorkspacePageHeader electron={isElectron} className="h-auto min-w-0 gap-2 py-1.5">
          <Button
            aria-label="Back to notes"
            title="Back to notes"
            size="icon-sm"
            variant="ghost"
            render={<Link to="/notes" />}
          >
            <ChevronLeftIcon />
          </Button>
          {props.bar}
        </WorkspacePageHeader>
        {props.children}
      </div>
    </SidebarInset>
  );
}

function EditorNotice(props: {
  readonly title: string;
  readonly description: string;
  readonly children?: ReactNode;
}) {
  return (
    <Empty>
      <EmptyHeader>
        <EmptyTitle>{props.title}</EmptyTitle>
        <EmptyDescription>{props.description}</EmptyDescription>
      </EmptyHeader>
      {props.children}
    </Empty>
  );
}

function tellOwner(notice: NoteEditorNotice, openNote: (noteId: NoteId) => void): void {
  switch (notice.type) {
    case "restored":
      toastManager.add({
        type: "info",
        title: "Unsaved handwriting restored",
        description: `Ink on ${notice.pages === 1 ? "one page" : `${notice.pages} pages`} from your last session was put back and is being saved.`,
      });
      return;
    case "conflict":
      toastManager.add({
        type: "warning",
        title: "This note changed on another device",
        description: `Your edit was kept as “${notice.copyTitle}”. You are now on the other version.`,
        timeout: 0,
        actionProps: { children: "Open my copy", onClick: () => openNote(notice.copyId) },
      });
      return;
    case "blobs-unresolved":
      toastManager.add({
        type: "warning",
        title: "Part of this note is still missing",
        description: `The environment lacks ${notice.count === 1 ? "one file" : `${notice.count} files`} this device cannot supply. Open the note on the device that wrote it so it can finish uploading.`,
      });
      return;
    case "ink-limit":
      toastManager.add({
        type: "error",
        title: "This page is full",
        description: "A page cannot hold more strokes. Continue on a new page.",
      });
  }
}

/** The open note: top bar, tool row, pages, and the typed text beside them. */
function NoteEditor(props: {
  readonly environmentId: EnvironmentId;
  readonly noteId: NoteId;
  readonly controller: NoteEditorController;
  readonly canWrite: boolean;
}) {
  const { environmentId, noteId, controller, canWrite } = props;
  const navigate = useNavigate();
  const snapshot = useSyncExternalStore(controller.subscribe, controller.getSnapshot);
  const [tools, setTools] = useNoteToolSettings();
  const [textOpen, setTextOpen] = useLocalStorage(
    NOTE_TEXT_PANE_OPEN_STORAGE_KEY,
    false,
    Schema.Boolean,
  );
  const [view, setView] = useState({ zoom: 1, pageIndex: 0 });
  const [dialog, setDialog] = useState<"handoff" | "export" | null>(null);
  const canvasRef = useRef<NoteCanvasHandle>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const list = useEnvironmentQuery(baseEnvironment.notes.list({ environmentId, input: {} }));

  const doc = snapshot.history.present;
  const ready = snapshot.load.status === "ready";
  const editable = ready && !snapshot.readOnly && snapshot.save.phase !== "deleted";
  const currentPage = doc[Math.min(view.pageIndex, doc.length - 1)] ?? null;
  const hasUnsavedEdits = !snapshot.readOnly && noteSaveHasUnsavedEdits(snapshot.save);

  useEffect(() => controller.setReadOnly(!canWrite), [controller, canWrite]);

  const listedNotes = list.data?.notes;
  useEffect(() => {
    if (listedNotes === undefined) return;
    controller.observeListedRevision(
      listedNotes.find((note) => note.id === noteId)?.revision ?? null,
    );
  }, [controller, listedNotes, noteId]);

  const addPictures = useCallback(
    async (pageId: string, files: ReadonlyArray<File>, point?: NotePoint) => {
      let offset = 0;
      for (const file of files) {
        const refusal = await controller.addPicture(
          pageId,
          file,
          point === undefined ? undefined : { x: point.x + offset, y: point.y + offset },
        );
        offset += 16;
        if (refusal === null) continue;
        toastManager.add({ type: "error", title: "Picture not added", description: refusal });
        return;
      }
    },
    [controller],
  );

  // Save when the owner looks away, and try again as soon as the network is back.
  useEffect(() => {
    const abort = new AbortController();
    const options = { signal: abort.signal };
    const save = () => void controller.flush();
    window.addEventListener("blur", save, options);
    window.addEventListener("pagehide", save, options);
    document.addEventListener(
      "visibilitychange",
      () => {
        if (document.visibilityState === "hidden") save();
      },
      options,
    );
    window.addEventListener("online", () => controller.online(), options);
    return () => abort.abort();
  }, [controller]);

  // Closing the tab with edits the environment has not taken asks first.
  useEffect(() => {
    if (!hasUnsavedEdits) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [hasUnsavedEdits]);

  useEffect(() => {
    const abort = new AbortController();
    const options = { signal: abort.signal };
    window.addEventListener(
      "keydown",
      (event) => {
        if (event.defaultPrevented || belongsToControl(event.target)) return;
        const key = event.key.toLowerCase();
        if (event.metaKey || event.ctrlKey) {
          if (key === "z" || key === "y") {
            event.preventDefault();
            if (key === "y" || event.shiftKey) controller.redo();
            else controller.undo();
          } else if (key === "d") {
            event.preventDefault();
            controller.duplicateSelection();
          }
          return;
        }
        if (event.altKey) return;
        const tool = TOOL_KEYS[key];
        if (tool !== undefined) {
          setTools((settings) => ({ ...settings, tool }));
        } else if (key === "delete" || key === "backspace") {
          if (controller.getSnapshot().selection === null) return;
          event.preventDefault();
          controller.deleteSelection();
        } else if (key === "escape") {
          controller.select(null);
        } else if (key === "+" || key === "=") {
          canvasRef.current?.zoomBy(NOTE_ZOOM_STEP);
        } else if (key === "-" || key === "_") {
          canvasRef.current?.zoomBy(1 / NOTE_ZOOM_STEP);
        } else if (key === "0") {
          canvasRef.current?.fitWidth();
        }
      },
      options,
    );
    window.addEventListener(
      "copy",
      (event) => {
        if (!belongsToControl(event.target) && controller.copySelection()) event.preventDefault();
      },
      options,
    );
    window.addEventListener(
      "cut",
      (event) => {
        if (!belongsToControl(event.target) && controller.cutSelection()) event.preventDefault();
      },
      options,
    );
    window.addEventListener(
      "paste",
      (event) => {
        if (belongsToControl(event.target) || !controller.editable) return;
        const center = canvasRef.current?.viewportCenter() ?? null;
        if (center === null) return;
        const pictures = Array.from(event.clipboardData?.files ?? []).filter((file) =>
          file.type.startsWith("image/"),
        );
        event.preventDefault();
        if (pictures.length > 0) void addPictures(center.pageId, pictures, center.point);
        else controller.paste(center.pageId);
      },
      options,
    );
    return () => abort.abort();
  }, [controller, setTools, addPictures]);

  const openNote = (id: NoteId) =>
    navigate({ to: "/notes/$environmentId/$noteId", params: { environmentId, noteId: id } });

  const bar = (
    <>
      <div className="w-64 min-w-24 shrink">
        <Input
          aria-label="Note title"
          size="sm"
          placeholder="Untitled note"
          value={snapshot.title}
          maxLength={240}
          readOnly={!editable}
          disabled={!ready}
          onChange={(event) => controller.setTitle(event.target.value)}
        />
      </div>
      {ready ? (
        <NoteSaveStatus
          save={snapshot.save}
          readOnly={snapshot.readOnly}
          onSaveNow={() => void controller.flush()}
        />
      ) : null}
      <div className="ms-auto flex shrink-0 items-center gap-1">
        <Toggle
          aria-label="Typed text"
          title="Typed text"
          size="sm"
          pressed={textOpen}
          onPressedChange={setTextOpen}
        >
          <PanelRightIcon />
        </Toggle>
        <Button size="sm" variant="outline" disabled={!ready} onClick={() => setDialog("handoff")}>
          <SendIcon />
          Hand off
        </Button>
        <Button size="sm" variant="outline" disabled={!ready} onClick={() => setDialog("export")}>
          <FileUpIcon />
          Export to vault
        </Button>
      </div>
    </>
  );

  if (snapshot.load.status === "loading") {
    return (
      <EditorShell bar={bar}>
        <div className="flex flex-1 items-center justify-center">
          <Spinner size="lg" aria-label="Loading note" />
        </div>
      </EditorShell>
    );
  }
  if (snapshot.load.status === "missing") {
    return (
      <EditorShell>
        <EditorNotice
          title="This note no longer exists"
          description="It was deleted on this environment, or the link points at another one."
        >
          <Button size="sm" variant="outline" render={<Link to="/notes" />}>
            All notes
          </Button>
        </EditorNotice>
      </EditorShell>
    );
  }
  if (snapshot.load.status === "failed") {
    return (
      <EditorShell>
        <EditorNotice title="The note could not be loaded" description={snapshot.load.message}>
          <Button size="sm" variant="outline" onClick={() => void controller.load()}>
            Try again
          </Button>
        </EditorNotice>
      </EditorShell>
    );
  }

  return (
    <EditorShell bar={bar}>
      <NoteToolbar
        tools={tools}
        onToolsChange={setTools}
        editable={editable}
        selection={snapshot.selection}
        canPaste={snapshot.canPaste}
        canUndo={snapshot.history.past.length > 0}
        canRedo={snapshot.history.future.length > 0}
        zoom={view.zoom}
        onUndo={() => controller.undo()}
        onRedo={() => controller.redo()}
        onCopy={() => controller.copySelection()}
        onPaste={() => {
          const center = canvasRef.current?.viewportCenter() ?? null;
          if (center !== null) controller.paste(center.pageId);
        }}
        onDuplicate={() => controller.duplicateSelection()}
        onDelete={() => controller.deleteSelection()}
        onRecolor={(color) => controller.recolorSelection(inkColorFromHex(color))}
        onZoomIn={() => canvasRef.current?.zoomBy(NOTE_ZOOM_STEP)}
        onZoomOut={() => canvasRef.current?.zoomBy(1 / NOTE_ZOOM_STEP)}
        onFitWidth={() => canvasRef.current?.fitWidth()}
      >
        <NotePageMenu
          page={currentPage}
          pageIndex={Math.min(view.pageIndex, Math.max(0, doc.length - 1))}
          pageCount={doc.length}
          editable={editable}
          canAddPage={controller.canAddPage()}
          onAddPage={() => {
            const added = controller.addPageAfter(currentPage?.id ?? null);
            if (added !== null) canvasRef.current?.scrollToPage(added);
          }}
          onDuplicatePage={() => {
            if (currentPage !== null) controller.duplicatePage(currentPage.id);
          }}
          onMovePage={(offset) => {
            if (currentPage === null) return;
            controller.movePage(currentPage.id, offset);
            canvasRef.current?.scrollToPage(currentPage.id);
          }}
          onDeletePage={() => {
            if (currentPage !== null) controller.deletePage(currentPage.id);
          }}
          onPaperChange={(paper) => {
            if (currentPage !== null) controller.setPaper(currentPage.id, paper);
          }}
          onAddPicture={() => fileInputRef.current?.click()}
        />
      </NoteToolbar>
      {snapshot.readOnly ? (
        <p
          role="status"
          className="shrink-0 border-b border-border/60 bg-muted/40 px-3 py-1.5 text-xs text-muted-foreground"
        >
          This note is read-only: this connection may not change files on the environment. Ask its
          owner for write access to edit notes here.
        </p>
      ) : null}
      <div className="flex min-h-0 min-w-0 flex-1">
        <NoteCanvas
          controller={controller}
          doc={doc}
          selection={snapshot.selection}
          tools={tools}
          editable={editable}
          handleRef={canvasRef}
          onViewChange={setView}
          onDropFiles={(pageId, files, point) => void addPictures(pageId, files, point)}
        />
        {textOpen ? (
          <NoteTextPane
            environmentId={environmentId}
            text={snapshot.text}
            readOnly={!editable}
            onChange={(text) => controller.setText(text)}
          />
        ) : null}
      </div>
      {/* The browser's file dialog, opened from the page menu; it shows nothing itself. */}
      <input
        ref={fileInputRef}
        type="file"
        accept={PICTURE_TYPES}
        multiple
        hidden
        onChange={(event) => {
          const files = Array.from(event.currentTarget.files ?? []);
          event.currentTarget.value = "";
          const center = canvasRef.current?.viewportCenter() ?? null;
          if (center !== null && files.length > 0) {
            void addPictures(center.pageId, files, center.point);
          }
        }}
      />
      {dialog === "handoff" ? (
        <NoteHandoffDialog
          environmentId={environmentId}
          noteId={noteId}
          controller={controller}
          onClose={() => setDialog(null)}
        />
      ) : null}
      {dialog === "export" ? (
        <NoteExportDialog
          environmentId={environmentId}
          noteId={noteId}
          controller={controller}
          onClose={() => setDialog(null)}
        />
      ) : null}
      {snapshot.save.phase === "deleted" ? (
        <DeletedNoteDialog
          onKeep={async () => {
            await openNote(await controller.keepAsNewNote());
          }}
          onDiscard={async () => {
            await controller.discardLocalEdit();
            await navigate({ to: "/notes" });
          }}
        />
      ) : null}
    </EditorShell>
  );
}

/** Opens one note of one environment for the life of the route. */
function NoteEditorSession(props: {
  readonly environmentId: EnvironmentId;
  readonly noteId: NoteId;
}) {
  const { environmentId, noteId } = props;
  const navigate = useNavigate();
  const canWrite = useAtomValue(baseEnvironment.notes.put.permissionAtom(environmentId));
  const io = useNoteEnvironmentIo(environmentId, canWrite);
  const [controller, setController] = useState<NoteEditorController | null>(null);
  const openNote = useRef<(id: NoteId) => void>(() => {});
  useEffect(() => {
    openNote.current = (id) =>
      void navigate({ to: "/notes/$environmentId/$noteId", params: { environmentId, noteId: id } });
  });

  // The controller is made in an effect so that leaving the route, which
  // saves and releases it, is paired with exactly one opening.
  useEffect(() => {
    const opened = new NoteEditorController({
      environmentId,
      noteId,
      io,
      unsavedInk: unsavedInkStore,
      mintId: randomUUID,
      onNotice: (notice) => tellOwner(notice, (id) => openNote.current(id)),
    });
    setController(opened);
    void opened.load();
    return () => opened.dispose();
  }, [environmentId, noteId, io]);

  if (
    controller === null ||
    controller.noteId !== noteId ||
    controller.environmentId !== environmentId
  ) {
    return (
      <EditorShell>
        <div className="flex flex-1 items-center justify-center">
          <Spinner size="lg" aria-label="Loading note" />
        </div>
      </EditorShell>
    );
  }
  return (
    <NoteEditor
      key={`${environmentId}\n${noteId}`}
      environmentId={environmentId}
      noteId={noteId}
      controller={controller}
      canWrite={canWrite}
    />
  );
}

/** The note editor route: checks what the address names before anything is asked of an environment. */
export function NoteEditorPage(props: { readonly environmentId: string; readonly noteId: string }) {
  const environmentIds = useBaseSurfaceEnvironmentIds("notes");
  const environmentId = environmentIds.find((id) => id === props.environmentId);
  if (!isNoteId(props.noteId)) {
    return (
      <EditorShell>
        <EditorNotice
          title="This is not a note"
          description="The address does not name a note. Open one from the notes page."
        />
      </EditorShell>
    );
  }
  if (environmentId === undefined) {
    return (
      <EditorShell>
        <EditorNotice
          title="This note’s environment is not connected"
          description="Its notes appear once the environment is connected and offers notes."
        />
      </EditorShell>
    );
  }
  return <NoteEditorSession environmentId={environmentId} noteId={props.noteId} />;
}
