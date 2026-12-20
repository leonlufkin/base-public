import {
  SU_CREDIT_HOST_LIMIT,
  type SuCreditAccount,
  type SuCreditHost,
  type SuCreditQueue,
  type SuCreditsStatus,
  parseSuCreditSshTarget,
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
  failedSuCreditHost,
  MAX_MYPROJECT_OUTPUT_BYTES,
  MYPROJECT_FAILED_EXIT_CODE,
  MYPROJECT_SCRIPT,
  parseClusterProbeOutput,
  suCreditHost,
  suCreditHostName,
} from "./myprojectOutput.ts";

/** Past `ssh`'s own connect timeout, so an unreachable host is reported as such. */
const READ_TIMEOUT = "40 seconds";
/** Just under the poll interval, so a subscriber joining mid-interval reuses the last read. */
const MIN_READ_INTERVAL_MS = 45_000;
const POLL_INTERVAL = "1 minute";
const AUTH_RENEW_INTERVAL_MS = 30 * 60_000;
const AUTH_RENEW_RETRY_COOLDOWN_MS = 60_000;
const READ_CONCURRENCY = 4;
const PROBE_OUTPUT_BYTES = 4096;

/**
 * Non-interactive SSH with connection reuse (`ControlPersist` past the one-minute
 * poll interval) so relayed clusters like TAMU ACES stay warm across polls.
 */
const CONTROL_PATH = "~/.ssh/base-su-%C";
const SSH_OPTIONS = `-o BatchMode=yes -o ConnectTimeout=20 -o ControlMaster=auto -o ControlPersist=180 -o ControlPath=${CONTROL_PATH}`;
const SSH_FAILED_EXIT_CODE = 255;

const SIMPLE_SSH_ALIAS_PATTERN = /^[A-Za-z0-9_-]+$/;
const AUTH_ERROR_PATTERN =
  /permission denied|authentication|certificate|publickey|host key|expired/i;
const RENEW_LOCK_BUSY_PATTERN = /another .* process is running/i;
const RENEW_EXPIRED_PATTERN = /expired|invalid|portal refresh|missing/i;

export class SuCreditsService extends Context.Service<
  SuCreditsService,
  {
    /**
     * The last status at once, then each new one. Hosts are read every minute
     * (and immediately on `suCreditHosts` setting changes) for as long as at
     * least one subscriber listens, and not otherwise.
     */
    readonly subscribe: () => Stream.Stream<SuCreditsStatus>;
  }
>()("t3/suCredits/SuCreditsService") {}

interface Source {
  readonly hostLabel: string;
  /** The SSH destination without port; null for this machine. */
  readonly host: string | null;
  readonly port: number | null;
}

interface State {
  readonly status: SuCreditsStatus;
  readonly sources: ReadonlyArray<Source>;
  readonly lastReadStartedAtMs: number | null;
  readonly reading: boolean;
}

type SourceReading =
  | {
      readonly ok: true;
      readonly accounts: ReadonlyArray<SuCreditAccount>;
      readonly queue: SuCreditQueue | null;
      readonly authFailed: boolean;
      readonly detail: string | null;
    }
  | {
      readonly ok: false;
      readonly authFailed: boolean;
      readonly detail: string;
    };

type RenewOutcome =
  | { readonly status: "ok" }
  | { readonly status: "busy" }
  | { readonly status: "expired"; readonly detail: string }
  | { readonly status: "failed"; readonly detail: string };

const sameSources = (a: ReadonlyArray<Source>, b: ReadonlyArray<Source>) =>
  a.length === b.length &&
  a.every((source, index) => {
    const other = b[index];
    return (
      source.hostLabel === other?.hostLabel &&
      source.host === other.host &&
      source.port === other.port
    );
  });

const emptyStatus = (sources: ReadonlyArray<Source>): SuCreditsStatus => ({
  monitored: sources.length > 0,
  capturedAt: null,
  hosts: [],
});

const shellSingleQuote = (value: string) => `'${value.replaceAll("'", `'\\''`)}'`;

const readCommand = (source: Source) => {
  if (source.host === null) return MYPROJECT_SCRIPT;
  const port = source.port === null ? "" : ` -p ${source.port}`;
  return `ssh ${SSH_OPTIONS}${port} ${shellSingleQuote(source.host)} ${shellSingleQuote(MYPROJECT_SCRIPT)}`;
};

const closeControlMasterCommand = (source: Source) => {
  if (source.host === null) return null;
  const port = source.port === null ? "" : ` -p ${source.port}`;
  return `ssh -o ControlPath=${CONTROL_PATH}${port} -O exit ${shellSingleQuote(source.host)} 2>/dev/null || true`;
};

function certScriptPathFor(source: Source, home: string | undefined): string | null {
  if (source.host === null || !home || !SIMPLE_SSH_ALIAS_PATTERN.test(source.host)) {
    return null;
  }
  const trimmedHome = home.replace(/\/+$/, "");
  if (trimmedHome.length === 0) return null;
  return `${trimmedHome}/.ssh/${source.host}_cert.sh`;
}

function creditSources(configured: ReadonlyArray<string>, localHost: string | null) {
  const sources: Source[] = [];
  const seen = new Set<string>();
  if (localHost !== null) {
    sources.push({ hostLabel: localHost, host: null, port: null });
    seen.add(localHost);
  }
  const limit = sources.length + SU_CREDIT_HOST_LIMIT;
  let skipped = 0;
  for (const entry of configured) {
    const hostLabel = entry.trim();
    if (hostLabel === "" || seen.has(hostLabel)) continue;
    seen.add(hostLabel);
    const target = parseSuCreditSshTarget(hostLabel);
    if (target === null || sources.length >= limit) {
      skipped += 1;
      continue;
    }
    sources.push({ hostLabel, ...target });
  }
  return { sources, skipped };
}

function isSshAuthFailure(source: Source, exitCode: number | null, stderr: string): boolean {
  if (source.host === null) return false;
  if (AUTH_ERROR_PATTERN.test(stderr)) return true;
  return exitCode === SSH_FAILED_EXIT_CODE;
}

function exitDetail(source: Source, exitCode: number | null, stderr: string): string {
  if (exitCode === null) return "stopped before it finished";
  if (exitCode === MYPROJECT_FAILED_EXIT_CODE) return `myproject failed (${exitCode})`;
  if (source.host !== null && AUTH_ERROR_PATTERN.test(stderr)) {
    return "auth failed";
  }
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
      return "could not be read";
    case "ProcessStdinError":
      return "could not be read";
  }
}

const make = Effect.gen(function* () {
  const runner = yield* ProcessRunner.ProcessRunner;
  const serverSettings = yield* ServerSettings.ServerSettingsService;
  const fileSystem = yield* FileSystem.FileSystem;
  const environment = yield* HostProcessEnvironment;
  const platform = yield* HostProcessPlatform;
  const hostname = yield* HostProcessHostname;
  const scope = yield* Effect.scope;

  const localHost = suCreditHostName(hostname.split(".", 1)[0] ?? "") || "localhost";

  const stateRef = yield* Ref.make<State>({
    status: emptyStatus([]),
    sources: [],
    lastReadStartedAtMs: null,
    reading: false,
  });
  const lastRenewAttemptRef = yield* Ref.make<ReadonlyMap<string, number>>(new Map());
  const changes = yield* PubSub.unbounded<SuCreditsStatus>();
  const subscribers = yield* Ref.make<{
    readonly count: number;
    readonly poller: Fiber.Fiber<unknown> | null;
    readonly settingsWatcher: Fiber.Fiber<unknown> | null;
  }>({ count: 0, poller: null, settingsWatcher: null });
  const subscribersLock = yield* Semaphore.make(1);

  const exists = (candidate: string) =>
    fileSystem.exists(candidate).pipe(Effect.orElseSucceed(() => false));

  const resolveLoginShell = Effect.gen(function* () {
    for (const candidate of listLoginShellCandidates(platform, environment.SHELL)) {
      if (yield* exists(candidate)) return candidate;
    }
    return "/bin/sh";
  });

  const hasLocalMyproject = yield* Effect.cached(
    platform === "darwin"
      ? Effect.succeed(false)
      : resolveLoginShell.pipe(
          Effect.flatMap((shell) =>
            runner.run({
              command: shell,
              args: ["-lc", "command -v myproject"],
              timeout: READ_TIMEOUT,
              maxOutputBytes: PROBE_OUTPUT_BYTES,
              outputMode: "truncate",
            }),
          ),
          Effect.map((result) => result.code !== null && Number(result.code) === 0),
          Effect.catch((cause) =>
            Effect.logWarning("Could not look for myproject on this machine", { cause }).pipe(
              Effect.as(false),
            ),
          ),
        ),
  );

  const resolveSources = (fallback: ReadonlyArray<Source>) =>
    Effect.gen(function* () {
      const settings = yield* serverSettings.getSettings;
      return creditSources(settings.suCreditHosts, (yield* hasLocalMyproject) ? localHost : null);
    }).pipe(
      Effect.catch((cause) =>
        Effect.logWarning("Could not read the SU credit host settings", { cause }).pipe(
          Effect.as({ sources: fallback, skipped: 0 }),
        ),
      ),
    );

  const runCertRenew = (shell: string, scriptPath: string): Effect.Effect<RenewOutcome> =>
    runner
      .run({
        command: shell,
        args: ["-lc", `${shellSingleQuote(scriptPath)} renew`],
        timeout: READ_TIMEOUT,
        maxOutputBytes: PROBE_OUTPUT_BYTES,
        outputMode: "truncate",
      })
      .pipe(
        Effect.map((result): RenewOutcome => {
          const exitCode = result.code === null ? null : Number(result.code);
          if (exitCode === 0) return { status: "ok" };
          const combined = `${result.stdout}\n${result.stderr}`;
          if (RENEW_LOCK_BUSY_PATTERN.test(combined)) return { status: "busy" };
          if (RENEW_EXPIRED_PATTERN.test(combined)) {
            return { status: "expired", detail: "auth expired" };
          }
          return { status: "failed", detail: "auth renew failed" };
        }),
        Effect.catch((cause) =>
          Effect.logDebug("Could not run cert renew script", { scriptPath, cause }).pipe(
            Effect.as<RenewOutcome>({ status: "failed", detail: "auth renew failed" }),
          ),
        ),
      );

  const recordRenewAttempt = (hostLabel: string, nowMs: number) =>
    Ref.update(lastRenewAttemptRef, (previous) => {
      const next = new Map(previous);
      next.set(hostLabel, nowMs);
      return next;
    });

  const runProbe = (shell: string, source: Source) =>
    runner.run({
      command: shell,
      args: ["-lc", readCommand(source)],
      timeout: READ_TIMEOUT,
      maxOutputBytes: MAX_MYPROJECT_OUTPUT_BYTES,
    });

  const readSource = (shell: string, source: Source): Effect.Effect<SourceReading> =>
    Effect.gen(function* () {
      const candidateScript = certScriptPathFor(source, environment.HOME);
      const certScript =
        candidateScript !== null && (yield* exists(candidateScript)) ? candidateScript : null;

      let renewExpiredDetail: string | null = null;
      let ranRenewThisPoll = false;

      if (certScript !== null) {
        const nowMs = yield* Clock.currentTimeMillis;
        const lastAttempt = (yield* Ref.get(lastRenewAttemptRef)).get(source.hostLabel);
        if (lastAttempt === undefined || nowMs - lastAttempt >= AUTH_RENEW_INTERVAL_MS) {
          ranRenewThisPoll = true;
          yield* recordRenewAttempt(source.hostLabel, nowMs);
          const renew = yield* runCertRenew(shell, certScript);
          if (renew.status === "expired") {
            renewExpiredDetail = renew.detail;
          }
        }
      }

      const executeProbe = (): Effect.Effect<
        | { readonly ok: true; readonly result: ProcessRunner.ProcessRunOutput }
        | { readonly ok: false; readonly detail: string }
      > =>
        runProbe(shell, source).pipe(
          Effect.map((result) => ({ ok: true as const, result })),
          Effect.catch((cause) =>
            Effect.logDebug("Could not read SU credits from host", {
              host: source.hostLabel,
              cause,
            }).pipe(
              Effect.as({
                ok: false as const,
                detail: processFailureDetail(cause),
              }),
            ),
          ),
        );

      let probe = yield* executeProbe();
      if (!probe.ok) {
        return {
          ok: false,
          authFailed: renewExpiredDetail !== null,
          detail: renewExpiredDetail ?? probe.detail,
        };
      }

      let exitCode = probe.result.code === null ? null : Number(probe.result.code);

      if (
        exitCode !== 0 &&
        certScript !== null &&
        !ranRenewThisPoll &&
        isSshAuthFailure(source, exitCode, probe.result.stderr)
      ) {
        const nowMs = yield* Clock.currentTimeMillis;
        const lastAttempt = (yield* Ref.get(lastRenewAttemptRef)).get(source.hostLabel);
        if (lastAttempt === undefined || nowMs - lastAttempt >= AUTH_RENEW_RETRY_COOLDOWN_MS) {
          yield* recordRenewAttempt(source.hostLabel, nowMs);
          const renew = yield* runCertRenew(shell, certScript);
          if (renew.status === "ok") {
            const closeCommand = closeControlMasterCommand(source);
            if (closeCommand !== null) {
              yield* runner
                .run({
                  command: shell,
                  args: ["-lc", closeCommand],
                  timeout: "10 seconds",
                  maxOutputBytes: PROBE_OUTPUT_BYTES,
                  outputMode: "truncate",
                })
                .pipe(Effect.ignore);
            }
            const retried = yield* executeProbe();
            if (!retried.ok) {
              return { ok: false, authFailed: false, detail: retried.detail };
            }
            probe = retried;
            exitCode = probe.result.code === null ? null : Number(probe.result.code);
          } else if (renew.status === "expired") {
            renewExpiredDetail = renew.detail;
          }
        }
      }

      if (exitCode !== 0) {
        const authFailed =
          renewExpiredDetail !== null || isSshAuthFailure(source, exitCode, probe.result.stderr);
        return {
          ok: false,
          authFailed,
          detail: renewExpiredDetail ?? exitDetail(source, exitCode, probe.result.stderr),
        };
      }

      const parsed = parseClusterProbeOutput(probe.result.stdout);
      if (parsed.accounts.length === 0) {
        return {
          ok: false,
          authFailed: renewExpiredDetail !== null,
          detail: renewExpiredDetail ?? "no project accounts reported",
        };
      }

      return {
        ok: true,
        accounts: parsed.accounts,
        queue: parsed.queue,
        authFailed: renewExpiredDetail !== null,
        detail: renewExpiredDetail,
      };
    });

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
          (state): [readonly [SuCreditsStatus | null, ReadonlyArray<Source>], State] => {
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
            const previousByHost = new Map(
              state.status.hosts.map((host) => [host.host, host.accounts] as const),
            );
            const hosts: ReadonlyArray<SuCreditHost> = current.map((source, index) => {
              const result = readings[index];
              if (result === undefined || !result.ok) {
                return failedSuCreditHost(source.hostLabel, result?.detail ?? "not read", {
                  authFailed: result?.authFailed ?? false,
                  cachedAccounts: previousByHost.get(suCreditHostName(source.hostLabel)),
                });
              }
              return suCreditHost(source.hostLabel, result.accounts, {
                queue: result.queue,
                authFailed: result.authFailed,
                detail: result.detail,
              });
            });
            const status: SuCreditsStatus = {
              monitored: true,
              capturedAt: DateTime.formatIso(now),
              hosts,
            };
            return [[status, []], { ...state, status, reading: false }];
          },
        );
        if (status !== null) yield* PubSub.publish(changes, status);
        sources = next;
      }
    }).pipe(Effect.onError(() => Ref.update(stateRef, (state) => ({ ...state, reading: false }))));

  const request = Effect.gen(function* () {
    const { sources, skipped } = yield* resolveSources((yield* Ref.get(stateRef)).sources);
    yield* Effect.gen(function* () {
      const nowMs = yield* Clock.currentTimeMillis;
      const [start, emptied] = yield* Ref.modify(
        stateRef,
        (state): [readonly [boolean, SuCreditsStatus | null], State] => {
          const changed = !sameSources(state.sources, sources);
          const status = changed ? emptyStatus(sources) : state.status;
          const sinceLastReadMs =
            state.lastReadStartedAtMs === null ? null : nowMs - state.lastReadStartedAtMs;
          const start =
            sources.length > 0 &&
            !state.reading &&
            (changed || sinceLastReadMs === null || sinceLastReadMs >= MIN_READ_INTERVAL_MS);
          const next: State = { ...state, status, sources };
          return [
            [start, changed ? status : null],
            start ? { ...next, lastReadStartedAtMs: nowMs, reading: true } : next,
          ];
        },
      );
      if (emptied !== null) yield* PubSub.publish(changes, emptied);
      if (skipped > 0 && (start || sources.length === 0)) {
        yield* Effect.logWarning("Skipped SU credit hosts that cannot be run", { skipped });
      }
      if (start) yield* Effect.forkIn(read(sources), scope);
    }).pipe(Effect.uninterruptible);
  });

  const poll = request.pipe(Effect.andThen(Effect.sleep(POLL_INTERVAL)), Effect.forever);
  const watchSettings = serverSettings.streamChanges.pipe(Stream.runForEach(() => request));

  const addSubscriber = subscribersLock.withPermits(1)(
    Effect.gen(function* () {
      const { count, poller, settingsWatcher } = yield* Ref.get(subscribers);
      yield* Ref.set(subscribers, {
        count: count + 1,
        poller: poller ?? (yield* Effect.forkIn(poll, scope)),
        settingsWatcher: settingsWatcher ?? (yield* Effect.forkIn(watchSettings, scope)),
      });
    }),
  );

  const removeSubscriber = subscribersLock.withPermits(1)(
    Effect.gen(function* () {
      const { count, poller, settingsWatcher } = yield* Ref.get(subscribers);
      if (count > 1) {
        yield* Ref.set(subscribers, { count: count - 1, poller, settingsWatcher });
        return;
      }
      yield* Ref.set(subscribers, { count: 0, poller: null, settingsWatcher: null });
      if (poller !== null) yield* Fiber.interrupt(poller);
      if (settingsWatcher !== null) yield* Fiber.interrupt(settingsWatcher);
    }),
  );

  const subscribe: SuCreditsService["Service"]["subscribe"] = () =>
    Stream.unwrap(
      Effect.gen(function* () {
        yield* request;
        const subscription = yield* PubSub.subscribe(changes);
        const last = (yield* Ref.get(stateRef)).status;
        yield* Effect.acquireRelease(Effect.uninterruptible(addSubscriber), () => removeSubscriber);
        return Stream.concat(Stream.make(last), Stream.fromSubscription(subscription));
      }),
    );

  return SuCreditsService.of({ subscribe });
});

export const layer = Layer.effect(SuCreditsService, make);
