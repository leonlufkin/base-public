import * as Schema from "effect/Schema";

import { IsoDateTime } from "./baseSchemas.ts";
import { GPU_HOST_MAX_LENGTH, parseGpuSshTarget } from "./gpuStatus.ts";

/**
 * Service Unit (SU) credit allocations reported by `myproject -m` and Slurm
 * queue summaries reported by `squeue` on HPC clusters (such as TAMU HPRC ACES).
 * An environment reads its own machine when `myproject` is installed there, and
 * over SSH the hosts its `suCreditHosts` setting names.
 */

export const SU_CREDIT_HOST_LIMIT = 16;
export const SU_CREDIT_HOST_MAX_LENGTH = GPU_HOST_MAX_LENGTH;

/** Shared by Settings and the environment that executes the SU credit probe. */
export const parseSuCreditSshTarget = parseGpuSshTarget;

/** One project account row from `myproject -m`. */
export const SuCreditAccount = Schema.Struct({
  account: Schema.String,
  /** ACCESS or cluster project code mapped from `myproject -m`, when present. */
  project: Schema.NullOr(Schema.String),
  fiscalYear: Schema.NullOr(Schema.String),
  isDefault: Schema.Boolean,
  allocation: Schema.Finite,
  used: Schema.Finite,
  balance: Schema.Finite,
  pi: Schema.NullOr(Schema.String),
});
export type SuCreditAccount = typeof SuCreditAccount.Type;

export const SuCreditWaitSource = Schema.Literals(["jobs", "queue"]);
export type SuCreditWaitSource = typeof SuCreditWaitSource.Type;

/** Live Slurm job counts and expected wait for a cluster host. */
export const SuCreditQueue = Schema.Struct({
  running: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  queued: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  /**
   * Expected wait in seconds: soonest estimated start of the user's queued jobs
   * when `queued > 0`, otherwise the general partition queue wait estimate.
   */
  waitSeconds: Schema.NullOr(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
  waitSource: Schema.NullOr(SuCreditWaitSource),
});
export type SuCreditQueue = typeof SuCreditQueue.Type;

export const SuCreditHost = Schema.Struct({
  host: Schema.String,
  /** False when the host could not be read; `detail` then says why. */
  ok: Schema.Boolean,
  /** True when SSH authentication or certificate renewal failed. */
  authFailed: Schema.optionalKey(Schema.Boolean),
  detail: Schema.NullOr(Schema.String),
  accounts: Schema.Array(SuCreditAccount),
  /** Slurm running/queued job summary when `squeue` is available on the host. */
  queue: Schema.optionalKey(Schema.NullOr(SuCreditQueue)),
});
export type SuCreditHost = typeof SuCreditHost.Type;

export const SuCreditsStatus = Schema.Struct({
  /** False when the environment has nothing to read: no local `myproject` and no host named. */
  monitored: Schema.Boolean,
  /** When the hosts were last read; null before the first read. */
  capturedAt: Schema.NullOr(IsoDateTime),
  hosts: Schema.Array(SuCreditHost),
});
export type SuCreditsStatus = typeof SuCreditsStatus.Type;

export const SuCreditsStatusInput = Schema.Struct({});
export type SuCreditsStatusInput = typeof SuCreditsStatusInput.Type;
