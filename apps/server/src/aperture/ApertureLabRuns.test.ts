import { APERTURE_LAB_RUN_LIMIT, type ApertureSettings } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import { FetchHttpClient } from "effect/http";
import { describe, expect, it } from "vite-plus/test";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as ApertureConnection from "./ApertureConnection.ts";

const project = { entity: "team", project: "experiment one" };
const run = { ...project, run_id: "r-12", name: "Run one", state: "running" };
const storedKey = "test-only-stored-read-key";

function harness(
  settings: Partial<ApertureSettings>,
  response: () => Response = () => Response.json({ runs: [] }),
  key: string | null = storedKey,
) {
  const requests: Request[] = [];
  const secretReads: string[] = [];
  const dependencies = Layer.mergeAll(
    FetchHttpClient.layer,
    ServerSettings.layerTest({
      aperture: {
        apiUrl: "https://aperture.invalid",
        defaultEntity: project.entity,
        defaultProject: project.project,
        apiKey: "not-a-source-for-lab",
        ...settings,
      },
    }),
    Layer.mock(ServerSecretStore.ServerSecretStore)({
      get: (name) =>
        Effect.sync(() => {
          secretReads.push(name);
          return key === null ? Option.none() : Option.some(new TextEncoder().encode(key));
        }),
    }),
  );
  const read = Effect.flatMap(
    ApertureConnection.ApertureConnection,
    (service) => service.labRuns,
  ).pipe(
    Effect.provide(ApertureConnection.layer.pipe(Layer.provide(dependencies))),
    Effect.provideService(FetchHttpClient.Fetch, (url, init) => {
      requests.push(new Request(url, init));
      return Promise.resolve(response());
    }),
  );
  return { read, requests, secretReads };
}

describe("Aperture Lab runs", () => {
  it("keeps an existing agent integration from implicitly enabling Lab", async () => {
    const { read, requests, secretReads } = harness({ enabled: true });
    expect(await Effect.runPromise(Effect.flip(read))).toMatchObject({ code: "forbidden" });
    expect(requests).toHaveLength(0);
    expect(secretReads).toHaveLength(0);
  });

  it("makes only the fixed project GET with the stored key and projects only Lab fields", async () => {
    const { read, requests, secretReads } = harness({ enabled: false, labEnabled: true }, () =>
      Response.json({
        runs: [{ ...run, config: { private: "excluded" } }],
        next_cursor: "excluded",
      }),
    );
    expect(await Effect.runPromise(read)).toEqual({
      ...project,
      runs: [{ id: "r-12", name: "Run one", state: "running" }],
    });
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({
      method: "GET",
      redirect: "manual",
      url: `https://aperture.invalid/api/v1/entities/team/projects/experiment%20one/runs?limit=${APERTURE_LAB_RUN_LIMIT}`,
    });
    expect(requests[0]?.headers.get("authorization")).toBe(`Bearer ${storedKey}`);
    expect(secretReads).toEqual(["aperture-api-key"]);
  });

  it("allows empty projects and loopback HTTP", async () => {
    const { read } = harness({ labEnabled: true, apiUrl: "http://127.0.0.1:8000" });
    expect(await Effect.runPromise(read)).toEqual({ ...project, runs: [] });
  });

  it("never uses a settings value in place of a missing stored key", async () => {
    const { read, requests } = harness({ labEnabled: true }, undefined, null);
    expect(await Effect.runPromise(Effect.flip(read))).toMatchObject({ code: "unauthorized" });
    expect(requests).toHaveLength(0);
  });

  it.each([
    { apiUrl: "http://127.0.0.1.attacker.invalid" },
    { apiUrl: "http://0.0.0.0" },
    { apiUrl: "https://user:pass@aperture.invalid" },
    { defaultProject: "" },
    { defaultProject: ".." },
    { defaultProject: "../other" },
    { defaultEntity: "%2e%2e" },
  ])("rejects unsafe or missing configuration before any request: %o", async (settings) => {
    const { read, requests, secretReads } = harness({ ...settings, labEnabled: true });
    expect(await Effect.runPromise(Effect.flip(read))).toMatchObject({ code: "bad_response" });
    expect(requests).toHaveLength(0);
    expect(secretReads).toHaveLength(0);
  });

  it.each([
    { runs: [{ ...run, entity: "another-team" }] },
    { runs: [{ ...run, project: "another-project" }] },
    { runs: [{ ...run, name: "x".repeat(513) }] },
    { runs: Array.from({ length: APERTURE_LAB_RUN_LIMIT + 1 }, () => run) },
    { invalid: "secret upstream payload" },
  ])(
    "rejects a malformed, oversized or cross-project page without exposing its contents",
    async (page) => {
      const { read } = harness({ labEnabled: true }, () => Response.json(page));
      expect(await Effect.runPromise(Effect.flip(read))).toEqual({
        _tag: "ApertureConnectionError",
        code: "bad_response",
        message: "Aperture returned an invalid run list.",
      });
    },
  );

  it("bounds the streamed body even when Content-Length is absent", async () => {
    const { read } = harness(
      { labEnabled: true },
      () => new Response(" ".repeat(2 * 1024 * 1024 + 1)),
    );
    expect(await Effect.runPromise(Effect.flip(read))).toMatchObject({
      message: "The Aperture run list exceeds the size limit.",
    });
  });

  it("does not follow a redirect or leak its destination or body", async () => {
    const { read, requests } = harness(
      { labEnabled: true },
      () =>
        new Response("sensitive upstream details", {
          status: 302,
          headers: { location: "https://other.invalid/run" },
        }),
    );
    expect(await Effect.runPromise(Effect.flip(read))).toEqual({
      _tag: "ApertureConnectionError",
      code: "bad_response",
      message: "Aperture returned HTTP 302.",
    });
    expect(requests).toHaveLength(1);
    expect(requests[0]?.redirect).toBe("manual");
  });
});
