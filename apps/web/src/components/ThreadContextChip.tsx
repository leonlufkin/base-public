import type { ThreadContextRecord } from "@t3tools/contracts";
import { Link } from "@tanstack/react-router";
import { MessagesSquareIcon } from "lucide-react";

import { useActiveEnvironmentId, useThreadShell } from "~/state/entities";
import { useEnvironmentIdentities } from "~/state/environments";
import { ContextChip, ContextChipLabel } from "./ContextChip";
import { Tooltip, TooltipPopup, TooltipTrigger } from "./ui/tooltip";

/**
 * Inline chip for an attached thread, in the composer and in sent messages. Prefers the
 * live title so a renamed thread never shows a stale label, and opens the thread on click.
 */
export function ThreadContextChip(props: {
  record: Pick<ThreadContextRecord, "environmentId" | "threadId" | "title"> &
    Partial<Pick<ThreadContextRecord, "environmentLabel">>;
  copyMarkdown?: string;
}) {
  const { environmentId, threadId } = props.record;
  const shell = useThreadShell({ environmentId, threadId });
  const activeEnvironmentId = useActiveEnvironmentId();
  const environments = useEnvironmentIdentities();
  const title = shell?.title?.trim() || props.record.title;
  const liveEnvironmentLabel = environments.find(
    (entry) => entry.environmentId === environmentId,
  )?.label;
  const isCrossEnvironment =
    activeEnvironmentId !== null
      ? activeEnvironmentId !== environmentId
      : props.record.environmentLabel !== undefined;
  const environmentLabel = isCrossEnvironment
    ? (liveEnvironmentLabel ?? props.record.environmentLabel)
    : undefined;
  const tooltipText = shell
    ? environmentLabel
      ? `Open thread on ${environmentLabel}`
      : "Open thread"
    : environmentLabel
      ? `Thread on ${environmentLabel} is no longer available`
      : "Thread no longer available";
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <ContextChip
            kind="thread"
            render={<Link to="/$environmentId/$threadId" params={{ environmentId, threadId }} />}
            aria-label={
              environmentLabel ? `Thread, ${title} (${environmentLabel})` : `Thread, ${title}`
            }
            data-markdown-copy={props.copyMarkdown}
            className="no-underline"
          >
            <MessagesSquareIcon />
            <ContextChipLabel>{title}</ContextChipLabel>
          </ContextChip>
        }
      />
      <TooltipPopup side="top">{tooltipText}</TooltipPopup>
    </Tooltip>
  );
}
