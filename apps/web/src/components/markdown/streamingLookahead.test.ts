import { prepareInlineStreamingLookahead, type InlineNode } from "@stream-mdx/core";
import { createInlineEngineWorker } from "@stream-mdx/worker/engine";
import { describe, expect, it } from "vite-plus/test";
import { createBaseMarkdownExtensions } from "./baseMarkdownExtensions";

// While a block streams, stream-mdx scans its tail for unclosed formatting and,
// with anticipation off (Code's setting), shows unclosed content as raw text.
// The scan must treat math and code spans as opaque: a `*` in `$a^*$` or in
// `` `a*b` `` closes nothing, and counting it left finished list items raw.
function prepared(content: string) {
  return prepareInlineStreamingLookahead(content, { math: true, context: { provisional: true } })
    .prepared.kind;
}

async function streamFinalInlineNodes(
  text: string,
  chunkSize: number,
): Promise<Map<string, readonly InlineNode[]>> {
  const worker = createInlineEngineWorker({ extensions: createBaseMarkdownExtensions() });
  const send = (message: unknown) => {
    // oxlint-disable-next-line unicorn/require-post-message-target-origin -- Worker.postMessage takes no targetOrigin
    worker.postMessage(message);
  };
  let resolveInit: (() => void) | undefined;
  let resolveFinalize: (() => void) | undefined;
  const initDone = new Promise<void>((resolve) => {
    resolveInit = resolve;
  });
  const finalizeDone = new Promise<void>((resolve) => {
    resolveFinalize = resolve;
  });
  const lastInlineByNode = new Map<string, readonly InlineNode[]>();
  const recordNode = (node: unknown) => {
    if (!node || typeof node !== "object") return;
    const candidate = node as {
      id?: string;
      props?: { inline?: readonly InlineNode[] };
      children?: readonly unknown[];
    };
    if (typeof candidate.id === "string" && Array.isArray(candidate.props?.inline)) {
      lastInlineByNode.set(candidate.id, candidate.props.inline);
    }
    if (Array.isArray(candidate.children)) {
      for (const child of candidate.children) recordNode(child);
    }
  };
  worker.addEventListener("message", (event: MessageEvent) => {
    const data = event.data as {
      type?: string;
      patches?: ReadonlyArray<{
        op?: string;
        at?: { nodeId?: string };
        props?: { inline?: readonly InlineNode[] };
        node?: unknown;
      }>;
    };
    if (data.type === "INITIALIZED") resolveInit?.();
    if (data.type === "FINALIZED") resolveFinalize?.();
    if (data.type === "PATCH" && Array.isArray(data.patches)) {
      for (const patch of data.patches) {
        if (
          patch.op === "setProps" &&
          typeof patch.at?.nodeId === "string" &&
          Array.isArray(patch.props?.inline)
        ) {
          lastInlineByNode.set(patch.at.nodeId, patch.props.inline);
        }
        if (patch.node) recordNode(patch.node);
      }
    }
  });
  send({
    type: "INIT",
    schemaVersion: "2.0",
    initialContent: "",
    prewarmLangs: [],
    docPlugins: {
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
    syntax: {
      contractVersion: 1,
      inline: [
        {
          name: "skill",
          pattern: {
            source: "(?<![\\p{L}\\p{N}_])\\$(test-t3-app)(?![\\p{L}\\p{N}_-])",
            flags: "u",
          },
          trigger: "$",
          before: "Math",
          attrs: { name: 1 },
        },
      ],
    },
  });
  await initDone;
  for (let offset = 0; offset < text.length; offset += chunkSize) {
    send({ type: "APPEND", text: text.slice(offset, offset + chunkSize) });
    await Promise.resolve();
  }
  send({ type: "FINALIZE" });
  await finalizeDone;
  return lastInlineByNode;
}

describe("streaming inline lookahead", () => {
  it.each([
    "**Degenerate Reduction**: If removing the sketch $P_b(a^*)$ leaves performance within $1\\text{pp}$ of a teacher.",
    "**State-Occupancy Mismatch ($\\rho_{\\pi^*} \\neq \\rho_b$):** histories come from $\\rho_{\\pi^*}$.",
    "Partition all turns $(h_t, a^*_t)$ into **Entailed Turns**.",
    "Display $$x^* = \\arg\\max_x f(x)$$ then **bold**.",
    "Run `glob **/*.ts` and keep **bold**.",
    "Costs $5 and $10 with **bold**.",
    "Escaped dollar $a \\$ b^*$ then *em*.",
    "Inline paren math \\(V^*\\) and **bold**.",
    "Display bracket math \\[x^* = \\arg\\max_x f(x)\\] then **bold**.",
    "Escaped backslash \\\\(not math) then *em*.",
    "**Tests / Lint / Typecheck**: All 7 council test files passed (`113/113` tests, including new tests for single-pass lifecycle and all 6 presets in [packages/shared/src/council.test.ts](/Users/alice/src/base/packages/shared/src/council.test.ts), [apps/server/src/council/CouncilService.test.ts](/Users/alice/src/base/apps/server/src/council/CouncilService.test.ts), and [apps/web/src/components/chat/CouncilComposerControl.test.ts](/Users/alice/src/base/apps/web/src/components/chat/CouncilComposerControl.test.ts)); `vp lint` clean (`0` errors / `0` warnings); zero TypeScript errors/warnings in any touched file.",
  ])("parses finished content with delimiters inside math or code: %s", (content) => {
    expect(prepared(content)).toBe("parse");
  });

  it.each([
    "**Degenerate Reduction",
    "The sketch $P_b(a^*",
    "Run `glob **/*.ts",
    "Display $$x^* = ",
    "The sketch \\(P_b(a^*",
    "Display \\[\nx^* = ",
  ])("keeps unfinished formatting raw: %s", (content) => {
    expect(prepared(content)).toBe("raw");
  });
});

describe("streaming native container finalization with syntax rules", () => {
  it("finalizes completed list items with literal delimiters or lengths past the scan budget", async () => {
    const huge = `- **Huge** ${"a ".repeat(4500)}\`code\`\n- **bold** with 2 * 3\n- last item`;
    const inlineByNode = await streamFinalInlineNodes(huge, 400);
    const items = [...inlineByNode.entries()].filter(([id]) => id.includes("::item:"));

    expect(items).toHaveLength(3);
    expect(items[0]?.[1]?.[0]).toEqual({
      kind: "strong",
      children: [{ kind: "text", text: "Huge" }],
    });
    expect(items[0]?.[1]?.at(-1)).toEqual({ kind: "code", text: "code" });
    expect(items[1]?.[1]).toEqual([
      { kind: "strong", children: [{ kind: "text", text: "bold" }] },
      { kind: "text", text: " with 2 * 3" },
    ]);
  });

  it("finalizes completed paragraphs inside streaming blockquotes", async () => {
    const inlineByNode = await streamFinalInlineNodes(
      "> **bold** with 2 * 3\n>\n> second paragraph",
      10,
    );
    const paragraphs = [...inlineByNode.entries()].filter(([id]) => id.includes("::paragraph:"));

    expect(paragraphs).toHaveLength(2);
    expect(paragraphs[0]?.[1]).toEqual([
      { kind: "strong", children: [{ kind: "text", text: "bold" }] },
      { kind: "text", text: " with 2 * 3" },
    ]);
  });
});
