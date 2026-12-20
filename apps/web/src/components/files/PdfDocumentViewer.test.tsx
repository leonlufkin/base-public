// @vitest-environment jsdom

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

const { getDocumentMock, themeState } = vi.hoisted(() => ({
  getDocumentMock: vi.fn(),
  themeState: { resolvedTheme: "dark" as "light" | "dark" },
}));

vi.mock("~/hooks/useTheme", () => ({
  useTheme: () => ({
    resolvedTheme: themeState.resolvedTheme,
  }),
}));

vi.mock("pdfjs-dist/build/pdf.worker.min.mjs?url", () => ({
  default: "/assets/pdf.worker.min.mjs",
}));

vi.mock("pdfjs-dist", () => {
  class MockRenderingCancelledException extends Error {
    constructor() {
      super("Cancelled");
    }
  }
  class MockPasswordException extends Error {
    readonly code: number;
    constructor(message: string, code: number) {
      super(message);
      this.code = code;
    }
  }
  class MockTextLayer {
    private readonly container: HTMLElement;
    private readonly textContentSource: {
      readonly items: ReadonlyArray<{ readonly str?: string }>;
    };
    constructor(params: {
      readonly container: HTMLElement;
      readonly textContentSource: { readonly items: ReadonlyArray<{ readonly str?: string }> };
    }) {
      this.container = params.container;
      this.textContentSource = params.textContentSource;
    }
    async render() {
      for (const item of this.textContentSource.items) {
        if (!item.str) continue;
        const span = document.createElement("span");
        span.textContent = item.str;
        this.container.appendChild(span);
      }
    }
    cancel() {}
  }

  return {
    GlobalWorkerOptions: { workerSrc: "" },
    PasswordException: MockPasswordException,
    PasswordResponses: { NEED_PASSWORD: 1, INCORRECT_PASSWORD: 2 },
    RenderingCancelledException: MockRenderingCancelledException,
    TextLayer: MockTextLayer,
    getDocument: getDocumentMock,
  };
});

import PdfDocumentViewer from "./PdfDocumentViewer";
import { usePdfViewStateStore } from "./pdfViewStateStore";

function makeMockPdf(pages: ReadonlyArray<string>, outline: ReadonlyArray<unknown> = []) {
  const destroy = vi.fn(async () => undefined);
  const proxy = {
    numPages: pages.length,
    getPage: vi.fn(async (pageNumber: number) => ({
      rotate: 0,
      getViewport: ({ scale }: { readonly scale: number }) => ({
        width: 612 * scale,
        height: 792 * scale,
        scale,
        convertToViewportPoint: (x: number, y: number) => [x * scale, y * scale],
      }),
      render: () => ({
        promise: Promise.resolve(),
        cancel: () => undefined,
      }),
      getTextContent: async () => ({
        items: [{ str: pages[pageNumber - 1] ?? "" }],
      }),
      getAnnotations: async () => [],
      cleanup: () => true,
    })),
    getOutline: async () => outline,
    getDestination: async () => null,
    getPageIndex: async () => 0,
  };
  return { promise: Promise.resolve(proxy), destroy };
}

describe("PdfDocumentViewer", () => {
  let root: Root;
  let container: HTMLDivElement;

  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    window.localStorage.clear();
    usePdfViewStateStore.setState({ byKey: {} });
    themeState.resolvedTheme = "dark";
    getDocumentMock.mockReset();
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(null, {
            status: 200,
            headers: { etag: 'W/"default-1"', "content-length": "100" },
          }),
      ),
    );

    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
      drawImage: vi.fn(),
    } as never);
    Element.prototype.scrollIntoView = vi.fn();

    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    vi.useRealTimers();
    await act(() => root.unmount());
    container.remove();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("defaults to dark ink pages in dark mode and lets the user toggle back to original paper", async () => {
    getDocumentMock.mockReturnValue(makeMockPdf(["Hello dark PDF", "Second page"]));

    await act(async () => {
      root.render(<PdfDocumentViewer src="https://env.test/spec.pdf" title="spec.pdf" />);
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    const viewer = container.querySelector<HTMLElement>("[data-pdf-viewer='true']");
    expect(viewer?.dataset.pdfDark).toBe("true");
    expect(container.querySelectorAll("[data-pdf-slot='page']")).toHaveLength(2);

    const toggleButton = container.querySelector<HTMLButtonElement>(
      "button[aria-label='Switch to original paper (light pages)']",
    );
    expect(toggleButton).not.toBeNull();

    await act(async () => {
      toggleButton!.click();
    });
    expect(viewer?.dataset.pdfDark).toBe("false");

    const backToDark = container.querySelector<HTMLButtonElement>(
      "button[aria-label='Switch to dark ink pages']",
    );
    expect(backToDark).not.toBeNull();
  });

  it("matches painted dark class from appearance runtime even if resolvedTheme lags", async () => {
    themeState.resolvedTheme = "light";
    document.documentElement.classList.add("dark");
    try {
      getDocumentMock.mockReturnValue(makeMockPdf(["Painted dark"]));

      await act(async () => {
        root.render(<PdfDocumentViewer src="https://env.test/painted.pdf" title="painted.pdf" />);
      });
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });

      const viewer = container.querySelector<HTMLElement>("[data-pdf-viewer='true']");
      expect(viewer?.dataset.pdfDark).toBe("true");
    } finally {
      document.documentElement.classList.remove("dark");
    }
  });

  it("opens the navigation rail with pages and outline tabs", async () => {
    getDocumentMock.mockReturnValue(
      makeMockPdf(["Chapter 1", "Chapter 2"], [{ title: "Introduction", dest: [0], items: [] }]),
    );

    await act(async () => {
      root.render(<PdfDocumentViewer src="https://env.test/book.pdf" title="book.pdf" />);
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    const railToggle = container.querySelector<HTMLButtonElement>(
      "button[aria-label='Show pages & outline']",
    );
    expect(railToggle).not.toBeNull();

    await act(async () => {
      railToggle!.click();
    });

    expect(container.querySelector("aside[aria-label='Document navigation']")).not.toBeNull();
    const outlineTab = Array.from(container.querySelectorAll("button")).find(
      (btn) => btn.textContent === "Outline",
    );
    expect(outlineTab).toBeDefined();

    await act(async () => {
      outlineTab!.click();
    });
    expect(container.textContent).toContain("Introduction");
  });

  it("loads PDF bytes via custom loadData and notifies onNotPdf for HTML fallbacks", async () => {
    const sampleBytes = new TextEncoder().encode("%PDF-1.7");
    getDocumentMock.mockReturnValue(makeMockPdf(["Fetched via desktop session"]));
    const loadData = vi.fn(async () => ({ kind: "pdf" as const, data: sampleBytes }));

    await act(async () => {
      root.render(
        <PdfDocumentViewer
          src="https://host.example.ts.net/reports/ablation.pdf"
          title="ablation.pdf"
          loadData={loadData}
        />,
      );
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(loadData).toHaveBeenCalledTimes(1);
    expect(getDocumentMock).toHaveBeenCalledWith(expect.objectContaining({ data: sampleBytes }));

    const onNotPdf = vi.fn();
    const htmlFallbackLoader = vi.fn(async () => ({ kind: "not-pdf" as const }));
    await act(async () => {
      root.render(
        <PdfDocumentViewer
          src="https://protected.example.com/login.pdf"
          title="login.pdf"
          loadData={htmlFallbackLoader}
          onNotPdf={onNotPdf}
        />,
      );
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(onNotPdf).toHaveBeenCalledTimes(1);
  });

  it("skips reloading on refreshToken bumps when ETag is unchanged and reloads in-place when ETag changes", async () => {
    vi.useFakeTimers();
    let currentEtag = 'W/"100-1000"';
    const fetchMock = vi.fn(
      async () =>
        new Response(null, {
          status: 200,
          headers: { etag: currentEtag, "content-length": "100" },
        }),
    );
    vi.stubGlobal("fetch", fetchMock);

    getDocumentMock
      .mockReturnValueOnce(makeMockPdf(["Version 1"]))
      .mockReturnValueOnce(makeMockPdf(["Version 2"]));

    await act(async () => {
      root.render(
        <PdfDocumentViewer
          src="https://env.test/paper.pdf"
          documentKey="workspace:env-1:paper.pdf"
          threadKey="env-1:thread-A"
          refreshToken="mut-1"
          title="paper.pdf"
        />,
      );
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(getDocumentMock).toHaveBeenCalledTimes(1);
    const initialPageNode = container.querySelector("[data-pdf-slot='page']");
    expect(initialPageNode).not.toBeNull();

    // Agent runs a command or edits another file: refreshToken bumps, ETag stays the same.
    await act(async () => {
      root.render(
        <PdfDocumentViewer
          src="https://env.test/paper.pdf"
          documentKey="workspace:env-1:paper.pdf"
          threadKey="env-1:thread-A"
          refreshToken="mut-2"
          title="paper.pdf"
        />,
      );
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(350);
    });

    expect(getDocumentMock).toHaveBeenCalledTimes(1);
    expect(container.querySelector("[data-pdf-slot='page']")).toBe(initialPageNode);

    // PDF is genuinely recompiled on disk: ETag changes.
    currentEtag = 'W/"104-2000"';
    await act(async () => {
      root.render(
        <PdfDocumentViewer
          src="https://env.test/paper.pdf"
          documentKey="workspace:env-1:paper.pdf"
          threadKey="env-1:thread-A"
          refreshToken="mut-3"
          title="paper.pdf"
        />,
      );
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(350);
    });

    expect(getDocumentMock).toHaveBeenCalledTimes(2);
    // Page node stays mounted in-place (double-buffered) so the viewer never blanks out.
    expect(container.querySelector("[data-pdf-slot='page']")).toBe(initialPageNode);
  });

  it("restores scroll position per thread when leaving a thread and coming back", async () => {
    getDocumentMock.mockImplementation(() => makeMockPdf(["Page 1", "Page 2", "Page 3"]));

    await act(async () => {
      root.render(
        <PdfDocumentViewer
          src="https://env.test/report.pdf"
          documentKey="workspace:env-1:report.pdf"
          threadKey="env-1:thread-A"
          title="report.pdf"
        />,
      );
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    const viewportA = container.querySelector<HTMLElement>("[data-pdf-viewport='true']");
    expect(viewportA).not.toBeNull();
    Object.defineProperty(viewportA!, "scrollHeight", { value: 2400, configurable: true });
    Object.defineProperty(viewportA!, "clientHeight", { value: 600, configurable: true });
    await act(async () => {
      viewportA!.scrollTop = 920;
      viewportA!.dispatchEvent(new Event("scroll"));
    });

    // Leave thread A (unmount viewer).
    await act(async () => {
      root.render(<div />);
    });

    // Open same PDF in thread B: should NOT inherit thread A's scroll position.
    await act(async () => {
      root.render(
        <PdfDocumentViewer
          src="https://env.test/report.pdf"
          documentKey="workspace:env-1:report.pdf"
          threadKey="env-1:thread-B"
          title="report.pdf"
        />,
      );
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    const viewportB = container.querySelector<HTMLElement>("[data-pdf-viewport='true']");
    expect(viewportB?.scrollTop).toBe(0);

    // Return to thread A: scrollTop 920 is restored.
    await act(async () => {
      root.render(
        <PdfDocumentViewer
          src="https://env.test/report.pdf"
          documentKey="workspace:env-1:report.pdf"
          threadKey="env-1:thread-A"
          title="report.pdf"
        />,
      );
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    const viewportAReturn = container.querySelector<HTMLElement>("[data-pdf-viewport='true']");
    expect(viewportAReturn?.scrollTop).toBe(920);
  });

  it("keeps PDF loaded and already-rendered pages intact across active hide/reveal toggles", async () => {
    const renderCallsByPage = new Map<number, number>();
    const proxy = {
      numPages: 2,
      getPage: vi.fn(async (pageNumber: number) => ({
        rotate: 0,
        getViewport: ({ scale }: { readonly scale: number }) => ({
          width: 612 * scale,
          height: 792 * scale,
          scale,
          convertToViewportPoint: (x: number, y: number) => [x * scale, y * scale],
        }),
        render: () => {
          renderCallsByPage.set(pageNumber, (renderCallsByPage.get(pageNumber) ?? 0) + 1);
          return {
            promise: Promise.resolve(),
            cancel: () => undefined,
          };
        },
        getTextContent: async () => ({
          items: [{ str: `Page ${pageNumber}` }],
        }),
        getAnnotations: async () => [],
        cleanup: () => true,
      })),
      getOutline: async () => [],
      getDestination: async () => null,
      getPageIndex: async () => 0,
    };
    getDocumentMock.mockReturnValue({
      promise: Promise.resolve(proxy),
      destroy: vi.fn(async () => undefined),
    });

    await act(async () => {
      root.render(
        <PdfDocumentViewer
          src="https://env.test/theory.pdf"
          documentKey="workspace:env-1:theory.pdf"
          threadKey="env-1:thread-A"
          title="theory.pdf"
          active={true}
        />,
      );
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(getDocumentMock).toHaveBeenCalledTimes(1);
    expect(renderCallsByPage.get(1)).toBe(1);
    expect(renderCallsByPage.get(2)).toBe(1);

    // Hide the panel / switch to another tab (active = false).
    await act(async () => {
      root.render(
        <PdfDocumentViewer
          src="https://env.test/theory.pdf"
          documentKey="workspace:env-1:theory.pdf"
          threadKey="env-1:thread-A"
          title="theory.pdf"
          active={false}
        />,
      );
    });

    // Reveal again (active = true): neither PDF loading nor page rendering should repeat.
    await act(async () => {
      root.render(
        <PdfDocumentViewer
          src="https://env.test/theory.pdf"
          documentKey="workspace:env-1:theory.pdf"
          threadKey="env-1:thread-A"
          title="theory.pdf"
          active={true}
        />,
      );
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(getDocumentMock).toHaveBeenCalledTimes(1);
    expect(renderCallsByPage.get(1)).toBe(1);
    expect(renderCallsByPage.get(2)).toBe(1);
  });

  it("defers HEAD refresh probes while inactive and checks once when revealed", async () => {
    vi.useFakeTimers();
    let currentEtag = 'W/"100-1000"';
    const fetchMock = vi.fn(
      async () =>
        new Response(null, {
          status: 200,
          headers: { etag: currentEtag, "content-length": "100" },
        }),
    );
    vi.stubGlobal("fetch", fetchMock);
    getDocumentMock
      .mockReturnValueOnce(makeMockPdf(["Version 1"]))
      .mockReturnValueOnce(makeMockPdf(["Version 2"]));

    await act(async () => {
      root.render(
        <PdfDocumentViewer
          src="https://env.test/results.pdf"
          documentKey="workspace:env-1:results.pdf"
          threadKey="env-1:thread-A"
          refreshToken="mut-1"
          title="results.pdf"
          active={true}
        />,
      );
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    const initialFetches = fetchMock.mock.calls.length;

    // Workspace mutates while PDF is hidden: no HEAD probe should fire yet.
    currentEtag = 'W/"200-2000"';
    await act(async () => {
      root.render(
        <PdfDocumentViewer
          src="https://env.test/results.pdf"
          documentKey="workspace:env-1:results.pdf"
          threadKey="env-1:thread-A"
          refreshToken="mut-2"
          title="results.pdf"
          active={false}
        />,
      );
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(400);
    });
    expect(fetchMock).toHaveBeenCalledTimes(initialFetches);
    expect(getDocumentMock).toHaveBeenCalledTimes(1);

    // Reveal the PDF: deferred HEAD check fires and reloads the updated PDF.
    await act(async () => {
      root.render(
        <PdfDocumentViewer
          src="https://env.test/results.pdf"
          documentKey="workspace:env-1:results.pdf"
          threadKey="env-1:thread-A"
          refreshToken="mut-2"
          title="results.pdf"
          active={true}
        />,
      );
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(400);
    });
    expect(fetchMock).toHaveBeenCalledTimes(initialFetches + 1);
    expect(getDocumentMock).toHaveBeenCalledTimes(2);
  });

  it("primes visibility around the saved page instead of eagerly rendering page 1", async () => {
    class MockIntersectionObserver {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
    vi.stubGlobal("IntersectionObserver", MockIntersectionObserver);
    vi.stubGlobal("matchMedia", () => ({
      matches: false,
      addEventListener: () => {},
      removeEventListener: () => {},
    }));

    usePdfViewStateStore.getState().save("env-1:thread-A::workspace:env-1:deep.pdf", {
      scrollTop: 3200,
      scrollRatio: 0.75,
      currentPage: 5,
      zoomMode: "fit-width",
      customScale: 1,
      rotation: 0,
    });

    const renderedPages = new Set<number>();
    const proxy = {
      numPages: 6,
      getPage: vi.fn(async (pageNumber: number) => ({
        rotate: 0,
        getViewport: ({ scale }: { readonly scale: number }) => ({
          width: 612 * scale,
          height: 792 * scale,
          scale,
          convertToViewportPoint: (x: number, y: number) => [x * scale, y * scale],
        }),
        render: () => {
          renderedPages.add(pageNumber);
          return {
            promise: Promise.resolve(),
            cancel: () => undefined,
          };
        },
        getTextContent: async () => ({ items: [] }),
        getAnnotations: async () => [],
        cleanup: () => true,
      })),
      getOutline: async () => [],
      getDestination: async () => null,
      getPageIndex: async () => 0,
    };
    getDocumentMock.mockReturnValue({
      promise: Promise.resolve(proxy),
      destroy: vi.fn(async () => undefined),
    });

    await act(async () => {
      root.render(
        <PdfDocumentViewer
          src="https://env.test/deep.pdf"
          documentKey="workspace:env-1:deep.pdf"
          threadKey="env-1:thread-A"
          title="deep.pdf"
        />,
      );
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(renderedPages.has(1)).toBe(false);
    expect(renderedPages.has(4)).toBe(true);
    expect(renderedPages.has(5)).toBe(true);
    expect(renderedPages.has(6)).toBe(true);
  });

  it("re-fetches updated PDF after on-disk overwrite plus close and reopen without poisoning the validator", async () => {
    vi.useFakeTimers();
    let diskVersion: { etag: string; pages: string[] } = {
      etag: '"600-1000"',
      pages: ["P1", "P2", "P3", "P4", "P5", "P6"],
    };
    const fetchCalls: Array<{
      url: string;
      method: string | undefined;
      cache: RequestCache | undefined;
    }> = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      fetchCalls.push({
        url: String(input),
        method: init?.method,
        cache: init?.cache,
      });
      return new Response(null, {
        status: 200,
        headers: {
          etag: diskVersion.etag,
          "content-length": String(diskVersion.pages.length * 100),
        },
      });
    });
    vi.stubGlobal("fetch", fetchMock);

    // Simulate a strict browser HTTP cache keyed by exact request URL (as if an older
    // server returned Cache-Control: private, max-age=3600).
    const httpCache = new Map<string, string[]>();
    const requestedUrls: string[] = [];
    getDocumentMock.mockImplementation((params: { readonly url?: string }) => {
      const url = params.url ?? "";
      requestedUrls.push(url);
      const cachedPages = httpCache.get(url);
      if (cachedPages) {
        return makeMockPdf(cachedPages);
      }
      const freshPages = [...diskVersion.pages];
      httpCache.set(url, freshPages);
      return makeMockPdf(freshPages);
    });

    // 1. Initial mount loads 6-page v1 after probing HEAD with cache: "no-store".
    await act(async () => {
      root.render(
        <PdfDocumentViewer
          src="https://env.test/rg_results.pdf"
          documentKey="workspace:env-1:rg_results.pdf"
          threadKey="env-1:thread-A"
          refreshToken="mut-1"
          title="rg_results.pdf"
        />,
      );
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(fetchCalls[0]).toEqual({
      url: "https://env.test/rg_results.pdf",
      method: "HEAD",
      cache: "no-store",
    });
    expect(requestedUrls).toHaveLength(1);
    expect(requestedUrls[0]).toContain("pdf-validator=");
    expect(container.querySelectorAll("[data-pdf-slot='page']")).toHaveLength(6);

    // 2. Overwrite PDF on disk to 9 pages, then close and reopen the tab with the same bare src.
    diskVersion = {
      etag: '"900-2000"',
      pages: ["P1", "P2", "P3", "P4", "P5", "P6", "P7", "P8", "P9"],
    };
    await act(async () => {
      root.render(<div />);
    });
    await act(async () => {
      root.render(
        <PdfDocumentViewer
          src="https://env.test/rg_results.pdf"
          documentKey="workspace:env-1:rg_results.pdf"
          threadKey="env-1:thread-A"
          refreshToken="mut-1"
          title="rg_results.pdf"
        />,
      );
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(requestedUrls).toHaveLength(2);
    expect(requestedUrls[1]).not.toBe(requestedUrls[0]);
    expect(container.querySelectorAll("[data-pdf-slot='page']")).toHaveLength(9);

    // 3. Subsequent on-disk overwrite + refreshToken bump still detects change cleanly.
    diskVersion = {
      etag: '"b00-3000"',
      pages: ["P1", "P2", "P3", "P4", "P5", "P6", "P7", "P8", "P9", "P10", "P11"],
    };
    await act(async () => {
      root.render(
        <PdfDocumentViewer
          src="https://env.test/rg_results.pdf"
          documentKey="workspace:env-1:rg_results.pdf"
          threadKey="env-1:thread-A"
          refreshToken="mut-2"
          title="rg_results.pdf"
        />,
      );
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(350);
    });

    expect(requestedUrls).toHaveLength(3);
    expect(container.querySelectorAll("[data-pdf-slot='page']")).toHaveLength(11);
  });

  it("forces a fresh fetch when reloadRevision bumps on an already-open PDF (e.g. open_file)", async () => {
    let diskVersion = { etag: '"600-1000"', pages: ["P1", "P2"] };
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(null, {
            status: 200,
            headers: { etag: diskVersion.etag },
          }),
      ),
    );
    const requestedUrls: string[] = [];
    getDocumentMock.mockImplementation((params: { readonly url?: string }) => {
      requestedUrls.push(params.url ?? "");
      return makeMockPdf(diskVersion.pages);
    });

    await act(async () => {
      root.render(
        <PdfDocumentViewer
          src="https://env.test/rg_results.pdf"
          documentKey="workspace:env-1:rg_results.pdf"
          threadKey="env-1:thread-A"
          reloadRevision={1}
          title="rg_results.pdf"
        />,
      );
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(container.querySelectorAll("[data-pdf-slot='page']")).toHaveLength(2);

    // Recompile on disk, then re-open via open_file (bumps reloadRevision without changing refreshToken).
    diskVersion = { etag: '"900-2000"', pages: ["P1", "P2", "P3", "P4"] };
    await act(async () => {
      root.render(
        <PdfDocumentViewer
          src="https://env.test/rg_results.pdf"
          documentKey="workspace:env-1:rg_results.pdf"
          threadKey="env-1:thread-A"
          reloadRevision={2}
          title="rg_results.pdf"
        />,
      );
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(requestedUrls).toHaveLength(2);
    expect(requestedUrls[1]).not.toBe(requestedUrls[0]);
    expect(requestedUrls[1]).toContain("pdf-revision=2");
    expect(requestedUrls[1]).toContain("pdf-nonce=");
    expect(container.querySelectorAll("[data-pdf-slot='page']")).toHaveLength(4);
  });

  it("busts cache with a monotonic nonce on close and reopen when HEAD provides no validator", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(null, { status: 405 })),
    );
    const requestedUrls: string[] = [];
    getDocumentMock.mockImplementation((params: { readonly url?: string }) => {
      requestedUrls.push(params.url ?? "");
      return makeMockPdf(["Page 1"]);
    });

    await act(async () => {
      root.render(<PdfDocumentViewer src="https://env.test/no-etag.pdf" title="no-etag.pdf" />);
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    await act(async () => {
      root.render(<div />);
    });
    await act(async () => {
      root.render(<PdfDocumentViewer src="https://env.test/no-etag.pdf" title="no-etag.pdf" />);
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(requestedUrls).toHaveLength(2);
    expect(requestedUrls[0]).toContain("pdf-nonce=");
    expect(requestedUrls[1]).toContain("pdf-nonce=");
    expect(requestedUrls[1]).not.toBe(requestedUrls[0]);
  });
});
