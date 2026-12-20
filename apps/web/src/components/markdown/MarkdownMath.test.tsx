// @vitest-environment jsdom

import { EnvironmentId, type AuthEnvironmentScope } from "@t3tools/contracts";
import { act, type ComponentProps, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import katex from "katex";
import { describe, expect, it, vi } from "vite-plus/test";
import { clearKatexRenderCacheForTests } from "./MarkdownMath";

vi.mock("@effect/atom-react", () => ({ useAtomValue: () => null }));
vi.mock("../../hooks/useTheme", () => ({ useTheme: () => ({ resolvedTheme: "dark" }) }));
vi.mock("../../hooks/useSettings", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../hooks/useSettings")>();
  const settings = actual.getClientSettings();
  return {
    ...actual,
    useClientSettings: (select?: (value: typeof settings) => unknown) =>
      select ? select(settings) : settings,
  };
});
vi.mock("../ui/tooltip", async () => {
  const { cloneElement, isValidElement } = await import("react");
  return {
    Tooltip: ({ children }: { children: ReactNode }) => <>{children}</>,
    TooltipTrigger({
      render,
      children,
    }: ComponentProps<typeof import("../ui/tooltip").TooltipTrigger>) {
      if (!isValidElement(render)) return <>{children}</>;
      return children === undefined ? render : cloneElement(render, undefined, children);
    },
    TooltipPopup: () => null,
  };
});
vi.mock("../../state/use-atom-query-runner", () => ({ useAtomQueryRunner: () => vi.fn() }));
vi.mock("../../state/use-atom-command", () => ({ useAtomCommand: () => vi.fn() }));
vi.mock("../../state/session", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../state/session")>();
  const { AuthStandardClientScopes } = await import("@t3tools/contracts");
  const grantedScopes = new Set<AuthEnvironmentScope>(AuthStandardClientScopes);
  const hasScope = (environmentId: EnvironmentId | null, scope: AuthEnvironmentScope) =>
    environmentId !== null && grantedScopes.has(scope);
  return {
    ...actual,
    useEnvironmentScope: hasScope,
    readEnvironmentScope: hasScope,
    usePreparedConnection: () => ({ _tag: "Loading" }),
  };
});
vi.mock("../../state/entities", () => ({
  readThreadShell: () => null,
  readThreadProjection: () => undefined,
  useThreadProjection: () => undefined,
  useProjects: () => [],
  useServerConfigs: () => new Map(),
}));
vi.mock("../../remoteOpen", () => ({
  useRemoteOpenResolution: () => ({ state: { mode: "local-exec" }, isResolved: true }),
}));
vi.mock("../../editorPreferences", () => ({
  useOpenInPreferredEditor: () => vi.fn(),
  usePreferredEditor: () => [null, vi.fn()],
}));
vi.mock("~/lib/openPullRequestLink", () => ({
  findProjectOnChangeRequestHost: () => undefined,
  parseChangeRequestUrl: () => null,
  resolvePullRequestPreviewTarget: () => null,
  useOpenChangeRequestLink: () => vi.fn(),
}));

import ChatMarkdown from "../ChatMarkdown";

interface MountedMarkdown {
  readonly container: HTMLDivElement;
  readonly root: Root;
  readonly unmount: () => Promise<void>;
}

async function renderMarkdown(element: ReactNode, readyText: string): Promise<MountedMarkdown> {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => root.render(element));
  await vi.waitFor(() => {
    expect(container.textContent).toContain(readyText);
    expect(container.querySelector("[data-markdown-pending]")).toBeNull();
  });
  return {
    container,
    root,
    unmount: async () => {
      await act(async () => root.unmount());
      container.remove();
    },
  };
}

describe("MarkdownMath mixed-paragraph, footnote, callout, and error rendering", () => {
  it.each([false, true])(
    "renders custom macros and links inside paragraphs with adjacent display math (streaming=%s)",
    async (isStreaming) => {
      const mathMacros = {
        "\\VV": "\\mathcal{V}",
        "\\E": "\\mathbb{E}",
        "\\Sfar": "\\bm{S}_{\\mathrm{far}}",
      };
      const text = [
        "Start from [rg_results.tex](/tmp/project/rg_results.tex) splitting $\\VV$ into $\\{\\bm{X}_t\\}$ and $\\VV \\setminus \\{\\bm{X}_t\\}$:",
        "$$\\hat{\\bm{D}}_t = \\E[\\Sfar \\mid \\VV]$$",
        "where $\\VV$ is the vocabulary.",
      ].join("\n");

      const mounted = await renderMarkdown(
        <ChatMarkdown
          cwd="/tmp/project"
          environmentId={EnvironmentId.make("env-math-mixed")}
          isStreaming={isStreaming}
          mathMacros={mathMacros}
          text={text}
        />,
        "is the vocabulary.",
      );
      try {
        expect(mounted.container.querySelectorAll(".chat-markdown-math-source")).toHaveLength(0);
        expect(mounted.container.querySelectorAll(".katex-error")).toHaveLength(0);
        expect(mounted.container.innerHTML).not.toContain("#cc0000");
        expect(mounted.container.querySelectorAll(".chat-markdown-katex-output")).toHaveLength(5);
        expect(mounted.container.querySelector('math[display="block"]')).not.toBeNull();
        expect(mounted.container.querySelector("a.chat-markdown-file-link")?.textContent).toBe(
          "rg_results.tex",
        );
      } finally {
        await mounted.unmount();
      }
    },
  );

  it.each([false, true])(
    "re-renders custom macros inside adjacent display-math paragraphs when mathMacros arrives asynchronously (streaming=%s)",
    async (isStreaming) => {
      const text = ["Split $\\VV$:", "$$\\E[\\VV]$$", "end."].join("\n");
      const mounted = await renderMarkdown(
        <ChatMarkdown cwd="/tmp/project" isStreaming={isStreaming} mathMacros={{}} text={text} />,
        "end.",
      );
      try {
        expect(mounted.container.innerHTML).toContain("#cc0000");

        await act(async () => {
          mounted.root.render(
            <ChatMarkdown
              cwd="/tmp/project"
              isStreaming={isStreaming}
              mathMacros={{ "\\VV": "\\mathcal{V}", "\\E": "\\mathbb{E}" }}
              text={text}
            />,
          );
        });

        await vi.waitFor(() => {
          expect(mounted.container.querySelectorAll(".chat-markdown-math-source")).toHaveLength(0);
          expect(mounted.container.querySelectorAll(".katex-error")).toHaveLength(0);
          expect(mounted.container.innerHTML).not.toContain("#cc0000");
          expect(mounted.container.querySelectorAll(".chat-markdown-katex-output")).toHaveLength(2);
        });
      } finally {
        await mounted.unmount();
      }
    },
  );

  it.each([false, true])(
    "renders custom macros inside paragraphs with mixed inline HTML (streaming=%s)",
    async (isStreaming) => {
      const mathMacros = {
        "\\VV": "\\mathcal{V}",
      };
      const text = "Split <span>the vocabulary</span> $\\VV$ cleanly.";

      const mounted = await renderMarkdown(
        <ChatMarkdown
          cwd="/tmp/project"
          isStreaming={isStreaming}
          mathMacros={mathMacros}
          text={text}
        />,
        "cleanly.",
      );
      try {
        expect(mounted.container.querySelectorAll(".chat-markdown-math-source")).toHaveLength(0);
        expect(mounted.container.querySelectorAll(".katex-error")).toHaveLength(0);
        expect(mounted.container.innerHTML).not.toContain("#cc0000");
        expect(mounted.container.querySelectorAll(".chat-markdown-katex-output")).toHaveLength(1);
      } finally {
        await mounted.unmount();
      }
    },
  );

  it.each([false, true])(
    "renders custom macros inside footnotes and callouts (streaming=%s)",
    async (isStreaming) => {
      const mathMacros = {
        "\\VV": "\\mathcal{V}",
        "\\1": "\\mathbb{1}",
      };
      const text = [
        "> [!NOTE]",
        "> Indicator $\\1_{\\VV}$ inside callout.",
        "",
        "See note[^1].",
        "",
        "[^1]: Vocabulary $\\VV$ in footnote.",
      ].join("\n");

      const mounted = await renderMarkdown(
        <ChatMarkdown
          cwd="/tmp/project"
          isStreaming={isStreaming}
          mathMacros={mathMacros}
          text={text}
        />,
        "inside callout.",
      );
      try {
        if (isStreaming) {
          // Footnotes are finalized at stream EOF; close the stream to verify the streaming host renders them with registry presentations.
          await act(async () => {
            mounted.root.render(
              <ChatMarkdown
                cwd="/tmp/project"
                isStreaming={false}
                mathMacros={mathMacros}
                text={text}
              />,
            );
          });
        }
        await vi.waitFor(() => {
          expect(mounted.container.textContent).toContain("in footnote.");
          expect(mounted.container.querySelectorAll(".chat-markdown-math-source")).toHaveLength(0);
          expect(mounted.container.querySelectorAll(".katex-error")).toHaveLength(0);
          expect(mounted.container.innerHTML).not.toContain("#cc0000");
          expect(mounted.container.querySelectorAll(".chat-markdown-katex-output")).toHaveLength(2);
        });
      } finally {
        await mounted.unmount();
      }
    },
  );

  it.each([false, true])(
    "falls back to chat-markdown-math-source on KaTeX parse errors (streaming=%s)",
    async (isStreaming) => {
      const mounted = await renderMarkdown(
        <ChatMarkdown
          cwd="/tmp/project"
          isStreaming={isStreaming}
          text={"Broken math $\\frac{1}$ done."}
        />,
        "done.",
      );
      try {
        const fallback = mounted.container.querySelector(".chat-markdown-math-source");
        expect(fallback).not.toBeNull();
        expect(fallback?.textContent).toBe("\\(\\frac{1}\\)");
        expect(mounted.container.querySelectorAll(".katex-error")).toHaveLength(0);
      } finally {
        await mounted.unmount();
      }
    },
  );

  it("reuses cached KaTeX HTML across remounts and equivalent macro maps", async () => {
    clearKatexRenderCacheForTests();
    const renderSpy = vi.spyOn(katex, "renderToString");
    try {
      const first = await renderMarkdown(
        <ChatMarkdown
          cwd="/tmp/project"
          isStreaming={false}
          mathMacros={{ "\\RG": "\\mathcal{R}" }}
          text={"Fixed point $\\RG(g^*) = g^*$ ready."}
        />,
        "ready.",
      );
      await first.unmount();
      expect(renderSpy).toHaveBeenCalledTimes(1);

      const second = await renderMarkdown(
        <ChatMarkdown
          cwd="/tmp/project"
          isStreaming={false}
          mathMacros={{ "\\RG": "\\mathcal{R}" }}
          text={"Fixed point $\\RG(g^*) = g^*$ ready."}
        />,
        "ready.",
      );
      try {
        expect(second.container.querySelectorAll(".chat-markdown-katex-output")).toHaveLength(1);
        expect(renderSpy).toHaveBeenCalledTimes(1);
      } finally {
        await second.unmount();
      }

      const differentMacros = await renderMarkdown(
        <ChatMarkdown
          cwd="/tmp/project"
          isStreaming={false}
          mathMacros={{ "\\RG": "\\mathcal{T}" }}
          text={"Fixed point $\\RG(g^*) = g^*$ ready."}
        />,
        "ready.",
      );
      try {
        expect(renderSpy).toHaveBeenCalledTimes(2);
      } finally {
        await differentMacros.unmount();
      }
    } finally {
      renderSpy.mockRestore();
    }
  });
});
