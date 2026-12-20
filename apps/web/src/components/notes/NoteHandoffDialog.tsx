import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  NoteHandoffId,
  ThreadId,
  type EnvironmentId,
  type ModelSelection,
  type NoteHandoff,
  type NoteId,
  type NotesHandoffTarget,
  type ProjectId,
} from "@t3tools/contracts";
import { Link } from "@tanstack/react-router";
import { useId, useMemo, useState } from "react";

import { useNowMinute } from "~/hooks/useNowMinute";
import { useEnvironmentSettings } from "~/hooks/useSettings";
import { cn, randomUUID } from "~/lib/utils";
import { getCustomModelOptionsByInstance } from "~/modelSelection";
import {
  applyProviderInstanceSettings,
  deriveProviderInstanceEntries,
  sortProviderInstanceEntries,
} from "~/providerInstances";
import { baseEnvironment } from "~/state/base";
import { useProjects, useThreadShells } from "~/state/entities";
import { useEnvironmentQuery } from "~/state/query";
import { EMPTY_SERVER_PROVIDERS, serverEnvironment } from "~/state/server";
import { useAtomCommand } from "~/state/use-atom-command";
import { buildThreadRouteParams } from "~/threadRoutes";
import { formatRelativeTimeLabel } from "~/timestampFormat";

import { ProviderModelPicker } from "../chat/ProviderModelPicker";
import { scheduledTaskDefaultModel } from "../settings/scheduledTasksSettings.logic";
import { SETTINGS_PICKER_TRIGGER_CLASSNAME } from "../settings/settingsLayout";
import { Badge } from "../ui/badge";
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
import { Switch } from "../ui/switch";
import { Textarea } from "../ui/textarea";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import type { NoteEditorController } from "./noteEditorController";
import {
  filterHandoffThreads,
  handoffInstructionProblem,
  sendNoteHandoff,
} from "./noteHandoff.logic";
import { noteRequestValue } from "./useNoteEnvironmentIo";

const THREADS_SHOWN = 40;
const TITLE_CHARACTERS = 160;

function shortened(text: string): string {
  return Array.from(text).slice(0, TITLE_CHARACTERS).join("");
}

/** The model a new thread starts with, chosen with the app's own picker. */
function HandoffModelField(props: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId | null;
  readonly value: ModelSelection | null;
  readonly disabled: boolean;
  readonly onChange: (selection: ModelSelection) => void;
}) {
  const settings = useEnvironmentSettings(props.environmentId);
  const providers =
    useAtomValue(serverEnvironment.providersValueAtom(props.environmentId)) ??
    EMPTY_SERVER_PROVIDERS;
  const projects = useProjects();
  const project =
    projects.find(
      (entry) => entry.environmentId === props.environmentId && entry.id === props.projectId,
    ) ?? null;
  const instanceEntries = useMemo(
    () =>
      sortProviderInstanceEntries(
        applyProviderInstanceSettings(
          deriveProviderInstanceEntries(providers),
          settings,
          props.projectId,
        ),
      ),
    [providers, settings, props.projectId],
  );
  const selection =
    props.value !== null &&
    instanceEntries.some((entry) => entry.instanceId === props.value?.instanceId && entry.enabled)
      ? props.value
      : scheduledTaskDefaultModel(settings, project, instanceEntries);
  const modelOptionsByInstance = useMemo(
    () =>
      getCustomModelOptionsByInstance(
        settings,
        providers,
        selection?.instanceId ?? null,
        selection?.model ?? null,
      ),
    [settings, providers, selection?.instanceId, selection?.model],
  );
  const firstInstance = instanceEntries[0];
  if (selection === null && firstInstance === undefined) {
    return (
      <p className="text-sm text-muted-foreground">
        This environment has no provider to choose a model from.
      </p>
    );
  }
  return (
    <ProviderModelPicker
      disabled={props.disabled}
      activeInstanceId={selection?.instanceId ?? firstInstance!.instanceId}
      model={selection?.model ?? ""}
      lockedProvider={null}
      instanceEntries={instanceEntries}
      modelOptionsByInstance={modelOptionsByInstance}
      isComposerOwned={false}
      triggerClassName={SETTINGS_PICKER_TRIGGER_CLASSNAME}
      onInstanceModelChange={(instanceId, model) => props.onChange({ instanceId, model })}
    />
  );
}

function HandoffRow(props: {
  readonly environmentId: EnvironmentId;
  readonly handoff: NoteHandoff;
}) {
  const { handoff } = props;
  return (
    <li className="flex min-w-0 items-center gap-2 text-sm">
      <Badge size="sm" variant={handoff.state === "sent" ? "success" : "error"}>
        {handoff.state === "sent" ? "Sent" : "Failed"}
      </Badge>
      {handoff.session.length > 0 ? (
        <Link
          className="min-w-0 truncate underline-offset-4 hover:underline"
          to="/$environmentId/$threadId"
          params={buildThreadRouteParams(
            scopeThreadRef(props.environmentId, ThreadId.make(handoff.session)),
          )}
        >
          {shortened(handoff.sessionName) || "Open thread"}
        </Link>
      ) : (
        <span className="min-w-0 truncate text-muted-foreground">
          {shortened(handoff.error) || "No thread was reached"}
        </span>
      )}
      <span className="ms-auto shrink-0 text-xs text-muted-foreground tabular-nums">
        revision {handoff.revision} · {formatRelativeTimeLabel(handoff.created)}
      </span>
    </li>
  );
}

/**
 * Hands the open note to an agent: an instruction, and the thread that
 * receives it. The note is saved first, so the agent reads what is on screen.
 */
export function NoteHandoffDialog(props: {
  readonly environmentId: EnvironmentId;
  readonly noteId: NoteId;
  readonly controller: NoteEditorController;
  readonly onClose: () => void;
}) {
  const { environmentId, noteId, controller } = props;
  const id = useId();
  useNowMinute();
  const canHandoff = useAtomValue(baseEnvironment.notes.handoff.permissionAtom(environmentId));
  const handoffNote = useAtomCommand(baseEnvironment.notes.handoff, { reportFailure: false });
  const history = useEnvironmentQuery(
    baseEnvironment.notes.handoffs({ environmentId, input: { noteId } }),
  );
  const allThreads = useThreadShells();
  const allProjects = useProjects();
  const projects = useMemo(
    () => allProjects.filter((project) => project.environmentId === environmentId),
    [allProjects, environmentId],
  );
  const threads = useMemo(() => {
    const titles = new Map(projects.map((project) => [project.id, project.title]));
    return allThreads
      .filter(
        (thread) =>
          thread.environmentId === environmentId &&
          thread.archivedAt === null &&
          thread.deletedAt === null,
      )
      .map((thread) => ({
        id: thread.id,
        title: thread.title,
        updatedAt: thread.updatedAt,
        projectTitle: titles.get(thread.projectId) ?? "",
      }));
  }, [allThreads, environmentId, projects]);

  const [instruction, setInstruction] = useState("");
  const [targetKind, setTargetKind] = useState<"thread" | "new-thread">(
    threads.length > 0 ? "thread" : "new-thread",
  );
  const [threadQuery, setThreadQuery] = useState("");
  const [threadId, setThreadId] = useState<ThreadId | null>(null);
  const [projectId, setProjectId] = useState<ProjectId | null>(null);
  const [threadTitle, setThreadTitle] = useState("");
  const [chooseModel, setChooseModel] = useState(false);
  const [model, setModel] = useState<ModelSelection | null>(null);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [sent, setSent] = useState<NoteHandoff | null>(null);

  const shownThreads = filterHandoffThreads(threads, threadQuery, THREADS_SHOWN);
  const selectedProjectId = projectId ?? projects[0]?.id ?? null;
  const selectedProject = projects.find((project) => project.id === selectedProjectId);
  const instructionProblem = handoffInstructionProblem(instruction);
  const target: NotesHandoffTarget | null =
    targetKind === "thread"
      ? threadId === null
        ? null
        : { type: "thread", threadId }
      : selectedProjectId === null
        ? null
        : {
            type: "new-thread",
            projectId: selectedProjectId,
            title: threadTitle.trim(),
            ...(chooseModel && model !== null ? { modelSelection: model } : {}),
          };

  const submit = async () => {
    if (busy || target === null || instructionProblem !== null || !canHandoff) return;
    setBusy(true);
    setFailure(null);
    try {
      const saved = await controller.flush();
      const revision = controller.getSnapshot().note?.revision;
      if (!saved || revision === undefined) {
        setFailure(
          `The note could not be saved, so it was not handed off. ${controller.getSnapshot().save.error ?? ""}`.trim(),
        );
        return;
      }
      // One id for every attempt: the environment records a handoff once however often it is asked.
      const handoffId = NoteHandoffId.make(randomUUID());
      const attempt = await sendNoteHandoff({
        revision,
        send: async (current) =>
          noteRequestValue(
            await handoffNote({
              environmentId,
              input: { noteId, handoffId, revision: current, instruction, target },
            }),
          ),
        supplyMissing: async (missing) =>
          (await controller.supplyMissing(missing))
            ? (controller.getSnapshot().note?.revision ?? null)
            : null,
        reconcile: () => controller.reconcile(),
      });
      history.refresh();
      if (attempt.type === "refused") setFailure(attempt.message);
      else setSent(attempt.handoff);
    } catch (cause) {
      setFailure(cause instanceof Error ? cause.message : "The environment request failed.");
    } finally {
      setBusy(false);
    }
  };

  const pastHandoffs = (history.data?.handoffs ?? []).slice(0, 20);
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) props.onClose();
      }}
    >
      <DialogPopup className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>Hand off to an agent</DialogTitle>
          <DialogDescription>
            The agent receives the note&rsquo;s typed text and an image of every page, with your
            instruction.
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div className="flex flex-col gap-4">
            {sent === null ? null : (
              <div
                role="status"
                className="flex flex-col gap-1 rounded-lg border border-border/60 bg-muted/40 p-3"
              >
                <p className="text-sm font-medium">
                  {sent.state === "sent"
                    ? "The note was handed off."
                    : "The handoff was recorded, but the agent was not reached."}
                </p>
                {sent.state === "failed" && sent.error.length > 0 ? (
                  <p className="text-sm text-destructive-foreground">{shortened(sent.error)}</p>
                ) : null}
                <ul>
                  <HandoffRow environmentId={environmentId} handoff={sent} />
                </ul>
              </div>
            )}
            <div className="flex flex-col gap-1.5">
              <Label htmlFor={`${id}-instruction`}>Instruction</Label>
              <Textarea
                id={`${id}-instruction`}
                autoFocus
                className="max-h-48 overflow-y-auto"
                placeholder="What should the agent do with this note?"
                value={instruction}
                disabled={busy}
                onChange={(event) => setInstruction(event.target.value)}
              />
            </div>
            <div className="flex flex-col gap-2">
              <div className="flex items-center justify-between gap-2">
                <Label>Send to</Label>
                <ToggleGroup
                  aria-label="Handoff target"
                  value={[targetKind]}
                  disabled={busy}
                  onValueChange={(values) => {
                    if (values[0] === "thread" || values[0] === "new-thread") {
                      setTargetKind(values[0]);
                    }
                  }}
                >
                  <Toggle value="thread">Existing thread</Toggle>
                  <Toggle value="new-thread">New thread</Toggle>
                </ToggleGroup>
              </div>
              {targetKind === "thread" ? (
                <>
                  <Input
                    type="search"
                    size="sm"
                    aria-label="Search threads"
                    placeholder="Search threads"
                    value={threadQuery}
                    disabled={busy}
                    onChange={(event) => setThreadQuery(event.target.value)}
                  />
                  <ul
                    role="listbox"
                    aria-label="Threads"
                    className="max-h-48 overflow-y-auto rounded-lg border border-border/60 p-1"
                  >
                    {shownThreads.length === 0 ? (
                      <li className="px-2 py-1.5 text-sm text-muted-foreground">
                        {threads.length === 0
                          ? "This environment has no threads yet."
                          : "No thread matches."}
                      </li>
                    ) : (
                      shownThreads.map((thread) => (
                        <li key={thread.id} role="option" aria-selected={thread.id === threadId}>
                          {/* A row of a list, selected like an option: not a `Button`. */}
                          <button
                            type="button"
                            disabled={busy}
                            className={cn(
                              "flex w-full min-w-0 cursor-pointer items-baseline gap-2 rounded-md px-2 py-1 text-start text-sm outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring",
                              thread.id === threadId && "bg-accent text-accent-foreground",
                            )}
                            onClick={() => setThreadId(thread.id)}
                          >
                            <span className="min-w-0 flex-1 truncate">
                              {shortened(thread.title) || "Untitled thread"}
                            </span>
                            <span className="shrink-0 truncate text-xs text-muted-foreground">
                              {shortened(thread.projectTitle)}
                            </span>
                          </button>
                        </li>
                      ))
                    )}
                  </ul>
                </>
              ) : projects.length === 0 ? (
                <p className="text-sm text-muted-foreground">
                  This environment has no project to start a thread in.
                </p>
              ) : (
                <div className="flex flex-col gap-3">
                  <div className="grid gap-3 sm:grid-cols-2">
                    <div className="flex flex-col gap-1.5">
                      <Label htmlFor={`${id}-project`}>Project</Label>
                      <Select
                        value={selectedProjectId ?? ""}
                        disabled={busy}
                        onValueChange={(value) => {
                          const next = projects.find((project) => project.id === value);
                          if (next !== undefined) setProjectId(next.id);
                        }}
                      >
                        <SelectTrigger size="sm" id={`${id}-project`}>
                          <SelectValue placeholder="Select a project">
                            {selectedProject?.title}
                          </SelectValue>
                        </SelectTrigger>
                        <SelectPopup>
                          {projects.map((project) => (
                            <SelectItem key={project.id} value={project.id}>
                              {project.title}
                            </SelectItem>
                          ))}
                        </SelectPopup>
                      </Select>
                    </div>
                    <div className="flex flex-col gap-1.5">
                      <Label htmlFor={`${id}-title`}>Thread title</Label>
                      <Input
                        id={`${id}-title`}
                        size="sm"
                        placeholder="Named after the note"
                        maxLength={200}
                        value={threadTitle}
                        disabled={busy}
                        onChange={(event) => setThreadTitle(event.target.value)}
                      />
                    </div>
                  </div>
                  <div className="flex items-center justify-between gap-4">
                    <div className="min-w-0">
                      <Label htmlFor={`${id}-choose-model`}>Choose a model</Label>
                      <p className="text-sm text-muted-foreground">
                        Off uses the environment&rsquo;s default model.
                      </p>
                    </div>
                    <Switch
                      id={`${id}-choose-model`}
                      checked={chooseModel}
                      disabled={busy}
                      onCheckedChange={setChooseModel}
                    />
                  </div>
                  {chooseModel ? (
                    <HandoffModelField
                      environmentId={environmentId}
                      projectId={selectedProjectId}
                      value={model}
                      disabled={busy}
                      onChange={setModel}
                    />
                  ) : null}
                </div>
              )}
            </div>
            {failure === null ? null : (
              <p role="alert" className="text-sm text-destructive-foreground">
                {failure}
              </p>
            )}
            {!canHandoff ? (
              <p className="text-sm text-muted-foreground">
                This connection may not send work to agents.
              </p>
            ) : null}
            {pastHandoffs.length === 0 ? null : (
              <div className="flex flex-col gap-1.5">
                <h3 className="text-xs font-medium text-muted-foreground">Past handoffs</h3>
                <ul className="flex flex-col gap-1">
                  {pastHandoffs.map((handoff) => (
                    <HandoffRow key={handoff.id} environmentId={environmentId} handoff={handoff} />
                  ))}
                </ul>
              </div>
            )}
          </div>
        </DialogPanel>
        <DialogFooter>
          <Button type="button" variant="outline" disabled={busy} onClick={props.onClose}>
            {sent === null ? "Cancel" : "Done"}
          </Button>
          <Button
            type="button"
            disabled={busy || target === null || instructionProblem !== null || !canHandoff}
            aria-busy={busy}
            onClick={() => void submit()}
          >
            {busy ? "Handing off…" : sent === null ? "Hand off" : "Hand off again"}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
