import type { ServerProviderUsageWindow } from "@t3tools/contracts";
import { remainingPercent, type LimitAccount } from "@t3tools/shared/usageLimits";

/** One bar of a meter: how much of a window's quota is left. */
export interface UsageLimitBar {
  readonly kind: ServerProviderUsageWindow["kind"];
  /** Quota left, 0..100. */
  readonly remaining: number;
}

export interface UsageLimitMeter {
  readonly key: string;
  readonly driver: LimitAccount["driver"];
  /** The account's configured name, absent when only an email would tell it apart. */
  readonly name: string | null;
  /** The weekly bar, or the tightest bar of an account that reports no weekly window. */
  readonly bars: ReadonlyArray<UsageLimitBar>;
}

export const USAGE_LIMIT_METER_LIMIT = 12;
const NAME_LIMIT = 32;

/** The window with the least quota left, among those of `kind` or among all of them. */
function tightest(
  windows: ReadonlyArray<ServerProviderUsageWindow>,
  kind: ServerProviderUsageWindow["kind"] | null,
): UsageLimitBar | null {
  let lowest: UsageLimitBar | null = null;
  for (const window of windows) {
    if (kind !== null && window.kind !== kind) continue;
    const remaining = remainingPercent(window);
    if (lowest === null || remaining < lowest.remaining) lowest = { kind: window.kind, remaining };
  }
  return lowest;
}

/**
 * One meter per provider account that reports a window: its tightest weekly
 * window. An account that reports no weekly window (a monthly or session-only
 * plan) shows its tightest window instead of vanishing from the strip.
 * An email is never kept: the Usage screen reveals it on request, a glanceable
 * strip does not.
 */
export function usageLimitMeters(
  accounts: ReadonlyArray<LimitAccount>,
): ReadonlyArray<UsageLimitMeter> {
  const meters: UsageLimitMeter[] = [];
  for (const account of accounts) {
    const windows = account.limits.windows;
    const bar = tightest(windows, "weekly") ?? tightest(windows, null);
    if (bar === null) continue;
    const bars = [bar];
    const name = account.displayName?.trim() ?? "";
    meters.push({
      key: account.key,
      driver: account.driver,
      name: name.length === 0 || name.includes("@") ? null : name.slice(0, NAME_LIMIT),
      bars,
    });
    if (meters.length === USAGE_LIMIT_METER_LIMIT) break;
  }
  return meters;
}

/** How urgently a remaining share reads: the Usage screen's bar thresholds. */
export function usageLimitTone(remaining: number): "critical" | "low" | "normal" {
  if (remaining <= 10) return "critical";
  return remaining <= 30 ? "low" : "normal";
}
