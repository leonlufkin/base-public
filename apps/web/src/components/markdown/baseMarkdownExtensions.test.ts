import type { InlineNode } from "@stream-mdx/core";
import { createMarkdownSnapshotCompiler } from "@stream-mdx/worker/direct";
import { describe, expect, it } from "vite-plus/test";

import { createBaseMarkdownExtensions } from "./baseMarkdownExtensions.ts";

const compiler = createMarkdownSnapshotCompiler({
  extensionId: "base-markdown-extensions-test",
  extensions: createBaseMarkdownExtensions(),
});

const compileInit = { contentPolicy: "markdown" as const };

function isInlineNode(value: unknown): value is InlineNode {
  return (
    typeof value === "object" && value !== null && "kind" in value && typeof value.kind === "string"
  );
}

function inlineText(nodes: readonly InlineNode[]): string {
  return nodes.map((node) => ("text" in node ? node.text : "")).join("");
}

async function linksIn(markdown: string): Promise<Array<{ href: string; text: string }>> {
  const { blocks } = await compiler.compile({ text: markdown, finalize: true, init: compileInit });
  const links: Array<{ href: string; text: string }> = [];
  const visit = (node: InlineNode): void => {
    if (node.kind === "link")
      links.push({ href: node.href ?? "", text: inlineText(node.children) });
    if ("children" in node && Array.isArray(node.children)) {
      for (const child of node.children) if (isInlineNode(child)) visit(child);
    }
  };
  for (const block of blocks) {
    const inline: unknown = block.payload.inline;
    if (Array.isArray(inline)) for (const node of inline) if (isInlineNode(node)) visit(node);
  }
  return links;
}

describe("bare URL autolinks", () => {
  it("links URLs on single-label hosts, which GFM autolinking skips", async () => {
    expect(
      await linksIn(
        "Pick: http://localhost:3166/dev/proto-trace-viewer?variant=raw-transcript\n\nTailnet: https://base-dev-host:8080/",
      ),
    ).toEqual([
      {
        href: "http://localhost:3166/dev/proto-trace-viewer?variant=raw-transcript",
        text: "http://localhost:3166/dev/proto-trace-viewer?variant=raw-transcript",
      },
      { href: "https://base-dev-host:8080/", text: "https://base-dev-host:8080/" },
    ]);
  });

  it("leaves trailing sentence punctuation and wrapping parentheses out of the link", async () => {
    expect(
      await linksIn("Open http://localhost:3167/dev/x?variant=iris. (see http://localhost:3000)"),
    ).toEqual([
      {
        href: "http://localhost:3167/dev/x?variant=iris",
        text: "http://localhost:3167/dev/x?variant=iris",
      },
      { href: "http://localhost:3000", text: "http://localhost:3000" },
    ]);
  });

  it("keeps dotted hosts whole and ignores URLs glued to a word", async () => {
    expect(await linksIn("http://example.com/x and foohttp://localhost:1/y")).toEqual([
      { href: "http://example.com/x", text: "http://example.com/x" },
    ]);
  });
});

describe("file links with spaces in the path", () => {
  it("links path destinations with spaces as their angle-bracket form would", async () => {
    const dir = "/Users/k/infiller";
    const links = await linksIn(
      `See [Amortized Infilling.md:7](${dir}/Amortized Infilling.md:7) and [Traces (1).md](${dir}/Distillation with Traces (1).md).`,
    );
    expect(links).toEqual(
      await linksIn(
        `See [Amortized Infilling.md:7](<${dir}/Amortized Infilling.md:7>) and [Traces (1).md](<${dir}/Distillation with Traces (1).md>).`,
      ),
    );
    expect(links.map((link) => link.text)).toEqual(["Amortized Infilling.md:7", "Traces (1).md"]);
  });

  it("keeps formatting in the label and links relative and home paths", async () => {
    expect(
      await linksIn("[**the** `plan`](./docs/my plan.md) or [notes](~/My Notes/today.md)"),
    ).toEqual(
      await linksIn("[**the** `plan`](<./docs/my plan.md>) or [notes](<~/My Notes/today.md>)"),
    );
  });

  it("recovers links whose angle-bracketed path is missing its closing > without triggering component-tag fallback", async () => {
    const dir =
      "/Users/alice/Library/Mobile Documents/com~apple~CloudDocs/Projects/demo/experiments/slurm";
    const markdown =
      `Checking job \`2582053\` automatically, then launching ` +
      `[run_train.slurm](<${dir}/run_train.slurm) and [run_eval.slurm](<${dir}/run_eval.slurm).`;
    const { blocks } = await compiler.compile({
      text: markdown,
      finalize: true,
      init: compileInit,
    });
    expect(blocks[0]?.payload.meta?.htmlOwnership).toBeUndefined();
    expect(await linksIn(markdown)).toEqual(
      await linksIn(
        `Checking job \`2582053\` automatically, then launching ` +
          `[run_train.slurm](<${dir}/run_train.slurm>) and [run_eval.slurm](<${dir}/run_eval.slurm>).`,
      ),
    );
  });

  it("recovers unclosed angle-bracketed paths alongside inline HTML and balanced links", async () => {
    const markdown =
      "Note: <em>important</em> [first.slurm](</Users/me/Mobile Documents/first.slurm) and [second.slurm](</Users/me/Mobile Documents/second.slurm>) and [third.slurm](/Users/me/Mobile Documents/third.slurm>) and [fourth.slurm](</Users/me/fourth.slurm).";
    expect(await linksIn(markdown)).toEqual([
      { href: "/Users/me/Mobile%20Documents/first.slurm", text: "first.slurm" },
      { href: "/Users/me/Mobile%20Documents/second.slurm", text: "second.slurm" },
      { href: "/Users/me/Mobile%20Documents/third.slurm", text: "third.slurm" },
      { href: "/Users/me/fourth.slurm", text: "fourth.slurm" },
    ]);
  });

  it("leaves destinations that are not paths, or that carry a title, to CommonMark", async () => {
    expect(await linksIn('[a](not a path) [b](/x y "title") [c](/x y [d](<1)')).toEqual([]);
  });
});
