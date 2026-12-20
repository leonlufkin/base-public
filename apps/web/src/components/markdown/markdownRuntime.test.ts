import { defaultUrlTransform } from "@stream-mdx/core";
import { describe, expect, it } from "vite-plus/test";
import {
  BASE_MARKDOWN_CONTENT_POLICY,
  baseMarkdownSnapshotCacheKey,
  createSnapshotAdmissionQueue,
  type BaseMarkdownRenderConfig,
} from "./markdownRuntime";
import { createBaseMarkdownExtensions, BASE_MARKDOWN_EXTENSION_ID } from "./baseMarkdownExtensions";
import { chatMarkdownMathEngine } from "./MarkdownMath";

function makeConfig(overrides: Partial<BaseMarkdownRenderConfig> = {}): BaseMarkdownRenderConfig {
  return {
    contentPolicy: BASE_MARKDOWN_CONTENT_POLICY,
    features: {
      tables: true,
      math: true,
      html: true,
      footnotes: true,
      callouts: "github-alerts",
      softBreaks: "preserve",
      codeHighlighting: "incremental",
      listIndentation: true,
    },
    mathOptions: { singleDollar: "currency-safe" },
    linkDestinations: { windowsDrivePaths: "preserve" },
    html: { mode: "sanitize" },
    themes: {
      light: {
        name: "custom-light-theme",
        type: "light",
        tokenColors: [{ scope: ["a"], settings: { foreground: "#111" } }],
      } as never,
      dark: {
        name: "custom-dark-theme",
        type: "dark",
        tokenColors: [{ scope: ["b"], settings: { foreground: "#eee" } }],
      } as never,
    },
    highlightEngine: "oniguruma",
    extensionId: BASE_MARKDOWN_EXTENSION_ID,
    engineExtensions: createBaseMarkdownExtensions(),
    urlTransform: defaultUrlTransform,
    animated: false,
    engines: {
      math: chatMarkdownMathEngine,
      mermaid: {} as BaseMarkdownRenderConfig["engines"]["mermaid"],
    },
    ...overrides,
  };
}

describe("createSnapshotAdmissionQueue", () => {
  it("drains high-priority requests ahead of queued low-priority warmup tasks", async () => {
    const queue = createSnapshotAdmissionQueue();
    const order: string[] = [];
    let releaseFirst!: () => void;
    let markFirstStarted!: () => void;
    const firstStarted = new Promise<void>((resolve) => {
      markFirstStarted = resolve;
    });

    const first = queue.enqueue(
      () =>
        new Promise<string>((resolve) => {
          order.push("low-0");
          releaseFirst = () => resolve("low-0");
          markFirstStarted();
        }),
      "low",
      "k-low-0",
    );
    const low1 = queue.enqueue(
      async () => {
        order.push("low-1");
        return "low-1";
      },
      "low",
      "k-low-1",
    );
    const high1 = queue.enqueue(
      async () => {
        order.push("high-1");
        return "high-1";
      },
      "high",
      "k-high-1",
    );

    await firstStarted;
    releaseFirst();
    await expect(Promise.all([first, low1, high1])).resolves.toEqual(["low-0", "low-1", "high-1"]);
    expect(order).toEqual(["low-0", "high-1", "low-1"]);
  });

  it("promotes queued low-priority tasks and demotes unmounted high-priority tasks", async () => {
    const queue = createSnapshotAdmissionQueue();
    const order: string[] = [];
    let releaseFirst!: () => void;
    let markFirstStarted!: () => void;
    const firstStarted = new Promise<void>((resolve) => {
      markFirstStarted = resolve;
    });

    const first = queue.enqueue(
      () =>
        new Promise<void>((resolve) => {
          order.push("running");
          releaseFirst = resolve;
          markFirstStarted();
        }),
      "high",
      "running",
    );
    const demotedHigh = queue.enqueue(
      async () => {
        order.push("demoted-high");
      },
      "high",
      "demoted-high",
    );
    const lowA = queue.enqueue(
      async () => {
        order.push("low-a");
      },
      "low",
      "low-a",
    );
    const promotedLow = queue.enqueue(
      async () => {
        order.push("promoted-low");
      },
      "low",
      "promoted-low",
    );

    expect(queue.demote("demoted-high")).toBe(true);
    expect(queue.promote("promoted-low")).toBe(true);

    await firstStarted;
    releaseFirst();
    await Promise.all([first, demotedHigh, lowA, promotedLow]);
    expect(order).toEqual(["running", "promoted-low", "low-a", "demoted-high"]);
  });

  it("cancels unstarted queued tasks cleanly without blocking subsequent work", async () => {
    const queue = createSnapshotAdmissionQueue();
    const order: string[] = [];
    let releaseFirst!: () => void;
    let markFirstStarted!: () => void;
    const firstStarted = new Promise<void>((resolve) => {
      markFirstStarted = resolve;
    });

    const first = queue.enqueue(
      () =>
        new Promise<void>((resolve) => {
          order.push("running");
          releaseFirst = resolve;
          markFirstStarted();
        }),
      "high",
      "running",
    );
    const cancelledTask = queue.enqueue(
      async () => {
        order.push("should-not-run");
      },
      "low",
      "cancel-me",
    );
    const nextTask = queue.enqueue(
      async () => {
        order.push("after-cancel");
      },
      "low",
      "after-cancel",
    );

    expect(queue.cancel("cancel-me", new Error("aborted"))).toBe(true);
    expect(queue.cancel("running", new Error("too-late"))).toBe(false);
    await expect(cancelledTask).rejects.toThrow("aborted");

    await firstStarted;
    releaseFirst();
    await Promise.all([first, nextTask]);
    expect(order).toEqual(["running", "after-cancel"]);
  });
});

describe("baseMarkdownSnapshotCacheKey", () => {
  it("uses compact theme names instead of serializing full syntax token tables", () => {
    const config = makeConfig();
    const keyA = baseMarkdownSnapshotCacheKey("hello $x$", config);
    const keyB = baseMarkdownSnapshotCacheKey("hello $x$", config);
    const keyC = baseMarkdownSnapshotCacheKey("hello $y$", config);

    expect(keyA).toBe(keyB);
    expect(keyA).not.toBe(keyC);
    expect(keyA).toContain("custom-dark-theme");
    expect(keyA).not.toContain("tokenColors");
  });
});
