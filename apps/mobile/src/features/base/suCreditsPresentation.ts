import {
  SU_CREDIT_HOST_MAX_LENGTH,
  type SuCreditAccount,
  type SuCreditQueue,
  type SuCreditsStatus,
} from "@t3tools/contracts";
import { formatDuration } from "@t3tools/shared/usageLimits";

export type SuCreditChipTone = "healthy" | "low" | "critical" | "error";

export interface SuCreditChip {
  readonly key: string;
  readonly title: string;
  readonly label: string;
  /** Compact rounded balance (`19K`, `4.2K`, `420`) or null when unknown. */
  readonly value: string | null;
  /** Right-side summary (`2 run · 3 q · ~14m`, `re-auth`, `offline`, etc.). */
  readonly summary: string;
  /** Remaining share of allocation, 0 to 1. */
  readonly remainingShare: number;
  readonly tone: SuCreditChipTone;
  readonly authFailed: boolean;
  readonly detail: ReadonlyArray<string>;
  readonly accessibilityLabel: string;
}

const SU_CHIP_LIMIT = 16;
const NAME_LIMIT = 48;
const DETAIL_LIMIT = 160;
const STALE_SU_READING_MS = 5 * 60_000;

const WHOLE_FORMATTER = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });

function bounded(value: string, limit: number): string {
  return value
    .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, " ")
    .trim()
    .slice(0, limit)
    .trim();
}

export function formatSuCompact(value: number): string {
  if (!Number.isFinite(value)) return "0";
  const abs = Math.abs(value);
  const sign = value < 0 ? "-" : "";
  if (abs >= 1_000_000) {
    if (abs >= 10_000_000) return `${sign}${Math.floor(abs / 1_000_000)}M`;
    const millions = Math.floor(abs / 100_000) / 10;
    return `${sign}${millions.toFixed(1).replace(/\.0$/, "")}M`;
  }
  if (abs >= 10_000) {
    return `${sign}${Math.floor(abs / 1_000)}K`;
  }
  if (abs >= 1_000) {
    const thousands = Math.floor(abs / 100) / 10;
    return `${sign}${thousands.toFixed(1).replace(/\.0$/, "")}K`;
  }
  return WHOLE_FORMATTER.format(Math.round(value));
}

function formatWait(waitSeconds: number | null): string | null {
  if (waitSeconds === null || !Number.isFinite(waitSeconds)) return null;
  const clamped = Math.max(0, Math.round(waitSeconds));
  if (clamped < 60) return "<1m";
  if (clamped < 3_600) return `~${Math.round(clamped / 60)}m`;
  if (clamped < 86_400) return `~${Math.round(clamped / 3_600)}h`;
  return `~${Math.round(clamped / 86_400)}d`;
}

function formatSuWhole(value: number): string {
  return Number.isFinite(value) ? WHOLE_FORMATTER.format(Math.round(value)) : "0";
}

function formatPercent(share: number): string {
  const pct = Math.max(0, Math.min(100, share * 100));
  return `${Math.round(pct)}%`;
}

function remainingShareOf(account: SuCreditAccount): number {
  if (!Number.isFinite(account.allocation) || account.allocation <= 0) return 0;
  if (!Number.isFinite(account.balance)) return 0;
  return Math.max(0, Math.min(1, account.balance / account.allocation));
}

function chipTone(remainingShare: number): SuCreditChipTone {
  if (remainingShare <= 0.1) return "critical";
  return remainingShare <= 0.25 ? "low" : "healthy";
}

function queueSummary(queue: SuCreditQueue): string {
  const wait = formatWait(queue.waitSeconds);
  return wait === null
    ? `${queue.running} run · ${queue.queued} q`
    : `${queue.running} run · ${queue.queued} q · ${wait}`;
}

function queueDetail(queue: SuCreditQueue): string {
  const wait = formatWait(queue.waitSeconds);
  const parts = [`${queue.running} run`, `${queue.queued} queued`];
  if (wait !== null) {
    parts.push(queue.waitSource === "jobs" ? `${wait} wait` : `${wait} queue`);
  }
  return parts.join(" · ");
}

/** The strip's cluster status chips, one per project account or failed host. */
export function suCreditChips(status: SuCreditsStatus | null): ReadonlyArray<SuCreditChip> {
  if (status === null || !status.monitored) return [];
  const chips: SuCreditChip[] = [];

  for (const [hostIndex, host] of status.hosts.entries()) {
    const hostName = bounded(host.host, SU_CREDIT_HOST_MAX_LENGTH) || "host";
    const shortHost = bounded(host.host, NAME_LIMIT) || "host";
    const authFailed = host.authFailed === true;
    const queue = host.queue ?? null;

    if (!host.ok || host.accounts.length === 0) {
      const cached = host.accounts[0] ?? null;
      const reason = bounded(host.detail ?? "", DETAIL_LIMIT);
      const detail = [
        ...(cached !== null
          ? [
              `Last balance: ${formatSuWhole(cached.balance)} / ${formatSuWhole(cached.allocation)} SU`,
            ]
          : []),
        authFailed
          ? reason.length > 0
            ? `Auth failed (${reason})`
            : "Auth failed — re-authenticate"
          : reason.length > 0
            ? `Unavailable (${reason})`
            : "Could not be read",
      ];
      chips.push({
        key: `${hostIndex}:${hostName}:error`,
        title: hostName,
        label: shortHost,
        value: cached !== null ? formatSuCompact(cached.balance) : null,
        summary: authFailed ? "re-auth" : "offline",
        remainingShare: cached !== null ? remainingShareOf(cached) : 0,
        tone: "error",
        authFailed,
        detail,
        accessibilityLabel: `${shortHost}: ${detail.join(", ")}`,
      });
      continue;
    }

    for (const [accountIndex, account] of host.accounts.entries()) {
      const project = account.project === null ? "" : bounded(account.project, NAME_LIMIT);
      const accountId = bounded(account.account, NAME_LIMIT);
      const label = host.accounts.length === 1 ? shortHost : project || accountId || shortHost;
      const title = project.length > 0 ? `${hostName} · ${project}` : hostName;
      const remainingShare = remainingShareOf(account);
      const detail = [
        `${formatSuWhole(account.balance)} / ${formatSuWhole(account.allocation)} SU (${formatPercent(remainingShare)})`,
        ...(queue !== null ? [queueDetail(queue)] : []),
        ...(authFailed ? ["Auth failed — re-authenticate"] : []),
      ];
      chips.push({
        key: `${hostIndex}:${hostName}:${accountIndex}:${accountId}`,
        title,
        label,
        value: formatSuCompact(account.balance),
        summary: authFailed ? "re-auth" : queue !== null ? queueSummary(queue) : label,
        remainingShare,
        tone: authFailed ? "error" : chipTone(remainingShare),
        authFailed,
        detail,
        accessibilityLabel: `${title}: ${detail.join(", ")}`,
      });
    }
  }

  return chips.slice(0, SU_CHIP_LIMIT);
}

/** Age of a cluster reading after 5 minutes without renewal; empty while fresh. */
export function staleSuReadingAge(capturedAt: string | null, now: number): string {
  const captured = capturedAt === null ? Number.NaN : Date.parse(capturedAt);
  if (!Number.isFinite(captured) || now - captured <= STALE_SU_READING_MS) return "";
  return formatDuration(now - captured);
}
