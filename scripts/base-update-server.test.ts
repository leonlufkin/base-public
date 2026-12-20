// @effect-diagnostics nodeBuiltinImport:off globalFetch:off
import * as NodeFSP from "node:fs/promises";
import type * as NodeHttp from "node:http";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { afterEach, describe, expect, it } from "@effect/vitest";

import { createBaseUpdateServer, parseLatestMacManifestSummary } from "./base-update-server.ts";

async function startServer(feedDir: string): Promise<{
  readonly server: NodeHttp.Server;
  readonly baseUrl: string;
}> {
  const server = createBaseUpdateServer({ feedDir });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const address = server.address();
  if (!address || typeof address === "string") {
    throw new Error("Expected TCP server address");
  }
  return { server, baseUrl: `http://127.0.0.1:${address.port}` };
}

describe("base-update-server", () => {
  const cleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      const cleanup = cleanups.pop();
      if (cleanup) await cleanup();
    }
  });

  it("parses version, releaseDate, and artifact URLs from latest-mac.yml", () => {
    const summary = parseLatestMacManifestSummary(`version: 2.1.10
files:
  - url: Base-2.1.10-arm64.zip
    sha512: abc
    size: 100
  - url: Base-2.1.10-x64.zip
    sha512: def
    size: 200
releaseDate: '2026-12-02T22:45:00.000Z'
`);
    expect(summary).toEqual({
      version: "2.1.10",
      releaseDate: "2026-12-02T22:45:00.000Z",
      urls: ["Base-2.1.10-arm64.zip", "Base-2.1.10-x64.zip"],
    });
  });

  it("serves manifests with no-cache, supports byte Range requests, redirects latest DMGs, and blocks traversal", async () => {
    const feedDir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "base-update-server-"));
    const outsideFile = NodePath.join(NodePath.dirname(feedDir), "outside-secret.txt");
    await NodeFSP.writeFile(outsideFile, "secret");

    await NodeFSP.writeFile(
      NodePath.join(feedDir, "latest-mac.yml"),
      `version: 2.1.10\nfiles:\n  - url: Base-2.1.10-arm64.zip\nreleaseDate: '2026-12-02T22:45:00.000Z'\n`,
    );
    await NodeFSP.writeFile(NodePath.join(feedDir, "Base-2.1.10-arm64.zip"), "0123456789abcdef");
    await NodeFSP.writeFile(NodePath.join(feedDir, "Base-2.1.10-arm64.dmg"), "arm64-dmg");
    await NodeFSP.writeFile(NodePath.join(feedDir, "Base-2.1.10-x64.dmg"), "x64-dmg");

    const { server, baseUrl } = await startServer(feedDir);
    cleanups.push(async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await NodeFSP.rm(feedDir, { recursive: true, force: true });
      await NodeFSP.rm(outsideFile, { force: true });
    });

    const manifestRes = await fetch(`${baseUrl}/latest-mac.yml`);
    expect(manifestRes.status).toBe(200);
    expect(manifestRes.headers.get("cache-control")).toContain("no-cache");
    expect(await manifestRes.text()).toContain("version: 2.1.10");

    const rangeRes = await fetch(`${baseUrl}/Base-2.1.10-arm64.zip`, {
      headers: { Range: "bytes=4-9" },
    });
    expect(rangeRes.status).toBe(206);
    expect(rangeRes.headers.get("content-range")).toBe("bytes 4-9/16");
    expect(rangeRes.headers.get("cache-control")).toContain("immutable");
    expect(await rangeRes.text()).toBe("456789");

    const badRangeRes = await fetch(`${baseUrl}/Base-2.1.10-arm64.zip`, {
      headers: { Range: "bytes=999-1000" },
    });
    expect(badRangeRes.status).toBe(416);

    const headRes = await fetch(`${baseUrl}/Base-2.1.10-arm64.zip`, { method: "HEAD" });
    expect(headRes.status).toBe(200);
    expect(headRes.headers.get("content-length")).toBe("16");
    expect(await headRes.text()).toBe("");

    const healthRes = await fetch(`${baseUrl}/healthz`);
    expect(healthRes.status).toBe(200);
    const health = (await healthRes.json()) as {
      ok: boolean;
      version: string;
      dmgs: { arm64: string; x64: string };
    };
    expect(health.ok).toBe(true);
    expect(health.version).toBe("2.1.10");
    expect(health.dmgs).toEqual({
      arm64: "Base-2.1.10-arm64.dmg",
      x64: "Base-2.1.10-x64.dmg",
    });

    const latestArm64 = await fetch(`${baseUrl}/Base-latest-arm64.dmg`, { redirect: "manual" });
    expect(latestArm64.status).toBe(302);
    expect(latestArm64.headers.get("location")).toBe("/Base-2.1.10-arm64.dmg");

    const indexRes = await fetch(`${baseUrl}/`);
    expect(indexRes.status).toBe(200);
    const indexHtml = await indexRes.text();
    expect(indexHtml).toContain("Base-2.1.10-arm64.dmg");
    expect(indexHtml).toContain("Base-2.1.10-x64.dmg");

    const traversalRes = await fetch(`${baseUrl}/..%2Foutside-secret.txt`);
    expect(traversalRes.status).toBe(404);
  });
});
