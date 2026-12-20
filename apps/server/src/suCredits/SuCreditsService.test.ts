import type { SuCreditsStatus } from "@t3tools/contracts";
import {
  HostProcessEnvironment,
  HostProcessHostname,
  HostProcessPlatform,
} from "@t3tools/shared/hostProcess";
import { describe, expect, it } from "@effect/vitest";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as TestClock from "effect/testing/TestClock";

import * as ProcessRunner from "../processRunner.ts";
import * as ServerSettings from "../serverSettings.ts";
import {
  MYJOBS_SECTION_MARKER,
  MYPROJECT_SCRIPT,
  MYSTART_SECTION_MARKER,
  QUEUE_SECTION_MARKER,
  SU_SECTION_MARKER,
  TIME_SECTION_MARKER,
} from "./myprojectOutput.ts";
import * as SuCreditsService from "./SuCreditsService.ts";

const SHELL = "/bin/testsh";
const HOME = "/home/tester";
const ACES_CERT_SCRIPT = `${HOME}/.ssh/aces_cert.sh`;
const PROBE = "command -v myproject";
const SSH_OPTIONS =
  "-o BatchMode=yes -o ConnectTimeout=20 -o ControlMaster=auto -o ControlPersist=180 -o ControlPath=~/.ssh/base-su-%C";

const SAMPLE_TIME = Math.floor(Date.parse("2026-12-19T23:30:00-06:00") / 1000);
const SAMPLE_ACES = [
  TIME_SECTION_MARKER,
  String(SAMPLE_TIME),
  "-0600",
  SU_SECTION_MARKER,
  "|  Account   |  FY  | Default | Allocation |Used & Pending SUs|   Balance  |          PI        |",
  "|100000000001|  2027|        Y|    20000.00|            371.75|    19628.25|Rivera, Jordan      |",
  "   Account       Project",
  " 100000000001   PROJ26001",
  MYJOBS_SECTION_MARKER,
  "2586001|RUNNING|2026-12-19T22:00:00",
  "2586002|PENDING|2026-12-19T23:44:00",
  MYSTART_SECTION_MARKER,
  "2586002|2026-12-19T23:44:00|(Priority)",
  QUEUE_SECTION_MARKER,
  "2026-12-20T00:00:00|(Priority)",
].join("\n");

type Respond = (
  input: ProcessRunner.ProcessRunInput,
) => Effect.Effect<ProcessRunner.ProcessRunOutput, ProcessRunner.ProcessRunError>;

const output = (stdout: string, code = 0, stderr = ""): ProcessRunner.ProcessRunOutput => ({
  stdout,
  stderr,
  code: ChildProcessSpawner.ExitCode(code),
  timedOut: false,
  stdoutTruncated: false,
  stderrTruncated: false,
  stdoutInvalidUtf8: false,
  stderrInvalidUtf8: false,
});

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
    readonly existingPaths?: ReadonlyArray<string>;
  }) =>
  <A, E>(
    effect: Effect.Effect<
      A,
      E,
      SuCreditsService.SuCreditsService | ServerSettings.ServerSettingsService
    >,
  ) => {
    const existing = new Set([SHELL, ...(options.existingPaths ?? [])]);
    return effect.pipe(
      Effect.provide(
        SuCreditsService.layer.pipe(
          Layer.provideMerge(
            ServerSettings.layerTest({ suCreditHosts: [...(options.hosts ?? [])] }),
          ),
          Layer.provide(options.process.layer),
          Layer.provide(
            Layer.succeed(
              FileSystem.FileSystem,
              FileSystem.makeNoop({ exists: (path) => Effect.succeed(existing.has(path)) }),
            ),
          ),
        ),
      ),
      Effect.provideService(HostProcessEnvironment, { SHELL, HOME }),
      Effect.provideService(HostProcessPlatform, options.platform ?? "darwin"),
      Effect.provideService(HostProcessHostname, options.hostname ?? "mac.example"),
    );
  };

const listen = Effect.fn(function* () {
  const suCredits = yield* SuCreditsService.SuCreditsService;
  const seen: SuCreditsStatus[] = [];
  const fiber = yield* suCredits.subscribe().pipe(
    Stream.runForEach((status) => Effect.sync(() => seen.push(status))),
    Effect.forkChild,
  );
  return { seen, fiber };
});

const settle = Effect.yieldNow.pipe(Effect.repeat({ times: 100 }));
const advance = (duration: Duration.Input) =>
  TestClock.adjust(duration).pipe(Effect.andThen(settle));

describe("SuCreditsService", () => {
  it.effect("runs nothing on a Mac with no SU credit hosts configured", () => {
    const process = makeProcess(() => Effect.succeed(output(SAMPLE_ACES)));
    return Effect.gen(function* () {
      const { seen, fiber } = yield* listen();
      yield* settle;
      expect(seen).toEqual([{ monitored: false, capturedAt: null, hosts: [] }]);
      expect(process.calls).toHaveLength(0);
      yield* Fiber.interrupt(fiber);
    }).pipe(provideService({ process }));
  });

  it.effect(
    "reads configured SSH aliases, explicit user@host:port targets, and Slurm queue",
    () => {
      const process = makeProcess(() => Effect.succeed(output(SAMPLE_ACES)));
      return Effect.gen(function* () {
        const { seen, fiber } = yield* listen();
        yield* settle;
        expect(process.calls).toHaveLength(2);
        expect(process.calls[0]?.args[1]).toBe(`ssh ${SSH_OPTIONS} 'aces' '${MYPROJECT_SCRIPT}'`);
        expect(process.calls[1]?.args[1]).toBe(
          `ssh ${SSH_OPTIONS} -p 2222 'researcher@login.hpc.example.edu' '${MYPROJECT_SCRIPT}'`,
        );
        const latest = seen.at(-1);
        expect(latest?.monitored).toBe(true);
        expect(latest?.capturedAt).not.toBeNull();
        expect(latest?.hosts[0]?.accounts[0]?.balance).toBe(19628.25);
        expect(latest?.hosts[0]?.queue).toEqual({
          running: 1,
          queued: 1,
          waitSeconds: 14 * 60,
          waitSource: "jobs",
        });
        yield* Fiber.interrupt(fiber);
      }).pipe(
        provideService({
          hosts: ["aces", "researcher@login.hpc.example.edu:2222"],
          process,
        }),
      );
    },
  );

  it.effect(
    "flags auth failures distinctly from myproject errors and keeps last known accounts on failure",
    () => {
      let failAces = false;
      const process = makeProcess((input) => {
        const command = input.args[1] ?? "";
        if (command.includes("'broken-ssh'")) {
          return Effect.succeed(output("", 255, "Permission denied (publickey)."));
        }
        if (command.includes("'no-myproject'")) return Effect.succeed(output("", 3));
        if (failAces) return Effect.succeed(output("", 255, "Permission denied (publickey)."));
        return Effect.succeed(output(SAMPLE_ACES));
      });
      return Effect.gen(function* () {
        const { seen, fiber } = yield* listen();
        yield* settle;
        const first = seen.at(-1);
        expect(first?.hosts[1]).toEqual({
          host: "broken-ssh",
          ok: false,
          authFailed: true,
          detail: "auth failed",
          accounts: [],
          queue: null,
        });
        expect(first?.hosts[2]).toEqual({
          host: "no-myproject",
          ok: false,
          authFailed: false,
          detail: "myproject failed (3)",
          accounts: [],
          queue: null,
        });

        failAces = true;
        yield* advance("1 minute");
        const second = seen.at(-1);
        expect(second?.hosts[0]?.ok).toBe(false);
        expect(second?.hosts[0]?.authFailed).toBe(true);
        expect(second?.hosts[0]?.accounts[0]?.balance).toBe(19628.25);
        yield* Fiber.interrupt(fiber);
      }).pipe(provideService({ hosts: ["aces", "broken-ssh", "no-myproject"], process }));
    },
  );

  it.effect(
    "auto-renews via ~/.ssh/<host>_cert.sh periodically and retries after auth failure",
    () => {
      let renewCalls = 0;
      let probeCalls = 0;
      const process = makeProcess((input) => {
        const command = input.args[1] ?? "";
        if (command === `'${ACES_CERT_SCRIPT}' renew`) {
          renewCalls += 1;
          return Effect.succeed(output("Renewed ACES cert", 0));
        }
        if (command.includes("-O exit")) {
          return Effect.succeed(output("", 0));
        }
        probeCalls += 1;
        // Fail on the second poll so we verify on-failure auto-renew + retry.
        if (probeCalls === 2) {
          return Effect.succeed(output("", 255, "Permission denied (publickey)."));
        }
        return Effect.succeed(output(SAMPLE_ACES));
      });
      return Effect.gen(function* () {
        const { seen, fiber } = yield* listen();
        yield* settle;
        expect(renewCalls).toBe(1);
        expect(probeCalls).toBe(1);
        expect(seen.at(-1)?.hosts[0]?.ok).toBe(true);
        expect(seen.at(-1)?.hosts[0]?.authFailed).toBe(false);

        // Next minute: probe #2 fails auth, triggers renew #2, closes control socket, retries probe #3 -> ok!
        yield* advance("1 minute");
        expect(renewCalls).toBe(2);
        expect(probeCalls).toBe(3);
        expect(seen.at(-1)?.hosts[0]?.ok).toBe(true);
        expect(seen.at(-1)?.hosts[0]?.authFailed).toBe(false);

        // Polling every minute does not spam renew until 30 minutes elapse.
        yield* advance("1 minute");
        expect(renewCalls).toBe(2);
        yield* advance("30 minutes");
        expect(renewCalls).toBe(3);

        yield* Fiber.interrupt(fiber);
      }).pipe(provideService({ hosts: ["aces"], process, existingPaths: [ACES_CERT_SCRIPT] }));
    },
  );

  it.effect("flags authFailed when cert renewal reports expired cert", () => {
    const process = makeProcess((input) => {
      const command = input.args[1] ?? "";
      if (command === `'${ACES_CERT_SCRIPT}' renew`) {
        return Effect.succeed(
          output("ACES cert is expired or invalid; portal refresh required", 1),
        );
      }
      return Effect.succeed(output("", 255, "Permission denied (publickey)."));
    });
    return Effect.gen(function* () {
      const { seen, fiber } = yield* listen();
      yield* settle;
      expect(seen.at(-1)?.hosts[0]).toMatchObject({
        host: "aces",
        ok: false,
        authFailed: true,
        detail: "auth expired",
      });
      yield* Fiber.interrupt(fiber);
    }).pipe(provideService({ hosts: ["aces"], process, existingPaths: [ACES_CERT_SCRIPT] }));
  });

  it.effect("polls every minute while subscribed and stops once subscribers leave", () => {
    const process = makeProcess(() => Effect.succeed(output(SAMPLE_ACES)));
    return Effect.gen(function* () {
      const { fiber } = yield* listen();
      yield* settle;
      expect(process.calls).toHaveLength(1);

      yield* advance("1 minute");
      expect(process.calls).toHaveLength(2);

      yield* Fiber.interrupt(fiber);
      yield* settle;

      yield* advance("5 minutes");
      expect(process.calls).toHaveLength(2);
    }).pipe(provideService({ hosts: ["aces"], process }));
  });

  it.effect("reads local myproject automatically on Linux login nodes", () => {
    const process = makeProcess((input) => {
      if (input.args[1] === PROBE) return Effect.succeed(output("/sw/local/bin/myproject\n", 0));
      return Effect.succeed(output(SAMPLE_ACES));
    });
    return Effect.gen(function* () {
      const { seen, fiber } = yield* listen();
      yield* settle;
      const latest = seen.at(-1);
      expect(latest?.monitored).toBe(true);
      expect(latest?.hosts[0]?.host).toBe("cluster-login1");
      expect(latest?.hosts[0]?.ok).toBe(true);
      yield* Fiber.interrupt(fiber);
    }).pipe(
      provideService({ process, platform: "linux", hostname: "cluster-login1.hpc.example.edu" }),
    );
  });
});
