import { useAtomValue } from "@effect/atom-react";
import { monitoredSuCreditsAtom } from "@t3tools/client-runtime/state/base";
import { useMemo } from "react";

import { useNowMinute } from "../../hooks/useNowMinute";
import { usePrimarySettings } from "../../hooks/useSettings";
import { cn } from "../../lib/utils";
import { baseEnvironment } from "../../state/base";
import { useBaseSurfaceEnvironmentIds } from "../../state/baseSurfaces";
import { formatTimestamp } from "../../timestampFormat";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import {
  staleSuReadingAge,
  suCreditChipEntries,
  type SuCreditChipEntry,
  type SuCreditTone,
} from "./baseStatus.logic";

const BAR_STYLE: Readonly<
  Record<
    SuCreditTone,
    {
      readonly bar: string;
      readonly dot: string;
      readonly value: string;
      readonly hairline: string;
    }
  >
> = {
  healthy: {
    bar: "bg-muted-foreground/8 text-muted-foreground",
    dot: "bg-success/85",
    value: "font-medium text-foreground",
    hairline: "bg-muted-foreground/35",
  },
  low: {
    bar: "bg-warning/10 text-muted-foreground",
    dot: "bg-warning",
    value: "font-medium text-warning-foreground",
    hairline: "bg-warning",
  },
  critical: {
    bar: "bg-destructive/10 text-muted-foreground",
    dot: "bg-destructive",
    value: "font-medium text-destructive-foreground",
    hairline: "bg-destructive",
  },
  error: {
    bar: "border border-dashed border-border text-muted-foreground",
    dot: "bg-destructive",
    value: "text-muted-foreground",
    hairline: "bg-transparent",
  },
};

function SuCreditBar({
  entry,
  showLabel,
  capturedAt,
}: {
  readonly entry: SuCreditChipEntry;
  readonly showLabel: boolean;
  readonly capturedAt: string | null;
}) {
  const timestampFormat = usePrimarySettings((settings) => settings.timestampFormat);
  const style = BAR_STYLE[entry.tone];
  const [heading, ...facts] = entry.detailLines;
  const hasJobs = entry.running !== null && entry.queued !== null;

  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <span
            aria-label={entry.detailLines.join(". ")}
            className={cn(
              "relative flex h-5 min-w-28 flex-1 basis-0 cursor-default items-center justify-between gap-2 overflow-hidden rounded-sm px-1.5 text-3xs leading-none tabular-nums outline-none focus-visible:ring-2 focus-visible:ring-ring",
              style.bar,
            )}
            role="img"
            tabIndex={0}
          />
        }
      >
        <span aria-hidden className="relative flex min-w-0 items-center gap-1.5">
          <span className={cn("size-1.5 shrink-0 rounded-full", style.dot)} />
          {showLabel || entry.value === null ? (
            <span className="truncate text-muted-foreground">{entry.label}</span>
          ) : null}
          {entry.value !== null ? (
            <span className={cn("shrink-0 tracking-tight", style.value)}>{entry.value}</span>
          ) : null}
        </span>

        <span aria-hidden className="relative flex shrink-0 items-center gap-1 whitespace-nowrap">
          {entry.authFailed ? (
            <span className="font-medium text-destructive-foreground">re-auth</span>
          ) : entry.tone === "error" ? (
            <span>offline</span>
          ) : hasJobs ? (
            <>
              <span>
                <span className={entry.running > 0 ? "font-medium text-foreground" : undefined}>
                  {entry.running}
                </span>{" "}
                run
              </span>
              <span className="opacity-45">·</span>
              <span>
                <span className={entry.queued > 0 ? "font-medium text-foreground" : undefined}>
                  {entry.queued}
                </span>{" "}
                q
              </span>
              {entry.waitLabel !== null ? (
                <>
                  <span className="opacity-45">·</span>
                  <span>{entry.waitLabel}</span>
                </>
              ) : null}
            </>
          ) : (
            <span>{entry.label}</span>
          )}
        </span>

        {entry.tone !== "error" ? (
          <span
            aria-hidden
            className="pointer-events-none absolute inset-x-0 bottom-0 h-[1.5px] bg-muted-foreground/12"
          >
            <span
              className={cn("block h-full", style.hairline)}
              style={{ width: `${entry.remainingShare * 100}%` }}
            />
          </span>
        ) : null}
      </TooltipTrigger>
      <TooltipPopup side="bottom">
        <div className="flex flex-col gap-0.5 text-2xs tabular-nums">
          <span className="font-medium text-foreground">{heading}</span>
          {facts.map((fact) => (
            <span className="text-muted-foreground" key={fact}>
              {fact}
            </span>
          ))}
          {capturedAt !== null ? (
            <span className="text-muted-foreground/75">
              Updated {formatTimestamp(capturedAt, timestampFormat)}
            </span>
          ) : null}
        </div>
      </TooltipPopup>
    </Tooltip>
  );
}

/**
 * Compact cluster status bar beneath the provider usage bars: rounded SU balance,
 * Slurm running/queued jobs and expected wait, and auth failure indicator.
 * Renders nothing when no SU credit hosts are monitored.
 */
export function SidebarSuCredits() {
  const environmentIds = useBaseSurfaceEnvironmentIds("suCredits");
  const statusAtom = useMemo(
    () => monitoredSuCreditsAtom(environmentIds, baseEnvironment.suCredits.status),
    [environmentIds],
  );
  const status = useAtomValue(statusAtom);
  const timestampFormat = usePrimarySettings((settings) => settings.timestampFormat);
  const now = Date.parse(`${useNowMinute()}:00.000Z`);

  if (status === null) return null;

  const { entries, hiddenCount } = suCreditChipEntries(status);
  const staleAge = status.capturedAt === null ? "" : staleSuReadingAge(status.capturedAt, now);
  const showLabel = entries.length > 1;

  return (
    <div
      aria-label="SU credits"
      className="flex min-w-0 items-center gap-1"
      data-t3-part="su-credits"
      role="group"
    >
      {entries.length === 0 ? (
        <span className="min-w-0 flex-1 truncate text-2xs text-muted-foreground">
          {status.capturedAt === null ? "Reading cluster…" : "No SU credits found"}
        </span>
      ) : (
        <div className="flex min-w-0 flex-1 gap-0.5 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
          {entries.map((entry) => (
            <SuCreditBar
              capturedAt={status.capturedAt}
              entry={entry}
              key={entry.key}
              showLabel={showLabel}
            />
          ))}
        </div>
      )}
      {hiddenCount > 0 ? (
        <span className="shrink-0 text-3xs text-muted-foreground tabular-nums">+{hiddenCount}</span>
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
            Updated {formatTimestamp(status.capturedAt, timestampFormat)}
          </TooltipPopup>
        </Tooltip>
      ) : null}
    </div>
  );
}
