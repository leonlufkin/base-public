#!/usr/bin/env node
// @effect-diagnostics nodeBuiltinImport:off globalConsole:off

import * as NodeChildProcess from "node:child_process";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

import {
  DEFAULT_BASE_PUBLISH_CONFIG_PATH,
  readLocalPublishConfig,
  type LocalPublishConfig,
} from "./publish-base-update.ts";

export const DEFAULT_PRIVATE_REPOSITORY = "leonlufkin/base";
export const DEFAULT_PUBLIC_REPOSITORY = "leonlufkin/base-public";
export const RETIRED_CODE_REPOSITORY = "leonlufkin/code";
export const DEFAULT_SOURCE_REMOTE = "origin";
export const DEFAULT_SOURCE_BRANCH = "base-v1";
export const DEFAULT_PUBLIC_REMOTE = "public";
export const DEFAULT_PUBLIC_BRANCH = "main";

const RETIRED_REPO_ALLOWED_PATHS = new Set<string>([
  "AGENTS.md",
  "docs/operations/base-builds.md",
  "docs/operations/release.md",
  "scripts/build-desktop-artifact.ts",
  "scripts/build-desktop-artifact.test.ts",
  "scripts/release-installer.sh",
  "scripts/release-installer.test.ts",
  "scripts/resolve-release-config.ts",
  "scripts/resolve-release-config.test.ts",
  "scripts/sync-base-public.ts",
  "scripts/sync-base-public.test.ts",
]);

const ALLOWED_ENV_BASENAMES = new Set<string>([".env.example", ".env.sample", ".env.template"]);
const WORKERS_TOKEN_URL_PATTERN =
  "https://[A-Za-z0-9-]+\\.[A-Za-z0-9-]+\\.workers\\.dev/[A-Za-z0-9_-]{16,}";

export interface SecretTokenSpec {
  readonly label: string;
  readonly value: string;
}

export interface PublicLeakFinding {
  readonly rule: string;
  readonly path: string;
  readonly line?: number;
  readonly detail: string;
}

export interface PublicLeakScanResult {
  readonly checkedFiles: number;
  readonly checkedSecretTokens: number;
  readonly findings: ReadonlyArray<PublicLeakFinding>;
}

export interface SyncCliArgs {
  readonly sourceRemote: string;
  readonly sourceBranch: string;
  readonly sourceRef?: string;
  readonly publicRemote: string;
  readonly publicBranch: string;
  readonly publishConfigPath: string;
  readonly message?: string;
  readonly releaseVersion?: string;
  readonly orphan: boolean;
  readonly dryRun: boolean;
  readonly noFetch: boolean;
  readonly allowLocalRemotes: boolean;
}

export interface SyncBasePublicResult {
  readonly status: "up-to-date" | "dry-run" | "pushed";
  readonly orphan: boolean;
  readonly sourceRef: string;
  readonly sourceCommit: string;
  readonly sourceTree: string;
  readonly publicCommit: string | null;
  readonly snapshotCommit: string | null;
  readonly commitMessage: string;
  readonly scan: PublicLeakScanResult;
}

interface GitExecResult {
  readonly status: number;
  readonly stdout: string;
  readonly stderr: string;
}

function runGit(
  repoRoot: string,
  args: ReadonlyArray<string>,
  options?: { readonly allowFailure?: boolean; readonly input?: string },
): GitExecResult {
  const result = NodeChildProcess.spawnSync("git", args, {
    cwd: repoRoot,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    input: options?.input,
    stdio: [options?.input === undefined ? "ignore" : "pipe", "pipe", "pipe"],
  });
  if (result.error) {
    throw result.error;
  }
  const status = result.status ?? 1;
  if (status !== 0 && !options?.allowFailure) {
    const label = `git ${args.join(" ")}`;
    const stderr = result.stderr.trim();
    throw new Error(`${label} failed (exit ${status})${stderr ? `: ${stderr}` : ""}`);
  }
  return {
    status,
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? "",
  };
}

/**
 * Extracts a normalized lowercase `owner/repo` slug from SSH or HTTPS GitHub
 * remote URLs, returning `null` for non-GitHub or local filesystem URLs.
 */
export function parseGithubRepositorySlug(remoteUrl: string): string | null {
  const trimmed = remoteUrl.trim();
  if (trimmed.length === 0) return null;

  const sshMatch = /^git@github\.com:([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/i.exec(trimmed);
  if (sshMatch?.[1] && sshMatch[2]) {
    return `${sshMatch[1]}/${sshMatch[2]}`.toLowerCase();
  }

  const urlMatch =
    /^(?:https?|ssh):\/\/(?:[^@\s]+@)?github\.com\/([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/i.exec(
      trimmed,
    );
  if (urlMatch?.[1] && urlMatch[2]) {
    return `${urlMatch[1]}/${urlMatch[2]}`.toLowerCase();
  }

  return null;
}

export function validateSyncRemotes(input: {
  readonly sourceRemote: string;
  readonly sourceUrl: string;
  readonly publicRemote: string;
  readonly publicUrl: string;
  readonly expectedPrivateRepository?: string;
  readonly expectedPublicRepository?: string;
  readonly allowLocalRemotes?: boolean;
}): {
  readonly sourceSlug: string | null;
  readonly publicSlug: string | null;
} {
  const expectedPrivate = (
    input.expectedPrivateRepository ?? DEFAULT_PRIVATE_REPOSITORY
  ).toLowerCase();
  const expectedPublic = (
    input.expectedPublicRepository ?? DEFAULT_PUBLIC_REPOSITORY
  ).toLowerCase();

  if (input.sourceRemote === input.publicRemote) {
    throw new Error(
      `Source remote and public remote cannot be identical ('${input.sourceRemote}').`,
    );
  }
  if (input.sourceUrl.trim().length === 0) {
    throw new Error(`Source remote '${input.sourceRemote}' has an empty URL.`);
  }
  if (input.publicUrl.trim().length === 0) {
    throw new Error(`Public remote '${input.publicRemote}' has an empty URL.`);
  }
  if (input.sourceUrl.trim() === input.publicUrl.trim()) {
    throw new Error(
      `Source remote '${input.sourceRemote}' and public remote '${input.publicRemote}' point to the same URL.`,
    );
  }

  const sourceSlug = parseGithubRepositorySlug(input.sourceUrl);
  const publicSlug = parseGithubRepositorySlug(input.publicUrl);

  if (
    input.allowLocalRemotes &&
    NodePath.isAbsolute(input.sourceUrl) &&
    NodePath.isAbsolute(input.publicUrl)
  ) {
    return { sourceSlug, publicSlug };
  }

  if (sourceSlug === RETIRED_CODE_REPOSITORY) {
    throw new Error(
      `Source remote '${input.sourceRemote}' points to retired repository '${RETIRED_CODE_REPOSITORY}'. Point it at '${expectedPrivate}'.`,
    );
  }
  if (sourceSlug === expectedPublic) {
    throw new Error(
      `Source remote '${input.sourceRemote}' points to public repository '${expectedPublic}'. Source must be private '${expectedPrivate}'.`,
    );
  }
  if (sourceSlug !== expectedPrivate) {
    throw new Error(`Source remote '${input.sourceRemote}' must point to '${expectedPrivate}'.`);
  }

  if (publicSlug === RETIRED_CODE_REPOSITORY) {
    throw new Error(
      `Public remote '${input.publicRemote}' points to retired repository '${RETIRED_CODE_REPOSITORY}'. Point it at '${expectedPublic}'.`,
    );
  }
  if (publicSlug === expectedPrivate) {
    throw new Error(
      `Public remote '${input.publicRemote}' points to private repository '${expectedPrivate}'. Refusing to push public snapshot to the private repo.`,
    );
  }
  if (publicSlug !== expectedPublic) {
    throw new Error(`Public remote '${input.publicRemote}' must point to '${expectedPublic}'.`);
  }

  return { sourceSlug, publicSlug };
}

export function extractSecretTokensFromPublishConfig(
  config: LocalPublishConfig,
): ReadonlyArray<SecretTokenSpec> {
  const tokens: SecretTokenSpec[] = [];
  const seen = new Set<string>();
  const add = (label: string, value: string | undefined) => {
    const trimmed = value?.trim();
    if (!trimmed || seen.has(trimmed)) return;
    seen.add(trimmed);
    tokens.push({ label, value: trimmed });
  };

  if (config.feedUrl) {
    const normalized = config.feedUrl.trim().replace(/\/+$/, "");
    if (normalized.length > 0) {
      add("publish-config feedUrl", normalized);
      try {
        const parsed = new URL(normalized);
        const hostname = parsed.hostname.toLowerCase();
        if (hostname.endsWith(".workers.dev") && !hostname.endsWith(".example.workers.dev")) {
          add("publish-config workers.dev host", hostname);
        }
        for (const segment of parsed.pathname.split("/").filter(Boolean)) {
          if (segment.length >= 16) {
            add("publish-config feed path token", segment);
          }
        }
      } catch {
        // Non-URL feedUrl is still checked verbatim above.
      }
    }
  }

  if (config.r2AccountId && config.r2AccountId.trim().length >= 16) {
    add("publish-config r2AccountId", config.r2AccountId);
  }

  return tokens;
}

function isForbiddenTrackedFile(filePath: string): string | null {
  const normalized = filePath.replace(/\\/g, "/");
  const baseName = NodePath.posix.basename(normalized);
  const lowerBase = baseName.toLowerCase();

  if (lowerBase === ".env" || lowerBase.startsWith(".env.")) {
    if (!ALLOWED_ENV_BASENAMES.has(lowerBase)) {
      return "tracked environment file";
    }
  }

  if (lowerBase === "publish-config.json") {
    return "tracked local publish-config.json";
  }

  if (lowerBase.endsWith(".p12") || lowerBase.endsWith(".mobileprovision")) {
    return "tracked signing credential";
  }

  if (lowerBase.endsWith(".pem") || lowerBase.endsWith(".key")) {
    const isVendoredOrTestFixture =
      normalized.startsWith(".repos/") ||
      /(?:^|\/)(?:test|tests|fixtures)(?:\/|$)/i.test(normalized) ||
      /\.test\./i.test(baseName);
    if (!isVendoredOrTestFixture) {
      return "tracked private key or certificate outside test fixtures";
    }
  }

  return null;
}

// Feed patterns over stdin, not argv. Scan binary files too, but never copy surrounding
// content into the result. NUL separates path/line even for names containing colons.
function* grepTree(repoRoot: string, ref: string, pattern: string, flags: string[]) {
  const result = runGit(
    repoRoot,
    ["grep", "-a", "-z", "-n", "-o", ...flags, "-f", "-", ref, "--"],
    { allowFailure: true, input: `${pattern}\n` },
  );
  if (result.status === 1) return;
  if (result.status !== 0) {
    throw new Error(`Public snapshot scan failed (git grep exit ${result.status}).`);
  }
  const prefix = `${ref}:`;
  let offset = 0;
  while (offset < result.stdout.length) {
    const pathEnd = result.stdout.indexOf("\0", offset);
    const lineEnd = result.stdout.indexOf("\0", pathEnd + 1);
    const end = result.stdout.indexOf("\n", lineEnd + 1);
    const line = Number(result.stdout.slice(pathEnd + 1, lineEnd));
    if (
      !result.stdout.startsWith(prefix, offset) ||
      pathEnd <= offset + prefix.length ||
      lineEnd <= pathEnd ||
      end <= lineEnd ||
      !Number.isSafeInteger(line) ||
      line < 1
    ) {
      throw new Error("Cannot parse public snapshot scan results; refusing to publish.");
    }
    yield {
      path: result.stdout.slice(offset + prefix.length, pathEnd),
      line,
      match: result.stdout.slice(lineEnd + 1, end),
    };
    offset = end + 1;
  }
}

export function scanTreeForPublicLeaks(input: {
  readonly repoRoot: string;
  readonly sourceRef: string;
  readonly secretTokens?: ReadonlyArray<SecretTokenSpec>;
}): PublicLeakScanResult {
  const findings: PublicLeakFinding[] = [];
  const secretTokens = input.secretTokens ?? [];
  const workersUrl = new RegExp(WORKERS_TOKEN_URL_PATTERN, "i");
  const lsTree = runGit(input.repoRoot, ["ls-tree", "-r", "-z", "--name-only", input.sourceRef]);
  const trackedFiles = lsTree.stdout.split("\0").filter((entry) => entry.length > 0);
  for (const filePath of trackedFiles) {
    if (secretTokens.some((token) => filePath.includes(token.value)) || workersUrl.test(filePath)) {
      throw new Error("Refusing to sync public snapshot: secret in tracked filename (redacted).");
    }
    const reason = isForbiddenTrackedFile(filePath);
    if (reason) {
      findings.push({
        rule: "forbidden-file",
        path: filePath,
        detail: reason,
      });
    }
  }

  for (const token of secretTokens) {
    for (const { path, line } of grepTree(input.repoRoot, input.sourceRef, token.value, ["-F"])) {
      findings.push({
        rule: "local-secret-leak",
        path,
        line,
        detail: `matched ${token.label} (value redacted)`,
      });
    }
  }

  for (const { path, line, match } of grepTree(
    input.repoRoot,
    input.sourceRef,
    WORKERS_TOKEN_URL_PATTERN,
    ["-i", "-E"],
  )) {
    if (!/\.example\.workers\.dev\//i.test(match)) {
      findings.push({
        rule: "workers-dev-token-url",
        path,
        line,
        detail: "non-example Cloudflare Workers URL with path token",
      });
    }
  }

  for (const { path, line } of grepTree(input.repoRoot, input.sourceRef, RETIRED_CODE_REPOSITORY, [
    "-i",
    "-F",
  ])) {
    if (RETIRED_REPO_ALLOWED_PATHS.has(path)) continue;
    findings.push({
      rule: "retired-repo-reference",
      path,
      line,
      detail: `unexpected reference to retired repository '${RETIRED_CODE_REPOSITORY}'`,
    });
  }

  return {
    checkedFiles: trackedFiles.length,
    checkedSecretTokens: secretTokens.length,
    findings,
  };
}

export function formatLeakFindings(findings: ReadonlyArray<PublicLeakFinding>): string {
  return findings
    .map((finding) => {
      const location =
        finding.line !== undefined ? `${finding.path}:${finding.line}` : finding.path;
      return `  - [${finding.rule}] ${location}: ${finding.detail}`;
    })
    .join("\n");
}

export function parseSyncCliArgs(argv: ReadonlyArray<string>): SyncCliArgs {
  let sourceRemote = DEFAULT_SOURCE_REMOTE;
  let sourceBranch = DEFAULT_SOURCE_BRANCH;
  let sourceRef: string | undefined;
  let publicRemote = DEFAULT_PUBLIC_REMOTE;
  let publicBranch = DEFAULT_PUBLIC_BRANCH;
  let publishConfigPath = DEFAULT_BASE_PUBLISH_CONFIG_PATH;
  let message: string | undefined;
  let releaseVersion: string | undefined;
  let orphan = false;
  let dryRun = false;
  let noFetch = false;
  let allowLocalRemotes = false;

  const takeValue = (flag: string, index: number): string => {
    const next = argv[index + 1];
    if (!next || next.startsWith("--")) {
      throw new Error(`Missing value for ${flag}`);
    }
    return next;
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "--") {
      continue;
    } else if (arg === "--dry-run") {
      dryRun = true;
    } else if (arg === "--orphan") {
      orphan = true;
    } else if (arg === "--no-fetch") {
      noFetch = true;
    } else if (arg === "--allow-local-remotes") {
      allowLocalRemotes = true;
    } else if (arg === "--source-remote") {
      sourceRemote = takeValue(arg, i);
      i++;
    } else if (arg === "--source-branch") {
      sourceBranch = takeValue(arg, i);
      i++;
    } else if (arg === "--source-ref") {
      sourceRef = takeValue(arg, i);
      i++;
    } else if (arg === "--public-remote") {
      publicRemote = takeValue(arg, i);
      i++;
    } else if (arg === "--public-branch") {
      publicBranch = takeValue(arg, i);
      i++;
    } else if (arg === "--publish-config") {
      publishConfigPath = takeValue(arg, i);
      i++;
    } else if (arg === "--message" || arg === "-m") {
      message = takeValue(arg, i);
      i++;
    } else if (arg === "--release") {
      releaseVersion = takeValue(arg, i)
        .replace(/^base-/i, "")
        .replace(/^v/i, "");
      if (!/^\d+\.\d+\.\d+(?:[.-][0-9A-Za-z.-]+)?$/.test(releaseVersion)) {
        throw new Error(`Invalid --release version: ${releaseVersion}`);
      }
      i++;
    } else if (arg === "--help" || arg === "-h") {
      console.log(`Usage: node scripts/sync-base-public.ts [options]

Publishes a clean scrubbed snapshot of the private Base tree to the public
snapshot repository without exposing private git history or local secrets.

Options:
  --orphan                   Replace public branch with a single zero-history root commit (force-with-lease)
  --release <version>        Trigger the public GitHub Release workflow after syncing (for example 2.1.58)
  --dry-run                  Validate remotes and scan tree without committing or pushing
  --no-fetch                 Skip fetching source and public remotes first
  --source-remote <name>     Private source remote (default: ${DEFAULT_SOURCE_REMOTE})
  --source-branch <branch>   Private source branch (default: ${DEFAULT_SOURCE_BRANCH})
  --source-ref <ref>         Explicit git ref to snapshot (default: <source-remote>/<source-branch>)
  --public-remote <name>     Public snapshot remote (default: ${DEFAULT_PUBLIC_REMOTE})
  --public-branch <branch>   Public snapshot branch (default: ${DEFAULT_PUBLIC_BRANCH})
  --publish-config <path>    Local publish-config.json to check for leaked secrets
  --message, -m <text>       Commit message for the public snapshot commit
  --allow-local-remotes      Allow two absolute filesystem paths for local tests
`);
      process.exit(0);
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  return {
    sourceRemote,
    sourceBranch,
    ...(sourceRef !== undefined ? { sourceRef } : {}),
    publicRemote,
    publicBranch,
    publishConfigPath,
    ...(message !== undefined ? { message } : {}),
    ...(releaseVersion !== undefined ? { releaseVersion } : {}),
    orphan,
    dryRun,
    noFetch,
    allowLocalRemotes,
  };
}

export function syncBasePublic(options: {
  readonly repoRoot: string;
  readonly sourceRemote?: string;
  readonly sourceBranch?: string;
  readonly sourceRef?: string;
  readonly publicRemote?: string;
  readonly publicBranch?: string;
  readonly publishConfigPath?: string;
  readonly message?: string;
  readonly orphan?: boolean;
  readonly dryRun?: boolean;
  readonly noFetch?: boolean;
  readonly allowLocalRemotes?: boolean;
}): SyncBasePublicResult {
  const orphan = options.orphan ?? false;
  const sourceRemote = options.sourceRemote ?? DEFAULT_SOURCE_REMOTE;
  const sourceBranch = options.sourceBranch ?? DEFAULT_SOURCE_BRANCH;
  const publicRemote = options.publicRemote ?? DEFAULT_PUBLIC_REMOTE;
  const publicBranch = options.publicBranch ?? DEFAULT_PUBLIC_BRANCH;
  const sourceRef = options.sourceRef ?? `refs/remotes/${sourceRemote}/${sourceBranch}`;
  const publicRef = `refs/remotes/${publicRemote}/${publicBranch}`;

  const sourceUrl = runGit(options.repoRoot, ["remote", "get-url", sourceRemote]).stdout.trim();
  const publicUrl = runGit(options.repoRoot, ["remote", "get-url", publicRemote]).stdout.trim();
  validateSyncRemotes({
    sourceRemote,
    sourceUrl,
    publicRemote,
    publicUrl,
    ...(options.allowLocalRemotes ? { allowLocalRemotes: true } : {}),
  });

  const pushUrls = runGit(options.repoRoot, ["remote", "get-url", "--push", "--all", publicRemote])
    .stdout.trim()
    .split(/\r?\n/);
  if (pushUrls.length !== 1 || pushUrls[0] !== publicUrl) {
    throw new Error("Public remote must have one push URL identical to its fetch URL.");
  }

  if (!options.noFetch) {
    runGit(options.repoRoot, ["fetch", "--quiet", sourceRemote, sourceBranch]);
    const publicFetch = runGit(options.repoRoot, ["fetch", "--quiet", publicRemote, publicBranch], {
      allowFailure: true,
    });
    if (publicFetch.status !== 0 && !/couldn't find remote ref/i.test(publicFetch.stderr)) {
      throw new Error(
        `Failed to fetch ${publicRemote}/${publicBranch}: ${publicFetch.stderr.trim()}`,
      );
    }
  }

  const sourceCommit = runGit(options.repoRoot, [
    "rev-parse",
    "--verify",
    `${sourceRef}^{commit}`,
  ]).stdout.trim();
  const sourceTree = runGit(options.repoRoot, [
    "rev-parse",
    `${sourceCommit}^{tree}`,
  ]).stdout.trim();

  const publicCommitCheck = runGit(
    options.repoRoot,
    ["rev-parse", "--verify", `${publicRef}^{commit}`],
    { allowFailure: true },
  );
  const publicCommit = publicCommitCheck.status === 0 ? publicCommitCheck.stdout.trim() : null;
  const publicTree = publicCommit
    ? runGit(options.repoRoot, ["rev-parse", `${publicCommit}^{tree}`]).stdout.trim()
    : null;
  const publicParentLine = publicCommit
    ? runGit(options.repoRoot, ["show", "-s", "--format=%P", publicCommit]).stdout.trim()
    : "";
  const publicHasParents = publicParentLine.length > 0;

  const publishConfigPath = options.publishConfigPath ?? DEFAULT_BASE_PUBLISH_CONFIG_PATH;
  const publishConfig = readLocalPublishConfig(publishConfigPath);
  const secretTokens = extractSecretTokensFromPublishConfig(publishConfig);
  const scan = scanTreeForPublicLeaks({
    repoRoot: options.repoRoot,
    sourceRef: sourceCommit,
    secretTokens,
  });

  if (scan.findings.length > 0) {
    throw new Error(
      `Refusing to sync '${sourceRef}' to public repository; found ${scan.findings.length} hygiene/secret issue(s):\n${formatLeakFindings(scan.findings)}`,
    );
  }

  // Private commit subjects can contain customer names, local paths or credentials.
  const commitMessage = options.message?.trim() || "Sync public Base snapshot";
  if (
    secretTokens.some((token) => commitMessage.includes(token.value)) ||
    new RegExp(WORKERS_TOKEN_URL_PATTERN, "i").test(commitMessage)
  ) {
    throw new Error("Refusing to sync: secret in public snapshot message (redacted).");
  }
  if (publicCommit && !orphan) {
    const ancestry = runGit(options.repoRoot, ["merge-base", sourceCommit, publicCommit], {
      allowFailure: true,
    });
    if (ancestry.status !== 1) {
      throw new Error("Cannot establish separate private and public histories; refusing to sync.");
    }
  }

  if (publicTree === sourceTree && (!orphan || !publicHasParents)) {
    return {
      status: "up-to-date",
      orphan,
      sourceRef,
      sourceCommit,
      sourceTree,
      publicCommit,
      snapshotCommit: publicCommit,
      commitMessage,
      scan,
    };
  }

  if (options.dryRun) {
    return {
      status: "dry-run",
      orphan,
      sourceRef,
      sourceCommit,
      sourceTree,
      publicCommit,
      snapshotCommit: null,
      commitMessage,
      scan,
    };
  }

  const commitTreeArgs = ["commit-tree", sourceTree];
  if (publicCommit && !orphan) {
    commitTreeArgs.push("-p", publicCommit);
  }
  commitTreeArgs.push("-m", commitMessage);
  const snapshotCommit = runGit(options.repoRoot, commitTreeArgs).stdout.trim();

  // Safety assertion: verify private commit ancestry is never attached to the snapshot commit.
  const parentLine = runGit(options.repoRoot, [
    "show",
    "-s",
    "--format=%P",
    snapshotCommit,
  ]).stdout.trim();
  const actualParents = parentLine.length > 0 ? parentLine.split(/\s+/) : [];
  const expectedParents = publicCommit && !orphan ? [publicCommit] : [];
  if (
    snapshotCommit === sourceCommit ||
    actualParents.length !== expectedParents.length ||
    actualParents.some((parent, index) => parent !== expectedParents[index])
  ) {
    throw new Error(
      `Snapshot commit ${snapshotCommit} has unexpected parents (${actualParents.join(", ")}); refusing to push.`,
    );
  }
  const pushArgs = ["push", "--no-follow-tags"];
  if (orphan && publicCommit) {
    pushArgs.push(`--force-with-lease=refs/heads/${publicBranch}:${publicCommit}`);
  }
  pushArgs.push(publicRemote, `${snapshotCommit}:refs/heads/${publicBranch}`);
  runGit(options.repoRoot, pushArgs);

  return {
    status: "pushed",
    orphan,
    sourceRef,
    sourceCommit,
    sourceTree,
    publicCommit,
    snapshotCommit,
    commitMessage,
    scan,
  };
}

function main(): void {
  const args = parseSyncCliArgs(process.argv.slice(2));
  const scriptDir = NodePath.dirname(NodeURL.fileURLToPath(import.meta.url));
  const repoRoot = NodePath.resolve(scriptDir, "..");

  const result = syncBasePublic({
    repoRoot,
    ...args,
  });

  if (result.status === "dry-run") {
    console.log(
      `[sync:base-public] Dry run clean (scanned ${result.scan.checkedFiles} files and ${result.scan.checkedSecretTokens} local secret token(s)).`,
    );
    const modeNote = result.orphan
      ? "orphan root commit (zero git history)"
      : `parent ${result.publicCommit?.slice(0, 10) ?? "none"}`;
    console.log(
      `[sync:base-public] Would snapshot ${result.sourceRef} (${result.sourceCommit.slice(0, 10)}, tree ${result.sourceTree.slice(0, 12)}) onto ${args.publicRemote}/${args.publicBranch} (${modeNote}) with message: ${result.commitMessage}`,
    );
    if (args.releaseVersion) {
      console.log(
        `[sync:base-public] Would trigger stable release base-v${args.releaseVersion} on ${DEFAULT_PUBLIC_REPOSITORY}.`,
      );
    }
    return;
  }

  if (result.status === "up-to-date") {
    console.log(
      `[sync:base-public] Already up to date (tree ${result.sourceTree.slice(0, 12)}, scanned ${result.scan.checkedFiles} files and ${result.scan.checkedSecretTokens} local secret token(s)).`,
    );
  } else {
    const modeNote = result.orphan ? " as single zero-history root commit" : "";
    console.log(
      `[sync:base-public] Pushed clean snapshot ${result.snapshotCommit?.slice(0, 10)}${modeNote} (tree ${result.sourceTree.slice(0, 12)}) to ${args.publicRemote}/${args.publicBranch} (scanned ${result.scan.checkedFiles} files and ${result.scan.checkedSecretTokens} local secret token(s)).`,
    );
  }

  if (args.releaseVersion) {
    const ghResult = NodeChildProcess.spawnSync(
      "gh",
      [
        "workflow",
        "run",
        "release.yml",
        "--repo",
        DEFAULT_PUBLIC_REPOSITORY,
        "--ref",
        args.publicBranch,
        "-f",
        "channel=stable",
        "-f",
        `version=${args.releaseVersion}`,
        "-f",
        "product_profile=base",
        "-f",
        `release_repository=${DEFAULT_PUBLIC_REPOSITORY}`,
        "-f",
        `updater_repository=${DEFAULT_PUBLIC_REPOSITORY}`,
      ],
      { cwd: repoRoot, encoding: "utf8", stdio: "inherit" },
    );
    if (ghResult.error) throw ghResult.error;
    if ((ghResult.status ?? 1) !== 0) {
      throw new Error(`gh workflow run failed (exit ${ghResult.status ?? 1}).`);
    }
    console.log(
      `[sync:base-public] Triggered public release base-v${args.releaseVersion} on ${DEFAULT_PUBLIC_REPOSITORY} (https://github.com/${DEFAULT_PUBLIC_REPOSITORY}/actions/workflows/release.yml).`,
    );
  }
}

const isDirectExecution =
  process.argv[1] !== undefined &&
  NodePath.resolve(process.argv[1]) === NodeURL.fileURLToPath(import.meta.url);

if (isDirectExecution) {
  main();
}
