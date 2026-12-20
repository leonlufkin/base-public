import {
  GPU_HOST_MAX_LENGTH,
  type GpuDevice,
  type GpuNode,
  type GpuNodeState,
} from "@t3tools/contracts";

/**
 * What one machine says about its GPUs, and how that is read. The text comes
 * from another machine, so every field is bounded before it leaves this module.
 */

/**
 * Prints one `index, uuid, utilisation, memory used, memory total, power, power limit` row
 * per GPU, the line `#apps`, then one `uuid,account` row per compute process.
 * Exits 3 when `nvidia-smi` is missing or fails, so that is told apart from
 * the transport failing.
 */
export const NVIDIA_SMI_SCRIPT = [
  "nvidia-smi --query-gpu=index,uuid,utilization.gpu,memory.used,memory.total,power.draw,power.limit --format=csv,noheader,nounits || exit 3",
  "echo '#apps'",
  `nvidia-smi --query-compute-apps=gpu_uuid,pid --format=csv,noheader,nounits 2>/dev/null | while IFS=', ' read -r uuid pid; do printf '%s,%s\\n' "$uuid" "$(ps -o user= -p "$pid" 2>/dev/null | tr -d ' ')"; done`,
  "exit 0",
].join("\n");
export const NVIDIA_SMI_FAILED_EXIT_CODE = 3;

export const MAX_NVIDIA_SMI_OUTPUT_BYTES = 256 * 1024;
export const MAX_GPUS_PER_NODE = 64;

const MAX_USER_NAME_BYTES = 64;
const MAX_USERS_PER_GPU = 16;
const MAX_DETAIL_BYTES = 200;
const MAX_GPU_INDEX = 4095;
const MAX_UUID_LENGTH = 128;
const MAX_UTILIZATION_PERCENT = 100;
const MAX_MEMORY_MIB = 16 * 1024 * 1024;
const MAX_POWER_WATTS = 100_000;
const MAX_IDLE_SECONDS = 10 * 365 * 24 * 3600;

// Absolute ceilings suit training cards. On smaller GPUs also check the
// fraction of the device in use: 100 W can be an entire laptop GPU's budget.
const FREE_POWER_WATTS = 100;
const FREE_MEMORY_MIB = 1024;
const FREE_UTILIZATION_PERCENT = 5;
const SPARE_POWER_WATTS = 250;
const IDLE_STATE_SECONDS = 1800;

const APPS_MARKER = "#apps";
const GPU_ROW_FIELDS = 7;
const INDEX = /^\d{1,4}$/;
const NUMBER = /^\d+(?:\.\d+)?$/;

/** The GPUs of one machine, with what its node row is derived from. */
export interface NvidiaSmiReading {
  /** In index order. */
  readonly gpus: ReadonlyArray<GpuDevice>;
  /** Mean draw of the GPUs that reported one; null when none did. */
  readonly powerWatts: number | null;
  /** Whether any GPU has memory or power to spare. */
  readonly spare: boolean;
}

/** Cuts `value` to at most `maxBytes` of UTF-8 without splitting a character. */
function boundField(value: string, maxBytes: number): string {
  if (value.length * 3 <= maxBytes) return value;
  let bytes = 0;
  let end = 0;
  for (const character of value) {
    const codePoint = character.codePointAt(0) ?? 0;
    const size = codePoint < 0x80 ? 1 : codePoint < 0x800 ? 2 : codePoint < 0x10000 ? 3 : 4;
    if (bytes + size > maxBytes) break;
    bytes += size;
    end += character.length;
  }
  return value.slice(0, end);
}

/** A node's name as a status carries it. */
export const gpuNodeName = (name: string) => boundField(name, GPU_HOST_MAX_LENGTH);

/** Null for `[N/A]`, `[Not Supported]`, an absent field, or anything that is not a plain number. */
function parseBoundedNumber(value: string | undefined, maximum: number): number | null {
  if (value === undefined || !NUMBER.test(value)) return null;
  return Math.min(Number(value), maximum);
}

const roundOrNull = (value: number | null) => (value === null ? null : Math.round(value));

const byCodeUnit = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * Reads what `NVIDIA_SMI_SCRIPT` prints. Rows that name no GPU are skipped, as
 * are GPUs past `MAX_GPUS_PER_NODE` and a second row for an index already read.
 */
export function parseNvidiaSmiOutput(output: string): NvidiaSmiReading {
  const lines = (
    output.length > MAX_NVIDIA_SMI_OUTPUT_BYTES
      ? output.slice(0, MAX_NVIDIA_SMI_OUTPUT_BYTES)
      : output
  ).split("\n");

  const gpus: GpuDevice[] = [];
  const indexes = new Set<number>();
  const usersByUuid = new Map<string, Set<string>>();
  const usersByIndex = new Map<number, Set<string>>();
  let powerSum = 0;
  let powerCount = 0;
  let spare = false;

  let lineIndex = 0;
  for (; lineIndex < lines.length; lineIndex += 1) {
    const line = lines[lineIndex]?.trim() ?? "";
    if (line === APPS_MARKER) break;
    if (gpus.length >= MAX_GPUS_PER_NODE) continue;
    const fields = line.split(",", GPU_ROW_FIELDS).map((field) => field.trim());
    const [
      indexField,
      uuid,
      utilizationField,
      memoryUsedField,
      memoryTotalField,
      powerField,
      limitField,
    ] = fields;
    if (powerField === undefined || indexField === undefined || !INDEX.test(indexField)) {
      continue;
    }
    const index = Number(indexField);
    if (index > MAX_GPU_INDEX || indexes.has(index)) continue;
    indexes.add(index);

    const utilization = parseBoundedNumber(utilizationField, MAX_UTILIZATION_PERCENT);
    const memoryUsed = parseBoundedNumber(memoryUsedField, MAX_MEMORY_MIB);
    const memoryTotal = parseBoundedNumber(memoryTotalField, MAX_MEMORY_MIB);
    const power = parseBoundedNumber(powerField, MAX_POWER_WATTS);
    const limit = parseBoundedNumber(limitField, MAX_POWER_WATTS);
    const powerLimit = limit !== null && limit > 0 ? limit : null;

    // A value the machine did not report cannot count against the GPU, but a
    // GPU that reported nothing at all is not known to be free.
    const free =
      (utilization !== null || memoryUsed !== null || power !== null) &&
      (power === null ||
        (power < FREE_POWER_WATTS && (powerLimit === null || power < powerLimit / 4))) &&
      (memoryUsed === null ||
        (memoryUsed < FREE_MEMORY_MIB && (memoryTotal === null || memoryUsed < memoryTotal / 8))) &&
      (utilization === null || utilization < FREE_UTILIZATION_PERCENT);
    spare ||=
      (memoryTotal !== null && memoryUsed !== null && memoryUsed < memoryTotal / 2) ||
      (power !== null &&
        power < SPARE_POWER_WATTS &&
        (powerLimit !== null ? power < powerLimit / 2 : utilization !== null && utilization < 50));
    if (power !== null) {
      powerSum += power;
      powerCount += 1;
    }

    const users = new Set<string>();
    usersByIndex.set(index, users);
    if (uuid !== undefined && uuid !== "" && uuid.length <= MAX_UUID_LENGTH) {
      // The first GPU to claim a uuid keeps it.
      if (!usersByUuid.has(uuid)) usersByUuid.set(uuid, users);
    }
    gpus.push({
      index,
      free,
      utilizationPercent: roundOrNull(utilization),
      memoryUsedMiB: roundOrNull(memoryUsed),
      memoryTotalMiB: roundOrNull(memoryTotal),
      powerWatts: roundOrNull(power),
      users: [],
    });
  }

  for (lineIndex += 1; lineIndex < lines.length; lineIndex += 1) {
    const line = lines[lineIndex] ?? "";
    const separator = line.indexOf(",");
    if (separator < 0) continue;
    const users = usersByUuid.get(line.slice(0, separator).trim());
    if (users === undefined || users.size >= MAX_USERS_PER_GPU) continue;
    const user = boundField(line.slice(separator + 1).trim(), MAX_USER_NAME_BYTES);
    if (user !== "") users.add(user);
  }

  return {
    gpus: gpus
      .map((gpu) => ({ ...gpu, users: [...(usersByIndex.get(gpu.index) ?? [])].sort(byCodeUnit) }))
      .sort((a, b) => a.index - b.index),
    powerWatts: powerCount === 0 ? null : Math.round(powerSum / powerCount),
    spare,
  };
}

function nodeState(
  free: number,
  idleSeconds: number | null,
  reading: NvidiaSmiReading,
): GpuNodeState {
  if (free > 0) {
    return idleSeconds !== null && idleSeconds >= IDLE_STATE_SECONDS ? "idle" : "available";
  }
  return reading.spare ? "headroom" : "busy";
}

/**
 * The row of a node that was read. `idleSeconds` is how long its longest-free
 * GPU has been free; it counts only while the node has a free GPU.
 */
export function gpuNode(input: {
  readonly node: string;
  readonly reading: NvidiaSmiReading;
  readonly idleSeconds: number | null;
}): GpuNode {
  const { gpus } = input.reading;
  const free = gpus.filter((gpu) => gpu.free).length;
  const idleSeconds =
    free === 0 || input.idleSeconds === null
      ? null
      : Math.max(0, Math.min(Math.floor(input.idleSeconds), MAX_IDLE_SECONDS));
  return {
    node: gpuNodeName(input.node),
    ok: true,
    free,
    total: gpus.length,
    powerWatts: input.reading.powerWatts,
    idleSeconds,
    users: [...new Set(gpus.flatMap((gpu) => gpu.users))].sort(byCodeUnit),
    state: nodeState(free, idleSeconds, input.reading),
    detail: null,
    gpus,
  };
}

/** The row of a node that could not be read; `detail` says why in a few words. */
export function failedGpuNode(node: string, detail: string): GpuNode {
  return {
    node: gpuNodeName(node),
    ok: false,
    free: 0,
    total: 0,
    powerWatts: null,
    idleSeconds: null,
    users: [],
    state: null,
    detail: boundField(detail, MAX_DETAIL_BYTES),
    gpus: [],
  };
}
