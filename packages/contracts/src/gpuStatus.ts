import * as Schema from "effect/Schema";

import { IsoDateTime, NonNegativeInt } from "./baseSchemas.ts";

/**
 * The GPUs of the machines the owner runs jobs on, as each machine's own
 * `nvidia-smi` reports them. An environment reads its own machine when that
 * has GPUs, and over SSH the hosts its `gpuMonitorHosts` setting names.
 */

export const GPU_HOST_LIMIT = 32;
export const GPU_HOST_MAX_LENGTH = 128;

// The login shell and ssh must both interpret the destination as one literal argument.
// Use an SSH alias for IPv6 addresses or more elaborate connection options.
const GPU_SSH_TARGET =
  /^((?:[a-zA-Z0-9_][a-zA-Z0-9._-]*@)?[a-zA-Z0-9][a-zA-Z0-9._-]*)(?::([1-9][0-9]{0,4}))?$/;

/** Shared by Settings and the environment that executes the GPU probe. */
export function parseGpuSshTarget(value: string) {
  if (value.length > GPU_HOST_MAX_LENGTH) return null;
  const match = GPU_SSH_TARGET.exec(value);
  if (!match?.[1]) return null;
  const port = match[2] ? Number(match[2]) : null;
  if (port !== null && port > 65535) return null;
  return { host: match[1], port };
}

/**
 * How a node is doing. `idle` has had a free GPU for at least thirty minutes,
 * `available` has one free now, `headroom` has none free but at least one with
 * memory or power to spare, `busy` is none of those.
 */
export const GpuNodeState = Schema.Literals(["idle", "available", "headroom", "busy"]);
export type GpuNodeState = typeof GpuNodeState.Type;

/** One GPU of a node. A value the machine did not report is null. */
export const GpuDevice = Schema.Struct({
  index: NonNegativeInt,
  /** Nothing runs on it: it draws little power and holds little memory. */
  free: Schema.Boolean,
  utilizationPercent: Schema.NullOr(NonNegativeInt),
  memoryUsedMiB: Schema.NullOr(NonNegativeInt),
  memoryTotalMiB: Schema.NullOr(NonNegativeInt),
  powerWatts: Schema.NullOr(NonNegativeInt),
  /** The accounts that own the compute processes on it. */
  users: Schema.Array(Schema.String),
});
export type GpuDevice = typeof GpuDevice.Type;

export const GpuNode = Schema.Struct({
  node: Schema.String,
  /** False when the node could not be read; `detail` then says why. */
  ok: Schema.Boolean,
  free: NonNegativeInt,
  total: NonNegativeInt,
  /** Mean draw per GPU. */
  powerWatts: Schema.NullOr(NonNegativeInt),
  /**
   * How long the node has had a free GPU, counted from when this environment
   * first saw it free; null while none is.
   */
  idleSeconds: Schema.NullOr(NonNegativeInt),
  /** The accounts with compute processes anywhere on the node. */
  users: Schema.Array(Schema.String),
  state: Schema.NullOr(GpuNodeState),
  detail: Schema.NullOr(Schema.String),
  gpus: Schema.Array(GpuDevice),
});
export type GpuNode = typeof GpuNode.Type;

export const GpuStatus = Schema.Struct({
  /** False when the environment has nothing to read: no GPUs of its own and no host named. */
  monitored: Schema.Boolean,
  /** When the nodes were last read; null before the first read. */
  capturedAt: Schema.NullOr(IsoDateTime),
  nodes: Schema.Array(GpuNode),
});
export type GpuStatus = typeof GpuStatus.Type;

export const GpuStatusInput = Schema.Struct({});
export type GpuStatusInput = typeof GpuStatusInput.Type;
