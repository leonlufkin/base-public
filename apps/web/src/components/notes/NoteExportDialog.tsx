import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId, NoteId, ProjectId, UnifiedSettings } from "@t3tools/contracts";
import { Link } from "@tanstack/react-router";
import { useId, useMemo, useState } from "react";

import { useEnvironmentSettings } from "~/hooks/useSettings";
import { baseEnvironment } from "~/state/base";
import { useProjects } from "~/state/entities";
import { useEnvironmentQuery } from "~/state/query";
import { useAtomCommand } from "~/state/use-atom-command";

import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import type { NoteEditorController } from "./noteEditorController";
import { noteRequestValue } from "./useNoteEnvironmentIo";

const FOLDERS_SUGGESTED = 500;
const selectVaultProjectIds = (settings: UnifiedSettings) => settings.vaultProjectIds;

/**
 * Writes the open note into a vault as a Markdown file with its pages as
 * images, then offers to open that file. The note is saved first: the
 * environment exports the revision it holds.
 */
export function NoteExportDialog(props: {
  readonly environmentId: EnvironmentId;
  readonly noteId: NoteId;
  readonly controller: NoteEditorController;
  readonly onClose: () => void;
}) {
  const { environmentId, noteId, controller } = props;
  const id = useId();
  const canExport = useAtomValue(baseEnvironment.notes.exportToVault.permissionAtom(environmentId));
  const exportToVault = useAtomCommand(baseEnvironment.notes.exportToVault, {
    reportFailure: false,
  });
  const vaultProjectIds = useEnvironmentSettings(environmentId, selectVaultProjectIds);
  const allProjects = useProjects();
  const vaults = useMemo(
    () =>
      allProjects.filter(
        (project) =>
          project.environmentId === environmentId && vaultProjectIds.includes(project.id),
      ),
    [allProjects, environmentId, vaultProjectIds],
  );
  const [projectId, setProjectId] = useState<ProjectId | null>(null);
  const [folder, setFolder] = useState("");
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [written, setWritten] = useState<{
    readonly projectId: ProjectId;
    readonly path: string;
  } | null>(null);
  const selectedProjectId = projectId ?? vaults[0]?.id ?? null;
  const selectedVault = vaults.find((project) => project.id === selectedProjectId);
  const index = useEnvironmentQuery(
    selectedProjectId === null
      ? null
      : baseEnvironment.vault.index({ environmentId, input: { projectId: selectedProjectId } }),
  );
  const folders = (index.data?.folders ?? []).slice(0, FOLDERS_SUGGESTED);
  const trimmedFolder = folder.trim().replace(/^\/+|\/+$/g, "");

  const submit = async () => {
    if (busy || selectedProjectId === null || !canExport) return;
    setBusy(true);
    setFailure(null);
    setWritten(null);
    try {
      if (!(await controller.flush())) {
        setFailure(
          `The note could not be saved, so it was not exported. ${controller.getSnapshot().save.error ?? ""}`.trim(),
        );
        return;
      }
      const result = noteRequestValue(
        await exportToVault({
          environmentId,
          input: { noteId, projectId: selectedProjectId, folder: trimmedFolder },
        }),
      );
      setWritten({ projectId: selectedProjectId, path: result.path });
    } catch (cause) {
      setFailure(cause instanceof Error ? cause.message : "The environment request failed.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) props.onClose();
      }}
    >
      <DialogPopup className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Export to vault</DialogTitle>
          <DialogDescription>
            Writes the note&rsquo;s typed text and page images into a vault as a Markdown file.
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          {vaults.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              This environment has no vault. Mark a project as a vault in Settings to export notes
              into it.
            </p>
          ) : (
            <div className="flex flex-col gap-4">
              <div className="flex flex-col gap-1.5">
                <Label htmlFor={`${id}-vault`}>Vault</Label>
                <Select
                  value={selectedProjectId ?? ""}
                  disabled={busy}
                  onValueChange={(value) => {
                    const next = vaults.find((project) => project.id === value);
                    if (next !== undefined) setProjectId(next.id);
                  }}
                >
                  <SelectTrigger size="sm" id={`${id}-vault`}>
                    <SelectValue placeholder="Select a vault">{selectedVault?.title}</SelectValue>
                  </SelectTrigger>
                  <SelectPopup>
                    {vaults.map((project) => (
                      <SelectItem key={project.id} value={project.id}>
                        {project.title}
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </Select>
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor={`${id}-folder`}>Folder</Label>
                <Input
                  id={`${id}-folder`}
                  font="mono"
                  list={`${id}-folders`}
                  value={folder}
                  maxLength={400}
                  placeholder="Vault root"
                  spellCheck={false}
                  disabled={busy}
                  onChange={(event) => setFolder(event.target.value)}
                />
                <datalist id={`${id}-folders`}>
                  {folders.map((entry) => (
                    <option key={entry} value={entry} />
                  ))}
                </datalist>
              </div>
              {failure === null ? null : (
                <p role="alert" className="text-sm text-destructive-foreground">
                  {failure}
                </p>
              )}
              {!canExport ? (
                <p className="text-sm text-muted-foreground">
                  This connection may not write files on the environment.
                </p>
              ) : null}
              {written === null ? null : (
                <p role="status" className="text-sm wrap-anywhere">
                  Written to <span className="font-mono">{written.path}</span>.{" "}
                  <Link
                    className="underline underline-offset-4"
                    to="/vault/$environmentId/$projectId"
                    params={{ environmentId, projectId: written.projectId }}
                    search={{ path: written.path }}
                  >
                    Open in vault
                  </Link>
                </p>
              )}
            </div>
          )}
        </DialogPanel>
        <DialogFooter>
          <Button type="button" variant="outline" disabled={busy} onClick={props.onClose}>
            {written === null ? "Cancel" : "Done"}
          </Button>
          <Button
            type="button"
            disabled={busy || selectedProjectId === null || !canExport}
            aria-busy={busy}
            onClick={() => void submit()}
          >
            {busy ? "Exporting…" : "Export"}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
