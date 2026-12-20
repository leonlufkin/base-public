// @effect-diagnostics globalFetch:off globalDate:off
import { describe, expect, it } from "@effect/vitest";

import {
  handleBaseUpdateRequest,
  isAllowedArtifactKey,
  type BaseUpdateWorkerEnv,
  type R2BucketLike,
  type R2GetOptions,
  type R2ObjectBodyLike,
  type R2ObjectLike,
} from "./worker.ts";

function createFakeR2Bucket(entries: Record<string, string | Uint8Array>) {
  const store = new Map<string, Uint8Array>();
  for (const [key, value] of Object.entries(entries)) {
    store.set(key, typeof value === "string" ? new TextEncoder().encode(value) : value);
  }

  const calls: Array<{ readonly op: "head" | "get"; readonly key: string }> = [];
  const uploaded = new Date("2026-12-17T22:00:00.000Z");

  const makeMeta = (key: string, data: Uint8Array): R2ObjectLike => ({
    key,
    size: data.byteLength,
    httpEtag: `"etag-${key}-${data.byteLength}"`,
    uploaded,
  });

  const bucket: R2BucketLike = {
    async head(key) {
      calls.push({ op: "head", key });
      const data = store.get(key);
      return data ? makeMeta(key, data) : null;
    },
    async get(key, options?: R2GetOptions): Promise<R2ObjectBodyLike | null> {
      calls.push({ op: "get", key });
      const data = store.get(key);
      if (!data) return null;

      let slice = data;
      if (options?.range) {
        if ("suffix" in options.range) {
          const start = Math.max(0, data.byteLength - options.range.suffix);
          slice = data.subarray(start);
        } else {
          const start = options.range.offset;
          if (start >= data.byteLength) {
            slice = new Uint8Array(0);
          } else {
            const end =
              options.range.length !== undefined
                ? Math.min(start + options.range.length, data.byteLength)
                : data.byteLength;
            slice = data.subarray(start, end);
          }
        }
      }

      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          if (slice.byteLength > 0) {
            controller.enqueue(slice);
          }
          controller.close();
        },
      });

      return {
        ...makeMeta(key, data),
        body,
        async text() {
          return new TextDecoder().decode(slice);
        },
      };
    },
  };

  return { bucket, calls };
}

describe("base-update-worker", () => {
  const TOKEN = "secret-feed-token-123";

  it("rejects unauthorized, non-GET/HEAD, and non-allowlisted paths with zero R2 ops", async () => {
    const { bucket, calls } = createFakeR2Bucket({
      "latest-mac.yml": "version: 2.1.19\n",
    });
    const env: BaseUpdateWorkerEnv = { BASE_UPDATES: bucket, FEED_TOKEN: TOKEN };

    const badToken = await handleBaseUpdateRequest(
      new Request("https://base-updates.example.workers.dev/wrong/latest-mac.yml"),
      env,
    );
    expect(badToken.status).toBe(404);

    const rootNoToken = await handleBaseUpdateRequest(
      new Request("https://base-updates.example.workers.dev/"),
      env,
    );
    expect(rootNoToken.status).toBe(404);

    const postReq = await handleBaseUpdateRequest(
      new Request(`https://base-updates.example.workers.dev/${TOKEN}/latest-mac.yml`, {
        method: "POST",
      }),
      env,
    );
    expect(postReq.status).toBe(405);

    const arbitraryKey = await handleBaseUpdateRequest(
      new Request(`https://base-updates.example.workers.dev/${TOKEN}/secrets.env`),
      env,
    );
    expect(arbitraryKey.status).toBe(404);

    const nestedPath = await handleBaseUpdateRequest(
      new Request(`https://base-updates.example.workers.dev/${TOKEN}/sub/latest-mac.yml`),
      env,
    );
    expect(nestedPath.status).toBe(404);

    expect(calls).toEqual([]);
  });

  it("serves latest-mac.yml uncached and immutable artifacts with byte-range support", async () => {
    const payload = "0123456789abcdefghij";
    const { bucket } = createFakeR2Bucket({
      "latest-mac.yml": `version: '2.1.19'\nfiles:\n  - url: Base-2.1.19-arm64.zip\nreleaseDate: '2026-12-17T22:00:00.000Z'\n`,
      "Base-2.1.19-arm64.zip": payload,
      "Base-2.1.19-arm64.dmg": "dmg-bytes",
    });
    const env: BaseUpdateWorkerEnv = { BASE_UPDATES: bucket, FEED_TOKEN: TOKEN };

    const manifestRes = await handleBaseUpdateRequest(
      new Request(`https://base-updates.example.workers.dev/${TOKEN}/latest-mac.yml`),
      env,
    );
    expect(manifestRes.status).toBe(200);
    expect(manifestRes.headers.get("Cache-Control")).toContain("no-store");
    expect(await manifestRes.text()).toContain("version: '2.1.19'");

    const rangeRes = await handleBaseUpdateRequest(
      new Request(`https://base-updates.example.workers.dev/${TOKEN}/Base-2.1.19-arm64.zip`, {
        headers: { Range: "bytes=4-9" },
      }),
      env,
    );
    expect(rangeRes.status).toBe(206);
    expect(rangeRes.headers.get("Content-Range")).toBe("bytes 4-9/20");
    expect(rangeRes.headers.get("Content-Length")).toBe("6");
    expect(rangeRes.headers.get("Cache-Control")).toContain("immutable");
    expect(await rangeRes.text()).toBe("456789");

    const badRangeRes = await handleBaseUpdateRequest(
      new Request(`https://base-updates.example.workers.dev/${TOKEN}/Base-2.1.19-arm64.zip`, {
        headers: { Range: "bytes=50-60" },
      }),
      env,
    );
    expect(badRangeRes.status).toBe(416);
    expect(badRangeRes.headers.get("Content-Range")).toBe("bytes */20");

    const multiRangeRes = await handleBaseUpdateRequest(
      new Request(`https://base-updates.example.workers.dev/${TOKEN}/Base-2.1.19-arm64.zip`, {
        headers: { Range: "bytes=0-3, 5-9" },
      }),
      env,
    );
    expect(multiRangeRes.status).toBe(501);
    expect(multiRangeRes.headers.get("Accept-Ranges")).toBe("bytes");
    expect(await multiRangeRes.text()).toContain("Multiple byte ranges");

    const latestDmgRedirect = await handleBaseUpdateRequest(
      new Request(`https://base-updates.example.workers.dev/${TOKEN}/Base-latest-arm64.dmg`),
      env,
    );
    expect(latestDmgRedirect.status).toBe(302);
    expect(latestDmgRedirect.headers.get("Location")).toBe(`/${TOKEN}/Base-2.1.19-arm64.dmg`);

    const indexRes = await handleBaseUpdateRequest(
      new Request(`https://base-updates.example.workers.dev/${TOKEN}/`),
      env,
    );
    expect(indexRes.status).toBe(200);
    const html = await indexRes.text();
    expect(html).toContain("v2.1.19");
    expect(html).toContain(`/${TOKEN}/Base-2.1.19-arm64.dmg`);
    expect(html).toContain("Open Anyway");
  });

  it("validates allowed artifact keys strictly", () => {
    expect(isAllowedArtifactKey("latest-mac.yml")).toBe(true);
    expect(isAllowedArtifactKey("Base-2.1.19-arm64.zip")).toBe(true);
    expect(isAllowedArtifactKey("Base-2.1.19-x64.zip.blockmap")).toBe(true);
    expect(isAllowedArtifactKey("Base-2.1.19-arm64.dmg")).toBe(true);
    expect(isAllowedArtifactKey("../latest-mac.yml")).toBe(false);
    expect(isAllowedArtifactKey("builder-debug.yml")).toBe(false);
  });
});
