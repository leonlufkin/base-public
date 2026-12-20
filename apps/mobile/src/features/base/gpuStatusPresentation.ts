import { GPU_HOST_MAX_LENGTH, type GpuNode, type GpuStatus } from "@t3tools/contracts";
import { formatDuration } from "@t3tools/shared/usageLimits";

/** How a chip is coloured: a node's state, or `error` when it could not be read. */
export type GpuChipTone = "idle" | "available" | "headroom" | "busy" | "error";

export interface GpuChip {
  readonly key: string;
  readonly node: string;
  /** `free/total`, or a cross for a node that could not be read. */
  readonly count: string;
  /** Share of the node's GPUs that are free, 0 to 1: how far the chip is filled. */
  readonly freeShare: number;
  readonly tone: GpuChipTone;
  /** What is known about the node, one fact per line. */
  readonly detail: ReadonlyArray<string>;
  readonly accessibilityLabel: string;
}

/** An environment can name many hosts; the strip scrolls, and still stops somewhere. */
export const GPU_CHIP_LIMIT = 64;
const DETAIL_LIMIT = 160;
const USER_NAME_LIMIT = 32;
const USER_LIMIT = 8;
const USER_SCAN_LIMIT = 64;
const COUNT_LIMIT = 9999;

/** Status strings come from other machines: one line, no control characters, a fixed length. */
function bounded(value: string, limit: number): string {
  return value
    .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, " ")
    .trim()
    .slice(0, limit)
    .trim();
}

function boundedCount(value: number): number {
  return Number.isFinite(value) ? Math.min(Math.max(Math.trunc(value), 0), COUNT_LIMIT) : 0;
}

function chipTone(node: GpuNode): GpuChipTone {
  if (!node.ok) return "error";
  return node.state ?? (node.free > 0 ? "available" : "busy");
}

const TONE_DESCRIPTION: Record<GpuChipTone, string> = {
  idle: "idle",
  available: "available now",
  headroom: "none free, some with room to spare",
  busy: "busy",
  error: "could not be read",
};

function duration(seconds: number): string {
  const minutes = Math.floor(seconds / 60);
  if (minutes < 1) return "under a minute";
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) {
    const rest = minutes % 60;
    return rest === 0 ? `${hours} h` : `${hours} h ${rest} min`;
  }
  return `${Math.floor(hours / 24)} days`;
}

function userList(users: ReadonlyArray<string>): string | null {
  const names = [
    ...new Set(
      users
        .slice(0, USER_SCAN_LIMIT)
        .map((user) => bounded(user, USER_NAME_LIMIT))
        .filter((user) => user.length > 0),
    ),
  ];
  if (names.length === 0) return null;
  const shown = names.slice(0, USER_LIMIT);
  return names.length > USER_LIMIT
    ? `${shown.join(", ")} and ${names.length - USER_LIMIT} more`
    : shown.join(", ");
}

function nodeDetail(node: GpuNode, tone: GpuChipTone): ReadonlyArray<string> {
  if (!node.ok) {
    const reason = bounded(node.detail ?? "", DETAIL_LIMIT);
    return [reason.length > 0 ? `Could not be read: ${reason}` : "Could not be read"];
  }
  const users = userList(node.users);
  return [
    `${boundedCount(node.free)} of ${boundedCount(node.total)} GPUs free`,
    TONE_DESCRIPTION[tone],
    node.powerWatts === null ? null : `${boundedCount(node.powerWatts)} W mean per GPU`,
    node.idleSeconds === null ? null : `free for ${duration(node.idleSeconds)}`,
    users === null ? "no users" : `users: ${users}`,
  ].filter((line) => line !== null);
}

/**
 * The strip's chips, one per node in the order the environment reports them.
 * Empty when the environment has nothing to read.
 */
export function gpuChips(status: GpuStatus | null): ReadonlyArray<GpuChip> {
  if (status === null || !status.monitored) return [];
  return status.nodes.slice(0, GPU_CHIP_LIMIT).map((node, index) => {
    const name = bounded(node.node, GPU_HOST_MAX_LENGTH) || "node";
    const tone = chipTone(node);
    const detail = nodeDetail(node, tone);
    const free = boundedCount(node.free);
    const total = boundedCount(node.total);
    return {
      key: `${index}:${name}`,
      node: name,
      count: node.ok ? `${free}/${total}` : "×",
      freeShare: node.ok && total > 0 ? Math.min(1, free / total) : 0,
      tone,
      detail,
      accessibilityLabel: `${name}: ${detail.join(", ")}`,
    };
  });
}

const STALE_READING_MS = 2 * 60_000;

/**
 * `4m`, `3h 12m`: the age of a reading the environment has stopped renewing.
 * Empty while the reading is recent enough that the chips speak for themselves.
 */
export function staleReadingAge(capturedAt: string | null, now: number): string {
  const captured = capturedAt === null ? Number.NaN : Date.parse(capturedAt);
  if (!Number.isFinite(captured) || now - captured <= STALE_READING_MS) return "";
  return formatDuration(now - captured);
}
