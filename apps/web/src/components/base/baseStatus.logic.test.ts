import type { GpuDevice, GpuNode, ServerProviderUsageWindow } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  BASE_STATUS_LIMITS,
  boundStatusText,
  formatClusterWait,
  formatReadingAge,
  formatSuCompact,
  gpuNodeCountLabel,
  gpuNodeDetailLines,
  gpuNodeFreeShare,
  gpuNodeTone,
  keyedGpuNodes,
  limitPressure,
  parseGpuHosts,
  parseSuCreditHosts,
  staleReadingAge,
  staleSuReadingAge,
  stripLimitWindows,
  suCreditChipEntries,
} from "./baseStatus.logic";

function gpu(overrides: Partial<GpuDevice> = {}): GpuDevice {
  return {
    index: 0,
    free: false,
    utilizationPercent: 100,
    memoryUsedMiB: 39_936,
    memoryTotalMiB: 81_920,
    powerWatts: 652,
    users: ["leon"],
    ...overrides,
  };
}

function node(overrides: Partial<GpuNode> = {}): GpuNode {
  return {
    node: "gpu01",
    ok: true,
    free: 3,
    total: 8,
    powerWatts: 138,
    idleSeconds: 23_760,
    users: ["leon", "mira"],
    state: "available",
    detail: null,
    gpus: [],
    ...overrides,
  };
}

function window(
  kind: ServerProviderUsageWindow["kind"],
  id: string,
  usedPercent: number,
): ServerProviderUsageWindow {
  return { id, kind, label: id, usedPercent };
}

describe("GPU node chips", () => {
  it("tones a node by its state and marks one that could not be read", () => {
    expect(gpuNodeTone(node({ state: "idle" }))).toBe("idle");
    expect(gpuNodeTone(node({ state: null }))).toBe("unknown");
    expect(gpuNodeTone(node({ ok: false, state: "idle" }))).toBe("error");
    expect(gpuNodeCountLabel(node())).toBe("3/8");
    expect(gpuNodeCountLabel(node({ ok: false }))).toBe("×");
  });

  it("never reports more free GPUs than the node has", () => {
    expect(gpuNodeCountLabel(node({ free: 12, total: 8 }))).toBe("8/8");
    expect(gpuNodeFreeShare(node({ free: 12, total: 8 }))).toBe(1);
    expect(gpuNodeFreeShare(node({ free: 0, total: 0 }))).toBe(0);
  });

  it("lists the node's draw, free time and users, then each GPU", () => {
    expect(
      gpuNodeDetailLines(
        node({
          gpus: [
            gpu(),
            gpu({ index: 1, users: ["leon", "mira"], utilizationPercent: 7 }),
            gpu({
              index: 2,
              free: true,
              utilizationPercent: 0,
              memoryUsedMiB: 4,
              powerWatts: 61,
              users: [],
            }),
          ],
        }),
      ),
    ).toEqual([
      "gpu01",
      "3/8 free · Free now",
      "Mean 138 W per GPU",
      "Free for 6h 36m",
      "Users: leon, mira",
      "0 · 100% · 39/80 GB · 652 W · leon",
      "1 · 7% · 39/80 GB · 652 W · leon, mira",
      "2 · 0% · 0/80 GB · 61 W · free",
    ]);
  });

  it("leaves out what the node did not report and dashes a GPU's missing values", () => {
    expect(
      gpuNodeDetailLines(
        node({
          powerWatts: null,
          idleSeconds: null,
          users: [],
          state: "busy",
          free: 0,
          gpus: [
            gpu({
              utilizationPercent: null,
              memoryUsedMiB: null,
              memoryTotalMiB: null,
              powerWatts: null,
              users: [],
            }),
            gpu({ index: 1, memoryUsedMiB: null }),
          ],
        }),
      ),
    ).toEqual([
      "gpu01",
      "0/8 free · Busy",
      "0 · – · – · – · –",
      "1 · 100% · –/80 GB · 652 W · leon",
    ]);
  });

  it("says why an unreadable node has no numbers", () => {
    expect(
      gpuNodeDetailLines(
        node({
          ok: false,
          powerWatts: null,
          idleSeconds: null,
          users: [],
          detail: "ssh timed out",
        }),
      ),
    ).toEqual(["gpu01", "Could not be read", "ssh timed out"]);
  });

  it("lists at most sixteen GPUs and counts the rest", () => {
    const gpus = Array.from({ length: 20 }, (_, index) => gpu({ index }));
    const lines = gpuNodeDetailLines(node({ gpus }));
    expect(lines.filter((line) => line.endsWith("652 W · leon"))).toHaveLength(
      BASE_STATUS_LIMITS.gpuDevices,
    );
    expect(lines.at(-1)).toBe("+4 more");
  });

  it("bounds text a node reports before it is drawn", () => {
    const long = "x".repeat(5000);
    const users = Array.from({ length: 40 }, (_, index) => `user${index}`);
    const lines = gpuNodeDetailLines(
      node({ node: long, detail: long, users, gpus: [gpu({ users: [long, ...users] })] }),
    );

    expect(Array.from(lines[0] ?? "")).toHaveLength(129);
    expect(Array.from(lines[2] ?? "")).toHaveLength(BASE_STATUS_LIMITS.detailCharacters + 1);
    expect(lines[5]).toBe(
      `Users: ${users.slice(0, BASE_STATUS_LIMITS.gpuUsers).join(", ")}, +32 more`,
    );
    expect(lines[6]).toContain(`${"x".repeat(BASE_STATUS_LIMITS.nameCharacters)}…, user0, `);
    expect(lines[6]?.endsWith(", +33 more")).toBe(true);
    expect(boundStatusText("  short  ", 10)).toBe("short");
  });
});

describe("keyedGpuNodes", () => {
  it("gives a node listed twice two keys", () => {
    const keys = keyedGpuNodes([node(), node({ node: "gpu02" }), node()]).map((entry) => entry.key);
    expect(keys).toEqual(["0:gpu01", "0:gpu02", "1:gpu01"]);
  });
});

describe("reading age", () => {
  const now = Date.parse("2026-03-09T12:00:00.000Z");

  it("reads as now within the first minute and as a duration after", () => {
    expect(formatReadingAge("2026-03-09T11:59:30.000Z", now)).toBe("now");
    expect(formatReadingAge("2026-03-09T11:56:00.000Z", now)).toBe("4m");
    expect(formatReadingAge("not a time", now)).toBe("");
  });

  it("is shown only once the reading is more than two minutes old", () => {
    expect(staleReadingAge("2026-03-09T11:59:30.000Z", now)).toBe("");
    expect(staleReadingAge("2026-03-09T11:58:00.000Z", now)).toBe("");
    expect(staleReadingAge("2026-03-09T11:57:00.000Z", now)).toBe("3m");
    expect(staleReadingAge("2026-03-09T08:48:00.000Z", now)).toBe("3h 12m");
    expect(staleReadingAge("not a time", now)).toBe("");
  });
});

describe("parseGpuHosts", () => {
  it("splits on commas and spaces, keeping each name once in the order typed", () => {
    expect(parseGpuHosts("  gpu-a, gpu-b.lab  gpu_c,,gpu-a\n10.0.0.4 ")).toEqual({
      accepted: true,
      hosts: ["gpu-a", "gpu-b.lab", "gpu_c", "10.0.0.4"],
    });
    expect(parseGpuHosts(" , ")).toEqual({ accepted: true, hosts: [] });
  });

  it("keeps the full SSH target in GPU details, including the forwarded port", () => {
    const target = `user@${"a".repeat(60)}.lab:2222`;
    expect(gpuNodeDetailLines(node({ node: target }))[0]).toBe(target);
  });

  it("supports SSH logins and forwarded ports without merging different targets", () => {
    expect(parseGpuHosts("alice@gpu-a, dev_2@gpu-a:2201 gpu-a:1 alice@gpu-a gpu-a:65535")).toEqual({
      accepted: true,
      hosts: ["alice@gpu-a", "dev_2@gpu-a:2201", "gpu-a:1", "gpu-a:65535"],
    });
  });

  it.each([
    "@host",
    "user@",
    "-opt@host",
    "u@-host",
    "u@host:0",
    "h:65536",
    "h:-1",
    "h:",
    "h:22;id",
    "h:22:22",
    "user:password@host",
  ])("refuses the whole field on malformed SSH target %s", (target) => {
    expect(parseGpuHosts(`ok, ${target}`)).toEqual({
      accepted: false,
      reason: "name",
      refused: target,
    });
  });

  it("refuses the whole entry on a name ssh could read as an option", () => {
    expect(parseGpuHosts("gpu-a, -oProxyCommand=evil")).toEqual({
      accepted: false,
      reason: "name",
      refused: "-oProxyCommand=evil",
    });
    expect(parseGpuHosts("a".repeat(129))).toMatchObject({ accepted: false, reason: "name" });
    expect(parseGpuHosts("a".repeat(128))).toMatchObject({ accepted: true });
  });

  it("shows a refused name back cut to 64 characters", () => {
    const entry = parseGpuHosts(`gpu-a ${"!".repeat(5000)}`);
    expect(entry).toEqual({ accepted: false, reason: "name", refused: "!".repeat(64) });
  });

  it("refuses the first name past thirty-two, not counting repeats", () => {
    const names = Array.from({ length: 33 }, (_, index) => `gpu${index}`);
    expect(parseGpuHosts(names.join(","))).toEqual({
      accepted: false,
      reason: "count",
      refused: "gpu32",
    });
    expect(parseGpuHosts([...names.slice(0, 32), "gpu0", "gpu31"].join(" "))).toMatchObject({
      accepted: true,
    });
  });
});

describe("stripLimitWindows", () => {
  it("picks only the most spent weekly window when weekly limits are reported", () => {
    const windows = [
      window("weekly", "weekly-all", 40),
      window("session", "five-hour", 72),
      window("weekly", "weekly-opus", 91),
      window("monthly", "month", 99),
    ];

    const shown = stripLimitWindows({ limits: { checkedAt: "2026-03-09T12:00:00.000Z", windows } });

    expect(shown.map((entry) => entry.id)).toEqual(["weekly-opus"]);
    expect(shown.map(limitPressure)).toEqual(["critical"]);
  });

  it("falls back to the most spent window when an account reports no weekly window", () => {
    const windows = [window("monthly", "month", 12), window("other", "credits", 35)];

    expect(
      stripLimitWindows({ limits: { checkedAt: "2026-03-09T12:00:00.000Z", windows } }).map(
        (entry) => entry.id,
      ),
    ).toEqual(["credits"]);
    expect(
      stripLimitWindows({
        limits: { checkedAt: "2026-03-09T12:00:00.000Z", windows: [window("session", "5h", 64)] },
      }).map((entry) => entry.id),
    ).toEqual(["5h"]);
    expect(
      stripLimitWindows({ limits: { checkedAt: "2026-03-09T12:00:00.000Z", windows: [] } }),
    ).toEqual([]);
  });
});

describe("SU credit bars and hosts", () => {
  it("formats compact rounded balances, queue summaries, and compact hover lines", () => {
    const result = suCreditChipEntries({
      monitored: true,
      capturedAt: "2026-12-20T03:29:51.804Z",
      hosts: [
        {
          host: "aces",
          ok: true,
          authFailed: false,
          detail: null,
          accounts: [
            {
              account: "100000000001",
              project: "PROJ26001",
              fiscalYear: "2027",
              isDefault: true,
              allocation: 20_000,
              used: 371.75,
              balance: 19_628.25,
              pi: "Rivera, Jordan",
            },
          ],
          queue: {
            running: 2,
            queued: 3,
            waitSeconds: 14 * 60,
            waitSource: "jobs",
          },
        },
        {
          host: "grace",
          ok: false,
          authFailed: true,
          detail: "auth expired",
          accounts: [
            {
              account: "100000000002",
              project: null,
              fiscalYear: "2027",
              isDefault: true,
              allocation: 5_000,
              used: 720,
              balance: 4_280,
              pi: null,
            },
          ],
          queue: null,
        },
      ],
    });

    expect(result.hiddenCount).toBe(0);
    expect(result.entries).toEqual([
      {
        key: "0:aces:0:100000000001",
        label: "aces",
        value: "19K",
        remainingShare: 19_628.25 / 20_000,
        tone: "healthy",
        authFailed: false,
        running: 2,
        queued: 3,
        waitLabel: "~14m",
        detailLines: [
          "aces · PROJ26001",
          "19,628 / 20,000 SU (98%)",
          "2 run · 3 queued · ~14m wait",
        ],
      },
      {
        key: "0:grace:error",
        label: "grace",
        value: "4.2K",
        remainingShare: 4_280 / 5_000,
        tone: "error",
        authFailed: true,
        running: null,
        queued: null,
        waitLabel: null,
        detailLines: ["grace", "Last balance: 4,280 / 5,000 SU", "Auth failed (auth expired)"],
      },
    ]);

    expect(formatSuCompact(19_628.25)).toBe("19K");
    expect(formatSuCompact(4_280)).toBe("4.2K");
    expect(formatSuCompact(4_000)).toBe("4K");
    expect(formatSuCompact(420)).toBe("420");
    expect(formatSuCompact(1_250_000)).toBe("1.2M");
    expect(formatClusterWait(0)).toBe("<1m");
    expect(formatClusterWait(33 * 60)).toBe("~33m");
    expect(formatClusterWait(2 * 3_600)).toBe("~2h");
  });

  it("validates SU credit hosts with a 16-host ceiling and flags stale readings after 5 minutes", () => {
    expect(parseSuCreditHosts("aces, researcher@login.hpc.example.edu:22")).toEqual({
      accepted: true,
      hosts: ["aces", "researcher@login.hpc.example.edu:22"],
    });
    const tooMany = Array.from({ length: 17 }, (_, index) => `cluster${index}`).join(" ");
    expect(parseSuCreditHosts(tooMany)).toEqual({
      accepted: false,
      reason: "count",
      refused: "cluster16",
    });

    const captured = "2026-12-20T03:00:00.000Z";
    expect(staleSuReadingAge(captured, Date.parse("2026-12-20T03:05:00.000Z"))).toBe("");
    expect(staleSuReadingAge(captured, Date.parse("2026-12-20T03:06:00.000Z"))).toBe("6m");
  });
});
