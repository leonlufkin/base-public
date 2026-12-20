#!/usr/bin/env node
// @effect-diagnostics nodeBuiltinImport:off globalConsole:off globalDate:off globalFetch:off

import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import {
  DEFAULT_BASE_UPDATE_FEED_DIR,
  parseLatestMacManifestSummary,
} from "./base-update-server.ts";
import {
  mergeUpdateManifests,
  parseUpdateManifest,
  serializeUpdateManifest,
  type UpdateManifest,
} from "./lib/update-manifest.ts";

export const DEFAULT_BASE_UPDATE_R2_BUCKET = "base-updates";
export const DEFAULT_BASE_PUBLISH_CONFIG_PATH = NodePath.join(
  DEFAULT_BASE_UPDATE_FEED_DIR,
  "publish-config.json",
);
export const MAX_R2_BUCKET_BYTES = 5 * 1024 * 1024 * 1024; // 5 GiB hard guard (R2 free tier is 10 GB)
export const MAX_R2_OBJECT_BYTES = 290 * 1024 * 1024; // Safety margin below Cloudflare REST API 300 MiB PUT limit
export const DEFAULT_PUBLISH_BRANCH = "base-v1";
export const DEFAULT_PUBLISH_REMOTE = "origin";
export const DEFAULT_NODE_MAX_OLD_SPACE_SIZE_MB = 2048;
export const DEFAULT_CARGO_BUILD_JOBS = "2";
// Stored under homedir (not os.tmpdir()) so agents running with isolated per-run TMPDIRs
// still contend on the same machine-wide publish lock.
export const DEFAULT_BASE_PUBLISH_LOCK_PATH = NodePath.join(
  DEFAULT_BASE_UPDATE_FEED_DIR,
  "publish.lock",
);
const ABSOLUTE_MAX_BUCKET_GIB = 8;
const BASELINE_VERSION = "2.1.9";
const DEFAULT_KEEP_RELEASES = 2;
const UNPARSEABLE_LOCK_STALE_MS = 5_000;

export type BaseReleaseArch = "arm64" | "x64";
export type SemverBump = "patch" | "minor" | "major";
export type PublishStoreKind = "r2" | "local";

export interface ParsedSemver {
  readonly major: number;
  readonly minor: number;
  readonly patch: number;
}

export interface R2ObjectSummary {
  readonly key: string;
  readonly size: number;
}

export interface R2StoreAdapter {
  listObjects(): Promise<ReadonlyArray<R2ObjectSummary>>;
  putFile(input: {
    readonly key: string;
    readonly filePath: string;
    readonly contentType: string;
    readonly cacheControl: string;
  }): Promise<void>;
  deleteObject(key: string): Promise<void>;
}

export interface PublishLockMetadata {
  readonly pid: number;
  readonly repoRoot: string;
  readonly cwd: string;
  readonly startedAt: string;
  readonly argv: ReadonlyArray<string>;
}

export interface PublishLockHandle {
  readonly lockPath: string;
  readonly release: () => void;
}

const STRICT_SEMVER_PATTERN = /^(\d+)\.(\d+)\.(\d+)$/;
const BASE_ARTIFACT_VERSION_PATTERN =
  /^Base-(\d+\.\d+\.\d+(?:-[A-Za-z0-9.]+)?)-(?:arm64|x64)\.(?:zip|dmg)(?:\.blockmap)?$/;

const ARTIFACT_CONTENT_TYPES: Readonly<Record<string, string>> = {
  ".yml": "text/yaml; charset=utf-8",
  ".yaml": "text/yaml; charset=utf-8",
  ".zip": "application/zip",
  ".dmg": "application/x-apple-diskimage",
  ".blockmap": "application/octet-stream",
};

function getArtifactContentType(fileName: string): string {
  const ext = NodePath.extname(fileName).toLowerCase();
  return ARTIFACT_CONTENT_TYPES[ext] ?? "application/octet-stream";
}

function formatMiB(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
}

function defaultIsPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | null)?.code;
    return code === "EPERM";
  }
}

function parsePublishLockMetadata(raw: string): PublishLockMetadata | null {
  try {
    const parsed = JSON.parse(raw) as Partial<PublishLockMetadata> | null;
    if (
      !parsed ||
      typeof parsed.pid !== "number" ||
      !Number.isInteger(parsed.pid) ||
      parsed.pid <= 0
    ) {
      return null;
    }
    return {
      pid: parsed.pid,
      repoRoot: typeof parsed.repoRoot === "string" ? parsed.repoRoot : "unknown",
      cwd: typeof parsed.cwd === "string" ? parsed.cwd : "unknown",
      startedAt: typeof parsed.startedAt === "string" ? parsed.startedAt : "unknown",
      argv: Array.isArray(parsed.argv) ? parsed.argv.map(String) : [],
    };
  } catch {
    return null;
  }
}

/**
 * Acquires a machine-wide exclusive lock so concurrent agents/terminals cannot
 * run competing Base builds or race on version numbering / R2 uploads.
 */
export function acquirePublishLock(input: {
  readonly lockPath?: string;
  readonly repoRoot: string;
  readonly pid?: number;
  readonly cwd?: string;
  readonly argv?: ReadonlyArray<string>;
  readonly isPidAlive?: (pid: number) => boolean;
  readonly nowMs?: () => number;
}): PublishLockHandle {
  const lockPath = input.lockPath ?? DEFAULT_BASE_PUBLISH_LOCK_PATH;
  const pid = input.pid ?? process.pid;
  const cwd = input.cwd ?? process.cwd();
  const argv = input.argv ?? process.argv.slice(2);
  const isPidAlive = input.isPidAlive ?? defaultIsPidAlive;
  const nowMs = input.nowMs ?? (() => Date.now());

  NodeFS.mkdirSync(NodePath.dirname(lockPath), { recursive: true });

  const payload: PublishLockMetadata = {
    pid,
    repoRoot: input.repoRoot,
    cwd,
    startedAt: new Date(nowMs()).toISOString(),
    argv,
  };

  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const fd = NodeFS.openSync(lockPath, "wx", 0o600);
      try {
        NodeFS.writeFileSync(fd, `${JSON.stringify(payload, null, 2)}\n`, "utf8");
      } finally {
        NodeFS.closeSync(fd);
      }

      let released = false;
      return {
        lockPath,
        release: () => {
          if (released) return;
          released = true;
          try {
            const currentRaw = NodeFS.readFileSync(lockPath, "utf8");
            const current = parsePublishLockMetadata(currentRaw);
            if (current && current.pid !== pid) {
              return;
            }
            NodeFS.unlinkSync(lockPath);
          } catch (error) {
            const code = (error as NodeJS.ErrnoException | null)?.code;
            if (code !== "ENOENT") {
              // Best-effort cleanup; ignore unexpected errors during shutdown.
            }
          }
        },
      };
    } catch (error) {
      const code = (error as NodeJS.ErrnoException | null)?.code;
      if (code !== "EEXIST") {
        throw error;
      }

      let existingMeta: PublishLockMetadata | null = null;
      let existingMtimeMs: number | null = null;
      try {
        existingMeta = parsePublishLockMetadata(NodeFS.readFileSync(lockPath, "utf8"));
        existingMtimeMs = NodeFS.statSync(lockPath).mtimeMs;
      } catch (readError) {
        const readCode = (readError as NodeJS.ErrnoException | null)?.code;
        if (readCode === "ENOENT" && attempt === 0) {
          continue;
        }
      }

      if (existingMeta && !isPidAlive(existingMeta.pid)) {
        console.warn(
          `[release:base] Removing stale publish lock held by dead PID ${existingMeta.pid} (${lockPath}).`,
        );
        NodeFS.rmSync(lockPath, { force: true });
        continue;
      }

      if (
        !existingMeta &&
        existingMtimeMs !== null &&
        nowMs() - existingMtimeMs > UNPARSEABLE_LOCK_STALE_MS
      ) {
        console.warn(`[release:base] Removing stale unparseable publish lock (${lockPath}).`);
        NodeFS.rmSync(lockPath, { force: true });
        continue;
      }

      const holderSummary = existingMeta
        ? `PID ${existingMeta.pid} (repo=${existingMeta.repoRoot}, started=${existingMeta.startedAt})`
        : "another active process";
      throw new Error(
        `Another Base build/publish is already in progress: ${holderSummary}. Wait for it to finish before starting a new release (lock: ${lockPath}).`,
        { cause: error },
      );
    }
  }

  throw new Error(
    `Failed to acquire publish lock at ${lockPath} after retrying stale lock cleanup.`,
  );
}

/**
 * Builds the child-process environment with safe default Node heap and Cargo job
 * caps so local desktop builds do not OOM a 24 GB workstation.
 */
export function buildSafeReleaseEnv(input: {
  readonly repoRoot: string;
  readonly baseEnv?: NodeJS.ProcessEnv;
  readonly homeDir?: string;
}): {
  readonly env: NodeJS.ProcessEnv;
  readonly rustToolchain: string;
  readonly nodeOptions: string;
  readonly cargoBuildJobs: string;
} {
  const baseEnv = input.baseEnv ?? process.env;
  const homeDir = input.homeDir ?? NodeOS.homedir();
  const cargoBin = NodePath.join(homeDir, ".cargo", "bin");
  const localBin = NodePath.join(input.repoRoot, "node_modules", ".bin");
  const rustToolchain = baseEnv.RUSTUP_TOOLCHAIN?.trim() || "stable";

  const existingNodeOptions = baseEnv.NODE_OPTIONS?.trim() ?? "";
  const hasMaxOldSpaceSize = /(?:^|\s)--max-old-space-size(?:=|\s|$)/.test(existingNodeOptions);
  const nodeOptions = hasMaxOldSpaceSize
    ? existingNodeOptions
    : [existingNodeOptions, `--max-old-space-size=${DEFAULT_NODE_MAX_OLD_SPACE_SIZE_MB}`]
        .filter(Boolean)
        .join(" ");

  const cargoBuildJobs = baseEnv.CARGO_BUILD_JOBS?.trim() || DEFAULT_CARGO_BUILD_JOBS;

  const env: NodeJS.ProcessEnv = {
    ...baseEnv,
    PATH: [localBin, cargoBin, baseEnv.PATH].filter(Boolean).join(NodePath.delimiter),
    T3_PRODUCT_PROFILE: "base",
    RUSTUP_TOOLCHAIN: rustToolchain,
    NODE_OPTIONS: nodeOptions,
    CARGO_BUILD_JOBS: cargoBuildJobs,
  };
  delete env.ELECTRON_RUN_AS_NODE;

  return { env, rustToolchain, nodeOptions, cargoBuildJobs };
}

/**
 * Verifies the git checkout is clean and exactly synchronized with `origin/base-v1`
 * so parallel agents cannot publish uncommitted work or overwrite another agent's
 * already-merged commit.
 */
export function assertGitReleaseState(input: {
  readonly repoRoot: string;
  readonly branch?: string;
  readonly remote?: string;
  readonly allowDirty?: boolean;
  readonly skipGitSync?: boolean;
  readonly execGit?: (args: ReadonlyArray<string>) => string;
}): {
  readonly branch: string;
  readonly headSha: string;
} {
  const expectedBranch = input.branch ?? DEFAULT_PUBLISH_BRANCH;
  const remote = input.remote ?? DEFAULT_PUBLISH_REMOTE;
  const execGit =
    input.execGit ??
    ((args: ReadonlyArray<string>) =>
      NodeChildProcess.execFileSync("git", args, {
        cwd: input.repoRoot,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
      }));

  if (!input.allowDirty) {
    const status = execGit(["status", "--porcelain"]).trim();
    if (status.length > 0) {
      const preview = status
        .split(/\r?\n/)
        .slice(0, 8)
        .map((line) => `  ${line}`)
        .join("\n");
      throw new Error(
        `Refusing to publish from a dirty working tree. Commit or stash changes first (or pass --allow-dirty):\n${preview}`,
      );
    }
  }

  const currentBranch = execGit(["rev-parse", "--abbrev-ref", "HEAD"]).trim();
  const headSha = execGit(["rev-parse", "--short", "HEAD"]).trim();

  if (!input.skipGitSync) {
    if (currentBranch !== expectedBranch) {
      throw new Error(
        `Refusing to publish from branch '${currentBranch}' (expected '${expectedBranch}'). Merge/rebase your worktree onto '${expectedBranch}' and publish from there so other agents' commits are not dropped (or pass --skip-git-sync).`,
      );
    }

    try {
      execGit(["fetch", "--quiet", remote, expectedBranch]);
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      throw new Error(
        `Failed to fetch ${remote}/${expectedBranch} before publishing: ${detail}. Check network/git auth or pass --skip-git-sync for an offline/local build.`,
        { cause: error },
      );
    }

    const remoteRef = `${remote}/${expectedBranch}`;
    const countsRaw = execGit([
      "rev-list",
      "--left-right",
      "--count",
      `${remoteRef}...HEAD`,
    ]).trim();
    const parts = countsRaw.split(/\s+/);
    const behind = Number(parts[0]);
    const ahead = Number(parts[1]);
    if (!Number.isInteger(behind) || !Number.isInteger(ahead)) {
      throw new Error(`Unexpected git rev-list output for ${remoteRef}...HEAD: '${countsRaw}'`);
    }

    if (behind > 0) {
      throw new Error(
        `Local '${expectedBranch}' is behind '${remoteRef}' by ${behind} commit(s). Pull/rebase onto '${remoteRef}' first so you do not overwrite another agent's deployed changes.`,
      );
    }
    if (ahead > 0) {
      throw new Error(
        `Local '${expectedBranch}' has ${ahead} unpushed commit(s) not on '${remoteRef}'. Run \`git push ${remote} ${expectedBranch}\` before publishing so other agents see your commit.`,
      );
    }
  }

  return { branch: currentBranch, headSha };
}

/**
 * Parses a flat top-level `sectionName:` YAML string map (such as `patchedDependencies:`
 * in `pnpm-workspace.yaml` and `pnpm-lock.yaml`).
 */
export function parseTopLevelYamlMap(content: string, sectionName: string): Map<string, string> {
  const result = new Map<string, string>();
  const lines = content.split(/\r?\n/);
  const headerPattern = new RegExp(`^${sectionName}:\\s*(?:#.*)?$`);

  let inSection = false;
  for (const line of lines) {
    if (!inSection) {
      if (headerPattern.test(line)) {
        inSection = true;
      }
      continue;
    }

    if (line.trim().length === 0 || /^\s*#/.test(line)) {
      continue;
    }

    if (!/^\s+/.test(line)) {
      break;
    }

    const match =
      /^\s+(?:"([^"]+)"|'([^']+)'|([^:\s][^:]*?))\s*:\s*(?:"([^"]*)"|'([^']*)'|([^#\n]+?))\s*(?:#.*)?$/.exec(
        line,
      );
    if (!match) continue;
    const key = match[1] ?? match[2] ?? match[3]?.trim();
    const value = match[4] ?? match[5] ?? match[6]?.trim();
    if (key && value !== undefined) {
      result.set(key, value);
    }
  }

  return result;
}

function sha256FileHex(filePath: string): string {
  const bytes = NodeFS.readFileSync(filePath);
  return NodeCrypto.createHash("sha256").update(bytes).digest("hex");
}

/**
 * Ensures `node_modules` matches the checked-out `pnpm-lock.yaml` and every
 * `patches/` file declared in `pnpm-workspace.yaml` so stale dependencies or
 * un-applied patches (e.g. after a rebase) can never be bundled into a release.
 */
export function assertDependenciesFresh(input: { readonly repoRoot: string }): {
  readonly checkedPatches: number;
} {
  const repoLockPath = NodePath.join(input.repoRoot, "pnpm-lock.yaml");
  const installedLockPath = NodePath.join(input.repoRoot, "node_modules", ".pnpm", "lock.yaml");

  if (!NodeFS.existsSync(repoLockPath)) {
    throw new Error(`Missing ${repoLockPath}.`);
  }
  if (!NodeFS.existsSync(installedLockPath)) {
    throw new Error(
      `Dependencies are not installed (missing ${installedLockPath}). Run: pnpm install --frozen-lockfile --prefer-offline`,
    );
  }

  const repoLockBytes = NodeFS.readFileSync(repoLockPath);
  const installedLockBytes = NodeFS.readFileSync(installedLockPath);
  if (Buffer.compare(repoLockBytes, installedLockBytes) !== 0) {
    throw new Error(
      `node_modules is out of sync with pnpm-lock.yaml (e.g. after pulling or rebasing). Run: pnpm install --frozen-lockfile --prefer-offline`,
    );
  }

  const workspaceYamlPath = NodePath.join(input.repoRoot, "pnpm-workspace.yaml");
  if (!NodeFS.existsSync(workspaceYamlPath)) {
    return { checkedPatches: 0 };
  }

  const workspacePatches = parseTopLevelYamlMap(
    NodeFS.readFileSync(workspaceYamlPath, "utf8"),
    "patchedDependencies",
  );
  if (workspacePatches.size === 0) {
    return { checkedPatches: 0 };
  }

  const installedLockPatches = parseTopLevelYamlMap(
    installedLockBytes.toString("utf8"),
    "patchedDependencies",
  );

  const stalePatches: string[] = [];
  for (const [pkgKey, relPatchPath] of workspacePatches) {
    const absPatchPath = NodePath.resolve(input.repoRoot, relPatchPath);
    if (!NodeFS.existsSync(absPatchPath)) {
      stalePatches.push(`${pkgKey}: missing patch file ${relPatchPath}`);
      continue;
    }
    const diskHash = sha256FileHex(absPatchPath);
    const installedHash = installedLockPatches.get(pkgKey);
    if (!installedHash) {
      stalePatches.push(`${pkgKey}: not present in installed lockfile (${relPatchPath})`);
      continue;
    }
    if (installedHash !== diskHash) {
      stalePatches.push(
        `${pkgKey}: patch hash mismatch (${relPatchPath} disk=${diskHash.slice(0, 12)} vs installed=${installedHash.slice(0, 12)})`,
      );
    }
  }

  if (stalePatches.length > 0) {
    const detail = stalePatches.map((item) => `  - ${item}`).join("\n");
    throw new Error(
      `Installed node_modules has stale or unapplied patches:\n${detail}\nRun: pnpm install --frozen-lockfile --prefer-offline (or update pnpm-lock.yaml if you edited a patch file).`,
    );
  }

  return { checkedPatches: workspacePatches.size };
}

export function parseCoreSemver(raw: string | null | undefined): ParsedSemver | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  const match = /^(\d+)\.(\d+)\.(\d+)(?:-[A-Za-z0-9.]+)?$/.exec(trimmed);
  if (!match?.[1] || !match[2] || !match[3]) return null;
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
  };
}

export function compareCoreSemver(a: ParsedSemver, b: ParsedSemver): number {
  if (a.major !== b.major) return a.major - b.major;
  if (a.minor !== b.minor) return a.minor - b.minor;
  return a.patch - b.patch;
}

export function bumpCoreSemver(version: ParsedSemver, bump: SemverBump): string {
  switch (bump) {
    case "major":
      return `${version.major + 1}.0.0`;
    case "minor":
      return `${version.major}.${version.minor + 1}.0`;
    case "patch":
      return `${version.major}.${version.minor}.${version.patch + 1}`;
  }
}

export function resolveNextBaseVersion(input: {
  readonly explicitVersion?: string;
  readonly bump: SemverBump;
  readonly candidateVersions: ReadonlyArray<string | null | undefined>;
}): string {
  if (input.explicitVersion) {
    const trimmed = input.explicitVersion.trim();
    if (!STRICT_SEMVER_PATTERN.test(trimmed)) {
      throw new Error(
        `Invalid --version '${input.explicitVersion}'. Expected numeric semver like 2.1.10.`,
      );
    }
    return trimmed;
  }

  let highest = parseCoreSemver(BASELINE_VERSION)!;
  for (const candidate of input.candidateVersions) {
    const parsed = parseCoreSemver(candidate);
    if (parsed && compareCoreSemver(parsed, highest) > 0) {
      highest = parsed;
    }
  }
  return bumpCoreSemver(highest, input.bump);
}

export function extractBaseArtifactVersion(fileName: string): string | null {
  const match = BASE_ARTIFACT_VERSION_PATTERN.exec(fileName);
  return match?.[1] ?? null;
}

export function selectVersionsToPrune(
  fileNames: ReadonlyArray<string>,
  currentVersion: string,
  keepReleases: number,
): ReadonlySet<string> {
  const seenVersions = new Set<string>();
  for (const name of fileNames) {
    const version = extractBaseArtifactVersion(name);
    if (version) seenVersions.add(version);
  }
  seenVersions.delete(currentVersion);

  const olderSorted = [...seenVersions].sort((a, b) => {
    const parsedA = parseCoreSemver(a);
    const parsedB = parseCoreSemver(b);
    if (parsedA && parsedB) {
      const diff = compareCoreSemver(parsedB, parsedA);
      if (diff !== 0) return diff;
    }
    return b.localeCompare(a);
  });

  const keepOlderCount = Math.max(0, keepReleases - 1);
  return new Set(olderSorted.slice(keepOlderCount));
}

export interface R2StorageBudgetPlan {
  readonly prePruneKeys: ReadonlyArray<string>;
  readonly postPruneKeys: ReadonlyArray<string>;
  readonly peakBytes: number;
  readonly finalBytes: number;
}

/**
 * Computes exact R2 storage impact before uploading any bytes, enforcing a hard
 * ceiling well inside the Cloudflare R2 10 GB free tier.
 *
 * Pre-prune only deletes versions strictly older than both the incoming release
 * and the currently live manifest version (so active polling clients never hit 404).
 */
export function planR2StorageBudget(input: {
  readonly existingObjects: ReadonlyArray<R2ObjectSummary>;
  readonly incomingObjects: ReadonlyArray<R2ObjectSummary>;
  readonly currentVersion: string;
  readonly liveVersion: string | null;
  readonly keepReleases: number;
  readonly maxBucketBytes: number;
}): R2StorageBudgetPlan {
  const existingByKey = new Map<string, number>();
  for (const obj of input.existingObjects) {
    existingByKey.set(obj.key, obj.size);
  }

  const incomingByKey = new Map<string, number>();
  for (const obj of input.incomingObjects) {
    incomingByKey.set(obj.key, obj.size);
  }

  const allKeysAfterUpload = new Set<string>([...existingByKey.keys(), ...incomingByKey.keys()]);
  const versionsToPruneAfterUpload = selectVersionsToPrune(
    [...allKeysAfterUpload],
    input.currentVersion,
    input.keepReleases,
  );

  // Pre-prune candidates: objects scheduled for pruning that are NOT the currently
  // live release (plus any unknown stray objects). Safe to remove before uploading
  // so peak storage stays inside the free-tier ceiling.
  const prePruneSet = new Set<string>();
  const postPruneSet = new Set<string>();

  for (const obj of input.existingObjects) {
    if (incomingByKey.has(obj.key)) continue;
    if (obj.key === "latest-mac.yml") continue;
    const version = extractBaseArtifactVersion(obj.key);
    if (!version) {
      prePruneSet.add(obj.key);
      continue;
    }
    if (!versionsToPruneAfterUpload.has(version)) continue;
    if (input.liveVersion && version === input.liveVersion) {
      postPruneSet.add(obj.key);
    } else {
      prePruneSet.add(obj.key);
    }
  }

  // Calculate peak bytes (after pre-prune + incoming upload, before post-prune).
  const peakMap = new Map<string, number>();
  for (const [key, size] of existingByKey) {
    if (!prePruneSet.has(key)) {
      peakMap.set(key, size);
    }
  }
  for (const [key, size] of incomingByKey) {
    peakMap.set(key, size);
  }
  let peakBytes = 0;
  for (const size of peakMap.values()) {
    peakBytes += size;
  }

  if (peakBytes > input.maxBucketBytes) {
    throw new Error(
      `R2 free-tier storage guard triggered: peak bucket size would be ${formatMiB(peakBytes)}, exceeding the ${formatMiB(input.maxBucketBytes)} hard cap (10 GiB R2 free tier). Reduce --keep or remove older releases before publishing.`,
    );
  }

  let finalBytes = peakBytes;
  for (const key of postPruneSet) {
    finalBytes -= peakMap.get(key) ?? 0;
  }

  if (finalBytes > input.maxBucketBytes) {
    throw new Error(
      `R2 free-tier storage guard triggered: post-prune bucket size would be ${formatMiB(finalBytes)}, exceeding the ${formatMiB(input.maxBucketBytes)} hard cap.`,
    );
  }

  return {
    prePruneKeys: [...prePruneSet].sort(),
    postPruneKeys: [...postPruneSet].sort(),
    peakBytes,
    finalBytes,
  };
}

async function copyFileAtomic(sourcePath: string, destinationPath: string): Promise<void> {
  const tempPath = `${destinationPath}.tmp-${process.pid}-${Date.now()}`;
  try {
    await NodeFSP.copyFile(sourcePath, tempPath);
    await NodeFSP.rename(tempPath, destinationPath);
  } catch (error) {
    await NodeFSP.rm(tempPath, { force: true }).catch(() => undefined);
    throw error;
  }
}

async function writeFileAtomic(destinationPath: string, content: string): Promise<void> {
  const tempPath = `${destinationPath}.tmp-${process.pid}-${Date.now()}`;
  try {
    await NodeFSP.writeFile(tempPath, content, "utf8");
    await NodeFSP.rename(tempPath, destinationPath);
  } catch (error) {
    await NodeFSP.rm(tempPath, { force: true }).catch(() => undefined);
    throw error;
  }
}

async function collectStagedRelease(input: {
  readonly stageDirsByArch: ReadonlyMap<BaseReleaseArch, string>;
  readonly version: string;
}): Promise<{
  readonly serializedManifest: string;
  readonly artifacts: ReadonlyArray<{
    readonly fileName: string;
    readonly sourcePath: string;
    readonly size: number;
  }>;
}> {
  const archEntries = [...input.stageDirsByArch.entries()];
  if (archEntries.length === 0) {
    throw new Error("No built architectures to publish.");
  }

  let mergedManifest: UpdateManifest | null = null;
  const artifacts: Array<{
    readonly fileName: string;
    readonly sourcePath: string;
    readonly size: number;
  }> = [];

  for (const [arch, stageDir] of archEntries) {
    const manifestPath = NodePath.join(stageDir, "latest-mac.yml");
    const rawManifest = await NodeFSP.readFile(manifestPath, "utf8");
    const parsed = parseUpdateManifest(rawManifest, manifestPath, "macOS");
    if (parsed.version !== input.version) {
      throw new Error(
        `Staged ${arch} manifest version (${parsed.version}) does not match requested version (${input.version}).`,
      );
    }
    mergedManifest =
      mergedManifest === null ? parsed : mergeUpdateManifests(mergedManifest, parsed, "macOS");

    const entries = await NodeFSP.readdir(stageDir);
    for (const fileName of entries) {
      if (extractBaseArtifactVersion(fileName) !== input.version) continue;
      const sourcePath = NodePath.join(stageDir, fileName);
      const stat = await NodeFSP.stat(sourcePath);
      artifacts.push({
        fileName,
        sourcePath,
        size: stat.size,
      });
    }
  }

  if (!mergedManifest) {
    throw new Error("Failed to build merged update manifest.");
  }

  const serializedManifest = serializeUpdateManifest(mergedManifest, { platformLabel: "macOS" });
  return { serializedManifest, artifacts };
}

export async function publishStagedArtifacts(input: {
  readonly stageDirsByArch: ReadonlyMap<BaseReleaseArch, string>;
  readonly feedDir: string;
  readonly version: string;
  readonly keepReleases?: number;
}): Promise<{
  readonly manifestPath: string;
  readonly publishedFiles: ReadonlyArray<string>;
  readonly prunedFiles: ReadonlyArray<string>;
}> {
  const { serializedManifest, artifacts } = await collectStagedRelease({
    stageDirsByArch: input.stageDirsByArch,
    version: input.version,
  });

  await NodeFSP.mkdir(input.feedDir, { recursive: true });

  // Publish versioned payloads BEFORE updating latest-mac.yml so polling clients
  // never observe a manifest referencing a file that is still being copied.
  const publishedFiles: string[] = [];
  for (const artifact of artifacts) {
    await copyFileAtomic(artifact.sourcePath, NodePath.join(input.feedDir, artifact.fileName));
    publishedFiles.push(artifact.fileName);
  }

  const manifestPath = NodePath.join(input.feedDir, "latest-mac.yml");
  await writeFileAtomic(manifestPath, serializedManifest);

  const existingFiles = await NodeFSP.readdir(input.feedDir);
  const versionsToPrune = selectVersionsToPrune(
    existingFiles,
    input.version,
    input.keepReleases ?? DEFAULT_KEEP_RELEASES,
  );
  const prunedFiles: string[] = [];
  for (const fileName of existingFiles) {
    const fileVersion = extractBaseArtifactVersion(fileName);
    if (fileVersion && versionsToPrune.has(fileVersion)) {
      await NodeFSP.rm(NodePath.join(input.feedDir, fileName), { force: true });
      prunedFiles.push(fileName);
    }
  }

  return {
    manifestPath,
    publishedFiles: publishedFiles.sort(),
    prunedFiles: prunedFiles.sort(),
  };
}

export async function publishStagedArtifactsToR2(input: {
  readonly stageDirsByArch: ReadonlyMap<BaseReleaseArch, string>;
  readonly version: string;
  readonly keepReleases?: number;
  readonly maxBucketBytes?: number;
  readonly maxObjectBytes?: number;
  readonly liveVersion: string | null;
  readonly store: R2StoreAdapter;
}): Promise<{
  readonly publishedFiles: ReadonlyArray<string>;
  readonly prunedFiles: ReadonlyArray<string>;
  readonly peakBytes: number;
  readonly finalBytes: number;
  readonly maxBucketBytes: number;
}> {
  const maxBucketBytes = input.maxBucketBytes ?? MAX_R2_BUCKET_BYTES;
  const maxObjectBytes = input.maxObjectBytes ?? MAX_R2_OBJECT_BYTES;
  const keepReleases = input.keepReleases ?? DEFAULT_KEEP_RELEASES;

  const { serializedManifest, artifacts } = await collectStagedRelease({
    stageDirsByArch: input.stageDirsByArch,
    version: input.version,
  });

  for (const artifact of artifacts) {
    if (artifact.size > maxObjectBytes) {
      throw new Error(
        `Artifact ${artifact.fileName} is ${formatMiB(artifact.size)}, exceeding the ${formatMiB(maxObjectBytes)} single-PUT limit.`,
      );
    }
  }

  const manifestBytes = Buffer.byteLength(serializedManifest, "utf8");
  const existingObjects = await input.store.listObjects();
  const incomingObjects: R2ObjectSummary[] = [
    ...artifacts.map((artifact) => ({ key: artifact.fileName, size: artifact.size })),
    { key: "latest-mac.yml", size: manifestBytes },
  ];

  const budget = planR2StorageBudget({
    existingObjects,
    incomingObjects,
    currentVersion: input.version,
    liveVersion: input.liveVersion,
    keepReleases,
    maxBucketBytes,
  });

  const prunedFiles: string[] = [];
  for (const key of budget.prePruneKeys) {
    await input.store.deleteObject(key);
    prunedFiles.push(key);
  }

  // Upload immutable versioned artifacts BEFORE updating latest-mac.yml so
  // polling clients never observe a manifest referencing a missing object.
  const publishedFiles: string[] = [];
  for (const artifact of artifacts) {
    await input.store.putFile({
      key: artifact.fileName,
      filePath: artifact.sourcePath,
      contentType: getArtifactContentType(artifact.fileName),
      cacheControl: "public, max-age=31536000, immutable",
    });
    publishedFiles.push(artifact.fileName);
  }

  const tempManifestDir = await NodeFSP.mkdtemp(
    NodePath.join(NodeOS.tmpdir(), "base-r2-manifest-"),
  );
  try {
    const tempManifestPath = NodePath.join(tempManifestDir, "latest-mac.yml");
    await NodeFSP.writeFile(tempManifestPath, serializedManifest, "utf8");
    await input.store.putFile({
      key: "latest-mac.yml",
      filePath: tempManifestPath,
      contentType: "text/yaml; charset=utf-8",
      cacheControl: "no-cache, no-store, must-revalidate",
    });
  } finally {
    await NodeFSP.rm(tempManifestDir, { recursive: true, force: true }).catch(() => undefined);
  }

  for (const key of budget.postPruneKeys) {
    await input.store.deleteObject(key);
    prunedFiles.push(key);
  }

  return {
    publishedFiles: publishedFiles.sort(),
    prunedFiles: prunedFiles.sort(),
    peakBytes: budget.peakBytes,
    finalBytes: budget.finalBytes,
    maxBucketBytes,
  };
}

function resolveWranglerCommand(): {
  readonly command: string;
  readonly prefixArgs: ReadonlyArray<string>;
} {
  const probe = NodeChildProcess.spawnSync("which", ["wrangler"], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  });
  if (probe.status === 0 && probe.stdout.trim().length > 0) {
    return { command: probe.stdout.trim(), prefixArgs: [] };
  }
  return { command: "bunx", prefixArgs: ["wrangler"] };
}

function readCloudflareAuthToken(env: NodeJS.ProcessEnv): string | null {
  const envToken = env.CLOUDFLARE_API_TOKEN?.trim();
  if (envToken) return envToken;

  const home = NodeOS.homedir();
  const candidateConfigs = [
    NodePath.join(home, "Library", "Preferences", ".wrangler", "config", "default.toml"),
    NodePath.join(home, ".config", ".wrangler", "config", "default.toml"),
  ];
  for (const configPath of candidateConfigs) {
    if (!NodeFS.existsSync(configPath)) continue;
    try {
      const content = NodeFS.readFileSync(configPath, "utf8");
      const match = /^oauth_token\s*=\s*"([^"]+)"/m.exec(content);
      if (match?.[1]) return match[1];
    } catch {
      // Ignore unreadable config path and keep looking.
    }
  }
  return null;
}

function createWranglerR2Store(input: {
  readonly bucket: string;
  readonly accountId: string;
  readonly repoRoot: string;
  readonly env: NodeJS.ProcessEnv;
}): R2StoreAdapter {
  const wrangler = resolveWranglerCommand();
  const wranglerEnv: NodeJS.ProcessEnv = {
    ...input.env,
    WRANGLER_HIDE_BANNER: "true",
  };

  const runWrangler = (args: ReadonlyArray<string>) => {
    runInherited(wrangler.command, [...wrangler.prefixArgs, ...args], {
      cwd: input.repoRoot,
      env: wranglerEnv,
    });
  };

  const fetchR2ObjectListPage = async (
    token: string,
    cursor?: string,
  ): Promise<{
    readonly status: number;
    readonly objects: ReadonlyArray<R2ObjectSummary>;
    readonly nextCursor?: string;
  }> => {
    const url = new URL(
      `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(input.accountId)}/r2/buckets/${encodeURIComponent(input.bucket)}/objects`,
    );
    if (cursor) {
      url.searchParams.set("cursor", cursor);
    }
    const response = await fetch(url, {
      headers: { Authorization: `Bearer ${token}` },
      cache: "no-store",
    });
    if (response.status === 401 || response.status === 403) {
      return { status: response.status, objects: [] };
    }
    if (!response.ok) {
      const body = await response.text().catch(() => "");
      throw new Error(
        `Failed to list Cloudflare R2 bucket '${input.bucket}' (HTTP ${response.status}): ${body.slice(0, 300)}`,
      );
    }
    const payload = (await response.json()) as {
      readonly success?: boolean;
      readonly result?: ReadonlyArray<{ readonly key?: string; readonly size?: number }>;
      readonly result_info?: { readonly cursor?: string; readonly is_truncated?: boolean };
      readonly errors?: ReadonlyArray<{ readonly message?: string }>;
    };
    if (!payload.success) {
      throw new Error(
        `Cloudflare R2 list API returned error: ${payload.errors?.map((e) => e.message).join("; ") || "unknown"}`,
      );
    }
    const objects = (payload.result ?? [])
      .filter(
        (entry): entry is { readonly key: string; readonly size: number } =>
          typeof entry.key === "string" && typeof entry.size === "number",
      )
      .map((entry) => ({ key: entry.key, size: entry.size }));
    const nextCursor =
      payload.result_info?.is_truncated && payload.result_info.cursor
        ? payload.result_info.cursor
        : undefined;
    return { status: 200, objects, ...(nextCursor ? { nextCursor } : {}) };
  };

  return {
    async listObjects() {
      let token = readCloudflareAuthToken(wranglerEnv);
      if (!token) {
        // Trigger wrangler auth check to ensure credentials exist.
        runWrangler(["whoami"]);
        token = readCloudflareAuthToken(wranglerEnv);
      }
      if (!token) {
        throw new Error(
          "No Cloudflare auth token found. Run `bunx wrangler login` or set CLOUDFLARE_API_TOKEN.",
        );
      }

      const allObjects: R2ObjectSummary[] = [];
      let cursor: string | undefined;
      let refreshed = false;
      while (true) {
        const page = await fetchR2ObjectListPage(token, cursor);
        if ((page.status === 401 || page.status === 403) && !refreshed) {
          // Refresh expired Wrangler OAuth token once and retry.
          runWrangler(["whoami"]);
          token = readCloudflareAuthToken(wranglerEnv);
          if (!token) {
            throw new Error("Failed to refresh Cloudflare OAuth token via `wrangler whoami`.");
          }
          refreshed = true;
          continue;
        }
        if (page.status !== 200) {
          throw new Error(
            `Cloudflare R2 list API rejected authentication (HTTP ${page.status}). Run \`bunx wrangler login\`.`,
          );
        }
        allObjects.push(...page.objects);
        if (!page.nextCursor) break;
        cursor = page.nextCursor;
      }
      return allObjects;
    },

    async putFile(putInput) {
      console.log(
        `[release:base] Uploading ${putInput.key} -> r2://${input.bucket}/${putInput.key}`,
      );
      runWrangler([
        "r2",
        "object",
        "put",
        `${input.bucket}/${putInput.key}`,
        "--file",
        putInput.filePath,
        "--remote",
        "--content-type",
        putInput.contentType,
        "--cache-control",
        putInput.cacheControl,
      ]);
    },

    async deleteObject(key) {
      console.log(`[release:base] Pruning r2://${input.bucket}/${key}`);
      runWrangler(["r2", "object", "delete", `${input.bucket}/${key}`, "--remote"]);
    },
  };
}

function readInstalledAppVersion(appPath = "/Applications/Base.app"): string | null {
  const plistPath = NodePath.join(appPath, "Contents", "Info.plist");
  if (!NodeFS.existsSync(plistPath)) return null;
  try {
    const output = NodeChildProcess.execFileSync(
      "/usr/libexec/PlistBuddy",
      ["-c", "Print :CFBundleShortVersionString", plistPath],
      { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
    );
    return output.trim() || null;
  } catch {
    return null;
  }
}

function readPublishedFeedVersion(feedDir: string): string | null {
  const manifestPath = NodePath.join(feedDir, "latest-mac.yml");
  if (!NodeFS.existsSync(manifestPath)) return null;
  try {
    return parseLatestMacManifestSummary(NodeFS.readFileSync(manifestPath, "utf8")).version;
  } catch {
    return null;
  }
}

async function readRemoteFeedVersion(feedUrl: string): Promise<string | null> {
  const manifestUrl = `${feedUrl}/latest-mac.yml`;
  try {
    const response = await fetch(manifestUrl, { cache: "no-store" });
    if (!response.ok) return null;
    const text = await response.text();
    return parseLatestMacManifestSummary(text).version;
  } catch {
    return null;
  }
}

function runInherited(
  command: string,
  args: ReadonlyArray<string>,
  options: { readonly cwd: string; readonly env: NodeJS.ProcessEnv },
): void {
  const result = NodeChildProcess.spawnSync(command, args, {
    cwd: options.cwd,
    env: options.env,
    stdio: "inherit",
  });
  if (result.error) {
    throw result.error;
  }
  if (result.status !== 0) {
    throw new Error(`Command failed (${result.status}): ${command} ${args.join(" ")}`);
  }
}

function ensureRustTargets(
  archs: ReadonlyArray<BaseReleaseArch>,
  toolchain: string,
  env: NodeJS.ProcessEnv,
): void {
  const needed = archs.map((arch) =>
    arch === "arm64" ? "aarch64-apple-darwin" : "x86_64-apple-darwin",
  );
  const installed = new Set(
    NodeChildProcess.execFileSync(
      "rustup",
      ["target", "list", "--toolchain", toolchain, "--installed"],
      { encoding: "utf8", env },
    )
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean),
  );
  const missing = needed.filter((target) => !installed.has(target));
  if (missing.length > 0) {
    throw new Error(
      `Missing Rust target(s) on toolchain ${toolchain}: ${missing.join(", ")}. Run: rustup target add --toolchain ${toolchain} ${missing.join(" ")}`,
    );
  }
}

async function installZipLocally(
  zipPath: string,
  destinationApp = "/Applications/Base.app",
): Promise<void> {
  const tempDir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "base-local-install-"));
  const backupPath = `${destinationApp}.previous-${Date.now()}`;
  try {
    runInherited("/usr/bin/ditto", ["-x", "-k", zipPath, tempDir], {
      cwd: tempDir,
      env: process.env,
    });
    const extractedApp = NodePath.join(tempDir, "Base.app");
    if (!NodeFS.existsSync(extractedApp)) {
      throw new Error(`Expected Base.app inside ${zipPath}`);
    }
    runInherited("/usr/bin/codesign", ["--verify", "--deep", "--strict", extractedApp], {
      cwd: tempDir,
      env: process.env,
    });

    const hadExisting = NodeFS.existsSync(destinationApp);
    if (hadExisting) {
      await NodeFSP.rename(destinationApp, backupPath);
    }
    try {
      await NodeFSP.rename(extractedApp, destinationApp);
    } catch (error) {
      if (hadExisting && !NodeFS.existsSync(destinationApp)) {
        await NodeFSP.rename(backupPath, destinationApp).catch(() => undefined);
      }
      throw error;
    }
    if (hadExisting) {
      await NodeFSP.rm(backupPath, { recursive: true, force: true }).catch(() => undefined);
    }
    console.log(`[release:base] Installed ${destinationApp}. Relaunch Base to run the new build.`);
  } finally {
    await NodeFSP.rm(tempDir, { recursive: true, force: true }).catch(() => undefined);
  }
}

interface CliArgs {
  readonly version?: string;
  readonly bump: SemverBump;
  readonly archs: ReadonlyArray<BaseReleaseArch>;
  readonly target: "dmg" | "zip";
  readonly store: PublishStoreKind;
  readonly r2Bucket: string;
  readonly r2AccountId: string;
  readonly maxBucketBytes: number;
  readonly feedUrl: string;
  readonly feedDir: string;
  readonly keepReleases: number;
  readonly branch: string;
  readonly lockPath: string;
  readonly allowDirty: boolean;
  readonly skipGitSync: boolean;
  readonly skipDepsCheck: boolean;
  readonly skipBuild: boolean;
  readonly installLocal: boolean;
  readonly verbose: boolean;
}

export interface LocalPublishConfig {
  readonly feedUrl?: string;
  readonly r2AccountId?: string;
  readonly r2Bucket?: string;
}

export function readLocalPublishConfig(configPath: string): LocalPublishConfig {
  if (!NodeFS.existsSync(configPath)) {
    return {};
  }
  const raw = JSON.parse(NodeFS.readFileSync(configPath, "utf8")) as Record<string, unknown>;
  const trimString = (value: unknown): string | undefined =>
    typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
  const feedUrl = trimString(raw.feedUrl);
  const r2AccountId = trimString(raw.r2AccountId);
  const r2Bucket = trimString(raw.r2Bucket);
  return {
    ...(feedUrl !== undefined ? { feedUrl } : {}),
    ...(r2AccountId !== undefined ? { r2AccountId } : {}),
    ...(r2Bucket !== undefined ? { r2Bucket } : {}),
  };
}

export function parsePublishCliArgs(
  argv: ReadonlyArray<string>,
  env: NodeJS.ProcessEnv = process.env,
): CliArgs {
  const configPath =
    env.BASE_UPDATE_CONFIG_PATH?.trim() ||
    (env === process.env ? DEFAULT_BASE_PUBLISH_CONFIG_PATH : undefined);
  const localConfig = configPath ? readLocalPublishConfig(configPath) : {};

  let version: string | undefined;
  let bump: SemverBump = "patch";
  let archs: ReadonlyArray<BaseReleaseArch> = ["arm64", "x64"];
  let target: "dmg" | "zip" = "dmg";
  let store: PublishStoreKind | undefined;
  let explicitFeedDir = false;
  let r2Bucket =
    env.BASE_UPDATE_R2_BUCKET?.trim() || localConfig.r2Bucket || DEFAULT_BASE_UPDATE_R2_BUCKET;
  let r2AccountId = env.CLOUDFLARE_ACCOUNT_ID?.trim() || localConfig.r2AccountId || "";
  let maxBucketBytes = MAX_R2_BUCKET_BYTES;
  let feedUrl = env.T3_BASE_UPDATE_FEED_URL?.trim() || localConfig.feedUrl || "";
  let feedDir = env.BASE_UPDATE_FEED_DIR?.trim() || DEFAULT_BASE_UPDATE_FEED_DIR;
  let keepReleases = DEFAULT_KEEP_RELEASES;
  let branch = DEFAULT_PUBLISH_BRANCH;
  let lockPath = env.BASE_UPDATE_LOCK_PATH?.trim() || DEFAULT_BASE_PUBLISH_LOCK_PATH;
  let allowDirty = false;
  let skipGitSync = false;
  let skipDepsCheck = false;
  let skipBuild = false;
  let installLocal = false;
  let verbose = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const nextValue = () => {
      const value = argv[++i];
      if (!value || value.startsWith("--")) {
        throw new Error(`${arg} requires a value.`);
      }
      return value;
    };

    switch (arg) {
      case "--version":
        version = nextValue();
        break;
      case "--bump": {
        const value = nextValue();
        if (value !== "patch" && value !== "minor" && value !== "major") {
          throw new Error(`Invalid --bump '${value}'. Use patch, minor, or major.`);
        }
        bump = value;
        break;
      }
      case "--arch": {
        const value = nextValue();
        if (value === "all") {
          archs = ["arm64", "x64"];
        } else if (value === "arm64" || value === "x64") {
          archs = [value];
        } else {
          throw new Error(`Invalid --arch '${value}'. Use all, arm64, or x64.`);
        }
        break;
      }
      case "--zip-only":
        target = "zip";
        break;
      case "--store": {
        const value = nextValue();
        if (value !== "r2" && value !== "local") {
          throw new Error(`Invalid --store '${value}'. Use r2 or local.`);
        }
        store = value;
        break;
      }
      case "--r2-bucket":
        r2Bucket = nextValue();
        break;
      case "--r2-account-id":
        r2AccountId = nextValue();
        break;
      case "--max-bucket-gib": {
        const parsed = Number(nextValue());
        if (!Number.isFinite(parsed) || parsed <= 0 || parsed > ABSOLUTE_MAX_BUCKET_GIB) {
          throw new Error(
            `--max-bucket-gib must be between 0 and ${ABSOLUTE_MAX_BUCKET_GIB} (to stay strictly within the 10 GB R2 free tier).`,
          );
        }
        maxBucketBytes = Math.floor(parsed * 1024 * 1024 * 1024);
        break;
      }
      case "--feed-url":
        feedUrl = nextValue();
        break;
      case "--feed-dir":
        feedDir = nextValue();
        explicitFeedDir = true;
        break;
      case "--keep": {
        const parsed = Number(nextValue());
        if (!Number.isInteger(parsed) || parsed < 1) {
          throw new Error("--keep must be a positive integer.");
        }
        keepReleases = parsed;
        break;
      }
      case "--branch":
        branch = nextValue();
        break;
      case "--lock-path":
        lockPath = nextValue();
        break;
      case "--allow-dirty":
        allowDirty = true;
        break;
      case "--skip-git-sync":
        skipGitSync = true;
        break;
      case "--skip-deps-check":
        skipDepsCheck = true;
        break;
      case "--skip-build":
        skipBuild = true;
        break;
      case "--install-local":
        installLocal = true;
        break;
      case "--verbose":
        verbose = true;
        break;
      case "--help":
      case "-h":
        console.log(`Usage: node scripts/publish-base-update.ts [options]

Build signed Base.app macOS updates and publish them atomically to the Cloudflare R2 update feed.

Options:
  --version <x.y.z>      Explicit semver version (default: auto-bump patch above current feed/app)
  --bump <level>         Version bump level: patch (default), minor, major
  --arch <arch>          Target architecture: all (default: arm64+x64), arm64, or x64
  --zip-only             Skip building .dmg installers (faster once all Macs are bootstrapped)
  --store <r2|local>     Publish target: r2 (default) or local filesystem directory
  --r2-bucket <name>     Cloudflare R2 bucket name (default: ${DEFAULT_BASE_UPDATE_R2_BUCKET})
  --r2-account-id <id>   Cloudflare account ID (env: CLOUDFLARE_ACCOUNT_ID or ${DEFAULT_BASE_PUBLISH_CONFIG_PATH})
  --max-bucket-gib <n>   Hard R2 storage cap in GiB (default: 5, max: ${ABSOLUTE_MAX_BUCKET_GIB})
  --feed-url <url>       Generic update feed URL (env: T3_BASE_UPDATE_FEED_URL or ${DEFAULT_BASE_PUBLISH_CONFIG_PATH})
  --feed-dir <dir>       Local feed directory when --store local (default: ${DEFAULT_BASE_UPDATE_FEED_DIR})
  --keep <n>             Number of versions to retain in the feed (default: ${DEFAULT_KEEP_RELEASES})
  --branch <name>        Expected git branch for remote sync check (default: ${DEFAULT_PUBLISH_BRANCH})
  --lock-path <path>     Exclusive publish lockfile path (default: ${DEFAULT_BASE_PUBLISH_LOCK_PATH})
  --allow-dirty          Allow publishing with uncommitted working tree changes
  --skip-git-sync        Skip branch and origin/${DEFAULT_PUBLISH_BRANCH} ahead/behind check
  --skip-deps-check      Skip pnpm-lock.yaml and patches/ freshness check against node_modules
  --skip-build           Skip \`vp run build:desktop\` and reuse existing dist output
  --install-local        Also swap /Applications/Base.app on this Mac from the built zip
  --verbose              Stream verbose electron-builder output
`);
        process.exit(0);
        break;
      default:
        throw new Error(`Unknown argument: ${arg}`);
    }
  }

  const resolvedStore: PublishStoreKind =
    store ?? (env.BASE_UPDATE_STORE?.trim() === "local" || explicitFeedDir ? "local" : "r2");

  const configHint = configPath ?? DEFAULT_BASE_PUBLISH_CONFIG_PATH;
  if (!feedUrl) {
    throw new Error(
      `Missing update feed URL. Pass --feed-url <url>, set T3_BASE_UPDATE_FEED_URL, or configure feedUrl in ${configHint}.`,
    );
  }
  if (resolvedStore === "r2" && !r2AccountId) {
    throw new Error(
      `Missing Cloudflare account ID for R2 publishing. Pass --r2-account-id <id>, set CLOUDFLARE_ACCOUNT_ID, or configure r2AccountId in ${configHint}.`,
    );
  }

  return {
    ...(version !== undefined ? { version } : {}),
    bump,
    archs,
    target,
    store: resolvedStore,
    r2Bucket,
    r2AccountId,
    maxBucketBytes,
    feedUrl: feedUrl.replace(/\/+$/, ""),
    feedDir: NodePath.resolve(feedDir),
    keepReleases,
    branch,
    lockPath: NodePath.resolve(lockPath),
    allowDirty,
    skipGitSync,
    skipDepsCheck,
    skipBuild,
    installLocal,
    verbose,
  };
}

async function verifyFeedLive(feedUrl: string, expectedVersion: string): Promise<void> {
  const manifestUrl = `${feedUrl}/latest-mac.yml`;
  try {
    const response = await fetch(manifestUrl, { cache: "no-store" });
    if (!response.ok) {
      console.warn(
        `[release:base] Warning: ${manifestUrl} returned HTTP ${response.status}. Check the base-updates Cloudflare Worker.`,
      );
      return;
    }
    const text = await response.text();
    const summary = parseLatestMacManifestSummary(text);
    if (summary.version !== expectedVersion) {
      console.warn(
        `[release:base] Warning: ${manifestUrl} served version ${summary.version ?? "none"}, expected ${expectedVersion}.`,
      );
      return;
    }
    console.log(
      `[release:base] Verified live feed at ${manifestUrl} -> v${summary.version} (${summary.urls.join(", ")})`,
    );
  } catch (error) {
    console.warn(
      `[release:base] Warning: could not reach ${manifestUrl}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

async function main(): Promise<void> {
  const args = parsePublishCliArgs(process.argv.slice(2));
  const repoRoot = NodePath.resolve(import.meta.dirname, "..");

  const publishLock = acquirePublishLock({
    lockPath: args.lockPath,
    repoRoot,
  });

  const handleSignal = (signal: NodeJS.Signals) => {
    publishLock.release();
    process.exit(signal === "SIGINT" ? 130 : 143);
  };
  process.on("SIGINT", handleSignal);
  process.on("SIGTERM", handleSignal);

  try {
    const gitState = assertGitReleaseState({
      repoRoot,
      branch: args.branch,
      allowDirty: args.allowDirty,
      skipGitSync: args.skipGitSync,
    });
    console.log(
      `[release:base] Git check passed: ${gitState.branch}@${gitState.headSha}${args.skipGitSync ? " (remote sync skipped)" : ` (synced with ${DEFAULT_PUBLISH_REMOTE}/${args.branch})`}`,
    );

    if (!args.skipDepsCheck) {
      const depsState = assertDependenciesFresh({ repoRoot });
      console.log(
        `[release:base] Dependency check passed: node_modules matches pnpm-lock.yaml (${depsState.checkedPatches} patches verified).`,
      );
    }

    const {
      env: cleanEnv,
      rustToolchain,
      nodeOptions,
      cargoBuildJobs,
    } = buildSafeReleaseEnv({
      repoRoot,
    });
    console.log(
      `[release:base] Resource caps: NODE_OPTIONS="${nodeOptions}", CARGO_BUILD_JOBS=${cargoBuildJobs}`,
    );

    ensureRustTargets(args.archs, rustToolchain, cleanEnv);

    const remoteLiveVersion = await readRemoteFeedVersion(args.feedUrl);
    const localFeedVersion = args.store === "local" ? readPublishedFeedVersion(args.feedDir) : null;

    const version = resolveNextBaseVersion({
      ...(args.version !== undefined ? { explicitVersion: args.version } : {}),
      bump: args.bump,
      candidateVersions: [remoteLiveVersion, localFeedVersion, readInstalledAppVersion()],
    });

    console.log(
      `[release:base] Publishing Base v${version} (${args.archs.join(" + ")}, target=${args.target}, store=${args.store}) -> ${args.feedUrl}`,
    );

    const stageRoot = await NodeFSP.mkdtemp(
      NodePath.join(NodeOS.tmpdir(), `base-release-${version}-`),
    );
    const stageDirsByArch = new Map<BaseReleaseArch, string>();

    try {
      for (const [index, arch] of args.archs.entries()) {
        const archOutputDir = NodePath.join(stageRoot, arch);
        await NodeFSP.mkdir(archOutputDir, { recursive: true });
        const buildArgs = [
          NodePath.join(repoRoot, "scripts", "build-desktop-artifact.ts"),
          "--platform",
          "mac",
          "--target",
          args.target,
          "--arch",
          arch,
          "--build-version",
          version,
          "--update-feed-url",
          args.feedUrl,
          "--output-dir",
          archOutputDir,
        ];
        if (args.skipBuild || index > 0) {
          buildArgs.push("--skip-build");
        }
        if (args.verbose) {
          buildArgs.push("--verbose");
        }

        console.log(`[release:base] Building ${arch}...`);
        runInherited(process.execPath, buildArgs, { cwd: repoRoot, env: cleanEnv });
        stageDirsByArch.set(arch, archOutputDir);
      }

      if (args.store === "r2") {
        const store = createWranglerR2Store({
          bucket: args.r2Bucket,
          accountId: args.r2AccountId,
          repoRoot,
          env: cleanEnv,
        });
        const result = await publishStagedArtifactsToR2({
          stageDirsByArch,
          version,
          keepReleases: args.keepReleases,
          maxBucketBytes: args.maxBucketBytes,
          liveVersion: remoteLiveVersion,
          store,
        });
        console.log(`[release:base] Published to r2://${args.r2Bucket}:`);
        for (const file of result.publishedFiles) {
          console.log(`  - ${file}`);
        }
        if (result.prunedFiles.length > 0) {
          console.log(`[release:base] Pruned ${result.prunedFiles.length} older artifact(s).`);
        }
        console.log(
          `[release:base] R2 storage usage: ${formatMiB(result.finalBytes)} / ${formatMiB(result.maxBucketBytes)} hard cap (10 GiB free tier).`,
        );
      } else {
        const result = await publishStagedArtifacts({
          stageDirsByArch,
          feedDir: args.feedDir,
          version,
          keepReleases: args.keepReleases,
        });
        console.log(`[release:base] Published to ${args.feedDir}:`);
        for (const file of result.publishedFiles) {
          console.log(`  - ${file}`);
        }
        if (result.prunedFiles.length > 0) {
          console.log(`[release:base] Pruned ${result.prunedFiles.length} older artifact(s).`);
        }
      }

      await verifyFeedLive(args.feedUrl, version);

      if (args.installLocal) {
        const hostMachine = NodeChildProcess.execFileSync("/usr/bin/uname", ["-m"], {
          encoding: "utf8",
        }).trim();
        const localArch: BaseReleaseArch = hostMachine === "arm64" ? "arm64" : "x64";
        const archStageDir = stageDirsByArch.get(localArch);
        const localZip =
          args.store === "r2" && archStageDir
            ? NodePath.join(archStageDir, `Base-${version}-${localArch}.zip`)
            : NodePath.join(args.feedDir, `Base-${version}-${localArch}.zip`);
        if (!NodeFS.existsSync(localZip)) {
          throw new Error(`Cannot --install-local: missing ${localZip}`);
        }
        await installZipLocally(localZip);
      }

      console.log(
        `[release:base] Done! Connected Macs will auto-download v${version} within ~4 minutes.`,
      );
      console.log(`[release:base] First-time bootstrap installers: ${args.feedUrl}/`);
    } finally {
      await NodeFSP.rm(stageRoot, { recursive: true, force: true }).catch(() => undefined);
    }
  } finally {
    process.off("SIGINT", handleSignal);
    process.off("SIGTERM", handleSignal);
    publishLock.release();
  }
}

if (import.meta.main) {
  main().catch((error) => {
    console.error(`[release:base] Failed:`, error instanceof Error ? error.message : String(error));
    process.exit(1);
  });
}
