import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/models";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import {
  AuthOrchestrationOperateScope,
  type EnvironmentId,
  type ProjectId,
  type UnifiedSettings,
} from "@t3tools/contracts";
import { Link } from "@tanstack/react-router";
import type * as Cause from "effect/Cause";
import { CircleAlertIcon } from "lucide-react";
import { useId, useState } from "react";

import { Alert, AlertDescription } from "~/components/ui/alert";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "~/components/ui/alert-dialog";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { Label } from "~/components/ui/label";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "~/components/ui/select";
import { isElectron } from "~/env";
import { useEnvironmentSettings } from "~/hooks/useSettings";
import {
  findProjectByPath,
  inferProjectTitleFromPath,
  isExplicitRelativeProjectPath,
  isUnsupportedWindowsProjectPath,
  resolveProjectPathForDispatch,
} from "~/lib/projectPaths";
import { newProjectId } from "~/lib/utils";
import { readLocalApi } from "~/localApi";
import { waitForProject } from "~/state/entities";
import { projectEnvironment } from "~/state/projects";
import { serverEnvironment } from "~/state/server";
import { useEnvironmentScope } from "~/state/session";
import { useAtomCommand } from "~/state/use-atom-command";

const MAXIMUM_FOLDER_PATH_LENGTH = 1024;
/** Projects offered in the picker; an environment with more names its vault by folder. */
const MAXIMUM_LISTED_PROJECTS = 500;

const selectVaultProjectIds = (settings: UnifiedSettings) => settings.vaultProjectIds;

const failureMessage = (result: { readonly cause: Cause.Cause<unknown> }) => {
  const error = squashAtomCommandFailure(result);
  return error instanceof Error && error.message.trim().length > 0
    ? error.message
    : "The environment refused the change.";
};

/**
 * The vaults of one environment and the ways to change them. A vault is a
 * project the environment's `vaultProjectIds` setting names: marking and
 * unmarking a project changes that setting and nothing on disk.
 */
export function VaultEnvironmentSection(props: {
  readonly environmentId: EnvironmentId;
  /** Shown when more than one environment has a vault surface. */
  readonly label: string | null;
  readonly platform: string;
  /** The environment whose folders this desktop app's folder picker browses. */
  readonly isLocal: boolean;
  readonly projects: ReadonlyArray<EnvironmentProject>;
}) {
  const { environmentId, projects } = props;
  const id = useId();
  const vaultProjectIds = useEnvironmentSettings(environmentId, selectVaultProjectIds);
  const canChangeSettings = useAtomValue(
    serverEnvironment.updateSettings.permissionAtom(environmentId),
  );
  const canAddProjects = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const updateSettings = useAtomCommand(serverEnvironment.updateSettings, {
    label: "save vaults",
    reportFailure: false,
  });
  const createProject = useAtomCommand(projectEnvironment.create, { reportFailure: false });

  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [chosenProjectId, setChosenProjectId] = useState<ProjectId | null>(null);
  const [folder, setFolder] = useState("");
  const [removing, setRemoving] = useState<{
    readonly projectId: ProjectId;
    readonly title: string;
  } | null>(null);

  const candidates = projects
    .filter((project) => !vaultProjectIds.includes(project.id))
    .slice(0, MAXIMUM_LISTED_PROJECTS);
  const chosen = candidates.find((project) => project.id === chosenProjectId) ?? null;
  const canPickFolder = isElectron && props.isLocal;

  const writeVaultProjectIds = async (next: ReadonlyArray<ProjectId>): Promise<boolean> => {
    const result = await updateSettings({
      environmentId,
      input: { patch: { vaultProjectIds: next } },
    });
    if (result._tag === "Failure") {
      setFailure(failureMessage(result));
      return false;
    }
    return true;
  };
  const run = async (task: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    setFailure(null);
    try {
      await task();
    } finally {
      setBusy(false);
    }
  };

  const markProject = (projectId: ProjectId) =>
    run(async () => {
      if (vaultProjectIds.includes(projectId)) return;
      if (await writeVaultProjectIds([...vaultProjectIds, projectId])) setChosenProjectId(null);
    });

  const addFolder = (rawPath: string) =>
    run(async () => {
      const raw = rawPath.trim();
      if (raw.length === 0) return;
      if (raw.length > MAXIMUM_FOLDER_PATH_LENGTH) {
        setFailure("That path is too long.");
        return;
      }
      if (isExplicitRelativeProjectPath(raw)) {
        setFailure("Enter the folder's full path on this environment.");
        return;
      }
      if (isUnsupportedWindowsProjectPath(raw, props.platform)) {
        setFailure("Windows-style paths are only supported on Windows.");
        return;
      }
      const workspaceRoot = resolveProjectPathForDispatch(raw, null);
      let projectId = findProjectByPath(projects, workspaceRoot)?.id ?? null;
      if (projectId === null) {
        projectId = newProjectId();
        const created = await createProject({
          environmentId,
          input: {
            projectId,
            title: inferProjectTitleFromPath(workspaceRoot),
            workspaceRoot,
            // A vault is somewhere the owner's notes already are; a mistyped path must not make one.
            createWorkspaceRootIfMissing: false,
            defaultModelSelection: null,
          },
        });
        if (created._tag === "Failure") {
          setFailure(failureMessage(created));
          return;
        }
        // The setting names the project, so the project has to be known here first.
        await waitForProject({ environmentId, projectId }).catch(() => undefined);
      }
      if (vaultProjectIds.includes(projectId)) {
        setFolder("");
        return;
      }
      if (await writeVaultProjectIds([...vaultProjectIds, projectId])) setFolder("");
    });

  const browse = async () => {
    const picked = await readLocalApi()
      ?.dialogs.pickFolder()
      .catch(() => null);
    if (typeof picked === "string" && picked.length > 0) await addFolder(picked);
  };

  return (
    <section className="flex flex-col gap-3" aria-label={props.label ?? "Vaults"}>
      {props.label === null ? null : (
        <h2 className="text-sm font-medium text-foreground">{props.label.slice(0, 120)}</h2>
      )}

      {vaultProjectIds.length === 0 ? (
        <p className="text-sm text-muted-foreground">No project is marked as a vault here yet.</p>
      ) : (
        <ul className="flex flex-col divide-y divide-border/60 rounded-lg border border-border/60">
          {vaultProjectIds.map((projectId) => {
            const project = projects.find((candidate) => candidate.id === projectId);
            const title = project?.title ?? "A project that no longer exists";
            return (
              <li key={projectId} className="flex min-w-0 items-center gap-3 px-3 py-2">
                <div className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate text-sm font-medium text-foreground">
                    {title.slice(0, 200)}
                  </span>
                  {project === undefined ? null : (
                    <span className="truncate font-mono text-xs text-muted-foreground">
                      {project.workspaceRoot}
                    </span>
                  )}
                </div>
                {project === undefined ? null : (
                  <Button
                    size="sm"
                    render={
                      <Link
                        to="/vault/$environmentId/$projectId"
                        params={{ environmentId, projectId }}
                      />
                    }
                  >
                    Open
                  </Button>
                )}
                {canChangeSettings ? (
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={busy}
                    onClick={() => setRemoving({ projectId, title })}
                  >
                    Remove
                  </Button>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}

      {failure === null ? null : (
        <Alert variant="error">
          <CircleAlertIcon />
          <AlertDescription>{failure}</AlertDescription>
        </Alert>
      )}

      {!canChangeSettings ? (
        <p className="text-xs text-muted-foreground">
          This connection cannot change which projects are vaults.
        </p>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2">
          <form
            className="flex min-w-0 flex-col gap-1.5"
            onSubmit={(event) => {
              event.preventDefault();
              if (chosen !== null) void markProject(chosen.id);
            }}
          >
            <Label htmlFor={`${id}-project`}>Use an existing project</Label>
            <div className="flex min-w-0 items-center gap-2">
              <Select
                value={chosen?.id ?? null}
                disabled={candidates.length === 0}
                onValueChange={(value) =>
                  setChosenProjectId(
                    candidates.find((candidate) => candidate.id === value)?.id ?? null,
                  )
                }
              >
                <SelectTrigger id={`${id}-project`} className="min-w-0 flex-1">
                  <SelectValue>
                    {chosen?.title.slice(0, 80) ??
                      (candidates.length === 0 ? "No other projects" : "Choose a project")}
                  </SelectValue>
                </SelectTrigger>
                <SelectPopup>
                  {candidates.map((project) => (
                    <SelectItem key={project.id} value={project.id}>
                      {project.title.slice(0, 80)}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
              <Button type="submit" variant="outline" disabled={busy || chosen === null}>
                Mark as vault
              </Button>
            </div>
          </form>

          {canAddProjects ? (
            <form
              className="flex min-w-0 flex-col gap-1.5"
              onSubmit={(event) => {
                event.preventDefault();
                void addFolder(folder);
              }}
            >
              <Label htmlFor={`${id}-folder`}>Add a folder</Label>
              <div className="flex min-w-0 items-center gap-2">
                <Input
                  id={`${id}-folder`}
                  font="mono"
                  className="min-w-0 flex-1"
                  value={folder}
                  maxLength={MAXIMUM_FOLDER_PATH_LENGTH}
                  placeholder="/Users/me/Notes"
                  spellCheck={false}
                  autoCapitalize="off"
                  autoComplete="off"
                  onChange={(event) => setFolder(event.target.value)}
                />
                {canPickFolder ? (
                  <Button
                    type="button"
                    variant="outline"
                    disabled={busy}
                    onClick={() => void browse()}
                  >
                    Browse…
                  </Button>
                ) : null}
                <Button
                  type="submit"
                  variant="outline"
                  disabled={busy || folder.trim().length === 0}
                >
                  Add
                </Button>
              </div>
              <p className="text-xs text-muted-foreground">
                The folder becomes a project and is marked as a vault. Its files are not changed.
              </p>
            </form>
          ) : null}
        </div>
      )}

      <AlertDialog
        open={removing !== null}
        onOpenChange={(open) => {
          if (!open) setRemoving(null);
        }}
      >
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>
              Stop using “{removing?.title.slice(0, 120)}” as a vault?
            </AlertDialogTitle>
            <AlertDialogDescription>
              The project, its threads and every file in it stay as they are. You can mark it as a
              vault again at any time.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose render={<Button variant="outline" />}>Cancel</AlertDialogClose>
            <Button
              disabled={busy}
              onClick={() => {
                const target = removing;
                setRemoving(null);
                if (target === null) return;
                void run(async () => {
                  await writeVaultProjectIds(
                    vaultProjectIds.filter((projectId) => projectId !== target.projectId),
                  );
                });
              }}
            >
              Remove from vaults
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </section>
  );
}
