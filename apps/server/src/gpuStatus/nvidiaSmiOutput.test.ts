import { describe, expect, it } from "vite-plus/test";

import {
  failedGpuNode,
  gpuNode,
  MAX_GPUS_PER_NODE,
  MAX_NVIDIA_SMI_OUTPUT_BYTES,
  parseNvidiaSmiOutput,
} from "./nvidiaSmiOutput.ts";

// What the script printed on one eight-GPU host.
const SAMPLE = `0, GPU-6336bb55-76b8-87d8-7ab4-ca657a16b3ca, 0, 40909, 81559, 238.63
1, GPU-9e9ff0fd-f960-d50b-57f0-504c895e04a2, 0, 40897, 81559, 134.15
2, GPU-1b66f789-1ce9-2a77-d8b9-87b853943c76, 0, 39107, 81559, 374.39
3, GPU-4e0cd3c6-d7bb-7325-278b-da3a76aab585, 100, 39043, 81559, 628.78
4, GPU-d01d6c21-49d0-9065-a055-26090a8aebc5, 100, 41477, 81559, 479.01
5, GPU-f413d572-a907-e45d-cb1d-2d38e475c736, 100, 41465, 81559, 465.87
6, GPU-b0a0085d-a5d9-2a4c-2711-7e0eb3bc55e6, 0, 50865, 81559, 279.84
7, GPU-95d0b7c4-8031-4676-ab99-d1a96eb5b0bc, 100, 50699, 81559, 298.35
#apps
GPU-6336bb55-76b8-87d8-7ab4-ca657a16b3ca,leon
GPU-9e9ff0fd-f960-d50b-57f0-504c895e04a2,leon
GPU-1b66f789-1ce9-2a77-d8b9-87b853943c76,leon
GPU-4e0cd3c6-d7bb-7325-278b-da3a76aab585,leon
GPU-d01d6c21-49d0-9065-a055-26090a8aebc5,leon
GPU-f413d572-a907-e45d-cb1d-2d38e475c736,leon
GPU-b0a0085d-a5d9-2a4c-2711-7e0eb3bc55e6,leon
GPU-95d0b7c4-8031-4676-ab99-d1a96eb5b0bc,leon
`;

/** One GPU row per `utilisation, memory used, memory total, power` given, then the app rows. */
const rows = (gpus: ReadonlyArray<string>, apps: ReadonlyArray<string> = []) =>
  [...gpus.map((gpu, index) => `${index}, GPU-${index}, ${gpu}`), "#apps", ...apps, ""].join("\n");

const nodeOf = (output: string, idleSeconds: number | null = null) =>
  gpuNode({ node: "h1", reading: parseNvidiaSmiOutput(output), idleSeconds });

describe("parseNvidiaSmiOutput", () => {
  it("reads the real output of an eight-GPU host", () => {
    const reading = parseNvidiaSmiOutput(SAMPLE);
    expect(reading.gpus).toHaveLength(8);
    expect(reading.gpus[0]).toEqual({
      index: 0,
      free: false,
      utilizationPercent: 0,
      memoryUsedMiB: 40909,
      memoryTotalMiB: 81559,
      powerWatts: 239,
      users: ["leon"],
    });
    expect(reading.gpus.map((gpu) => [gpu.index, gpu.utilizationPercent, gpu.powerWatts])).toEqual([
      [0, 0, 239],
      [1, 0, 134],
      [2, 0, 374],
      [3, 100, 629],
      [4, 100, 479],
      [5, 100, 466],
      [6, 0, 280],
      [7, 100, 298],
    ]);
    // No GPU is free, but two draw little enough to take a second job.
    expect(gpuNode({ node: "h6", reading, idleSeconds: null })).toMatchObject({
      node: "h6",
      ok: true,
      free: 0,
      total: 8,
      powerWatts: 362,
      idleSeconds: null,
      users: ["leon"],
      state: "headroom",
      detail: null,
    });
  });

  it("reports a value the machine did not give, or that is not a number, as null", () => {
    const { gpus } = parseNvidiaSmiOutput(
      rows([
        "[N/A], [Not Supported], 81559, abc",
        "0, [N/A], [N/A], 45.5",
        "-3, 1e3, 0x10, +7",
        ", , , ",
      ]),
    );
    expect(gpus).toEqual([
      {
        index: 0,
        free: false,
        utilizationPercent: null,
        memoryUsedMiB: null,
        memoryTotalMiB: 81559,
        powerWatts: null,
        users: [],
      },
      {
        index: 1,
        free: true,
        utilizationPercent: 0,
        memoryUsedMiB: null,
        memoryTotalMiB: null,
        powerWatts: 46,
        users: [],
      },
      {
        index: 2,
        free: false,
        utilizationPercent: null,
        memoryUsedMiB: null,
        memoryTotalMiB: null,
        powerWatts: null,
        users: [],
      },
      {
        index: 3,
        free: false,
        utilizationPercent: null,
        memoryUsedMiB: null,
        memoryTotalMiB: null,
        powerWatts: null,
        users: [],
      },
    ]);
  });

  it("counts a GPU as free below 100 W, 1024 MiB and 5 %, skipping what is unknown", () => {
    const free = (gpu: string) => parseNvidiaSmiOutput(rows([gpu])).gpus[0]?.free;
    expect(free("0, 12, 81559, 60.10")).toBe(true);
    expect(free("4, 1023, 81559, 99.94")).toBe(true);
    expect(free("5, 12, 81559, 60")).toBe(false);
    expect(free("0, 1024, 81559, 60")).toBe(false);
    expect(free("0, 12, 81559, 100.00")).toBe(false);
    expect(free("[N/A], 12, 81559, [N/A]")).toBe(true);
    expect(free("[N/A], [N/A], 81559, 400")).toBe(false);
    expect(free("[N/A], [N/A], 81559, [N/A]")).toBe(false);
  });

  it("gives each GPU the distinct accounts of its processes, sorted", () => {
    const reading = parseNvidiaSmiOutput(
      rows(
        ["100, 70000, 81559, 400", "100, 70000, 81559, 400", "0, 12, 81559, 60"],
        [
          "GPU-1,zoe",
          "GPU-0,leon",
          " GPU-1 , adam ",
          "GPU-1,zoe",
          // The process ended before its owner was looked up.
          "GPU-0,",
          "GPU-9,stranger",
          "no comma here",
        ],
      ),
    );
    expect(reading.gpus.map((gpu) => gpu.users)).toEqual([["leon"], ["adam", "zoe"], []]);
    expect(gpuNode({ node: "h1", reading, idleSeconds: null }).users).toEqual([
      "adam",
      "leon",
      "zoe",
    ]);
  });

  it("orders GPUs by index, keeps the first row of an index, and skips rows that name none", () => {
    const { gpus } = parseNvidiaSmiOutput(
      [
        "Last login: Tue Nov 24 03:00:00 2026",
        "2, GPU-c, 0, 12, 81559, 60",
        "0, GPU-a, 100, 70000, 81559, 400\r",
        "2, GPU-d, 100, 70000, 81559, 400",
        "x, GPU-e, 0, 12, 81559, 60",
        "1, GPU-f, 0, 12",
        "-1, GPU-g, 0, 12, 81559, 60",
        "99999, GPU-h, 0, 12, 81559, 60",
        "",
      ].join("\n"),
    );
    expect(gpus.map((gpu) => [gpu.index, gpu.free])).toEqual([
      [0, false],
      [2, true],
    ]);
  });

  it("reads a node with no app section", () => {
    expect(parseNvidiaSmiOutput("0, GPU-a, 0, 12, 81559, 60\n").gpus).toHaveLength(1);
    expect(parseNvidiaSmiOutput("").gpus).toEqual([]);
    expect(parseNvidiaSmiOutput("#apps\nGPU-a,leon\n")).toEqual({
      gpus: [],
      powerWatts: null,
      spare: false,
    });
  });

  it("stops at the GPU limit and at the output limit", () => {
    const many = rows(
      Array.from({ length: 1000 }, () => "0, 12, 81559, 60"),
      ["GPU-0,leon", "GPU-999,late"],
    );
    const reading = parseNvidiaSmiOutput(many);
    expect(reading.gpus).toHaveLength(MAX_GPUS_PER_NODE);
    expect(reading.gpus.at(-1)?.index).toBe(MAX_GPUS_PER_NODE - 1);
    expect(reading.gpus[0]?.users).toEqual(["leon"]);

    // A row past the limit is not read, however the text before it is filled.
    const padded = `${"#".repeat(MAX_NVIDIA_SMI_OUTPUT_BYTES)}\n0, GPU-a, 0, 12, 81559, 60\n`;
    expect(parseNvidiaSmiOutput(padded).gpus).toEqual([]);
  });

  it("bounds every field of a hostile reading", () => {
    const long = "x".repeat(5000);
    const digits = "9".repeat(400);
    const accounts = Array.from({ length: 100 }, (_, index) => `GPU-0,user${index}`);
    const reading = parseNvidiaSmiOutput(
      [
        `0, GPU-0, ${digits}, ${digits}, ${digits}, ${digits}.${digits}`,
        `1, ${long}, 0, 12, 81559, 60`,
        `2, __proto__, 0, 12, 81559, 60`,
        `${digits}, GPU-3, 0, 12, 81559, 60`,
        "#apps",
        ...accounts,
        `${long},mallory`,
        `GPU-0,${long}`,
        `__proto__,${"€".repeat(100)}`,
        `__proto__,<img src=x onerror=alert(1)>`,
        `__proto__,$(touch /tmp/owned)`,
        "",
      ].join("\n"),
    );
    expect(reading.gpus.map((gpu) => gpu.index)).toEqual([0, 1, 2]);
    expect(reading.gpus[0]).toMatchObject({
      free: false,
      utilizationPercent: 100,
      memoryUsedMiB: 16 * 1024 * 1024,
      memoryTotalMiB: 16 * 1024 * 1024,
      powerWatts: 100_000,
    });
    expect(reading.powerWatts).toBe(33_373);
    expect(reading.gpus[0]?.users).toHaveLength(16);
    expect(reading.gpus[0]?.users).not.toContain("x".repeat(64));
    // A uuid too long to be one owns no process.
    expect(reading.gpus[1]?.users).toEqual([]);
    // Three bytes each in UTF-8: 21 fit in 64 bytes, and no character is split.
    // Markup and shell syntax stay the plain text they are.
    expect(reading.gpus[2]?.users).toEqual([
      "$(touch /tmp/owned)",
      "<img src=x onerror=alert(1)>",
      "€".repeat(21),
    ]);

    const full = parseNvidiaSmiOutput(`0, GPU-0, 0, 12, 81559, 60\n#apps\nGPU-0,${long}\n`);
    expect(full.gpus[0]?.users).toEqual(["x".repeat(64)]);
  });
});

describe("gpuNode", () => {
  const FREE = "0, 12, 81559, 60";
  const BUSY = "100, 70000, 81559, 420";

  it("summarises the GPUs of a node", () => {
    expect(nodeOf(rows([FREE, BUSY, "[N/A], 70000, 81559, [N/A]"], ["GPU-1,leon"]), 90)).toEqual({
      node: "h1",
      ok: true,
      free: 1,
      total: 3,
      powerWatts: 240,
      idleSeconds: 90,
      users: ["leon"],
      state: "available",
      detail: null,
      gpus: [
        {
          index: 0,
          free: true,
          utilizationPercent: 0,
          memoryUsedMiB: 12,
          memoryTotalMiB: 81559,
          powerWatts: 60,
          users: [],
        },
        {
          index: 1,
          free: false,
          utilizationPercent: 100,
          memoryUsedMiB: 70000,
          memoryTotalMiB: 81559,
          powerWatts: 420,
          users: ["leon"],
        },
        {
          index: 2,
          free: false,
          utilizationPercent: null,
          memoryUsedMiB: 70000,
          memoryTotalMiB: 81559,
          powerWatts: null,
          users: [],
        },
      ],
    });
    expect(nodeOf(rows(["100, 70000, 81559, [N/A]"])).powerWatts).toBeNull();
  });

  it("states how a node is doing by free GPUs, idle time, and memory or power to spare", () => {
    expect(nodeOf(rows([FREE, BUSY]), 1800).state).toBe("idle");
    expect(nodeOf(rows([FREE, BUSY]), 1799).state).toBe("available");
    expect(nodeOf(rows([FREE, BUSY]), null).state).toBe("available");
    expect(nodeOf(rows([BUSY, "100, 40779, 81559, 420"])).state).toBe("headroom");
    expect(nodeOf(rows([BUSY, "100, 40780, 81559, 420"])).state).toBe("busy");
    expect(nodeOf(rows([BUSY, "100, 70000, 81559, 249.99, 700"])).state).toBe("headroom");
    expect(nodeOf(rows([BUSY, "100, 70000, 81559, 250.00, 700"])).state).toBe("busy");
    expect(nodeOf(rows(["100, [N/A], [N/A], [N/A]"])).state).toBe("busy");
  });

  it("uses each GPU's own power and memory budget on a mixed workstation", () => {
    const small = "100, 3968, 4096, 75, 80";
    expect(nodeOf(rows([small])).state).toBe("busy");
    expect(nodeOf(rows(["100, 3968, 4096, 75, [N/A]"])).state).toBe("busy");
    expect(nodeOf(rows(["100, 2047, 4096, 75, 80"])).state).toBe("headroom");
    expect(nodeOf(rows(["90, 3968, 4096, 39, 80"])).state).toBe("headroom");
    expect(nodeOf(rows(["90, 3968, 4096, 40, 80"])).state).toBe("busy");
    const mixed = nodeOf(
      rows([small, "0, 511, 4096, 19, 80", "0, 512, 4096, 19, 80", "0, 10, 4096, 20, 80", FREE]),
    );
    expect(mixed.gpus.map((gpu) => gpu.free)).toEqual([false, true, false, false, true]);
    expect(mixed.free).toBe(2);
  });

  it("counts idle time only while a GPU is free, and bounds it and the name", () => {
    expect(nodeOf(rows([BUSY]), 5000).idleSeconds).toBeNull();
    expect(nodeOf(rows([FREE]), 12.9).idleSeconds).toBe(12);
    expect(nodeOf(rows([FREE]), -4).idleSeconds).toBe(0);
    expect(nodeOf(rows([FREE]), Number.POSITIVE_INFINITY).idleSeconds).toBe(10 * 365 * 24 * 3600);
    expect(
      gpuNode({ node: "n".repeat(500), reading: parseNvidiaSmiOutput(""), idleSeconds: null }).node,
    ).toBe("n".repeat(128));
  });
});

describe("failedGpuNode", () => {
  it("is an empty row that says why, with the name and the reason bounded", () => {
    expect(failedGpuNode("h7", "ssh failed (255)")).toEqual({
      node: "h7",
      ok: false,
      free: 0,
      total: 0,
      powerWatts: null,
      idleSeconds: null,
      users: [],
      state: null,
      detail: "ssh failed (255)",
      gpus: [],
    });
    const node = failedGpuNode("é".repeat(100), "y".repeat(5000));
    expect(node.node).toBe("é".repeat(64));
    expect(node.detail).toHaveLength(200);
  });
});
