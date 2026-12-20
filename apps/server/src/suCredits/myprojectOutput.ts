import {
  SU_CREDIT_HOST_MAX_LENGTH,
  type SuCreditAccount,
  type SuCreditHost,
  type SuCreditQueue,
} from "@t3tools/contracts";

/**
 * Parses `myproject -m` and Slurm `squeue` output from TAMU HPRC / ACCESS
 * clusters (such as ACES). All strings from remote hosts are stripped of
 * control characters and bounded before leaving this module.
 */

export const TIME_SECTION_MARKER = "__BASE_TIME__";
export const SU_SECTION_MARKER = "__BASE_SU__";
export const MYJOBS_SECTION_MARKER = "__BASE_MYJOBS__";
export const MYSTART_SECTION_MARKER = "__BASE_MYSTART__";
export const QUEUE_SECTION_MARKER = "__BASE_QUEUE__";

/** Exits 3 when `myproject` is missing or fails so transport errors stay distinct. */
export const MYPROJECT_SCRIPT = [
  `printf "${TIME_SECTION_MARKER}\\n"`,
  "date +%s",
  "date +%z",
  `printf "${SU_SECTION_MARKER}\\n"`,
  "myproject -m || exit 3",
  [
    "if command -v squeue >/dev/null 2>&1; then",
    'if out=$(squeue -u "$USER" -o "%i|%T|%S" --noheader 2>/dev/null); then',
    `printf "${MYJOBS_SECTION_MARKER}\\n%s\\n" "$out";`,
    `printf "${MYSTART_SECTION_MARKER}\\n";`,
    'squeue -u "$USER" --start -o "%i|%S|%R" --noheader 2>/dev/null || true;',
    `printf "${QUEUE_SECTION_MARKER}\\n";`,
    '(squeue -p gpu -t PD --start -o "%S|%R" --noheader 2>/dev/null || squeue -t PD --start -o "%S|%R" --noheader 2>/dev/null || true) | head -n 40;',
    "fi;",
    "fi",
  ].join(" "),
].join("; ");

export const MYPROJECT_FAILED_EXIT_CODE = 3;
export const MAX_MYPROJECT_OUTPUT_BYTES = 64 * 1024;
const MAX_ACCOUNTS_PER_HOST = 32;

const MAX_ACCOUNT_BYTES = 64;
const MAX_PROJECT_BYTES = 64;
const MAX_FY_BYTES = 16;
const MAX_PI_BYTES = 96;
const MAX_DETAIL_BYTES = 200;

const NUMBER_PATTERN = /^-?\d+(?:,\d{3})*(?:\.\d+)?$/;
const MAPPING_HEADER_PATTERN = /^\s*Account\s+Project\s*$/i;
const MAPPING_ROW_PATTERN = /^\s*(\S+)\s+(\S+)\s*$/;
const DIVIDER_PATTERN = /^[-=\s]+$/;
const SLURM_LOCAL_ISO_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/;
const TZ_OFFSET_PATTERN = /^([+-])(\d{2})(\d{2})$/;

const RUNNING_STATES = new Set(["RUNNING", "COMPLETING", "CONFIGURING", "STAGE_OUT"]);
const QUEUED_STATES = new Set(["PENDING", "REQUEUED", "RESV_DEL_HOLD", "SUSPENDED"]);
const IGNORED_QUEUE_REASON_PATTERN =
  /\b(?:BeginTime|Dependency|JobHeld|QOSMax|AssocMax|MaxCpu|MaxGres|MaxJobs|PartitionTimeLimit)/i;

/** Cuts `value` to at most `maxBytes` of UTF-8 after removing control characters. */
function boundField(value: string, maxBytes: number): string {
  const clean = value.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, " ").trim();
  if (clean.length * 3 <= maxBytes) return clean;
  let bytes = 0;
  let end = 0;
  for (const character of clean) {
    const codePoint = character.codePointAt(0) ?? 0;
    const size = codePoint < 0x80 ? 1 : codePoint < 0x800 ? 2 : codePoint < 0x10000 ? 3 : 4;
    if (bytes + size > maxBytes) break;
    bytes += size;
    end += character.length;
  }
  return clean.slice(0, end).trim();
}

function parseNumber(raw: string): number | null {
  const trimmed = raw.trim();
  if (!NUMBER_PATTERN.test(trimmed)) return null;
  const parsed = Number(trimmed.replaceAll(",", ""));
  return Number.isFinite(parsed) ? parsed : null;
}

/** A host name as a status carries it. */
export const suCreditHostName = (name: string) => boundField(name, SU_CREDIT_HOST_MAX_LENGTH);

export function failedSuCreditHost(
  host: string,
  detail: string,
  options?: {
    readonly authFailed?: boolean | undefined;
    readonly cachedAccounts?: ReadonlyArray<SuCreditAccount> | undefined;
  },
): SuCreditHost {
  return {
    host: suCreditHostName(host),
    ok: false,
    authFailed: options?.authFailed ?? false,
    detail: boundField(detail, MAX_DETAIL_BYTES) || null,
    accounts: options?.cachedAccounts ? [...options.cachedAccounts] : [],
    queue: null,
  };
}

export function suCreditHost(
  host: string,
  accounts: ReadonlyArray<SuCreditAccount>,
  options?: {
    readonly queue?: SuCreditQueue | null | undefined;
    readonly authFailed?: boolean | undefined;
    readonly detail?: string | null | undefined;
  },
): SuCreditHost {
  const detail =
    options?.detail === undefined || options.detail === null
      ? null
      : boundField(options.detail, MAX_DETAIL_BYTES) || null;
  return {
    host: suCreditHostName(host),
    ok: true,
    authFailed: options?.authFailed ?? false,
    detail,
    accounts: [...accounts],
    queue: options?.queue ?? null,
  };
}

/**
 * Extracts active project accounts and their ACCESS project code mapping from
 * `myproject -m` stdout. Unrecognized banner or separator lines are ignored.
 * Default accounts are ordered first.
 */
export function parseMyprojectOutput(stdout: string): ReadonlyArray<SuCreditAccount> {
  const lines = stdout.split(/\r?\n/);
  const rows: Array<Omit<SuCreditAccount, "project">> = [];
  const seenAccounts = new Set<string>();
  const projectByAccount = new Map<string, string>();

  let inMappingSection = false;
  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.length === 0) continue;

    if (trimmed.startsWith("|") && trimmed.endsWith("|")) {
      inMappingSection = false;
      const cells = trimmed
        .slice(1, -1)
        .split("|")
        .map((cell) => cell.trim());
      if (cells.length < 7) continue;
      const account = boundField(cells[0] ?? "", MAX_ACCOUNT_BYTES);
      if (account.length === 0 || account.toLowerCase() === "account") continue;
      if (seenAccounts.has(account)) continue;

      const allocation = parseNumber(cells[3] ?? "");
      const used = parseNumber(cells[4] ?? "");
      const balance = parseNumber(cells[5] ?? "");
      if (allocation === null || used === null || balance === null) continue;

      const fiscalYear = boundField(cells[1] ?? "", MAX_FY_BYTES);
      const defaultFlag = (cells[2] ?? "").trim().toUpperCase();
      const pi = boundField(cells[6] ?? "", MAX_PI_BYTES);

      seenAccounts.add(account);
      rows.push({
        account,
        fiscalYear: fiscalYear.length > 0 ? fiscalYear : null,
        isDefault: defaultFlag === "Y" || defaultFlag === "*",
        allocation,
        used,
        balance,
        pi: pi.length > 0 ? pi : null,
      });
      continue;
    }

    if (MAPPING_HEADER_PATTERN.test(line)) {
      inMappingSection = true;
      continue;
    }

    if (inMappingSection) {
      if (DIVIDER_PATTERN.test(trimmed)) continue;
      const match = MAPPING_ROW_PATTERN.exec(line);
      if (!match?.[1] || !match[2]) {
        inMappingSection = false;
        continue;
      }
      const account = boundField(match[1], MAX_ACCOUNT_BYTES);
      const project = boundField(match[2], MAX_PROJECT_BYTES);
      if (account.length > 0 && project.length > 0 && !projectByAccount.has(account)) {
        projectByAccount.set(account, project);
      }
    }
  }

  return rows
    .map((row): SuCreditAccount => ({
      ...row,
      project: projectByAccount.get(row.account) ?? null,
    }))
    .toSorted((left, right) => Number(right.isDefault) - Number(left.isDefault))
    .slice(0, MAX_ACCOUNTS_PER_HOST);
}

function formatIsoOffset(rawOffset: string | undefined): string {
  const trimmed = rawOffset?.trim() ?? "";
  if (trimmed === "Z" || trimmed === "+0000" || trimmed === "-0000") return "Z";
  const match = TZ_OFFSET_PATTERN.exec(trimmed);
  if (match?.[1] && match[2] && match[3]) {
    return `${match[1]}${match[2]}:${match[3]}`;
  }
  return "Z";
}

function parseSlurmWaitSeconds(
  rawTimestamp: string | undefined,
  nowEpochSeconds: number | null,
  isoOffset: string,
): number | null {
  if (nowEpochSeconds === null) return null;
  const trimmed = rawTimestamp?.trim() ?? "";
  if (trimmed.length === 0 || trimmed === "N/A" || trimmed === "Unknown" || trimmed === "NONE") {
    return null;
  }
  const iso = SLURM_LOCAL_ISO_PATTERN.test(trimmed) ? `${trimmed}${isoOffset}` : trimmed;
  const parsedMs = Date.parse(iso);
  if (!Number.isFinite(parsedMs)) return null;
  return Math.max(0, Math.round(parsedMs / 1000 - nowEpochSeconds));
}

function minWait(current: number | null, candidate: number | null): number | null {
  if (candidate === null) return current;
  return current === null ? candidate : Math.min(current, candidate);
}

export interface ParsedClusterProbe {
  readonly accounts: ReadonlyArray<SuCreditAccount>;
  readonly queue: SuCreditQueue | null;
}

/**
 * Parses combined `MYPROJECT_SCRIPT` output (time, `myproject -m`, user jobs,
 * user job estimated start times, and general queue wait). Also accepts plain
 * `myproject -m` output without section markers.
 */
export function parseClusterProbeOutput(stdout: string): ParsedClusterProbe {
  if (!stdout.includes(SU_SECTION_MARKER)) {
    return { accounts: parseMyprojectOutput(stdout), queue: null };
  }

  const sections = new Map<string, string[]>();
  let currentSection: string | null = null;
  for (const line of stdout.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (
      trimmed === TIME_SECTION_MARKER ||
      trimmed === SU_SECTION_MARKER ||
      trimmed === MYJOBS_SECTION_MARKER ||
      trimmed === MYSTART_SECTION_MARKER ||
      trimmed === QUEUE_SECTION_MARKER
    ) {
      currentSection = trimmed;
      if (!sections.has(currentSection)) sections.set(currentSection, []);
      continue;
    }
    if (currentSection !== null) {
      sections.get(currentSection)?.push(line);
    }
  }

  const accounts = parseMyprojectOutput((sections.get(SU_SECTION_MARKER) ?? []).join("\n"));
  if (!sections.has(MYJOBS_SECTION_MARKER)) {
    return { accounts, queue: null };
  }

  const timeLines = (sections.get(TIME_SECTION_MARKER) ?? [])
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  const parsedNow = Number.parseInt(timeLines[0] ?? "", 10);
  const nowEpochSeconds = Number.isFinite(parsedNow) ? parsedNow : null;
  const isoOffset = formatIsoOffset(timeLines[1]);

  let running = 0;
  let queued = 0;
  const queuedJobWaits = new Map<string, number | null>();

  for (const line of sections.get(MYJOBS_SECTION_MARKER) ?? []) {
    const trimmed = line.trim();
    if (trimmed.length === 0) continue;
    const [jobIdRaw, stateRaw, startRaw] = trimmed.split("|");
    const jobId = jobIdRaw?.trim() ?? "";
    const state = stateRaw?.trim().toUpperCase() ?? "";
    if (RUNNING_STATES.has(state)) {
      running += 1;
    } else if (QUEUED_STATES.has(state)) {
      queued += 1;
      const wait = parseSlurmWaitSeconds(startRaw, nowEpochSeconds, isoOffset);
      if (jobId.length > 0) queuedJobWaits.set(jobId, wait);
    }
  }

  let eligibleMyWait: number | null = null;
  let fallbackMyWait: number | null = null;

  for (const line of sections.get(MYSTART_SECTION_MARKER) ?? []) {
    const trimmed = line.trim();
    if (trimmed.length === 0) continue;
    const [jobIdRaw, startRaw, reasonRaw] = trimmed.split("|");
    const jobId = jobIdRaw?.trim() ?? "";
    const wait = parseSlurmWaitSeconds(startRaw, nowEpochSeconds, isoOffset);
    if (wait === null) continue;
    if (jobId.length > 0) queuedJobWaits.set(jobId, wait);
    if (!IGNORED_QUEUE_REASON_PATTERN.test(reasonRaw ?? "")) {
      eligibleMyWait = minWait(eligibleMyWait, wait);
    } else {
      fallbackMyWait = minWait(fallbackMyWait, wait);
    }
  }

  for (const wait of queuedJobWaits.values()) {
    fallbackMyWait = minWait(fallbackMyWait, wait);
  }
  const myWaitSeconds = eligibleMyWait ?? fallbackMyWait;

  let generalQueueWait: number | null = null;
  let sawAnyQueueLine = false;
  let sawAnyEligiblePending = false;
  for (const line of sections.get(QUEUE_SECTION_MARKER) ?? []) {
    const trimmed = line.trim();
    if (trimmed.length === 0) continue;
    sawAnyQueueLine = true;
    const [startRaw, reasonRaw] = trimmed.split("|");
    if (IGNORED_QUEUE_REASON_PATTERN.test(reasonRaw ?? "")) continue;
    sawAnyEligiblePending = true;
    const wait = parseSlurmWaitSeconds(startRaw, nowEpochSeconds, isoOffset);
    generalQueueWait = minWait(generalQueueWait, wait);
  }
  if (!sawAnyQueueLine || !sawAnyEligiblePending) {
    generalQueueWait = nowEpochSeconds === null ? null : 0;
  }

  if (queued > 0) {
    if (myWaitSeconds !== null) {
      return {
        accounts,
        queue: { running, queued, waitSeconds: myWaitSeconds, waitSource: "jobs" },
      };
    }
    return {
      accounts,
      queue: {
        running,
        queued,
        waitSeconds: generalQueueWait,
        waitSource: generalQueueWait === null ? null : "queue",
      },
    };
  }

  return {
    accounts,
    queue: {
      running,
      queued,
      waitSeconds: generalQueueWait,
      waitSource: generalQueueWait === null ? null : "queue",
    },
  };
}
