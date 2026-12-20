import type { GpuNode, GpuStatus } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { GPU_CHIP_LIMIT, gpuChips, staleReadingAge } from "./gpuStatusPresentation";

function node(overrides: Partial<GpuNode>): GpuNode {
  return {
    node: "gpu-01",
    ok: true,
    free: 0,
    total: 8,
    powerWatts: null,
    idleSeconds: null,
    users: [],
    state: null,
    detail: null,
    gpus: [],
    ...overrides,
  };
}

function status(nodes: ReadonlyArray<GpuNode>, monitored = true): GpuStatus {
  return { monitored, capturedAt: "2026-11-23T10:00:00.000Z", nodes };
}

describe("gpuChips", () => {
  it("shows nothing when the environment has nothing to read", () => {
    expect(gpuChips(null)).toEqual([]);
    expect(gpuChips(status([node({})], false))).toEqual([]);
  });

  it("colours a node by its state, shows free over total and fills by the free share", () => {
    const chips = gpuChips(
      status([
        node({ node: "a", free: 8, state: "idle" }),
        node({ node: "b", free: 2, state: "available" }),
        node({ node: "c", state: "headroom" }),
        node({ node: "d", state: "busy" }),
      ]),
    );
    expect(chips.map((chip) => [chip.node, chip.count, chip.tone, chip.freeShare])).toEqual([
      ["a", "8/8", "idle", 1],
      ["b", "2/8", "available", 0.25],
      ["c", "0/8", "headroom", 0],
      ["d", "0/8", "busy", 0],
    ]);
  });

  it("never fills past the chip, nor for a node with no GPUs", () => {
    const chips = gpuChips(status([node({ free: 12, total: 8 }), node({ free: 0, total: 0 })]));
    expect(chips.map((chip) => chip.freeShare)).toEqual([1, 0]);
  });

  it("describes a node by its count, state, power, time free and users", () => {
    const [chip] = gpuChips(
      status([
        node({
          node: "a",
          free: 3,
          state: "idle",
          powerWatts: 41,
          idleSeconds: 2 * 3600 + 5 * 60,
          users: ["ada", "grace", "ada"],
        }),
      ]),
    );
    expect(chip?.detail).toEqual([
      "3 of 8 GPUs free",
      "idle",
      "41 W mean per GPU",
      "free for 2 h 5 min",
      "users: ada, grace",
    ]);
    expect(chip?.accessibilityLabel).toBe(
      "a: 3 of 8 GPUs free, idle, 41 W mean per GPU, free for 2 h 5 min, users: ada, grace",
    );
  });

  it("leaves out what the node did not report", () => {
    expect(gpuChips(status([node({ state: "busy" })]))[0]?.detail).toEqual([
      "0 of 8 GPUs free",
      "busy",
      "no users",
    ]);
  });

  it("marks a node that could not be read and says why", () => {
    const [chip] = gpuChips(
      status([node({ node: "e", ok: false, state: "idle", detail: "ssh: timed out" })]),
    );
    expect(chip?.tone).toBe("error");
    expect(chip?.count).toBe("×");
    expect(chip?.freeShare).toBe(0);
    expect(chip?.accessibilityLabel).toBe("e: Could not be read: ssh: timed out");
  });

  it("derives a tone when a readable node reports no state", () => {
    expect(gpuChips(status([node({ free: 1 })]))[0]?.tone).toBe("available");
    expect(gpuChips(status([node({ free: 0 })]))[0]?.tone).toBe("busy");
  });

  it("identifies hosts that differ only by their forwarded SSH port", () => {
    const destination = `worker@${"n".repeat(50)}.example`;
    const hosts = [`${destination}:2201`, `${destination}:2202`];
    const chips = gpuChips(status(hosts.map((name) => node({ node: name }))));
    expect(chips.map((chip) => chip.node)).toEqual(hosts);
    expect(chips[1]?.accessibilityLabel).toContain(hosts[1]);
  });

  it("bounds the node count and the lengths it renders", () => {
    const many = Array.from({ length: GPU_CHIP_LIMIT + 20 }, (_, index) =>
      node({ node: `${"n".repeat(200)}${index}` }),
    );
    const chips = gpuChips(status(many));
    expect(chips).toHaveLength(GPU_CHIP_LIMIT);
    expect(chips[0]?.node.length).toBeLessThanOrEqual(128);
    expect(new Set(chips.map((chip) => chip.key)).size).toBe(GPU_CHIP_LIMIT);
  });

  it("bounds the users and the failure reason, and keeps them on one line", () => {
    const [crowded, failed] = gpuChips(
      status([
        node({ users: Array.from({ length: 500 }, (_, index) => `u${index}\n${"x".repeat(200)}`) }),
        node({ ok: false, detail: `boom\u0000\n${"y".repeat(5000)}` }),
      ]),
    );
    const users = crowded?.detail.at(-1) ?? "";
    expect(users).toMatch(/ and 56 more$/);
    expect(users.length).toBeLessThan(8 * 34 + 40);
    expect(users.includes("\n")).toBe(false);
    const reason = failed?.detail[0] ?? "";
    expect(reason.length).toBeLessThanOrEqual(180);
    expect(reason.includes("\n") || reason.includes("\u0000")).toBe(false);
  });
});

describe("staleReadingAge", () => {
  const captured = "2026-11-23T10:00:00.000Z";
  const at = (minutes: number) => Date.parse(captured) + minutes * 60_000;

  it("says nothing while the reading is recent", () => {
    expect(staleReadingAge(captured, at(0))).toBe("");
    expect(staleReadingAge(captured, at(2))).toBe("");
  });

  it("gives the age of a reading that is no longer renewed", () => {
    expect(staleReadingAge(captured, at(3))).toBe("3m");
    expect(staleReadingAge(captured, at(192))).toBe("3h 12m");
  });

  it("says nothing without a reading, or with a time it cannot read", () => {
    expect(staleReadingAge(null, at(60))).toBe("");
    expect(staleReadingAge("not a time", at(60))).toBe("");
  });
});
