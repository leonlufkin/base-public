import {
  GPU_HOST_LIMIT,
  type GpuNode,
  type GpuStatus,
  parseGpuSshTarget,
} from "@t3tools/contracts";
import {
  HostProcessEnvironment,
  HostProcessHostname,
  HostProcessPlatform,
} from "@t3tools/shared/hostProcess";
import { listLoginShellCandidates } from "@t3tools/shared/shell";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Ref from "effect/Ref";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import * as ProcessRunner from "../processRunner.ts";
import * as ServerSettings from "../serverSettings.ts";
import {
  failedGpuNode,
  gpuNode,
  gpuNodeName,
  MAX_NVIDIA_SMI_OUTPUT_BYTES,
  NVIDIA_SMI_FAILED_EXIT_CODE,
  NVIDIA_SMI_SCRIPT,
  type NvidiaSmiReading,
  parseNvidiaSmiOutput,
} from "./nvidiaSmiOutput.ts";

/** Past `ssh`'s own connect timeout, so an unreachable host is reported as such. */
const READ_TIMEOUT = "40 seconds";
/** Just under the poll interval, so a subscriber joining mid-interval reuses the last read. */
const MIN_READ_INTERVAL_MS = 25_000;
const POLL_INTERVAL = "30 seconds";
/**
 * Longer than this between the starts of two reads and nobody was watching in
 * between: no subscriber, or the machine was asleep.
 */
const MAX_WATCH_GAP_MS = 120_000;
const READ_CONCURRENCY = 8;
const PROBE_OUTPUT_BYTES = 4096;

/**
 * Without a terminal there is nobody to answer a prompt, so `ssh` must fail
 * instead of asking. One connection per host is kept and shared by the reads
 * that follow: a host behind a relay or a proxy command can take most of ten
 * seconds to reach, and several at once took longer than a timeout that short.
 */
const SSH_OPTIONS =
  "-o BatchMode=yes -o ConnectTimeout=30 -o ControlMaster=auto -o ControlPersist=120 -o ControlPath=~/.ssh/base-gpu-%C";
/** What `ssh` exits with when it, not the command it ran, failed. */
const SSH_FAILED_EXIT_CODE = 255;

export class GpuStatusService extends Context.Service<
  GpuStatusService,
  {
    /**
     * The last status at once, then each new one. The nodes are read every
     * thirty seconds for as long as at least one subscriber listens, and not
     * otherwise.
     */
    readonly subscribe: () => Stream.Stream<GpuStatus>;
  }
>()("t3/gpuStatus/GpuStatusService") {}

/** One machine whose GPUs are read. */
interface Source {
  /** The name its node carries, unique among the sources of a status. */
  readonly node: string;
  /** The SSH destination, without a port; null for this machine. */
  readonly host: string | null;
  readonly port: number | null;
}

/**
 * When each free GPU was first seen free, in epoch milliseconds, by node and
 * GPU index. A stamp stands only while the service has kept watching: a read
 * that starts more than `MAX_WATCH_GAP_MS` after the one before it forgets
 * them all, so the GPUs it finds free count from then.
 */
type FreeSince = ReadonlyMap<string, ReadonlyMap<number, number>>;

interface State {
  readonly status: GpuStatus;
  readonly sources: ReadonlyArray<Source>;
  /** When the last read started, which the minimum interval counts from. */
  readonly lastReadStartedAtMs: number | null;
  readonly reading: boolean;
  readonly freeSince: FreeSince;
}

/** What one source answered: its GPUs, or why it could not be read. */
type SourceReading =
  | { readonly ok: true; readonly reading: NvidiaSmiReading }
  | { readonly ok: false; readonly detail: string };

const sameSources = (a: ReadonlyArray<Source>, b: ReadonlyArray<Source>) =>
  a.length === b.length &&
  a.every((source, index) => {
    const other = b[index];
    return source.node === other?.node && source.host === other.host && source.port === other.port;
  });

const emptyStatus = (sources: ReadonlyArray<Source>): GpuStatus => ({
  monitored: sources.length > 0,
  capturedAt: null,
  nodes: [],
});

const shellSingleQuote = (value: string) => `'${value.replaceAll("'", `'\\''`)}'`;

/** The command line a login shell runs to read `source`. */
const readCommand = (source: Source) => {
  if (source.host === null) return NVIDIA_SMI_SCRIPT;
  const port = source.port === null ? "" : ` -p ${source.port}`;
  return `ssh ${SSH_OPTIONS}${port} ${shellSingleQuote(source.host)} ${shellSingleQuote(NVIDIA_SMI_SCRIPT)}`;
};

/** Keep the full target as the node identity, including its SSH user and port. */
function gpuSources(configured: ReadonlyArray<string>, localNode: string | null) {
  const sources: Source[] = [];
  const seen = new Set<string>();
  if (localNode !== null) {
    sources.push({ node: localNode, host: null, port: null });
    seen.add(localNode);
  }
  const limit = sources.length + GPU_HOST_LIMIT;
  let skipped = 0;
  for (const entry of configured) {
    const node = entry.trim();
    if (node === "" || seen.has(node)) continue;
    seen.add(node);
    const target = parseGpuSshTarget(node);
    if (target === null || sources.length >= limit) {
      skipped += 1;
      continue;
    }
    sources.push({ node, ...target });
  }
  return { sources, skipped };
}

function exitDetail(source: Source, exitCode: number | null): string {
  if (exitCode === null) return "stopped before it finished";
  if (exitCode === NVIDIA_SMI_FAILED_EXIT_CODE) return `nvidia-smi failed (${exitCode})`;
  // `ssh` passes on what the host's shell exits with, so any other code is the transport's.
  return source.host !== null && exitCode === SSH_FAILED_EXIT_CODE
    ? `ssh failed (${exitCode})`
    : `failed (${exitCode})`;
}

function processFailureDetail(error: ProcessRunner.ProcessRunError): string {
  switch (error._tag) {
    case "ProcessTimeoutError":
      return "timed out";
    case "ProcessOutputLimitError":
      return "too much output";
    case "ProcessSpawnError":
      return "could not start";
    case "ProcessReadError":
    case "ProcessStdinError":
      return "could not be read";
  }
}

/**
 * The nodes of one round of readings, and the stamps the next round starts
 * from. A GPU read as free keeps the stamp it had or gets `nowMs`; one read as
 * not free loses its stamp; a node that could not be read keeps all of its.
 */
function nodesOf(
  sources: ReadonlyArray<Source>,
  readings: ReadonlyArray<SourceReading>,
  previous: FreeSince,
  nowMs: number,
): { readonly nodes: ReadonlyArray<GpuNode>; readonly freeSince: FreeSince } {
  const freeSince = new Map<string, ReadonlyMap<number, number>>();
  const nodes = sources.map((source, index): GpuNode => {
    const result = readings[index];
    const stamps = previous.get(source.node);
    if (result === undefined || !result.ok) {
      if (stamps !== undefined) freeSince.set(source.node, stamps);
      return failedGpuNode(source.node, result?.detail ?? "not read");
    }
    const kept = new Map<number, number>();
    let earliest: number | null = null;
    for (const gpu of result.reading.gpus) {
      if (!gpu.free) continue;
      const since = stamps?.get(gpu.index) ?? nowMs;
      kept.set(gpu.index, since);
      earliest = earliest === null ? since : Math.min(earliest, since);
    }
    freeSince.set(source.node, kept);
    return gpuNode({
      node: source.node,
      reading: result.reading,
      idleSeconds: earliest === null ? null : (nowMs - earliest) / 1000,
    });
  });
  return { nodes, freeSince };
}

const make = Effect.gen(function* () {
  const runner = yield* ProcessRunner.ProcessRunner;
  const serverSettings = yield* ServerSettings.ServerSettingsService;
  const fileSystem = yield* FileSystem.FileSystem;
  const environment = yield* HostProcessEnvironment;
  const platform = yield* HostProcessPlatform;
  const hostname = yield* HostProcessHostname;
  const scope = yield* Effect.scope;

  const localNode = gpuNodeName(hostname.split(".", 1)[0] ?? "") || "localhost";

  const stateRef = yield* Ref.make<State>({
    status: emptyStatus([]),
    sources: [],
    lastReadStartedAtMs: null,
    reading: false,
    freeSince: new Map(),
  });
  const changes = yield* PubSub.unbounded<GpuStatus>();
  const subscribers = yield* Ref.make<{
    readonly count: number;
    readonly poller: Fiber.Fiber<unknown> | null;
  }>({ count: 0, poller: null });
  const subscribersLock = yield* Semaphore.make(1);

  const exists = (candidate: string) =>
    fileSystem.exists(candidate).pipe(Effect.orElseSucceed(() => false));

  // A login shell, so the owner's PATH and SSH setup apply as they do in a terminal.
  const resolveLoginShell = Effect.gen(function* () {
    for (const candidate of listLoginShellCandidates(platform, environment.SHELL)) {
      if (yield* exists(candidate)) return candidate;
    }
    return "/bin/sh";
  });

  /**
   * Whether this machine has `nvidia-smi`. Asked once, the first time the
   * sources are needed; a machine does not grow GPUs while the server runs.
   */
  const hasLocalGpus = yield* Effect.cached(
    // No Mac has an NVIDIA GPU, so there is nothing to ask.
    platform === "darwin"
      ? Effect.succeed(false)
      : resolveLoginShell.pipe(
          Effect.flatMap((shell) =>
            runner.run({
              command: shell,
              args: ["-lc", "command -v nvidia-smi"],
              timeout: READ_TIMEOUT,
              maxOutputBytes: PROBE_OUTPUT_BYTES,
              outputMode: "truncate",
            }),
          ),
          Effect.map((result) => result.code !== null && Number(result.code) === 0),
          Effect.catch((cause) =>
            Effect.logWarning("Could not look for nvidia-smi on this machine", { cause }).pipe(
              Effect.as(false),
            ),
          ),
        ),
  );

  /**
   * This machine when it has GPUs, then the configured hosts. Settings are read
   * each time, so a change needs no restart; `fallback` stands when they cannot
   * be read.
   */
  const resolveSources = (fallback: ReadonlyArray<Source>) =>
    Effect.gen(function* () {
      const settings = yield* serverSettings.getSettings;
      return gpuSources(settings.gpuMonitorHosts, (yield* hasLocalGpus) ? localNode : null);
    }).pipe(
      Effect.catch((cause) =>
        Effect.logWarning("Could not read the GPU monitor settings", { cause }).pipe(
          Effect.as({ sources: fallback, skipped: 0 }),
        ),
      ),
    );

  const readSource = (shell: string, source: Source): Effect.Effect<SourceReading> =>
    runner
      .run({
        command: shell,
        args: ["-lc", readCommand(source)],
        timeout: READ_TIMEOUT,
        maxOutputBytes: MAX_NVIDIA_SMI_OUTPUT_BYTES,
      })
      .pipe(
        Effect.map((result): SourceReading => {
          const exitCode = result.code === null ? null : Number(result.code);
          if (exitCode !== 0) return { ok: false, detail: exitDetail(source, exitCode) };
          const reading = parseNvidiaSmiOutput(result.stdout);
          return reading.gpus.length === 0
            ? { ok: false, detail: "no GPU reported" }
            : { ok: true, reading };
        }),
        Effect.catch((cause) =>
          Effect.logDebug("Could not read a GPU node", { node: source.node, cause }).pipe(
            Effect.as<SourceReading>({ ok: false, detail: processFailureDetail(cause) }),
          ),
        ),
      );

  /**
   * Reads every source and publishes one status for them. When the settings
   * named other sources meanwhile, the result is dropped and those are read
   * straight away. It runs in the service's scope, so a subscriber that goes
   * away does not stop it for the rest.
   */
  const read = (first: ReadonlyArray<Source>) =>
    Effect.gen(function* () {
      const shell = yield* resolveLoginShell;
      let sources = first;
      while (sources.length > 0) {
        const current = sources;
        const readings = yield* Effect.forEach(current, (source) => readSource(shell, source), {
          concurrency: READ_CONCURRENCY,
        });
        const now = yield* DateTime.now;
        const nowMs = DateTime.toEpochMillis(now);
        const [status, next] = yield* Ref.modify(
          stateRef,
          (state): [readonly [GpuStatus | null, ReadonlyArray<Source>], State] => {
            if (!sameSources(state.sources, current)) {
              return [
                [null, state.sources],
                {
                  ...state,
                  lastReadStartedAtMs: nowMs,
                  reading: state.sources.length > 0,
                },
              ];
            }
            const { nodes, freeSince } = nodesOf(current, readings, state.freeSince, nowMs);
            const status: GpuStatus = {
              monitored: true,
              capturedAt: DateTime.formatIso(now),
              nodes,
            };
            return [[status, []], { ...state, status, freeSince, reading: false }];
          },
        );
        if (status !== null) yield* PubSub.publish(changes, status);
        sources = next;
      }
    }).pipe(Effect.onError(() => Ref.update(stateRef, (state) => ({ ...state, reading: false }))));

  /**
   * Brings the status in line with the sources configured now and starts a
   * read when one is due: none is running, and the last one for these sources
   * started long enough ago.
   */
  const request = Effect.gen(function* () {
    const { sources, skipped } = yield* resolveSources((yield* Ref.get(stateRef)).sources);
    yield* Effect.gen(function* () {
      const nowMs = yield* Clock.currentTimeMillis;
      const [start, emptied] = yield* Ref.modify(
        stateRef,
        (state): [readonly [boolean, GpuStatus | null], State] => {
          const changed = !sameSources(state.sources, sources);
          const status = changed ? emptyStatus(sources) : state.status;
          // A node that is no longer read is no longer known to be free.
          const kept = changed
            ? new Map(
                [...state.freeSince].filter(([node]) =>
                  sources.some((source) => source.node === node),
                ),
              )
            : state.freeSince;
          const sinceLastReadMs =
            state.lastReadStartedAtMs === null ? null : nowMs - state.lastReadStartedAtMs;
          // A read under way notices the change itself when it finishes.
          const start =
            sources.length > 0 &&
            !state.reading &&
            (changed || sinceLastReadMs === null || sinceLastReadMs >= MIN_READ_INTERVAL_MS);
          const next: State = { ...state, status, sources, freeSince: kept };
          return [
            [start, changed ? status : null],
            start
              ? {
                  ...next,
                  lastReadStartedAtMs: nowMs,
                  reading: true,
                  freeSince:
                    sinceLastReadMs !== null && sinceLastReadMs > MAX_WATCH_GAP_MS
                      ? new Map()
                      : kept,
                }
              : next,
          ];
        },
      );
      if (emptied !== null) yield* PubSub.publish(changes, emptied);
      if (skipped > 0 && (start || sources.length === 0)) {
        yield* Effect.logWarning("Skipped GPU monitor hosts that cannot be run", { skipped });
      }
      if (start) yield* Effect.forkIn(read(sources), scope);
    }).pipe(Effect.uninterruptible);
  });

  const poll = request.pipe(Effect.andThen(Effect.sleep(POLL_INTERVAL)), Effect.forever);

  const addSubscriber = subscribersLock.withPermits(1)(
    Effect.gen(function* () {
      const { count, poller } = yield* Ref.get(subscribers);
      yield* Ref.set(subscribers, {
        count: count + 1,
        poller: poller ?? (yield* Effect.forkIn(poll, scope)),
      });
    }),
  );

  const removeSubscriber = subscribersLock.withPermits(1)(
    Effect.gen(function* () {
      const { count, poller } = yield* Ref.get(subscribers);
      if (count > 1 || poller === null) {
        yield* Ref.set(subscribers, { count: Math.max(0, count - 1), poller });
        return;
      }
      yield* Ref.set(subscribers, { count: 0, poller: null });
      yield* Fiber.interrupt(poller);
    }),
  );

  const subscribe: GpuStatusService["Service"]["subscribe"] = () =>
    Stream.unwrap(
      Effect.gen(function* () {
        // First, so the last status is for the sources configured now and a
        // subscriber arriving after a quiet spell gets a fresh one soon after.
        yield* request;
        // Subscribe before taking the last status, so one that lands between
        // the two is delivered rather than dropped.
        const subscription = yield* PubSub.subscribe(changes);
        const last = (yield* Ref.get(stateRef)).status;
        yield* Effect.acquireRelease(Effect.uninterruptible(addSubscriber), () => removeSubscriber);
        return Stream.concat(Stream.make(last), Stream.fromSubscription(subscription));
      }),
    );

  return GpuStatusService.of({ subscribe });
});

export const layer = Layer.effect(GpuStatusService, make);
