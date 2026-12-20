import {
  GPU_HOST_LIMIT,
  GPU_HOST_MAX_LENGTH,
  SU_CREDIT_HOST_LIMIT,
  SU_CREDIT_HOST_MAX_LENGTH,
  type GpuDevice,
  type GpuNode,
  type ServerProviderUsageWindow,
  type SuCreditAccount,
  type SuCreditHost,
  type SuCreditQueue,
  type SuCreditsStatus,
  parseGpuSshTarget,
  parseSuCreditSshTarget,
} from "@t3tools/contracts";
import { formatDuration, type LimitAccount } from "@t3tools/shared/usageLimits";

/**
 * Bounds on what the sidebar strip draws. The readings come from other
 * machines' output and from provider accounts, so counts and text are capped
 * before they reach the DOM.
 */
export const BASE_STATUS_LIMITS = {
  gpuNodes: 48,
  gpuDevices: 16,
  gpuUsers: 8,
  usageAccounts: 12,
  suCreditEntries: 16,
  nameCharacters: 48,
  detailCharacters: 240,
} as const;

/** The text cut to `maximum` characters, with an ellipsis when something was dropped. */
export function boundStatusText(text: string, maximum: number): string {
  const characters = Array.from(text.trim());
  return characters.length <= maximum
    ? characters.join("")
    : `${characters.slice(0, maximum).join("")}…`;
}

/** How a node chip is toned: its state, or why it has none. */
export type GpuNodeTone = "idle" | "available" | "headroom" | "busy" | "error" | "unknown";

export function gpuNodeTone(node: GpuNode): GpuNodeTone {
  if (!node.ok) return "error";
  return node.state ?? "unknown";
}

const GPU_TONE_LABEL: Readonly<Record<GpuNodeTone, string>> = {
  idle: "Free for 30 minutes or more",
  available: "Free now",
  headroom: "None free, some with room to spare",
  busy: "Busy",
  error: "Could not be read",
  unknown: "No state reported",
};

/** `3/8` for a node that was read, `×` for one that was not. */
export function gpuNodeCountLabel(node: GpuNode): string {
  return node.ok ? `${Math.min(node.free, node.total)}/${node.total}` : "×";
}

/** Share of the node's GPUs that are free, 0 to 1. */
export function gpuNodeFreeShare(node: GpuNode): number {
  if (!node.ok || node.total <= 0) return 0;
  return Math.min(1, node.free / node.total);
}

/**
 * The nodes with a key each for a list. A reading that names one node twice
 * still gets distinct keys, so both are drawn.
 */
export function keyedGpuNodes(
  nodes: ReadonlyArray<GpuNode>,
): ReadonlyArray<{ readonly key: string; readonly node: GpuNode }> {
  const seen = new Map<string, number>();
  return nodes.map((node) => {
    const occurrence = seen.get(node.node) ?? 0;
    seen.set(node.node, occurrence + 1);
    return { key: `${occurrence}:${node.node}`, node };
  });
}

const UNKNOWN = "–";

/** The account names, bounded in length and count, joined by commas; empty when there are none. */
function gpuUserList(users: ReadonlyArray<string>): string {
  const names = users
    .map((user) => boundStatusText(user, BASE_STATUS_LIMITS.nameCharacters))
    .filter((user) => user.length > 0);
  const shown = names.slice(0, BASE_STATUS_LIMITS.gpuUsers);
  const hidden = names.length - shown.length;
  return hidden > 0 ? `${shown.join(", ")}, +${hidden} more` : shown.join(", ");
}

function wholeGigabytes(mebibytes: number | null): string {
  return mebibytes === null ? UNKNOWN : String(Math.round(mebibytes / 1024));
}

/** `0 · 100% · 39/80 GB · 652 W · leon`: one GPU's load, memory, draw and who is on it. */
function gpuDeviceLine(gpu: GpuDevice): string {
  const memory =
    gpu.memoryUsedMiB === null && gpu.memoryTotalMiB === null
      ? UNKNOWN
      : `${wholeGigabytes(gpu.memoryUsedMiB)}/${wholeGigabytes(gpu.memoryTotalMiB)} GB`;
  return [
    String(gpu.index),
    gpu.utilizationPercent === null ? UNKNOWN : `${gpu.utilizationPercent}%`,
    memory,
    gpu.powerWatts === null ? UNKNOWN : `${gpu.powerWatts} W`,
    gpu.free ? "free" : gpuUserList(gpu.users) || UNKNOWN,
  ].join(" · ");
}

/** What a node chip says on hover, one fact per line, node name first. */
export function gpuNodeDetailLines(node: GpuNode): ReadonlyArray<string> {
  const lines = [
    boundStatusText(node.node, GPU_HOST_MAX_LENGTH) || "Unnamed node",
    node.ok
      ? `${gpuNodeCountLabel(node)} free · ${GPU_TONE_LABEL[gpuNodeTone(node)]}`
      : GPU_TONE_LABEL.error,
  ];
  const detail =
    node.detail === null ? "" : boundStatusText(node.detail, BASE_STATUS_LIMITS.detailCharacters);
  if (detail.length > 0) lines.push(detail);
  if (node.powerWatts !== null) lines.push(`Mean ${node.powerWatts} W per GPU`);
  if (node.idleSeconds !== null) {
    lines.push(`Free for ${formatDuration(node.idleSeconds * 1000)}`);
  }
  const users = gpuUserList(node.users);
  if (users.length > 0) lines.push(`Users: ${users}`);
  const gpus = node.gpus.slice(0, BASE_STATUS_LIMITS.gpuDevices);
  lines.push(...gpus.map(gpuDeviceLine));
  const hiddenGpus = node.gpus.length - gpus.length;
  if (hiddenGpus > 0) lines.push(`+${hiddenGpus} more`);
  return lines;
}

/** `now`, `4m`, `3h 12m`: how long ago a reading was taken. */
export function formatReadingAge(capturedAt: string, now: number): string {
  const capturedMs = Date.parse(capturedAt);
  if (!Number.isFinite(capturedMs)) return "";
  const elapsed = now - capturedMs;
  return elapsed < 60_000 ? "now" : formatDuration(elapsed);
}

const STALE_READING_MS = 2 * 60_000;
const STALE_SU_READING_MS = 5 * 60_000;

/**
 * The age of a reading the environment has stopped renewing, or empty while
 * it is recent enough that the chips speak for themselves.
 */
export function staleReadingAge(capturedAt: string, now: number): string {
  const capturedMs = Date.parse(capturedAt);
  if (!Number.isFinite(capturedMs) || now - capturedMs <= STALE_READING_MS) return "";
  return formatReadingAge(capturedAt, now);
}

/** Same stale indicator for cluster SU/queue readings, which poll every minute. */
export function staleSuReadingAge(capturedAt: string, now: number): string {
  const capturedMs = Date.parse(capturedAt);
  if (!Number.isFinite(capturedMs) || now - capturedMs <= STALE_SU_READING_MS) return "";
  return formatReadingAge(capturedAt, now);
}

const REFUSED_NAME_CHARACTERS = 64;

export type GpuHostsEntry =
  | { readonly accepted: true; readonly hosts: ReadonlyArray<string> }
  | {
      readonly accepted: false;
      /** `name` is not a host name; `count` is a valid name past the limit. */
      readonly reason: "name" | "count";
      /** The name that was refused, cut short: the field accepts a paste of any length. */
      readonly refused: string;
    };

function parseSshHosts(
  text: string,
  limit: number,
  validate: (value: string) => unknown,
): GpuHostsEntry {
  const hosts: Array<string> = [];
  const seen = new Set<string>();
  for (const name of text.split(/[\s,]+/)) {
    if (name.length === 0 || seen.has(name)) continue;
    const reason = !validate(name) ? "name" : hosts.length >= limit ? "count" : null;
    if (reason !== null) {
      const refused = Array.from(name).slice(0, REFUSED_NAME_CHARACTERS).join("");
      return { accepted: false, reason, refused };
    }
    seen.add(name);
    hosts.push(name);
  }
  return { accepted: true, hosts };
}

/**
 * The host names typed into the GPU hosts field, separated by commas or
 * spaces, in the order typed and each once. Refuses the whole entry on the
 * first name `ssh` could misread, or on the first name past the limit.
 */
export function parseGpuHosts(text: string): GpuHostsEntry {
  return parseSshHosts(text, GPU_HOST_LIMIT, parseGpuSshTarget);
}

/** Same host list validation for SU credit hosts. */
export function parseSuCreditHosts(text: string): GpuHostsEntry {
  return parseSshHosts(text, SU_CREDIT_HOST_LIMIT, parseSuCreditSshTarget);
}

/** How close a window is to its limit; the bar's tone follows it. */
export type LimitPressure = "low" | "high" | "critical";

export function limitPressure(window: ServerProviderUsageWindow): LimitPressure {
  if (window.usedPercent >= 90) return "critical";
  return window.usedPercent >= 70 ? "high" : "low";
}

/** Share of the window's quota spent, 0 to 100, whole. */
export function usedPercent(window: ServerProviderUsageWindow): number {
  return Math.round(Math.max(0, Math.min(100, window.usedPercent)));
}

function tightest(
  windows: ReadonlyArray<ServerProviderUsageWindow>,
): ServerProviderUsageWindow | null {
  return windows.reduce<ServerProviderUsageWindow | null>(
    (most, window) => (most === null || window.usedPercent > most.usedPercent ? window : most),
    null,
  );
}

/**
 * The window the strip draws for one account: its most spent weekly window.
 * An account that reports no weekly window (a monthly or session-only plan)
 * shows its most spent window instead of vanishing from the strip.
 */
export function stripLimitWindows(
  account: Pick<LimitAccount, "limits">,
): ReadonlyArray<ServerProviderUsageWindow> {
  const windows = account.limits.windows;
  const weekly = tightest(windows.filter((window) => window.kind === "weekly"));
  if (weekly !== null) return [weekly];
  const fallback = tightest(windows);
  return fallback === null ? [] : [fallback];
}

/** How healthy an SU credit balance is, or `error` when its host could not be read. */
export type SuCreditTone = "healthy" | "low" | "critical" | "error";

export interface SuCreditChipEntry {
  readonly key: string;
  readonly label: string;
  /** Compact rounded balance (`19K`, `4.2K`, `420`) or `null` if unknown. */
  readonly value: string | null;
  /** Remaining share of allocation, 0 to 1. */
  readonly remainingShare: number;
  readonly tone: SuCreditTone;
  readonly authFailed: boolean;
  readonly running: number | null;
  readonly queued: number | null;
  readonly waitLabel: string | null;
  /** Compact tooltip lines: heading first, then 2–3 short detail lines. */
  readonly detailLines: ReadonlyArray<string>;
}

const WHOLE_SU_FORMATTER = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });

/**
 * Compact balance for the sidebar strip: rounded down to whole `K`/`M` for large
 * numbers (`19,628` -> `19K`, `4,280` -> `4.2K`) and exact integer below 1,000 (`420`).
 */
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
  return WHOLE_SU_FORMATTER.format(Math.round(value));
}

export function formatClusterWait(waitSeconds: number | null): string | null {
  if (waitSeconds === null || !Number.isFinite(waitSeconds)) return null;
  const clamped = Math.max(0, Math.round(waitSeconds));
  if (clamped < 60) return "<1m";
  if (clamped < 3_600) return `~${Math.round(clamped / 60)}m`;
  if (clamped < 86_400) return `~${Math.round(clamped / 3_600)}h`;
  return `~${Math.round(clamped / 86_400)}d`;
}

function formatSuWhole(value: number): string {
  return Number.isFinite(value) ? WHOLE_SU_FORMATTER.format(Math.round(value)) : "0";
}

function formatPercent(share: number): string {
  const pct = Math.max(0, Math.min(100, share * 100));
  return `${Math.round(pct)}%`;
}

function suCreditRemainingShare(account: SuCreditAccount): number {
  if (!Number.isFinite(account.allocation) || account.allocation <= 0) return 0;
  if (!Number.isFinite(account.balance)) return 0;
  return Math.max(0, Math.min(1, account.balance / account.allocation));
}

function suCreditTone(account: SuCreditAccount): SuCreditTone {
  const remaining = suCreditRemainingShare(account);
  if (remaining <= 0.1) return "critical";
  return remaining <= 0.25 ? "low" : "healthy";
}

function queueSummaryLine(queue: SuCreditQueue): string {
  const wait = formatClusterWait(queue.waitSeconds);
  const parts = [`${queue.running} run`, `${queue.queued} queued`];
  if (wait !== null) {
    parts.push(queue.waitSource === "jobs" ? `${wait} wait` : `${wait} queue`);
  }
  return parts.join(" · ");
}

function suAccountDetailLines(
  host: SuCreditHost,
  account: SuCreditAccount,
  queue: SuCreditQueue | null,
  authFailed: boolean,
): ReadonlyArray<string> {
  const hostName = boundStatusText(host.host, SU_CREDIT_HOST_MAX_LENGTH) || "Unnamed host";
  const project =
    account.project === null
      ? ""
      : boundStatusText(account.project, BASE_STATUS_LIMITS.nameCharacters);
  const heading = project.length > 0 ? `${hostName} · ${project}` : hostName;
  const remaining = suCreditRemainingShare(account);

  const lines = [
    heading,
    `${formatSuWhole(account.balance)} / ${formatSuWhole(account.allocation)} SU (${formatPercent(remaining)})`,
  ];
  if (queue !== null) {
    lines.push(queueSummaryLine(queue));
  }
  if (authFailed) {
    lines.push("Auth failed — re-authenticate");
  }
  return lines;
}

/** Flattens a monitored SU credits status into compact sidebar bar entries, bounded in count. */
export function suCreditChipEntries(status: SuCreditsStatus): {
  readonly entries: ReadonlyArray<SuCreditChipEntry>;
  readonly hiddenCount: number;
} {
  const all: SuCreditChipEntry[] = [];
  const seenHosts = new Map<string, number>();

  for (const host of status.hosts) {
    const occurrence = seenHosts.get(host.host) ?? 0;
    seenHosts.set(host.host, occurrence + 1);
    const hostName = boundStatusText(host.host, BASE_STATUS_LIMITS.nameCharacters) || "host";
    const authFailed = host.authFailed === true;
    const queue = host.queue ?? null;

    if (!host.ok || host.accounts.length === 0) {
      const cached = host.accounts[0] ?? null;
      const detail =
        host.detail === null
          ? ""
          : boundStatusText(host.detail, BASE_STATUS_LIMITS.detailCharacters);
      const heading = boundStatusText(host.host, SU_CREDIT_HOST_MAX_LENGTH) || "Unnamed host";
      const detailLines = [
        heading,
        ...(cached !== null
          ? [
              `Last balance: ${formatSuWhole(cached.balance)} / ${formatSuWhole(cached.allocation)} SU`,
            ]
          : []),
        authFailed
          ? detail.length > 0
            ? `Auth failed (${detail})`
            : "Auth failed — re-authenticate"
          : detail.length > 0
            ? `Unavailable (${detail})`
            : "Could not be read",
      ];
      all.push({
        key: `${occurrence}:${host.host}:error`,
        label: hostName,
        value: cached !== null ? formatSuCompact(cached.balance) : null,
        remainingShare: cached !== null ? suCreditRemainingShare(cached) : 0,
        tone: "error",
        authFailed,
        running: null,
        queued: null,
        waitLabel: null,
        detailLines,
      });
      continue;
    }

    for (const [accountIndex, account] of host.accounts.entries()) {
      const label =
        host.accounts.length === 1
          ? hostName
          : boundStatusText(
              account.project ?? account.account,
              BASE_STATUS_LIMITS.nameCharacters,
            ) || hostName;
      all.push({
        key: `${occurrence}:${host.host}:${accountIndex}:${account.account}`,
        label,
        value: formatSuCompact(account.balance),
        remainingShare: suCreditRemainingShare(account),
        tone: authFailed ? "error" : suCreditTone(account),
        authFailed,
        running: queue?.running ?? null,
        queued: queue?.queued ?? null,
        waitLabel: formatClusterWait(queue?.waitSeconds ?? null),
        detailLines: suAccountDetailLines(host, account, queue, authFailed),
      });
    }
  }

  const entries = all.slice(0, BASE_STATUS_LIMITS.suCreditEntries);
  return { entries, hiddenCount: all.length - entries.length };
}
