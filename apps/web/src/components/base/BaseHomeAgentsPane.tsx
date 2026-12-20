import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { Link } from "@tanstack/react-router";
import { BotIcon, PlusIcon } from "lucide-react";
import { useMemo, useState } from "react";

import { openCommandPalette } from "../../commandPaletteBus";
import { useNewThreadHandler } from "../../hooks/useHandleNewThread";
import { useNowMinute } from "../../hooks/useNowMinute";
import { useScratchProject } from "../../hooks/useScratchProject";
import {
  useAllEnvironmentShellsBootstrapped,
  useProjects,
  useServerConfigs,
  useThreadShells,
} from "../../state/entities";
import { buildThreadRouteParams } from "../../threadRoutes";
import { formatRelativeTimeLabel } from "../../timestampFormat";
import { useUiStateStore } from "../../uiStateStore";
import { sortScopedProjectsForSidebar, type SidebarV2TopStatusKind } from "../Sidebar.logic";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "../ui/empty";
import { toastManager } from "../ui/toast";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { BaseHomePane } from "./BaseHomePane";
import { groupBaseHomeAgentThreads, type BaseHomeAgentThread } from "./baseHomeAgents.logic";

const TITLE_CHARACTERS = 200;

// The sidebar row's words for each status, on the badge tones the rest of the app
// uses for them: amber needs a decision, blue is in motion, green is finished.
const STATUS_BADGE: Readonly<
  Record<
    SidebarV2TopStatusKind,
    {
      readonly label: string;
      readonly variant: "warning" | "info" | "error" | "success" | "secondary";
    }
  >
> = {
  approval: { label: "Approval", variant: "warning" },
  input: { label: "Input", variant: "info" },
  failed: { label: "Failed", variant: "error" },
  limited: { label: "Limited", variant: "warning" },
  woke: { label: "Woke", variant: "warning" },
  done: { label: "Done", variant: "success" },
  working: { label: "Working", variant: "info" },
  waiting: { label: "Waiting", variant: "secondary" },
};

function ThreadRow({
  entry,
  projectTitle,
}: {
  readonly entry: BaseHomeAgentThread;
  readonly projectTitle: string | null;
}) {
  const { thread, status } = entry;
  const badge = status === null ? null : STATUS_BADGE[status];
  return (
    <BaseHomePane.Row
      render={
        <Link
          params={buildThreadRouteParams(scopeThreadRef(thread.environmentId, thread.id))}
          to="/$environmentId/$threadId"
        />
      }
    >
      <BaseHomePane.RowText>
        <BaseHomePane.RowTitle>
          {Array.from(thread.title).slice(0, TITLE_CHARACTERS).join("") || "Untitled thread"}
        </BaseHomePane.RowTitle>
        {projectTitle === null ? null : (
          <BaseHomePane.RowDetail>{projectTitle}</BaseHomePane.RowDetail>
        )}
      </BaseHomePane.RowText>
      {badge === null ? null : (
        <Badge size="sm" variant={badge.variant}>
          {badge.label}
        </Badge>
      )}
      <BaseHomePane.RowMeta>
        {formatRelativeTimeLabel(thread.latestUserMessageAt ?? thread.updatedAt)}
      </BaseHomePane.RowMeta>
    </BaseHomePane.Row>
  );
}

/**
 * Home's agents pane, titled "Code": threads that wait on the owner, then those at work, then
 * the latest of the rest. It reads the thread state the sidebar reads and
 * classifies it with the sidebar's own rules.
 */
export function BaseHomeAgentsPane() {
  const threads = useThreadShells();
  const projects = useProjects();
  const serverConfigs = useServerConfigs();
  const bootstrapped = useAllEnvironmentShellsBootstrapped();
  const localLastVisitedAtById = useUiStateStore((state) => state.threadLastVisitedAtById);
  const handleNewThread = useNewThreadHandler();
  const { scratchEnvironmentId, startScratchThread } = useScratchProject();
  const [starting, setStarting] = useState(false);
  // Snoozed threads wake and relative times age with the clock, a minute at a time.
  const nowMinute = useNowMinute();

  const groups = useMemo(
    () =>
      groupBaseHomeAgentThreads({
        threads,
        capabilities: (environmentId) => serverConfigs.get(environmentId)?.environment.capabilities,
        localLastVisitedAtById,
        now: `${nowMinute}:00.000Z`,
      }),
    [threads, serverConfigs, localLastVisitedAtById, nowMinute],
  );
  const projectTitles = useMemo(
    () =>
      new Map(projects.map((project) => [`${project.environmentId}:${project.id}`, project.title])),
    [projects],
  );
  // The project a new thread starts in is the one the owner used last, which is
  // where opening the app used to drop them.
  const recentProject = useMemo(
    () =>
      bootstrapped
        ? (sortScopedProjectsForSidebar(projects, threads, "updated_at")[0] ?? null)
        : null,
    [bootstrapped, projects, threads],
  );
  const scratchTargetEnvironmentId = scratchEnvironmentId(null);

  const startThread = async () => {
    if (recentProject === null) return;
    setStarting(true);
    try {
      await handleNewThread(scopeProjectRef(recentProject.environmentId, recentProject.id));
    } catch {
      toastManager.add({
        type: "error",
        title: "Couldn’t start a new thread",
        description: "The project is still available. Try again.",
      });
    } finally {
      setStarting(false);
    }
  };

  const sections = [
    { label: "Needs you", entries: groups.attention, total: groups.totals.attention },
    { label: "Running", entries: groups.running, total: groups.totals.running },
    { label: "Recent", entries: groups.recent, total: groups.recent.length },
  ].filter((section) => section.entries.length > 0);

  return (
    <BaseHomePane.Root aria-label="Code">
      <BaseHomePane.Header>
        <BaseHomePane.Title>
          <BotIcon aria-hidden />
          Code
        </BaseHomePane.Title>
        <BaseHomePane.Actions>
          {recentProject === null ? null : (
            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    disabled={starting}
                    onClick={() => void startThread()}
                    size="xs"
                    variant="outline"
                  />
                }
              >
                <PlusIcon aria-hidden />
                New thread
              </TooltipTrigger>
              <TooltipPopup side="bottom">New thread in {recentProject.title}</TooltipPopup>
            </Tooltip>
          )}
        </BaseHomePane.Actions>
      </BaseHomePane.Header>
      <BaseHomePane.Body>
        {!bootstrapped ? (
          <BaseHomePane.Notice>Loading threads…</BaseHomePane.Notice>
        ) : recentProject === null ? (
          <Empty size="compact">
            <EmptyHeader>
              <EmptyTitle>What should we work on?</EmptyTitle>
              <EmptyDescription>
                {scratchTargetEnvironmentId === null
                  ? "Add a project to start your first thread."
                  : "Add a project, or start without one."}
              </EmptyDescription>
            </EmptyHeader>
            <div className="flex flex-wrap justify-center gap-2">
              <Button onClick={() => openCommandPalette({ open: "add-project" })} size="sm">
                <PlusIcon aria-hidden />
                Add project
              </Button>
              {scratchTargetEnvironmentId === null ? null : (
                <Button
                  onClick={() => void startScratchThread(scratchTargetEnvironmentId)}
                  size="sm"
                  variant="outline"
                >
                  Start without a project
                </Button>
              )}
            </div>
          </Empty>
        ) : sections.length === 0 ? (
          <BaseHomePane.Notice>No threads yet. Start one with New thread.</BaseHomePane.Notice>
        ) : (
          sections.map((section) => (
            <BaseHomePane.Section key={section.label}>
              <BaseHomePane.SectionLabel>
                {section.label}
                {section.total > section.entries.length ? (
                  <span className="font-normal tracking-normal normal-case">
                    {section.entries.length} of {section.total}
                  </span>
                ) : null}
              </BaseHomePane.SectionLabel>
              {section.entries.map((entry) => (
                <ThreadRow
                  entry={entry}
                  key={entry.key}
                  projectTitle={
                    projectTitles.get(`${entry.thread.environmentId}:${entry.thread.projectId}`) ??
                    null
                  }
                />
              ))}
            </BaseHomePane.Section>
          ))
        )}
      </BaseHomePane.Body>
    </BaseHomePane.Root>
  );
}
