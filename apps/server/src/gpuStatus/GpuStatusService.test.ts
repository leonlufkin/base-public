import type { GpuStatus } from "@t3tools/contracts";
import {
  HostProcessEnvironment,
  HostProcessHostname,
  HostProcessPlatform,
} from "@t3tools/shared/hostProcess";
import { describe, expect, it } from "@effect/vitest";
import * as Duration from "effect/Duration";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as TestClock from "effect/testing/TestClock";

import * as ProcessRunner from "../processRunner.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as GpuStatusService from "./GpuStatusService.ts";

const SHELL = "/bin/testsh";
const PROBE = "command -v nvidia-smi";

// Written out rather than imported, so a change to what runs on a host shows here.
const SCRIPT = String.raw`nvidia-smi --query-gpu=index,uuid,utilization.gpu,memory.used,memory.total,power.draw,power.limit --format=csv,noheader,nounits || exit 3
echo '#apps'
nvidia-smi --query-compute-apps=gpu_uuid,pid --format=csv,noheader,nounits 2>/dev/null | while IFS=', ' read -r uuid pid; do printf '%s,%s\n' "$uuid" "$(ps -o user= -p "$pid" 2>/dev/null | tr -d ' ')"; done
exit 0`;
const SSH_OPTIONS =
  "-o BatchMode=yes -o ConnectTimeout=30 -o ControlMaster=auto -o ControlPersist=120 -o ControlPath=~/.ssh/base-gpu-%C";
const SSH_GPU_BOX = String.raw`ssh ${SSH_OPTIONS} 'gpu-box' 'nvidia-smi --query-gpu=index,uuid,utilization.gpu,memory.used,memory.total,power.draw,power.limit --format=csv,noheader,nounits || exit 3
echo '\''#apps'\''
nvidia-smi --query-compute-apps=gpu_uuid,pid --format=csv,noheader,nounits 2>/dev/null | while IFS='\'', '\'' read -r uuid pid; do printf '\''%s,%s\n'\'' "$uuid" "$(ps -o user= -p "$pid" 2>/dev/null | tr -d '\'' '\'')"; done
exit 0'`;

const FREE = "0, 12, 81559, 60.10";
const BUSY = "100, 70000, 81559, 420.00";

type Respond = (
  input: ProcessRunner.ProcessRunInput,
) => Effect.Effect<ProcessRunner.ProcessRunOutput, ProcessRunner.ProcessRunError>;

const output = (stdout: string, code = 0): ProcessRunner.ProcessRunOutput => ({
  stdout,
  stderr: "",
  code: ChildProcessSpawner.ExitCode(code),
  timedOut: false,
  stdoutTruncated: false,
  stderrTruncated: false,
  stdoutInvalidUtf8: false,
  stderrInvalidUtf8: false,
});

/** What a host prints for GPUs given as `utilisation, memory used, memory total, power`. */
const gpus = (...rows: ReadonlyArray<string>) =>
  output(
    [...rows.map((row, index) => `${index}, GPU-${index}, ${row}`), "#apps", "GPU-0,leon", ""].join(
      "\n",
    ),
  );

/** The SSH host a run asks, or null when it runs on this machine. */
const hostOf = (input: ProcessRunner.ProcessRunInput) => {
  const command = input.args[1] ?? "";
  const prefix = `ssh ${SSH_OPTIONS} '`;
  return command.startsWith(prefix) ? (command.slice(prefix.length).split("'")[0] ?? null) : null;
};

/** A process runner that records each run and answers it as the test says. */
const makeProcess = (initial: Respond) => {
  const calls: ProcessRunner.ProcessRunInput[] = [];
  const state = { respond: initial };
  const layer = Layer.succeed(ProcessRunner.ProcessRunner, {
    run: (input) => {
      calls.push(input);
      return state.respond(input);
    },
  });
  return { calls, state, layer };
};

const provideService =
  (options: {
    readonly hosts?: ReadonlyArray<string>;
    readonly process: { readonly layer: Layer.Layer<ProcessRunner.ProcessRunner> };
    readonly platform?: NodeJS.Platform;
    readonly hostname?: string;
  }) =>
  <A, E>(
    effect: Effect.Effect<
      A,
      E,
      GpuStatusService.GpuStatusService | ServerSettings.ServerSettingsService
    >,
  ) =>
    effect.pipe(
      Effect.provide(
        GpuStatusService.layer.pipe(
          Layer.provideMerge(
            ServerSettings.layerTest({ gpuMonitorHosts: [...(options.hosts ?? [])] }),
          ),
          Layer.provide(options.process.layer),
          Layer.provide(
            Layer.succeed(
              FileSystem.FileSystem,
              FileSystem.makeNoop({ exists: (path) => Effect.succeed(path === SHELL) }),
            ),
          ),
        ),
      ),
      Effect.provideService(HostProcessEnvironment, { SHELL }),
      Effect.provideService(HostProcessPlatform, options.platform ?? "darwin"),
      Effect.provideService(HostProcessHostname, options.hostname ?? "mac.example"),
    );

/** Collects what one subscriber receives until its fiber is interrupted. */
const listen = Effect.fn(function* () {
  const gpuStatus = yield* GpuStatusService.GpuStatusService;
  const seen: GpuStatus[] = [];
  const fiber = yield* gpuStatus.subscribe().pipe(
    Stream.runForEach((status) => Effect.sync(() => seen.push(status))),
    Effect.forkChild,
  );
  return { seen, fiber };
});

/**
 * Lets every fiber that can run do so. The test clock yields only once per
 * step, and a subscriber reaches the command through several forked fibers.
 */
const settle = Effect.yieldNow.pipe(Effect.repeat({ times: 100 }));

const advance = (duration: Duration.Input) =>
  TestClock.adjust(duration).pipe(Effect.andThen(settle));

/** Steps through `count` poll intervals, letting each read land at its own time. */
const advancePolls = (count: number) =>
  advance("30 seconds").pipe(Effect.repeat({ times: count - 1 }));

const nodeNames = (status: GpuStatus | undefined) => status?.nodes.map((node) => node.node);

const UNMONITORED: GpuStatus = { monitored: false, capturedAt: null, nodes: [] };
const UNREAD: GpuStatus = { monitored: true, capturedAt: null, nodes: [] };

describe("GpuStatusService", () => {
  it.effect("runs nothing on a Mac with no host named", () => {
    const process = makeProcess(() => Effect.succeed(gpus(FREE)));
    return Effect.gen(function* () {
      const { seen, fiber } = yield* listen();
      yield* advance("5 minutes");
      yield* Fiber.interrupt(fiber);
      expect(seen).toEqual([UNMONITORED]);
      expect(process.calls).toHaveLength(0);
    }).pipe(provideService({ process }));
  });

  it.effect("looks for nvidia-smi once on Linux and runs nothing more when there is none", () => {
    const process = makeProcess(() => Effect.succeed(output("", 1)));
    return Effect.gen(function* () {
      const first = yield* listen();
      const second = yield* listen();
      yield* advance("5 minutes");
      yield* Fiber.interrupt(first.fiber);
      yield* Fiber.interrupt(second.fiber);
      const third = yield* listen();
      yield* advance("5 minutes");
      yield* Fiber.interrupt(third.fiber);
      expect([first.seen, second.seen, third.seen]).toEqual([
        [UNMONITORED],
        [UNMONITORED],
        [UNMONITORED],
      ]);
      expect(process.calls).toEqual([
        expect.objectContaining({ command: SHELL, args: ["-lc", PROBE] }),
      ]);
    }).pipe(provideService({ process, platform: "linux" }));
  });

  it.effect("reads this machine first when it has nvidia-smi, under its short host name", () => {
    const process = makeProcess((input) =>
      Effect.succeed(
        input.args[1] === PROBE
          ? output("/usr/bin/nvidia-smi\n")
          : hostOf(input) === null
            ? gpus(FREE, BUSY)
            : gpus(BUSY),
      ),
    );
    return Effect.gen(function* () {
      yield* TestClock.setTime(Date.UTC(2026, 0, 2, 3, 4, 5));
      const { seen, fiber } = yield* listen();
      yield* settle;
      expect(seen).toHaveLength(2);
      expect(seen[0]).toEqual(UNREAD);
      expect(seen[1]).toMatchObject({ monitored: true, capturedAt: "2026-01-02T03:04:05.000Z" });
      expect(seen[1]?.nodes.map((node) => [node.node, node.ok, node.free, node.total])).toEqual([
        ["h6", true, 1, 2],
        ["gpu-box", true, 0, 1],
      ]);
      expect(seen[1]?.nodes[0]?.gpus[0]?.users).toEqual(["leon"]);
      expect(process.calls).toHaveLength(3);
      expect(process.calls[0]).toMatchObject({ command: SHELL, args: ["-lc", PROBE] });
      // `h6` is this machine, so it is not also asked over SSH.
      expect(process.calls.slice(1)).toEqual([
        expect.objectContaining({
          command: SHELL,
          args: ["-lc", SCRIPT],
          timeout: "40 seconds",
          maxOutputBytes: 256 * 1024,
        }),
        expect.objectContaining({ command: SHELL, args: ["-lc", SSH_GPU_BOX] }),
      ]);

      // The answer holds for as long as the server runs.
      yield* advance("30 seconds");
      yield* Fiber.interrupt(fiber);
      expect(process.calls.map((call) => call.args[1])).toEqual([
        PROBE,
        SCRIPT,
        SSH_GPU_BOX,
        SCRIPT,
        SSH_GPU_BOX,
      ]);
    }).pipe(
      provideService({
        hosts: ["h6", "gpu-box"],
        process,
        platform: "linux",
        hostname: "h6.cluster.example",
      }),
    );
  });

  it.effect("asks a named host through SSH, without a prompt and within bounds", () => {
    const process = makeProcess(() => Effect.succeed(gpus(BUSY, FREE)));
    return Effect.gen(function* () {
      const { seen, fiber } = yield* listen();
      yield* settle;
      yield* Fiber.interrupt(fiber);
      expect(seen.map(nodeNames)).toEqual([[], ["gpu-box"]]);
      expect(seen[1]?.nodes[0]).toMatchObject({ ok: true, free: 1, total: 2, state: "available" });
      expect(process.calls).toEqual([
        expect.objectContaining({
          command: SHELL,
          args: ["-lc", SSH_GPU_BOX],
          timeout: "40 seconds",
          maxOutputBytes: 256 * 1024,
        }),
      ]);
    }).pipe(provideService({ hosts: ["gpu-box"], process }));
  });

  it.effect("shows a host that could not be read as an error beside the ones that were", () => {
    const process = makeProcess((input) => {
      switch (hostOf(input)) {
        case "down":
          return Effect.succeed(output("", 255));
        case "no-driver":
          return Effect.succeed(output("", 3));
        case "odd":
          return Effect.succeed(output("", 127));
        case "empty":
          return Effect.succeed(output("Last login: today\n#apps\n"));
        case "slow":
          return Effect.fail(
            new ProcessRunner.ProcessTimeoutError({
              command: input.command,
              argumentCount: input.args.length,
              timeoutMs: 20_000,
            }),
          );
        case "loud":
          return Effect.fail(
            new ProcessRunner.ProcessOutputLimitError({
              command: input.command,
              argumentCount: input.args.length,
              stream: "stdout",
              maxBytes: 256 * 1024,
              observedBytes: 300 * 1024,
            }),
          );
        default:
          return Effect.succeed(gpus(FREE));
      }
    });
    return Effect.gen(function* () {
      const { seen, fiber } = yield* listen();
      yield* settle;
      yield* Fiber.interrupt(fiber);
      expect(seen.at(-1)?.nodes.map((node) => [node.node, node.ok, node.detail])).toEqual([
        ["good", true, null],
        ["down", false, "ssh failed (255)"],
        ["no-driver", false, "nvidia-smi failed (3)"],
        ["odd", false, "failed (127)"],
        ["empty", false, "no GPU reported"],
        ["slow", false, "timed out"],
        ["loud", false, "too much output"],
        ["last", true, null],
      ]);
      expect(seen.at(-1)?.nodes[1]).toEqual({
        node: "down",
        ok: false,
        free: 0,
        total: 0,
        powerWatts: null,
        idleSeconds: null,
        users: [],
        state: null,
        detail: "ssh failed (255)",
        gpus: [],
      });
    }).pipe(
      provideService({
        hosts: ["good", "down", "no-driver", "odd", "empty", "slow", "loud", "last"],
        process,
      }),
    );
  });

  it.effect(
    "probes distinct forwarded ports with the requested SSH user, without truncating identity",
    () => {
      const process = makeProcess(() => Effect.succeed(gpus(FREE)));
      const destination = `gpu-user@${"a".repeat(55)}.lab.example`;
      const hosts = [destination, `${destination}:2201`, `${destination}:2202`, "box:65535"];
      return Effect.gen(function* () {
        const { seen, fiber } = yield* listen();
        yield* settle;
        yield* Fiber.interrupt(fiber);
        expect(seen.map(nodeNames)).toEqual([[], hosts]);
        expect(process.calls.map((call) => call.args[1])).toEqual([
          SSH_GPU_BOX.replace("'gpu-box'", `'${destination}'`),
          SSH_GPU_BOX.replace("'gpu-box'", `-p 2201 '${destination}'`),
          SSH_GPU_BOX.replace("'gpu-box'", `-p 2202 '${destination}'`),
          SSH_GPU_BOX.replace("'gpu-box'", "-p 65535 'box'"),
        ]);
      }).pipe(provideService({ hosts: [...hosts, `${destination}:2201`], process }));
    },
  );

  it.effect("refuses unsafe SSH targets even from settings written outside the web client", () => {
    const process = makeProcess(() => Effect.succeed(gpus(FREE)));
    return Effect.gen(function* () {
      const { seen, fiber } = yield* listen();
      yield* settle;
      yield* Fiber.interrupt(fiber);
      expect(seen.map(nodeNames)).toEqual([[], ["good", "also.good_1-b"]]);
      expect(process.calls.map(hostOf)).toEqual(["good", "also.good_1-b"]);
    }).pipe(
      provideService({
        hosts: [
          "-oProxyCommand=touch /tmp/owned",
          "good",
          "box; touch /tmp/owned",
          "user@-oProxyCommand=bad",
          "-opt@box",
          "user@box:0",
          "box:65536",
          "user@box:22 -oProxyCommand=bad",
          "user@box:22;id",
          "user@other@box",
          "$(touch /tmp/owned)",
          "it's",
          "good",
          "also.good_1-b",
        ],
        process,
      }),
    );
  });

  it.effect("reads nothing when every host named is refused", () => {
    const process = makeProcess(() => Effect.succeed(gpus(FREE)));
    return Effect.gen(function* () {
      const { seen, fiber } = yield* listen();
      yield* advance("5 minutes");
      yield* Fiber.interrupt(fiber);
      expect(seen).toEqual([UNMONITORED]);
      expect(process.calls).toHaveLength(0);
    }).pipe(provideService({ hosts: ["-oProxyCommand=touch /tmp/owned", "a b"], process }));
  });

  it.effect("reads at most 32 hosts, 8 at a time", () => {
    const flight = { now: 0, most: 0 };
    const process = makeProcess(() =>
      Effect.gen(function* () {
        flight.now += 1;
        flight.most = Math.max(flight.most, flight.now);
        yield* Effect.yieldNow;
        flight.now -= 1;
        return gpus(FREE);
      }),
    );
    return Effect.gen(function* () {
      const { seen, fiber } = yield* listen();
      yield* settle;
      yield* settle;
      yield* Fiber.interrupt(fiber);
      expect(seen.at(-1)?.nodes).toHaveLength(32);
      expect(nodeNames(seen.at(-1))?.at(-1)).toBe("n31");
      expect(process.calls).toHaveLength(32);
      expect(flight.most).toBe(8);
    }).pipe(
      provideService({ hosts: Array.from({ length: 40 }, (_, index) => `n${index}`), process }),
    );
  });

  it.effect("counts how long a GPU has been free across reads", () => {
    const process = makeProcess(() => Effect.succeed(gpus(FREE, BUSY)));
    const latest = (seen: ReadonlyArray<GpuStatus>) => {
      const node = seen.at(-1)?.nodes[0];
      return [node?.ok, node?.free, node?.idleSeconds, node?.state];
    };
    return Effect.gen(function* () {
      const { seen, fiber } = yield* listen();
      yield* settle;
      expect(latest(seen)).toEqual([true, 1, 0, "available"]);
      yield* advancePolls(20);
      expect(latest(seen)).toEqual([true, 1, 600, "available"]);

      // A read that fails says nothing about the GPU, so its stamp stays.
      process.state.respond = () => Effect.succeed(output("", 255));
      yield* advancePolls(1);
      expect(latest(seen)).toEqual([false, 0, null, null]);

      // The node counts from its longest-free GPU, not the one that just came free.
      process.state.respond = () => Effect.succeed(gpus(FREE, FREE));
      yield* advancePolls(1);
      expect(latest(seen)).toEqual([true, 2, 660, "available"]);
      yield* advancePolls(37);
      expect(latest(seen)).toEqual([true, 2, 1770, "available"]);
      yield* advancePolls(1);
      expect(latest(seen)).toEqual([true, 2, 1800, "idle"]);

      // The first GPU is taken: what is left has been free since the second came free.
      process.state.respond = () => Effect.succeed(gpus(BUSY, FREE));
      yield* advancePolls(1);
      expect(latest(seen)).toEqual([true, 1, 1170, "available"]);

      process.state.respond = () => Effect.succeed(gpus(BUSY, BUSY));
      yield* advancePolls(1);
      expect(latest(seen)).toEqual([true, 0, null, "busy"]);

      // Free again counts from now, not from before it was busy.
      process.state.respond = () => Effect.succeed(gpus(FREE, BUSY));
      yield* advancePolls(1);
      expect(latest(seen)).toEqual([true, 1, 0, "available"]);
      yield* advancePolls(1);
      expect(latest(seen)).toEqual([true, 1, 30, "available"]);
      yield* Fiber.interrupt(fiber);
    }).pipe(provideService({ hosts: ["box"], process }));
  });

  it.effect("shares one read among subscribers that arrive while it runs", () => {
    const gate = Deferred.makeUnsafe<ProcessRunner.ProcessRunOutput>();
    const process = makeProcess(() => Deferred.await(gate));
    return Effect.gen(function* () {
      const first = yield* listen();
      const second = yield* listen();
      yield* settle;
      expect(process.calls).toHaveLength(1);
      expect([first.seen, second.seen]).toEqual([[UNREAD], [UNREAD]]);

      yield* Deferred.succeed(gate, gpus(FREE));
      yield* settle;
      yield* Fiber.interrupt(first.fiber);
      yield* Fiber.interrupt(second.fiber);
      expect(first.seen.map(nodeNames)).toEqual([[], ["box"]]);
      expect(second.seen.map(nodeNames)).toEqual([[], ["box"]]);
      expect(process.calls).toHaveLength(1);
    }).pipe(provideService({ hosts: ["box"], process }));
  });

  it.effect("reads at most once per 25 seconds however subscribers come and go", () => {
    const process = makeProcess(() => Effect.succeed(gpus(FREE)));
    return Effect.gen(function* () {
      const first = yield* listen();
      yield* settle;
      expect(process.calls).toHaveLength(1);
      yield* Fiber.interrupt(first.fiber);

      // A subscriber that arrives inside the interval gets the last status without a read.
      yield* advance("20 seconds");
      const second = yield* listen();
      yield* settle;
      expect(second.seen.map(nodeNames)).toEqual([["box"]]);
      expect(process.calls).toHaveLength(1);
      yield* Fiber.interrupt(second.fiber);

      yield* advance("5 seconds");
      const third = yield* listen();
      yield* settle;
      expect(third.seen).toHaveLength(2);
      expect(process.calls).toHaveLength(2);
      yield* Fiber.interrupt(third.fiber);
    }).pipe(provideService({ hosts: ["box"], process }));
  });

  it.effect("polls every 30 seconds only while someone is subscribed", () => {
    const process = makeProcess(() => Effect.succeed(gpus(FREE)));
    return Effect.gen(function* () {
      const first = yield* listen();
      const second = yield* listen();
      yield* settle;
      expect(process.calls).toHaveLength(1);
      yield* advance("30 seconds");
      expect(process.calls).toHaveLength(2);
      yield* advance("30 seconds");
      expect(process.calls).toHaveLength(3);
      expect(first.seen).toHaveLength(4);
      expect(second.seen).toHaveLength(4);

      yield* Fiber.interrupt(first.fiber);
      yield* advance("30 seconds");
      expect(process.calls).toHaveLength(4);

      yield* Fiber.interrupt(second.fiber);
      yield* advance("10 minutes");
      expect(process.calls).toHaveLength(4);

      const third = yield* listen();
      yield* settle;
      expect(process.calls).toHaveLength(5);
      expect(third.seen).toHaveLength(2);
      yield* Fiber.interrupt(third.fiber);
    }).pipe(provideService({ hosts: ["box"], process }));
  });

  it.effect("follows a change of the hosts named: an empty status at once, then a read", () => {
    const process = makeProcess(() => Effect.succeed(gpus(FREE)));
    return Effect.gen(function* () {
      const serverSettings = yield* ServerSettings.ServerSettingsService;
      const first = yield* listen();
      yield* settle;
      expect(first.seen.map(nodeNames)).toEqual([[], ["east"]]);

      // Well inside the minimum interval: a new set of hosts does not wait for it.
      yield* advance("5 seconds");
      yield* serverSettings.updateSettings({ gpuMonitorHosts: ["east", "west"] });
      const second = yield* listen();
      yield* settle;
      expect(first.seen.slice(2)).toEqual([UNREAD, expect.objectContaining({ monitored: true })]);
      expect(first.seen.map(nodeNames)).toEqual([[], ["east"], [], ["east", "west"]]);
      expect(second.seen.map(nodeNames)).toEqual([[], ["east", "west"]]);
      expect(process.calls.map(hostOf)).toEqual(["east", "east", "west"]);
      yield* Fiber.interrupt(second.fiber);

      // The poller picks a change up by itself, and stops reading when no host is left.
      yield* serverSettings.updateSettings({ gpuMonitorHosts: [] });
      yield* advance("5 minutes");
      yield* Fiber.interrupt(first.fiber);
      expect(first.seen.at(-1)).toEqual(UNMONITORED);
      expect(first.seen).toHaveLength(5);
      expect(process.calls).toHaveLength(3);
    }).pipe(provideService({ hosts: ["east"], process }));
  });

  it.effect("drops a read the hosts changed under, and reads the new ones straight away", () => {
    const gate = Deferred.makeUnsafe<ProcessRunner.ProcessRunOutput>();
    const process = makeProcess((input) =>
      hostOf(input) === "east" ? Deferred.await(gate) : Effect.succeed(gpus(BUSY)),
    );
    return Effect.gen(function* () {
      const serverSettings = yield* ServerSettings.ServerSettingsService;
      const first = yield* listen();
      yield* settle;
      yield* serverSettings.updateSettings({ gpuMonitorHosts: ["west"] });
      const second = yield* listen();
      yield* settle;
      expect(process.calls.map(hostOf)).toEqual(["east"]);

      yield* Deferred.succeed(gate, gpus(FREE));
      yield* settle;
      yield* Fiber.interrupt(first.fiber);
      yield* Fiber.interrupt(second.fiber);
      expect(first.seen.map(nodeNames)).toEqual([[], [], ["west"]]);
      expect(second.seen.map(nodeNames)).toEqual([[], ["west"]]);
      expect(process.calls.map(hostOf)).toEqual(["east", "west"]);
    }).pipe(provideService({ hosts: ["east"], process }));
  });

  it.effect("counts a free GPU from now after a spell with nobody watching", () => {
    const process = makeProcess(() => Effect.succeed(gpus(FREE)));
    const latest = (seen: ReadonlyArray<GpuStatus>) => {
      const node = seen.at(-1)?.nodes[0];
      return [node?.idleSeconds, node?.state];
    };
    return Effect.gen(function* () {
      const first = yield* listen();
      yield* advancePolls(2);
      expect(latest(first.seen)).toEqual([60, "available"]);
      yield* Fiber.interrupt(first.fiber);

      // Nobody saw whether the GPU stayed free, so the forty minutes do not count.
      yield* advance("40 minutes");
      const second = yield* listen();
      yield* settle;
      expect(latest(second.seen)).toEqual([0, "available"]);
      yield* advancePolls(59);
      expect(latest(second.seen)).toEqual([1770, "available"]);
      yield* advancePolls(1);
      expect(latest(second.seen)).toEqual([1800, "idle"]);
      yield* Fiber.interrupt(second.fiber);
    }).pipe(provideService({ hosts: ["box"], process }));
  });

  it.effect("forgets how long a host's GPU was free once the host is no longer named", () => {
    const process = makeProcess(() => Effect.succeed(gpus(FREE)));
    return Effect.gen(function* () {
      const serverSettings = yield* ServerSettings.ServerSettingsService;
      const { seen, fiber } = yield* listen();
      yield* advancePolls(4);
      expect(seen.at(-1)?.nodes[0]?.idleSeconds).toBe(120);

      yield* serverSettings.updateSettings({ gpuMonitorHosts: [] });
      yield* advancePolls(1);
      yield* serverSettings.updateSettings({ gpuMonitorHosts: ["box"] });
      yield* advancePolls(1);
      yield* Fiber.interrupt(fiber);
      expect(seen.at(-1)?.nodes[0]?.idleSeconds).toBe(0);
    }).pipe(provideService({ hosts: ["box"], process }));
  });
});
