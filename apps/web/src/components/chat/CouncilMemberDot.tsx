import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { CouncilMember, EnvironmentId } from "@t3tools/contracts";
import { formatCouncilSeatLabel } from "@t3tools/shared/council";
import { memo, useMemo } from "react";

import { cn } from "~/lib/utils";
import { useThreadShell } from "~/state/entities";
import {
  councilMemberLiveDotClass,
  councilMemberLiveStatusLabel,
  resolveCouncilMemberLiveStatus,
} from "./councilMemberStatus";

export const CouncilMemberDot = memo(function CouncilMemberDot(props: {
  environmentId: EnvironmentId;
  member: Pick<CouncilMember, "threadId" | "status">;
  isRunActive?: boolean;
  className?: string;
}) {
  const { environmentId, member, isRunActive, className } = props;
  const memberRef = useMemo(
    () => scopeThreadRef(environmentId, member.threadId),
    [environmentId, member.threadId],
  );
  const shell = useThreadShell(memberRef);
  const status = resolveCouncilMemberLiveStatus(
    member,
    shell,
    isRunActive === undefined ? undefined : { isRunActive },
  );

  return (
    <span
      data-council-member-status={status}
      className={cn(
        "size-1.5 shrink-0 rounded-full transition-colors",
        councilMemberLiveDotClass(status),
        className,
      )}
      aria-hidden="true"
    />
  );
});

export const CouncilMemberStatusText = memo(function CouncilMemberStatusText(props: {
  environmentId: EnvironmentId;
  member: Pick<CouncilMember, "threadId" | "label" | "status">;
}) {
  const { environmentId, member } = props;
  const memberRef = useMemo(
    () => scopeThreadRef(environmentId, member.threadId),
    [environmentId, member.threadId],
  );
  const shell = useThreadShell(memberRef);
  const status = resolveCouncilMemberLiveStatus(member, shell);
  return (
    <>
      {formatCouncilSeatLabel(member.label)}: {councilMemberLiveStatusLabel(status)}
    </>
  );
});
