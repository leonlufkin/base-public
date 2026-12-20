// @effect-diagnostics nodeBuiltinImport:off globalFetch:off
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { describe, expect, it } from "@effect/vitest";

import {
  DEFAULT_BASE_UPDATE_R2_BUCKET,
  DEFAULT_CARGO_BUILD_JOBS,
  DEFAULT_NODE_MAX_OLD_SPACE_SIZE_MB,
  DEFAULT_PUBLISH_BRANCH,
  acquirePublishLock,
  assertDependenciesFresh,
  assertGitReleaseState,
  buildSafeReleaseEnv,
  extractBaseArtifactVersion,
  parsePublishCliArgs,
  parseTopLevelYamlMap,
  planR2StorageBudget,
  publishStagedArtifacts,
  publishStagedArtifactsToR2,
  resolveNextBaseVersion,
  selectVersionsToPrune,
  type R2ObjectSummary,
  type R2StoreAdapter,
} from "./publish-base-update.ts";

describe("publish-base-update", () => {
  it("resolves the next semver version above feed, installed app, and baseline", () => {
    expect(
      resolveNextBaseVersion({
        bump: "patch",
        candidateVersions: [null, undefined],
      }),
    ).toBe("2.1.10");

    expect(
      resolveNextBaseVersion({
        bump: "patch",
        candidateVersions: ["2.1.9", "2.1.14", "2.1.12"],
      }),
    ).toBe("2.1.15");

    expect(
      resolveNextBaseVersion({
        bump: "minor",
        candidateVersions: ["2.1.14"],
      }),
    ).toBe("2.2.0");

    expect(
      resolveNextBaseVersion({
        explicitVersion: "2.5.0",
        bump: "patch",
        candidateVersions: ["2.1.14"],
      }),
    ).toBe("2.5.0");

    expect(() =>
      resolveNextBaseVersion({
        explicitVersion: "not-semver",
        bump: "patch",
        candidateVersions: [],
      }),
    ).toThrow(/Invalid --version/);
  });

  it("extracts versions from Base release filenames and prunes oldest versions beyond keepReleases", () => {
    expect(extractBaseArtifactVersion("Base-2.1.10-arm64.zip")).toBe("2.1.10");
    expect(extractBaseArtifactVersion("Base-2.1.10-x64.zip.blockmap")).toBe("2.1.10");
    expect(extractBaseArtifactVersion("Base-2.1.10-arm64.dmg")).toBe("2.1.10");
    expect(extractBaseArtifactVersion("latest-mac.yml")).toBeNull();

    const pruned = selectVersionsToPrune(
      [
        "latest-mac.yml",
        "Base-2.1.8-arm64.zip",
        "Base-2.1.9-arm64.zip",
        "Base-2.1.10-arm64.zip",
        "Base-2.1.11-arm64.zip",
      ],
      "2.1.11",
      3,
    );
    expect([...pruned]).toEqual(["2.1.8"]);
  });

  it("enforces R2 free-tier storage guard and never pre-prunes the currently live release", () => {
    const existing: R2ObjectSummary[] = [
      { key: "latest-mac.yml", size: 200 },
      { key: "Base-2.1.17-arm64.zip", size: 1_000 },
      { key: "Base-2.1.18-arm64.zip", size: 1_000 },
      { key: "stray.tmp", size: 500 },
    ];
    const incoming: R2ObjectSummary[] = [
      { key: "Base-2.1.19-arm64.zip", size: 1_000 },
      { key: "latest-mac.yml", size: 200 },
    ];

    const plan = planR2StorageBudget({
      existingObjects: existing,
      incomingObjects: incoming,
      currentVersion: "2.1.19",
      liveVersion: "2.1.18",
      keepReleases: 2,
      maxBucketBytes: 2_500,
    });

    expect(plan.prePruneKeys).toEqual(["Base-2.1.17-arm64.zip", "stray.tmp"]);
    expect(plan.postPruneKeys).toEqual([]);
    expect(plan.peakBytes).toBe(2_200);
    expect(plan.finalBytes).toBe(2_200);

    // When keepReleases=1, liveVersion (2.1.18) must only be pruned AFTER latest-mac.yml updates.
    const keepOnePlan = planR2StorageBudget({
      existingObjects: existing,
      incomingObjects: incoming,
      currentVersion: "2.1.19",
      liveVersion: "2.1.18",
      keepReleases: 1,
      maxBucketBytes: 2_500,
    });
    expect(keepOnePlan.prePruneKeys).toEqual(["Base-2.1.17-arm64.zip", "stray.tmp"]);
    expect(keepOnePlan.postPruneKeys).toEqual(["Base-2.1.18-arm64.zip"]);
    expect(keepOnePlan.finalBytes).toBe(1_200);

    // Hard cap must reject uploads that would exceed maxBucketBytes.
    expect(() =>
      planR2StorageBudget({
        existingObjects: existing,
        incomingObjects: incoming,
        currentVersion: "2.1.19",
        liveVersion: "2.1.18",
        keepReleases: 2,
        maxBucketBytes: 2_000,
      }),
    ).toThrow(/R2 free-tier storage guard triggered/);
  });

  it("uploads artifacts to R2 before latest-mac.yml and prunes older versions atomically", async () => {
    const tempRoot = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "base-r2-publish-test-"));
    try {
      const armStage = NodePath.join(tempRoot, "arm64");
      await NodeFSP.mkdir(armStage, { recursive: true });
      await NodeFSP.writeFile(
        NodePath.join(armStage, "latest-mac.yml"),
        `version: 2.1.19
files:
  - url: Base-2.1.19-arm64.zip
    sha512: armsha
    size: 6
path: Base-2.1.19-arm64.zip
sha512: armsha
releaseDate: '2026-12-17T22:00:00.000Z'
`,
      );
      await NodeFSP.writeFile(NodePath.join(armStage, "Base-2.1.19-arm64.zip"), "armzip");
      await NodeFSP.writeFile(NodePath.join(armStage, "Base-2.1.19-arm64.dmg"), "armdmg");

      const ops: string[] = [];
      const store: R2StoreAdapter = {
        async listObjects() {
          return [
            { key: "latest-mac.yml", size: 120 },
            { key: "Base-2.1.17-arm64.zip", size: 10 },
            { key: "Base-2.1.18-arm64.zip", size: 10 },
          ];
        },
        async putFile(putInput) {
          ops.push(`put:${putInput.key}:${putInput.cacheControl}`);
        },
        async deleteObject(key) {
          ops.push(`del:${key}`);
        },
      };

      const result = await publishStagedArtifactsToR2({
        stageDirsByArch: new Map([["arm64", armStage]]),
        version: "2.1.19",
        keepReleases: 2,
        liveVersion: "2.1.18",
        store,
      });

      expect(result.publishedFiles).toEqual(["Base-2.1.19-arm64.dmg", "Base-2.1.19-arm64.zip"]);
      expect(result.prunedFiles).toEqual(["Base-2.1.17-arm64.zip"]);
      // Pre-prune runs first, artifacts upload next, latest-mac.yml uploads LAST.
      expect(ops[0]).toBe("del:Base-2.1.17-arm64.zip");
      expect(ops.at(-1)).toBe("put:latest-mac.yml:no-cache, no-store, must-revalidate");
      expect(ops.filter((op) => op.startsWith("put:Base-2.1.19-")).length).toBe(2);
    } finally {
      await NodeFSP.rm(tempRoot, { recursive: true, force: true });
    }
  });

  it("merges arm64 and x64 manifests, copies artifacts atomically, and prunes older releases locally", async () => {
    const tempRoot = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "base-publish-test-"));
    try {
      const armStage = NodePath.join(tempRoot, "arm64");
      const x64Stage = NodePath.join(tempRoot, "x64");
      const feedDir = NodePath.join(tempRoot, "feed");
      await NodeFSP.mkdir(armStage, { recursive: true });
      await NodeFSP.mkdir(x64Stage, { recursive: true });
      await NodeFSP.mkdir(feedDir, { recursive: true });

      // Seed two older versions so keepReleases=2 prunes the oldest (2.1.8).
      await NodeFSP.writeFile(NodePath.join(feedDir, "Base-2.1.8-arm64.zip"), "old8");
      await NodeFSP.writeFile(NodePath.join(feedDir, "Base-2.1.9-arm64.zip"), "old9");

      await NodeFSP.writeFile(
        NodePath.join(armStage, "latest-mac.yml"),
        `version: 2.1.10
files:
  - url: Base-2.1.10-arm64.zip
    sha512: armsha
    size: 1000
path: Base-2.1.10-arm64.zip
sha512: armsha
releaseDate: '2026-12-02T22:50:00.000Z'
`,
      );
      await NodeFSP.writeFile(NodePath.join(armStage, "Base-2.1.10-arm64.zip"), "armzip");
      await NodeFSP.writeFile(NodePath.join(armStage, "Base-2.1.10-arm64.zip.blockmap"), "armbm");
      await NodeFSP.writeFile(NodePath.join(armStage, "Base-2.1.10-arm64.dmg"), "armdmg");
      await NodeFSP.writeFile(NodePath.join(armStage, "builder-debug.yml"), "ignored");

      await NodeFSP.writeFile(
        NodePath.join(x64Stage, "latest-mac.yml"),
        `version: 2.1.10
files:
  - url: Base-2.1.10-x64.zip
    sha512: x64sha
    size: 2000
path: Base-2.1.10-x64.zip
sha512: x64sha
releaseDate: '2026-12-02T22:51:00.000Z'
`,
      );
      await NodeFSP.writeFile(NodePath.join(x64Stage, "Base-2.1.10-x64.zip"), "x64zip");
      await NodeFSP.writeFile(NodePath.join(x64Stage, "Base-2.1.10-x64.zip.blockmap"), "x64bm");
      await NodeFSP.writeFile(NodePath.join(x64Stage, "Base-2.1.10-x64.dmg"), "x64dmg");

      const result = await publishStagedArtifacts({
        stageDirsByArch: new Map([
          ["arm64", armStage],
          ["x64", x64Stage],
        ]),
        feedDir,
        version: "2.1.10",
        keepReleases: 2,
      });

      expect(result.publishedFiles).toEqual([
        "Base-2.1.10-arm64.dmg",
        "Base-2.1.10-arm64.zip",
        "Base-2.1.10-arm64.zip.blockmap",
        "Base-2.1.10-x64.dmg",
        "Base-2.1.10-x64.zip",
        "Base-2.1.10-x64.zip.blockmap",
      ]);
      expect(result.prunedFiles).toEqual(["Base-2.1.8-arm64.zip"]);

      const mergedYaml = await NodeFSP.readFile(result.manifestPath, "utf8");
      expect(mergedYaml).toContain("version: '2.1.10'");
      expect(mergedYaml).toContain("url: Base-2.1.10-arm64.zip");
      expect(mergedYaml).toContain("url: Base-2.1.10-x64.zip");

      const finalEntries = (await NodeFSP.readdir(feedDir)).sort();
      expect(finalEntries).toContain("Base-2.1.9-arm64.zip");
      expect(finalEntries).not.toContain("Base-2.1.8-arm64.zip");
      expect(finalEntries).not.toContain("builder-debug.yml");
    } finally {
      await NodeFSP.rm(tempRoot, { recursive: true, force: true });
    }
  });

  it("serializes builds with an exclusive publish lock and recovers stale locks from dead PIDs", async () => {
    const tempRoot = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "base-lock-test-"));
    const lockPath = NodePath.join(tempRoot, "publish.lock");
    try {
      const first = acquirePublishLock({
        lockPath,
        repoRoot: "/repo/a",
        pid: 1111,
        isPidAlive: (pid) => pid === 1111,
      });

      expect(NodeFS.existsSync(lockPath)).toBe(true);

      // Active lock blocks a second concurrent publish.
      expect(() =>
        acquirePublishLock({
          lockPath,
          repoRoot: "/repo/b",
          pid: 2222,
          isPidAlive: (pid) => pid === 1111,
        }),
      ).toThrow(/Another Base build\/publish is already in progress: PID 1111/);

      // If PID 1111 died without cleaning up, a new publish recovers the stale lock.
      const recovered = acquirePublishLock({
        lockPath,
        repoRoot: "/repo/b",
        pid: 2222,
        isPidAlive: (pid) => pid === 2222,
      });
      const holder = JSON.parse(await NodeFSP.readFile(lockPath, "utf8")) as { pid: number };
      expect(holder.pid).toBe(2222);

      // Releasing the old handle must not remove PID 2222's lock.
      first.release();
      expect(NodeFS.existsSync(lockPath)).toBe(true);

      recovered.release();
      expect(NodeFS.existsSync(lockPath)).toBe(false);
    } finally {
      await NodeFSP.rm(tempRoot, { recursive: true, force: true });
    }
  });

  it("enforces clean git state and exact origin/base-v1 sync before publishing", () => {
    const makeExecGit = (overrides: {
      readonly status?: string;
      readonly branch?: string;
      readonly headSha?: string;
      readonly counts?: string;
      readonly fetchError?: Error;
    }) => {
      return (args: ReadonlyArray<string>): string => {
        if (args[0] === "status") return overrides.status ?? "";
        if (args[0] === "rev-parse" && args[1] === "--abbrev-ref") {
          return `${overrides.branch ?? DEFAULT_PUBLISH_BRANCH}\n`;
        }
        if (args[0] === "rev-parse" && args[1] === "--short") {
          return `${overrides.headSha ?? "abc1234"}\n`;
        }
        if (args[0] === "fetch") {
          if (overrides.fetchError) throw overrides.fetchError;
          return "";
        }
        if (args[0] === "rev-list") return `${overrides.counts ?? "0\t0"}\n`;
        throw new Error(`Unexpected git args: ${args.join(" ")}`);
      };
    };

    // Clean & synced passes.
    expect(
      assertGitReleaseState({
        repoRoot: "/repo",
        execGit: makeExecGit({}),
      }),
    ).toEqual({ branch: DEFAULT_PUBLISH_BRANCH, headSha: "abc1234" });

    // Dirty tree fails unless --allow-dirty.
    expect(() =>
      assertGitReleaseState({
        repoRoot: "/repo",
        execGit: makeExecGit({ status: " M apps/web/src/App.tsx\n" }),
      }),
    ).toThrow(/dirty working tree/);

    expect(
      assertGitReleaseState({
        repoRoot: "/repo",
        allowDirty: true,
        execGit: makeExecGit({ status: " M apps/web/src/App.tsx\n" }),
      }),
    ).toEqual({ branch: DEFAULT_PUBLISH_BRANCH, headSha: "abc1234" });

    // Feature branch fails unless --skip-git-sync.
    expect(() =>
      assertGitReleaseState({
        repoRoot: "/repo",
        execGit: makeExecGit({ branch: "feat/my-worktree" }),
      }),
    ).toThrow(/Refusing to publish from branch 'feat\/my-worktree'/);

    expect(
      assertGitReleaseState({
        repoRoot: "/repo",
        skipGitSync: true,
        execGit: makeExecGit({ branch: "feat/my-worktree" }),
      }),
    ).toEqual({ branch: "feat/my-worktree", headSha: "abc1234" });

    // Behind origin/base-v1 fails.
    expect(() =>
      assertGitReleaseState({
        repoRoot: "/repo",
        execGit: makeExecGit({ counts: "2\t0" }),
      }),
    ).toThrow(/behind 'origin\/base-v1' by 2 commit/);

    // Ahead of origin/base-v1 (unpushed) fails.
    expect(() =>
      assertGitReleaseState({
        repoRoot: "/repo",
        execGit: makeExecGit({ counts: "0\t1" }),
      }),
    ).toThrow(/1 unpushed commit/);
  });

  it("detects stale pnpm-lock.yaml and modified patches/ files against installed node_modules", async () => {
    const tempRoot = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "base-deps-test-"));
    try {
      const patchContent = "--- a/index.js\n+++ b/index.js\n@@ -1 +1 @@\n-512\n+8192\n";
      const patchHash = NodeCrypto.createHash("sha256").update(patchContent).digest("hex");

      const workspaceYaml = `packages:
  - apps/*

patchedDependencies:
  # streaming markdown patch
  "@stream-mdx/core@1.1.0": patches/@stream-mdx__core@1.1.0.patch
  alchemy@2.0.0-beta.80: patches/alchemy@2.0.0-beta.80.patch

peerDependencyRules:
  allowAny:
    - vite
`;
      const alchemyPatch = "--- a/x\n+++ b/x\n";
      const alchemyHash = NodeCrypto.createHash("sha256").update(alchemyPatch).digest("hex");

      const lockYaml = `lockfileVersion: '9.0'

patchedDependencies:
  '@stream-mdx/core@1.1.0': ${patchHash}
  alchemy@2.0.0-beta.80: ${alchemyHash}

importers:
  .: {}
`;

      const parsedWorkspace = parseTopLevelYamlMap(workspaceYaml, "patchedDependencies");
      expect(parsedWorkspace.get("@stream-mdx/core@1.1.0")).toBe(
        "patches/@stream-mdx__core@1.1.0.patch",
      );
      expect(parsedWorkspace.get("alchemy@2.0.0-beta.80")).toBe(
        "patches/alchemy@2.0.0-beta.80.patch",
      );
      expect(parsedWorkspace.size).toBe(2);

      await NodeFSP.mkdir(NodePath.join(tempRoot, "patches"), { recursive: true });
      await NodeFSP.mkdir(NodePath.join(tempRoot, "node_modules", ".pnpm"), { recursive: true });
      await NodeFSP.writeFile(NodePath.join(tempRoot, "pnpm-workspace.yaml"), workspaceYaml);
      await NodeFSP.writeFile(NodePath.join(tempRoot, "pnpm-lock.yaml"), lockYaml);
      await NodeFSP.writeFile(
        NodePath.join(tempRoot, "patches", "@stream-mdx__core@1.1.0.patch"),
        patchContent,
      );
      await NodeFSP.writeFile(
        NodePath.join(tempRoot, "patches", "alchemy@2.0.0-beta.80.patch"),
        alchemyPatch,
      );

      // Missing installed lockfile fails.
      expect(() => assertDependenciesFresh({ repoRoot: tempRoot })).toThrow(
        /Dependencies are not installed/,
      );

      // Matching installed lockfile & patches passes.
      await NodeFSP.writeFile(
        NodePath.join(tempRoot, "node_modules", ".pnpm", "lock.yaml"),
        lockYaml,
      );
      expect(assertDependenciesFresh({ repoRoot: tempRoot })).toEqual({ checkedPatches: 2 });

      // Stale node_modules/.pnpm/lock.yaml after rebase fails.
      await NodeFSP.writeFile(
        NodePath.join(tempRoot, "node_modules", ".pnpm", "lock.yaml"),
        lockYaml.replace(
          patchHash,
          "0000000000000000000000000000000000000000000000000000000000000000",
        ),
      );
      expect(() => assertDependenciesFresh({ repoRoot: tempRoot })).toThrow(
        /out of sync with pnpm-lock.yaml/,
      );

      // Matching lockfiles, but edited patch file on disk fails with hash mismatch.
      await NodeFSP.writeFile(
        NodePath.join(tempRoot, "node_modules", ".pnpm", "lock.yaml"),
        lockYaml,
      );
      await NodeFSP.writeFile(
        NodePath.join(tempRoot, "patches", "@stream-mdx__core@1.1.0.patch"),
        `${patchContent}# tweaked\n`,
      );
      expect(() => assertDependenciesFresh({ repoRoot: tempRoot })).toThrow(/patch hash mismatch/);
    } finally {
      await NodeFSP.rm(tempRoot, { recursive: true, force: true });
    }
  });

  it("applies safe default NODE_OPTIONS and CARGO_BUILD_JOBS caps while honoring caller overrides", () => {
    const defaults = buildSafeReleaseEnv({
      repoRoot: "/repo",
      homeDir: "/Users/tester",
      baseEnv: { PATH: "/usr/bin", ELECTRON_RUN_AS_NODE: "1" },
    });
    expect(defaults.nodeOptions).toBe(`--max-old-space-size=${DEFAULT_NODE_MAX_OLD_SPACE_SIZE_MB}`);
    expect(defaults.cargoBuildJobs).toBe(DEFAULT_CARGO_BUILD_JOBS);
    expect(defaults.env.NODE_OPTIONS).toBe(
      `--max-old-space-size=${DEFAULT_NODE_MAX_OLD_SPACE_SIZE_MB}`,
    );
    expect(defaults.env.CARGO_BUILD_JOBS).toBe(DEFAULT_CARGO_BUILD_JOBS);
    expect(defaults.env.ELECTRON_RUN_AS_NODE).toBeUndefined();
    expect(defaults.env.T3_PRODUCT_PROFILE).toBe("base");

    // Preserves other NODE_OPTIONS flags when appending heap cap.
    const appended = buildSafeReleaseEnv({
      repoRoot: "/repo",
      homeDir: "/Users/tester",
      baseEnv: { NODE_OPTIONS: "--trace-warnings" },
    });
    expect(appended.nodeOptions).toBe(
      `--trace-warnings --max-old-space-size=${DEFAULT_NODE_MAX_OLD_SPACE_SIZE_MB}`,
    );

    // Honors explicit caller overrides.
    const explicit = buildSafeReleaseEnv({
      repoRoot: "/repo",
      homeDir: "/Users/tester",
      baseEnv: {
        NODE_OPTIONS: "--max-old-space-size=4096 --trace-warnings",
        CARGO_BUILD_JOBS: "4",
      },
    });
    expect(explicit.nodeOptions).toBe("--max-old-space-size=4096 --trace-warnings");
    expect(explicit.cargoBuildJobs).toBe("4");
  });

  it("parses CLI flags with sensible defaults, reads local config, and enforces free-tier ceiling", () => {
    const baseEnv = {
      T3_BASE_UPDATE_FEED_URL: "https://updates.example.com/feed-token/",
      CLOUDFLARE_ACCOUNT_ID: "0123456789abcdef0123456789abcdef",
    };
    const defaults = parsePublishCliArgs([], baseEnv);
    expect(defaults.archs).toEqual(["arm64", "x64"]);
    expect(defaults.target).toBe("dmg");
    expect(defaults.bump).toBe("patch");
    expect(defaults.store).toBe("r2");
    expect(defaults.r2Bucket).toBe(DEFAULT_BASE_UPDATE_R2_BUCKET);
    expect(defaults.r2AccountId).toBe("0123456789abcdef0123456789abcdef");
    expect(defaults.keepReleases).toBe(2);
    expect(defaults.feedUrl).toBe("https://updates.example.com/feed-token");
    expect(defaults.branch).toBe(DEFAULT_PUBLISH_BRANCH);
    expect(defaults.allowDirty).toBe(false);
    expect(defaults.skipGitSync).toBe(false);
    expect(defaults.skipDepsCheck).toBe(false);

    expect(() => parsePublishCliArgs([], {})).toThrow(/Missing update feed URL/);
    expect(() =>
      parsePublishCliArgs([], { T3_BASE_UPDATE_FEED_URL: "https://updates.example.com/feed" }),
    ).toThrow(/Missing Cloudflare account ID/);

    const configDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "base-publish-cfg-"));
    try {
      const configPath = NodePath.join(configDir, "publish-config.json");
      NodeFS.writeFileSync(
        configPath,
        JSON.stringify({
          feedUrl: "https://updates.example.com/from-config/",
          r2AccountId: "abcdef0123456789abcdef0123456789",
          r2Bucket: "custom-bucket",
        }),
      );
      const fromConfig = parsePublishCliArgs([], { BASE_UPDATE_CONFIG_PATH: configPath });
      expect(fromConfig.feedUrl).toBe("https://updates.example.com/from-config");
      expect(fromConfig.r2AccountId).toBe("abcdef0123456789abcdef0123456789");
      expect(fromConfig.r2Bucket).toBe("custom-bucket");
    } finally {
      NodeFS.rmSync(configDir, { recursive: true, force: true });
    }

    const custom = parsePublishCliArgs(
      [
        "--arch",
        "arm64",
        "--zip-only",
        "--version",
        "2.2.0",
        "--install-local",
        "--branch",
        "release-test",
        "--allow-dirty",
        "--skip-git-sync",
        "--skip-deps-check",
      ],
      baseEnv,
    );
    expect(custom.archs).toEqual(["arm64"]);
    expect(custom.target).toBe("zip");
    expect(custom.version).toBe("2.2.0");
    expect(custom.installLocal).toBe(true);
    expect(custom.branch).toBe("release-test");
    expect(custom.allowDirty).toBe(true);
    expect(custom.skipGitSync).toBe(true);
    expect(custom.skipDepsCheck).toBe(true);

    expect(() => parsePublishCliArgs(["--max-bucket-gib", "12"], baseEnv)).toThrow(
      /--max-bucket-gib/,
    );
  });
});
