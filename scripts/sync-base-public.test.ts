// @effect-diagnostics nodeBuiltinImport:off
import * as NodeChildProcess from "node:child_process";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { describe, expect, it } from "@effect/vitest";

import {
  extractSecretTokensFromPublishConfig,
  parseGithubRepositorySlug,
  parseSyncCliArgs,
  syncBasePublic,
  validateSyncRemotes,
} from "./sync-base-public.ts";

function git(cwd: string, args: ReadonlyArray<string>): string {
  const result = NodeChildProcess.spawnSync("git", args, {
    cwd,
    encoding: "utf8",
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "Test Author",
      GIT_AUTHOR_EMAIL: "test@example.com",
      GIT_COMMITTER_NAME: "Test Author",
      GIT_COMMITTER_EMAIL: "test@example.com",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  if (result.status !== 0) {
    throw new Error(`git ${args.join(" ")} failed: ${result.stderr}`);
  }
  return (result.stdout ?? "").trim();
}

async function createTempSyncFixture() {
  const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "sync-base-public-test-"));
  const originBare = NodePath.join(root, "origin.git");
  const publicBare = NodePath.join(root, "public.git");
  const work = NodePath.join(root, "work");
  const publishConfigPath = NodePath.join(root, "publish-config.json");

  await NodeFSP.mkdir(originBare, { recursive: true });
  await NodeFSP.mkdir(publicBare, { recursive: true });
  await NodeFSP.mkdir(work, { recursive: true });

  git(originBare, ["init", "--bare", "--initial-branch=base-v1"]);
  git(publicBare, ["init", "--bare", "--initial-branch=main"]);
  git(work, ["init", "--initial-branch=base-v1"]);
  git(work, ["config", "user.name", "Test Author"]);
  git(work, ["config", "user.email", "test@example.com"]);
  git(work, ["remote", "add", "origin", originBare]);
  git(work, ["remote", "add", "public", publicBare]);

  // Seed initial public commit on public/main.
  await NodeFSP.writeFile(NodePath.join(work, "README.md"), "# Base\n", "utf8");
  git(work, ["add", "README.md"]);
  git(work, ["commit", "-m", "Private root commit"]);
  const initialPublicTree = git(work, ["rev-parse", "HEAD^{tree}"]);
  const initialPublicCommit = git(work, [
    "commit-tree",
    initialPublicTree,
    "-m",
    "Initial public release of Base",
  ]);
  git(work, ["push", "public", `${initialPublicCommit}:refs/heads/main`]);

  // Add private multi-commit history on origin/base-v1.
  await NodeFSP.writeFile(NodePath.join(work, ".env.example"), "EXAMPLE_KEY=changeme\n", "utf8");
  git(work, ["add", ".env.example"]);
  git(work, ["commit", "-m", "Private intermediate commit"]);

  await NodeFSP.writeFile(
    NodePath.join(work, "README.md"),
    "# Base\n\nBuilt from https://github.com/leonlufkin/base-public\n",
    "utf8",
  );
  git(work, ["add", "README.md"]);
  git(work, ["commit", "-m", "feat(base): latest private change"]);
  git(work, ["push", "origin", "base-v1:base-v1"]);

  return {
    root,
    originBare,
    publicBare,
    work,
    publishConfigPath,
    cleanup: () => NodeFSP.rm(root, { recursive: true, force: true }),
  };
}

describe("sync-base-public", () => {
  it("parses SSH and HTTPS GitHub repository slugs", () => {
    expect(parseGithubRepositorySlug("git@github.com:leonlufkin/base.git")).toBe("leonlufkin/base");
    expect(parseGithubRepositorySlug("https://github.com/LeonLufkin/Base-Public.git")).toBe(
      "leonlufkin/base-public",
    );
    expect(parseGithubRepositorySlug("ssh://git@github.com/leonlufkin/code")).toBe(
      "leonlufkin/code",
    );
    expect(parseGithubRepositorySlug("https://github.com/leonlufkin/base-public/")).toBe(
      "leonlufkin/base-public",
    );
    expect(parseGithubRepositorySlug("/tmp/local-bare.git")).toBeNull();
  });

  it("validates private source and public target remotes and rejects retired/swapped repos", () => {
    expect(
      validateSyncRemotes({
        sourceRemote: "origin",
        sourceUrl: "git@github.com:leonlufkin/base.git",
        publicRemote: "public",
        publicUrl: "git@github.com:leonlufkin/base-public.git",
      }),
    ).toEqual({
      sourceSlug: "leonlufkin/base",
      publicSlug: "leonlufkin/base-public",
    });

    expect(() =>
      validateSyncRemotes({
        sourceRemote: "origin",
        sourceUrl: "git@github.com:leonlufkin/code.git",
        publicRemote: "public",
        publicUrl: "git@github.com:leonlufkin/base-public.git",
      }),
    ).toThrow(/retired repository 'leonlufkin\/code'/i);

    expect(() =>
      validateSyncRemotes({
        sourceRemote: "origin",
        sourceUrl: "git@github.com:leonlufkin/base-public.git",
        publicRemote: "public",
        publicUrl: "git@github.com:leonlufkin/base.git",
      }),
    ).toThrow(/points to public repository/i);

    expect(() =>
      validateSyncRemotes({
        sourceRemote: "origin",
        sourceUrl: "git@github.com:leonlufkin/base.git",
        publicRemote: "public",
        publicUrl: "git@github.com:leonlufkin/base.git",
      }),
    ).toThrow(/same URL/i);

    expect(() =>
      validateSyncRemotes({
        sourceRemote: "origin",
        sourceUrl: "git@github.com:leonlufkin/base.git",
        publicRemote: "public",
        publicUrl: "https://github.com/leonlufkin/base",
      }),
    ).toThrow(/Refusing to push public snapshot to the private repo/i);
  });

  it("extracts secret tokens from local publish-config without flagging example workers hosts", () => {
    const tokens = extractSecretTokensFromPublishConfig({
      feedUrl: ["https://my-updates.example-acct", "workers.dev/tok_abcdefghijklmnop123456"].join(
        ".",
      ),
      r2AccountId: "0123456789abcdef0123456789abcdef",
    });
    expect(tokens.map((t) => t.label)).toEqual([
      "publish-config feedUrl",
      "publish-config workers.dev host",
      "publish-config feed path token",
      "publish-config r2AccountId",
    ]);

    const exampleTokens = extractSecretTokensFromPublishConfig({
      feedUrl: "https://base-updates.example.workers.dev/short",
    });
    expect(exampleTokens.map((t) => t.label)).toEqual(["publish-config feedUrl"]);
  });

  it("parses CLI flags cleanly", () => {
    const parsed = parseSyncCliArgs([
      "--dry-run",
      "--no-fetch",
      "--message",
      "Snapshot message",
      "--source-branch",
      "base-v1",
      "--public-branch",
      "main",
    ]);
    expect(parsed.dryRun).toBe(true);
    expect(parsed.noFetch).toBe(true);
    expect(parsed.message).toBe("Snapshot message");
    expect(parsed.orphan).toBe(false);
    expect(parsed.releaseVersion).toBeUndefined();

    const orphanParsed = parseSyncCliArgs(["--orphan", "--", "--release", "base-v2.1.58"]);
    expect(orphanParsed.orphan).toBe(true);
    expect(orphanParsed.releaseVersion).toBe("2.1.58");

    expect(() => parseSyncCliArgs(["--release", "not-a-version"])).toThrow(/Invalid --release/i);
  });

  it("squashes public/main to a single zero-history root commit in --orphan mode", async () => {
    const fixture = await createTempSyncFixture();
    try {
      // First push a normal parented snapshot so public/main has 2 commits.
      const parented = syncBasePublic({
        repoRoot: fixture.work,
        publishConfigPath: fixture.publishConfigPath,
        allowLocalRemotes: true,
      });
      expect(parented.status).toBe("pushed");
      expect(git(fixture.publicBare, ["rev-list", "--count", "main"])).toBe("2");

      // Even with an identical tree, --orphan must collapse history down to 1 root commit.
      const squashed = syncBasePublic({
        repoRoot: fixture.work,
        publishConfigPath: fixture.publishConfigPath,
        orphan: true,
        allowLocalRemotes: true,
      });
      expect(squashed.status).toBe("pushed");
      expect(squashed.orphan).toBe(true);
      expect(git(fixture.publicBare, ["rev-list", "--count", "main"])).toBe("1");
      expect(git(fixture.publicBare, ["show", "-s", "--format=%P", "main"])).toBe("");

      // Repeat --orphan with identical tree and already-root commit must be a no-op.
      const repeatOrphan = syncBasePublic({
        repoRoot: fixture.work,
        publishConfigPath: fixture.publishConfigPath,
        orphan: true,
        allowLocalRemotes: true,
      });
      expect(repeatOrphan.status).toBe("up-to-date");
      expect(git(fixture.publicBare, ["rev-list", "--count", "main"])).toBe("1");

      // Subsequent private update + --orphan replaces main with a fresh single root commit.
      await NodeFSP.writeFile(NodePath.join(fixture.work, "README.md"), "# Base v2\n", "utf8");
      git(fixture.work, ["add", "README.md"]);
      git(fixture.work, ["commit", "-m", "Private follow-up"]);
      git(fixture.work, ["push", "origin", "base-v1:base-v1"]);

      const nextOrphan = syncBasePublic({
        repoRoot: fixture.work,
        publishConfigPath: fixture.publishConfigPath,
        orphan: true,
        allowLocalRemotes: true,
      });
      expect(nextOrphan.status).toBe("pushed");
      expect(git(fixture.publicBare, ["rev-list", "--count", "main"])).toBe("1");
      expect(git(fixture.publicBare, ["show", "-s", "--format=%P", "main"])).toBe("");
      expect(git(fixture.publicBare, ["rev-parse", "main^{tree}"])).toBe(
        git(fixture.originBare, ["rev-parse", "base-v1^{tree}"]),
      );
    } finally {
      await fixture.cleanup();
    }
  });

  it("pushes a clean snapshot commit with zero private ancestry and reports up-to-date on repeat runs", async () => {
    const fixture = await createTempSyncFixture();
    try {
      const dryRunResult = syncBasePublic({
        repoRoot: fixture.work,
        publishConfigPath: fixture.publishConfigPath,
        dryRun: true,
        allowLocalRemotes: true,
      });
      expect(dryRunResult.status).toBe("dry-run");
      expect(dryRunResult.snapshotCommit).toBeNull();
      expect(git(fixture.publicBare, ["rev-list", "--count", "main"])).toBe("1");

      git(fixture.work, ["config", "push.followTags", "true"]);
      git(fixture.work, ["tag", "-a", "unpublished-tag", "-m", "Private notes", "public/main"]);
      const pushResult = syncBasePublic({
        repoRoot: fixture.work,
        publishConfigPath: fixture.publishConfigPath,
        allowLocalRemotes: true,
      });
      expect(pushResult.status).toBe("pushed");
      expect(pushResult.snapshotCommit).toBeTruthy();
      const publicSubject = git(fixture.publicBare, ["show", "-s", "--format=%s", "main"]);
      expect(publicSubject).not.toContain("latest private change");
      expect(git(fixture.publicBare, ["tag", "--list"])).toBe("");

      // Public repo must have exactly 2 commits (initial + 1 snapshot), matching private tree,
      // and ZERO private commits in its ancestry.
      expect(git(fixture.publicBare, ["rev-list", "--count", "main"])).toBe("2");
      const publicTree = git(fixture.publicBare, ["rev-parse", "main^{tree}"]);
      const privateTree = git(fixture.originBare, ["rev-parse", "base-v1^{tree}"]);
      expect(publicTree).toBe(privateTree);

      const privateHead = git(fixture.originBare, ["rev-parse", "base-v1"]);
      const publicHead = git(fixture.publicBare, ["rev-parse", "main"]);
      const ancestry = NodeChildProcess.spawnSync(
        "git",
        ["merge-base", "--is-ancestor", privateHead, publicHead],
        { cwd: fixture.work, stdio: "ignore" },
      );
      expect(ancestry.status).not.toBe(0);

      // Repeat run with identical tree must be a no-op.
      const repeatResult = syncBasePublic({
        repoRoot: fixture.work,
        publishConfigPath: fixture.publishConfigPath,
        allowLocalRemotes: true,
      });
      expect(repeatResult.status).toBe("up-to-date");
      expect(git(fixture.publicBare, ["rev-list", "--count", "main"])).toBe("2");
    } finally {
      await fixture.cleanup();
    }
  });

  it("refuses redirected pushes and a public parent with private ancestry", async () => {
    const fixture = await createTempSyncFixture();
    try {
      const sync = () =>
        syncBasePublic({
          repoRoot: fixture.work,
          publishConfigPath: fixture.publishConfigPath,
          allowLocalRemotes: true,
        });
      git(fixture.work, ["remote", "set-url", "--push", "public", fixture.originBare]);
      expect(sync).toThrow(/push URL/);
      expect(git(fixture.originBare, ["branch", "--list", "main"])).toBe("");
      git(fixture.work, ["config", "--unset", "remote.public.pushurl"]);
      git(fixture.work, ["push", "public", "HEAD~1:refs/heads/contaminated"]);
      expect(() =>
        syncBasePublic({
          repoRoot: fixture.work,
          publicBranch: "contaminated",
          publishConfigPath: fixture.publishConfigPath,
          allowLocalRemotes: true,
        }),
      ).toThrow(/separate private and public histories/);
      expect(git(fixture.publicBare, ["rev-list", "--count", "main"])).toBe("1");
    } finally {
      await fixture.cleanup();
    }
  });

  it("blocks configured secrets in a message, filename or binary without printing them", async () => {
    const fixture = await createTempSyncFixture();
    const token = "synthetic_token_for_snapshot_123456";
    try {
      await NodeFSP.writeFile(
        fixture.publishConfigPath,
        JSON.stringify({ feedUrl: `https://example.test/${token}` }),
      );
      const sync = (message?: string) =>
        syncBasePublic({
          repoRoot: fixture.work,
          publishConfigPath: fixture.publishConfigPath,
          allowLocalRemotes: true,
          ...(message ? { message } : {}),
        });
      expect(() => sync(`publish ${token}`)).toThrow(
        /secret in public snapshot message \(redacted\)\.$/,
      );
      const name = NodePath.sep === "\\" ? "binary.file" : "binary:file";
      await NodeFSP.writeFile(NodePath.join(fixture.work, name), `\0${token}\0`);
      git(fixture.work, ["add", name]);
      git(fixture.work, ["commit", "-m", "Add binary asset"]);
      git(fixture.work, ["push", "origin", "base-v1"]);
      expect(() => sync()).toThrow(`[local-secret-leak] ${name}:1`);
      await NodeFSP.writeFile(NodePath.join(fixture.work, token), "test");
      git(fixture.work, ["add", token]);
      git(fixture.work, ["commit", "-m", "Add named asset"]);
      git(fixture.work, ["push", "origin", "base-v1"]);
      expect(() => sync()).toThrow(/secret in tracked filename \(redacted\)\.$/);
      expect(git(fixture.publicBare, ["rev-list", "--count", "main"])).toBe("1");
    } finally {
      await fixture.cleanup();
    }
  });

  it("fails closed on tracked .env files, leaked publish-config secrets, workers.dev tokens, and stray retired repo refs", async () => {
    const fixture = await createTempSyncFixture();
    try {
      const secretToken = "synthetic_secret_feed_token_9876543210";
      const secretAccountId = "abcdef0123456789abcdef0123456789";
      await NodeFSP.writeFile(
        fixture.publishConfigPath,
        JSON.stringify({
          feedUrl: `https://updates.example-owner.workers.dev/${secretToken}`,
          r2AccountId: secretAccountId,
        }),
        "utf8",
      );

      await NodeFSP.writeFile(NodePath.join(fixture.work, ".env"), "SECRET=1\n", "utf8");
      await NodeFSP.writeFile(
        NodePath.join(fixture.work, "leaked.txt"),
        [
          `token=${secretToken}`,
          `acct=${secretAccountId}`,
          "url=" + ["https://prod-feed.my-acct", "workers.dev/live_token_1234567890abcd"].join("."),
          "old=https://github.com/leonlufkin/code",
        ].join("\n"),
        "utf8",
      );
      git(fixture.work, ["add", ".env", "leaked.txt"]);
      git(fixture.work, ["commit", "-m", "Add forbidden files"]);
      git(fixture.work, ["push", "origin", "base-v1:base-v1"]);

      let caughtError: Error | null = null;
      try {
        syncBasePublic({
          repoRoot: fixture.work,
          publishConfigPath: fixture.publishConfigPath,
          allowLocalRemotes: true,
        });
      } catch (error) {
        caughtError = error as Error;
      }

      expect(caughtError).not.toBeNull();
      const message = caughtError!.message;
      expect(message).toContain("[forbidden-file] .env");
      expect(message).toContain("[local-secret-leak] leaked.txt:1");
      expect(message).toContain("[local-secret-leak] leaked.txt:2");
      expect(message).toContain("[workers-dev-token-url] leaked.txt:3");
      expect(message).toContain("[retired-repo-reference] leaked.txt:4");
      // Raw secret values must NEVER be echoed into error output.
      expect(message).not.toContain(secretToken);
      expect(message).not.toContain(secretAccountId);
      // Public remote must remain untouched.
      expect(git(fixture.publicBare, ["rev-list", "--count", "main"])).toBe("1");
    } finally {
      await fixture.cleanup();
    }
  });
});
