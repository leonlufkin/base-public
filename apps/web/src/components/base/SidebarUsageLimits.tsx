import { useAtomValue } from "@effect/atom-react";
import type { ServerProviderUsageWindow } from "@t3tools/contracts";
import {
  collectLimitAccounts,
  collectLimitPools,
  formatResetsIn,
  type LimitAccount,
} from "@t3tools/shared/usageLimits";
import { Link } from "@tanstack/react-router";
import { useMemo } from "react";

import { useNowMinute } from "../../hooks/useNowMinute";
import { usePrimarySettings } from "../../hooks/useSettings";
import { cn } from "../../lib/utils";
import { environmentPresentations } from "../../state/presentation";
import { formatUpcomingTimestamp } from "../../timestampFormat";
import { getDriverOption } from "../settings/providerDriverMeta";
import { useSidebar } from "../ui/sidebar";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import {
  BASE_STATUS_LIMITS,
  boundStatusText,
  limitPressure,
  stripLimitWindows,
  usedPercent,
  type LimitPressure,
} from "./baseStatus.logic";

const PRESSURE_FILL: Readonly<Record<LimitPressure, string>> = {
  low: "bg-success",
  high: "bg-warning",
  critical: "bg-destructive",
};

/** Who the account is without printing its email, as the usage page names it. */
function accountName(account: LimitAccount): string {
  return boundStatusText(
    account.displayName ?? getDriverOption(account.driver)?.label ?? String(account.driver),
    BASE_STATUS_LIMITS.nameCharacters,
  );
}

function windowSummary(window: ServerProviderUsageWindow, now: number): string {
  const label = boundStatusText(window.label, BASE_STATUS_LIMITS.nameCharacters);
  const resetsIn = formatResetsIn(window, now);
  return `${label} ${usedPercent(window)}% used${resetsIn === null ? "" : `, ${resetsIn}`}`;
}

function AccountMeter({
  account,
  windows,
  now,
}: {
  readonly account: LimitAccount;
  readonly windows: ReadonlyArray<ServerProviderUsageWindow>;
  readonly now: number;
}) {
  const timestampFormat = usePrimarySettings((settings) => settings.timestampFormat);
  return (
    <Tooltip>
      <TooltipTrigger
        render={<span className="flex min-w-3 flex-1 basis-0 flex-col gap-px py-1" />}
      >
        {windows.map((window) => (
          <span
            aria-hidden
            className="relative h-1 overflow-hidden rounded-full bg-muted-foreground/15"
            key={`${window.kind}:${window.id}`}
          >
            <span
              className={cn("absolute inset-y-0 left-0", PRESSURE_FILL[limitPressure(window)])}
              style={{ width: `${usedPercent(window)}%` }}
            />
          </span>
        ))}
      </TooltipTrigger>
      <TooltipPopup side="bottom">
        <div className="flex flex-col gap-0.5">
          <span className="font-medium text-foreground">
            {accountName(account)}
            {account.plan
              ? ` · ${boundStatusText(account.plan, BASE_STATUS_LIMITS.nameCharacters)}`
              : ""}
          </span>
          {windows.map((window) => (
            <span
              className="text-muted-foreground tabular-nums"
              key={`${window.kind}:${window.id}`}
            >
              {windowSummary(window, now)}
              {window.resetsAt
                ? ` (${formatUpcomingTimestamp(window.resetsAt, timestampFormat, now)})`
                : ""}
            </span>
          ))}
        </div>
      </TooltipPopup>
    </Tooltip>
  );
}

/**
 * One line of subscription limits: per account, its most spent weekly window
 * drawn as how full it is (falling back to the most spent window if no weekly
 * window is reported). It reads the limits the usage page reads and opens that
 * page on click. Renders nothing while no account reports a window.
 */
export function SidebarUsageLimits() {
  const presentations = useAtomValue(environmentPresentations.presentationsAtom);
  const { isMobile, setOpenMobile } = useSidebar();
  // Countdowns move with the clock, a minute at a time.
  const now = Date.parse(`${useNowMinute()}:00.000Z`);
  const meters = useMemo(
    () => ({
      now,
      accounts: collectLimitPools(collectLimitAccounts(presentations), now)
        .flatMap((pool) => pool.accounts)
        .map((account) => ({ account, windows: stripLimitWindows(account) }))
        .filter((meter) => meter.windows.length > 0)
        .slice(0, BASE_STATUS_LIMITS.usageAccounts),
    }),
    [presentations, now],
  );

  if (meters.accounts.length === 0) return null;

  const summary = meters.accounts
    .map(({ account, windows }) => {
      const spent = windows.map((window) => windowSummary(window, meters.now)).join("; ");
      return `${accountName(account)}: ${spent}`;
    })
    .join(". ");

  return (
    <Link
      aria-label={`Usage limits. ${summary}`}
      className="flex min-w-0 gap-1 rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
      data-t3-part="usage-limits"
      onClick={() => {
        if (isMobile) setOpenMobile(false);
      }}
      to="/usage"
    >
      {meters.accounts.map(({ account, windows }) => (
        <AccountMeter account={account} key={account.key} now={meters.now} windows={windows} />
      ))}
    </Link>
  );
}
