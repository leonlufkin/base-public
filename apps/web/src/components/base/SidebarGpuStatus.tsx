import { useAtomValue } from "@effect/atom-react";
import { monitoredGpuStatusAtom } from "@t3tools/client-runtime/state/base";
import type { GpuNode } from "@t3tools/contracts";
import { useMemo } from "react";

import { useNowMinute } from "../../hooks/useNowMinute";
import { usePrimarySettings } from "../../hooks/useSettings";
import { cn } from "../../lib/utils";
import { baseEnvironment } from "../../state/base";
import { useBaseSurfaceEnvironmentIds } from "../../state/baseSurfaces";
import { formatTimestamp } from "../../timestampFormat";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import {
  BASE_STATUS_LIMITS,
  gpuNodeCountLabel,
  gpuNodeDetailLines,
  gpuNodeFreeShare,
  gpuNodeTone,
  keyedGpuNodes,
  staleReadingAge,
  type GpuNodeTone,
} from "./baseStatus.logic";

// Green has had a free GPU for a while, red has one free right now, yellow
// has none free but room to spare on one, blue is busy. A node that could not
// be read keeps no colour and shows a cross.
const NODE_TONE: Readonly<Record<GpuNodeTone, { readonly chip: string; readonly fill: string }>> = {
  idle: { chip: "bg-success/10 text-success-foreground", fill: "bg-success/30" },
  available: { chip: "bg-destructive/10 text-destructive-foreground", fill: "bg-destructive/30" },
  headroom: { chip: "bg-warning/10 text-warning-foreground", fill: "bg-warning/30" },
  busy: { chip: "bg-info/10 text-info-foreground", fill: "bg-info/30" },
  error: {
    chip: "border border-dashed border-border text-muted-foreground",
    fill: "bg-transparent",
  },
  unknown: { chip: "bg-muted text-muted-foreground", fill: "bg-muted-foreground/20" },
};

function GpuNodeChip({ node }: { readonly node: GpuNode }) {
  const tone = NODE_TONE[gpuNodeTone(node)];
  const [name, ...facts] = gpuNodeDetailLines(node);
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <span
            aria-label={[name, ...facts].join(". ")}
            className={cn(
              "relative flex h-5 min-w-7 flex-1 basis-0 cursor-default items-center justify-center overflow-hidden rounded-sm text-3xs leading-none font-medium tabular-nums outline-none focus-visible:ring-2 focus-visible:ring-ring",
              tone.chip,
            )}
            role="img"
            tabIndex={0}
          />
        }
      >
        <span
          aria-hidden
          className={cn("absolute inset-y-0 left-0", tone.fill)}
          style={{ width: `${gpuNodeFreeShare(node) * 100}%` }}
        />
        <span aria-hidden className="relative">
          {gpuNodeCountLabel(node)}
        </span>
      </TooltipTrigger>
      <TooltipPopup side="bottom">
        <div className="flex flex-col gap-0.5">
          <span className="font-medium break-all text-foreground">{name}</span>
          <span className="whitespace-pre-line text-muted-foreground">{facts.join("\n")}</span>
        </div>
      </TooltipPopup>
    </Tooltip>
  );
}

/**
 * Prefer the primary environment if it monitors GPUs. Supporting the RPC is
 * not enough: a Mac with no configured hosts must not hide a paired cluster.
 * Only subscribe as far down the list as needed to find a monitored source.
 */
export function SidebarGpuStatus() {
  const environmentIds = useBaseSurfaceEnvironmentIds("gpuStatus");
  const statusAtom = useMemo(
    () => monitoredGpuStatusAtom(environmentIds, baseEnvironment.gpuStatus.status),
    [environmentIds],
  );
  const status = useAtomValue(statusAtom);
  const timestampFormat = usePrimarySettings((settings) => settings.timestampFormat);
  // The clock, a minute at a time: the reading's age cannot say more between ticks.
  const now = Date.parse(`${useNowMinute()}:00.000Z`);

  if (status === null) return null;

  const nodes = status.nodes.slice(0, BASE_STATUS_LIMITS.gpuNodes);
  const hiddenNodes = status.nodes.length - nodes.length;
  const staleAge = status.capturedAt === null ? "" : staleReadingAge(status.capturedAt, now);

  return (
    <div
      aria-label="GPUs"
      className="flex min-w-0 items-center gap-1"
      data-t3-part="gpu-status"
      role="group"
    >
      {nodes.length === 0 ? (
        <span className="min-w-0 flex-1 truncate text-2xs text-muted-foreground">
          {status.capturedAt === null ? "Reading GPUs…" : "No GPUs found"}
        </span>
      ) : (
        <div className="flex min-w-0 flex-1 gap-0.5 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
          {keyedGpuNodes(nodes).map(({ key, node }) => (
            <GpuNodeChip key={key} node={node} />
          ))}
        </div>
      )}
      {hiddenNodes > 0 ? (
        <span className="shrink-0 text-3xs text-muted-foreground tabular-nums">+{hiddenNodes}</span>
      ) : null}
      {status.capturedAt !== null && staleAge.length > 0 ? (
        <Tooltip>
          <TooltipTrigger
            render={
              <span
                className="shrink-0 cursor-default rounded-sm text-3xs text-muted-foreground tabular-nums outline-none focus-visible:ring-2 focus-visible:ring-ring"
                tabIndex={0}
              />
            }
          >
            {staleAge}
          </TooltipTrigger>
          <TooltipPopup side="bottom">
            Read {formatTimestamp(status.capturedAt, timestampFormat)}
          </TooltipPopup>
        </Tooltip>
      ) : null}
    </div>
  );
}
