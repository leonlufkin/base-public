import * as Schema from "effect/Schema";
import {
  CheckIcon,
  ChevronDownIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  ChevronUpIcon,
  LockIcon,
  Maximize2Icon,
  MinusIcon,
  MoonIcon,
  PanelLeftIcon,
  PlusIcon,
  RotateCwIcon,
  SearchIcon,
  SunIcon,
  XIcon,
} from "lucide-react";
import {
  GlobalWorkerOptions,
  PasswordException,
  PasswordResponses,
  getDocument,
  type PDFDocumentLoadingTask,
  type PDFDocumentProxy,
} from "pdfjs-dist";
import pdfWorkerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import {
  useCallback,
  useEffect,
  useEffectEvent,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type FormEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  type Ref,
} from "react";

import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { Popover, PopoverPopup, PopoverTrigger } from "~/components/ui/popover";
import { Spinner } from "~/components/ui/spinner";
import { Toggle } from "~/components/ui/toggle";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { useLocalStorage } from "~/hooks/useLocalStorage";
import { useTheme } from "~/hooks/useTheme";

import { FileSurfaceFailure } from "./fileSurfaceChrome";
import { pdfViewStateKey, usePdfViewStateStore, type SavedPdfViewState } from "./pdfViewStateStore";
import { PdfNavigationRail, type PdfOutlineNode } from "./PdfNavigationRail";
import { PdfPageView } from "./PdfPageView";
import {
  PDF_ZOOM_PRESETS,
  clampPageNumber,
  clampZoom,
  computeReadingProgress,
  computeVisiblePageNumber,
  findPdfTextMatches,
  normalizeRotation,
  pdfSourceIdentity,
  resolveEffectiveScale,
  resolvePdfDarkPages,
  stepSearchMatchIndex,
  stepZoom,
  togglePdfDarkPages,
  type PdfPageAppearance,
  type PdfPageDimensions,
  type PdfZoomMode,
} from "./pdfViewerState";
import "./pdfViewer.css";

if (typeof window !== "undefined") {
  GlobalWorkerOptions.workerSrc = pdfWorkerUrl;
}

const PDF_PAGE_APPEARANCE_STORAGE_KEY = "t3code.pdfPageAppearance";
const PDF_PAGE_APPEARANCE_SCHEMA = Schema.Literals(["auto", "original", "dark"]);

interface LoadedPdfDocument {
  readonly src: string;
  readonly identity: string;
  readonly loadingTask: PDFDocumentLoadingTask;
  readonly proxy: PDFDocumentProxy;
  readonly pageDimensions: ReadonlyArray<PdfPageDimensions>;
  readonly outline: ReadonlyArray<PdfOutlineNode>;
}

function normalizeOutlineNodes(
  raw: ReadonlyArray<{
    readonly title?: string;
    readonly dest?: string | ReadonlyArray<unknown> | null;
    readonly items?: ReadonlyArray<unknown>;
  }> | null,
  prefix = "outline",
): ReadonlyArray<PdfOutlineNode> {
  if (!raw || raw.length === 0) return [];
  return raw.map((item, index) => {
    const id = `${prefix}-${index}`;
    return {
      id,
      title: typeof item.title === "string" ? item.title : "",
      dest:
        typeof item.dest === "string" || Array.isArray(item.dest)
          ? (item.dest as string | ReadonlyArray<unknown>)
          : null,
      items: Array.isArray(item.items)
        ? normalizeOutlineNodes(
            item.items as ReadonlyArray<{
              readonly title?: string;
              readonly dest?: string | ReadonlyArray<unknown> | null;
              readonly items?: ReadonlyArray<unknown>;
            }>,
            id,
          )
        : [],
    };
  });
}

function DockActionButton(props: {
  readonly label: string;
  readonly active?: boolean;
  readonly disabled?: boolean;
  readonly onClick: () => void;
  readonly children: ReactNode;
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          props.active === undefined ? (
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              disabled={props.disabled ?? false}
              aria-label={props.label}
              onClick={props.onClick}
            >
              {props.children}
            </Button>
          ) : (
            <Toggle
              variant="ghost"
              size="sm"
              pressed={props.active}
              disabled={props.disabled ?? false}
              aria-label={props.label}
              onPressedChange={() => props.onClick()}
            >
              {props.children}
            </Toggle>
          )
        }
      />
      <TooltipPopup side="top">{props.label}</TooltipPopup>
    </Tooltip>
  );
}

function DockDivider() {
  return <span aria-hidden="true" className="mx-0.5 h-3.5 w-px shrink-0 bg-border/65" />;
}

function readPaintedDocumentAppearance(fallback: "light" | "dark"): "light" | "dark" {
  if (typeof document === "undefined") return fallback;
  const root = document.documentElement;
  if (root.classList.contains("dark")) return "dark";
  if (root.dataset.t3AppearanceActive === "true") return "light";
  return fallback;
}

function subscribeDocumentAppearance(onStoreChange: () => void): () => void {
  if (typeof document === "undefined" || typeof MutationObserver === "undefined") {
    return () => {};
  }
  const observer = new MutationObserver(onStoreChange);
  observer.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["class", "data-t3-appearance-active"],
  });
  return () => observer.disconnect();
}

function useDocumentAppearance(resolvedTheme: "light" | "dark"): "light" | "dark" {
  const getSnapshot = useCallback(
    () => readPaintedDocumentAppearance(resolvedTheme),
    [resolvedTheme],
  );
  return useSyncExternalStore(subscribeDocumentAppearance, getSnapshot, () => resolvedTheme);
}

let nextPdfCacheBusterNonce = 0;

function appendPdfRequestParams(
  rawUrl: string,
  options: {
    readonly validator?: string | null;
    readonly revision?: number;
    readonly nonce?: number;
  },
): string {
  const hasValidator = typeof options.validator === "string" && options.validator.length > 0;
  const hasRevision = (options.revision ?? 0) > 0;
  const hasNonce = (options.nonce ?? 0) > 0;
  if (!hasValidator && !hasRevision && !hasNonce) return rawUrl;
  try {
    const base = typeof window !== "undefined" ? window.location.href : "https://base.invalid";
    const parsed = new URL(rawUrl, base);
    if (hasValidator) {
      parsed.searchParams.set("pdf-validator", options.validator!);
    }
    if (hasRevision) {
      parsed.searchParams.set("pdf-revision", String(options.revision));
    }
    if (hasNonce) {
      parsed.searchParams.set("pdf-nonce", String(options.nonce));
    }
    return parsed.toString();
  } catch {
    const params: string[] = [];
    if (hasValidator) {
      params.push(`pdf-validator=${encodeURIComponent(options.validator!)}`);
    }
    if (hasRevision) {
      params.push(`pdf-revision=${options.revision}`);
    }
    if (hasNonce) {
      params.push(`pdf-nonce=${options.nonce}`);
    }
    const separator = rawUrl.includes("?") ? "&" : "?";
    return `${rawUrl}${separator}${params.join("&")}`;
  }
}

async function probePdfValidator(url: string, signal: AbortSignal): Promise<string | null> {
  if (typeof fetch !== "function") return null;
  try {
    const response = await fetch(url, {
      method: "HEAD",
      cache: "no-store",
      signal,
    });
    if (!response.ok) return null;
    const etag = response.headers.get("etag");
    if (etag) return `etag:${etag}`;
    const lastModified = response.headers.get("last-modified");
    const contentLength = response.headers.get("content-length");
    if (lastModified || contentLength) {
      return `lm:${lastModified ?? ""}|len:${contentLength ?? ""}`;
    }
    return null;
  } catch {
    return null;
  }
}

interface PendingScrollRestore {
  readonly key: string;
  readonly scrollTop: number;
  readonly scrollRatio: number;
  readonly currentPage: number;
}

export interface PdfDocumentViewerHandle {
  readonly zoomIn: () => void;
  readonly zoomOut: () => void;
  readonly resetZoom: () => void;
  readonly reload: () => void;
}

export type PdfDocumentLoadResult =
  | Uint8Array
  | { readonly kind: "pdf"; readonly data: Uint8Array }
  | { readonly kind: "not-pdf" };

export default function PdfDocumentViewer(props: {
  readonly src: string;
  readonly title: string;
  /** Stable document identity independent of signed URL tokens or cache-busting query params. */
  readonly documentKey?: string;
  /** Thread scope key for persisting scroll position, zoom, and rotation across thread switches. */
  readonly threadKey?: string | null;
  /** Optional workspace mutation token; triggers a lightweight HEAD check and only reloads if bytes changed. */
  readonly refreshToken?: string | null;
  readonly loadData?: (signal: AbortSignal) => Promise<PdfDocumentLoadResult>;
  readonly reloadRevision?: number;
  readonly active?: boolean;
  readonly onNotPdf?: () => void;
  readonly viewerRef?: Ref<PdfDocumentViewerHandle>;
}) {
  const active = props.active ?? true;
  const { resolvedTheme } = useTheme();
  const appAppearance = useDocumentAppearance(resolvedTheme);
  const [pageAppearance, setPageAppearance] = useLocalStorage<PdfPageAppearance, PdfPageAppearance>(
    PDF_PAGE_APPEARANCE_STORAGE_KEY,
    "auto",
    PDF_PAGE_APPEARANCE_SCHEMA,
  );
  const darkPages = resolvePdfDarkPages(pageAppearance, appAppearance);

  const rootRef = useRef<HTMLDivElement | null>(null);
  const [scrollEl, setScrollEl] = useState<HTMLDivElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const pageElementsRef = useRef(new Map<number, HTMLDivElement>());
  const loadedDocRef = useRef<LoadedPdfDocument | null>(null);
  const previousIdentityRef = useRef<string | null>(null);
  const previousViewStateKeyRef = useRef<string | null>(null);
  const lastValidatorRef = useRef<{ readonly identity: string; readonly validator: string } | null>(
    null,
  );
  const lastCheckedRefreshTokenRef = useRef<{
    readonly identity: string;
    readonly token: string | null;
  } | null>(null);
  const lastLoadTriggerRef = useRef<{
    readonly identity: string;
    readonly manualReload: number;
    readonly liveRefresh: number;
    readonly password: string | undefined;
  } | null>(null);
  const invokeLoadData = useEffectEvent((signal: AbortSignal) => props.loadData!(signal));
  const notifyNotPdf = useEffectEvent(() => {
    props.onNotPdf?.();
  });
  const hasLoadData = props.loadData !== undefined;

  const identity = useMemo(
    () => props.documentKey ?? pdfSourceIdentity(props.src),
    [props.documentKey, props.src],
  );
  const viewStateKey = useMemo(
    () => pdfViewStateKey(props.threadKey, identity),
    [props.threadKey, identity],
  );

  const [initialSavedState] = useState<SavedPdfViewState | null>(() =>
    usePdfViewStateStore.getState().getSaved(viewStateKey),
  );

  const [doc, setDoc] = useState<LoadedPdfDocument | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [reloadCounter, setReloadCounter] = useState(0);
  const [liveRefreshCounter, setLiveRefreshCounter] = useState(0);

  // Password-protected PDF flow.
  const [passwordNeeded, setPasswordNeeded] = useState<{
    readonly incorrect: boolean;
  } | null>(null);
  const [submittedPassword, setSubmittedPassword] = useState<string | undefined>(undefined);
  const [passwordDraft, setPasswordDraft] = useState("");

  // Navigation, zoom, rotation, and reading chrome state.
  const [railOpen, setRailOpen] = useState(false);
  const [currentPage, setCurrentPage] = useState(() => initialSavedState?.currentPage ?? 1);
  const [pageDraft, setPageDraft] = useState<string | null>(null);
  const [readingProgress, setReadingProgress] = useState(() => initialSavedState?.scrollRatio ?? 0);
  const [zoomMode, setZoomMode] = useState<PdfZoomMode>(
    () => initialSavedState?.zoomMode ?? "fit-width",
  );
  const [customScale, setCustomScale] = useState(() => initialSavedState?.customScale ?? 1);
  const [zoomMenuOpen, setZoomMenuOpen] = useState(false);
  const [rotation, setRotation] = useState<0 | 90 | 180 | 270>(
    () => initialSavedState?.rotation ?? 0,
  );
  const [containerSize, setContainerSize] = useState<PdfPageDimensions>({
    width: 720,
    height: 900,
  });

  // In-document search state (lazy text extraction on first open).
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [activeMatchIndex, setActiveMatchIndex] = useState(0);
  const [pageTexts, setPageTexts] = useState<ReadonlyMap<number, string>>(() => new Map());
  const [indexingSearch, setIndexingSearch] = useState(false);

  const pendingRestoreRef = useRef<PendingScrollRestore | null>(
    initialSavedState
      ? {
          key: viewStateKey,
          scrollTop: initialSavedState.scrollTop,
          scrollRatio: initialSavedState.scrollRatio,
          currentPage: initialSavedState.currentPage,
        }
      : null,
  );
  const restoredForKeyRef = useRef<string | null>(initialSavedState ? null : viewStateKey);
  const latestViewStateRef = useRef<{
    readonly key: string;
    readonly state: Omit<SavedPdfViewState, "updatedAt">;
  } | null>(null);
  const saveTimerRef = useRef<number | null>(null);

  const flushSavedViewState = useCallback(() => {
    if (saveTimerRef.current !== null) {
      window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    const latest = latestViewStateRef.current;
    if (!latest) return;
    usePdfViewStateStore.getState().save(latest.key, latest.state);
  }, []);

  const scheduleSaveViewState = useCallback(
    (key: string, nextState: Omit<SavedPdfViewState, "updatedAt">, immediate = false) => {
      latestViewStateRef.current = { key, state: nextState };
      if (immediate) {
        flushSavedViewState();
        return;
      }
      if (saveTimerRef.current !== null) {
        window.clearTimeout(saveTimerRef.current);
      }
      saveTimerRef.current = window.setTimeout(() => {
        saveTimerRef.current = null;
        const latest = latestViewStateRef.current;
        if (latest) {
          usePdfViewStateStore.getState().save(latest.key, latest.state);
        }
      }, 150);
    },
    [flushSavedViewState],
  );

  // Flush the active document scroll/view state when switching documents/threads or unmounting.
  useEffect(() => {
    return () => {
      flushSavedViewState();
    };
  }, [flushSavedViewState, viewStateKey]);

  // Measure the scroll stage synchronously before paint so pages render once at the
  // real viewport width instead of rasterizing at the fallback 720px width first.
  useLayoutEffect(() => {
    if (!scrollEl || !active) return;
    const updateSize = () => {
      const nextWidth = Math.round(scrollEl.clientWidth);
      const nextHeight = Math.round(scrollEl.clientHeight);
      if (nextWidth <= 0 || nextHeight <= 0) return;
      setContainerSize((current) => {
        if (current.width === nextWidth && current.height === nextHeight) return current;
        return { width: nextWidth, height: nextHeight };
      });
    };
    updateSize();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(updateSize);
    observer.observe(scrollEl);
    return () => observer.disconnect();
  }, [active, scrollEl]);

  const effectiveReloadRevision = reloadCounter + (props.reloadRevision ?? 0);

  // When a workspace mutation occurs (e.g., an agent runs commands or edits unrelated files),
  // check HEAD metadata first so unchanged PDFs never reload or flicker.
  useEffect(() => {
    if (hasLoadData || !active) return;
    const token = props.refreshToken ?? null;
    if (token === null) return;
    if (
      lastCheckedRefreshTokenRef.current?.identity === identity &&
      lastCheckedRefreshTokenRef.current.token === token
    ) {
      return;
    }
    if (doc?.identity !== identity) {
      if (lastCheckedRefreshTokenRef.current?.identity !== identity) {
        lastCheckedRefreshTokenRef.current = { identity, token };
      }
      return;
    }
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      void (async () => {
        const nextValidator = await probePdfValidator(props.src, controller.signal);
        if (controller.signal.aborted) return;
        lastCheckedRefreshTokenRef.current = { identity, token };
        if (nextValidator === null) return;
        const previous = lastValidatorRef.current;
        if (previous === null || previous.identity !== identity) {
          lastValidatorRef.current = { identity, validator: nextValidator };
          return;
        }
        if (previous.validator === nextValidator) {
          return;
        }
        lastValidatorRef.current = { identity, validator: nextValidator };
        setLiveRefreshCounter((count) => count + 1);
      })();
    }, 250);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [active, doc?.identity, hasLoadData, identity, props.refreshToken, props.src]);

  // Load (or live-refresh) the PDF document via PDF.js.
  useEffect(() => {
    let cancelled = false;
    const isSameDocument = previousIdentityRef.current === identity && effectiveReloadRevision >= 0;
    const viewKeyChanged =
      previousViewStateKeyRef.current !== null && previousViewStateKeyRef.current !== viewStateKey;
    previousIdentityRef.current = identity;
    previousViewStateKeyRef.current = viewStateKey;

    const prevTrigger = lastLoadTriggerRef.current;
    const isExplicitTrigger =
      prevTrigger === null ||
      prevTrigger.identity !== identity ||
      prevTrigger.manualReload !== effectiveReloadRevision ||
      prevTrigger.liveRefresh !== liveRefreshCounter ||
      prevTrigger.password !== submittedPassword;

    if (!isSameDocument || viewKeyChanged) {
      const saved = usePdfViewStateStore.getState().getSaved(viewStateKey);
      latestViewStateRef.current = null;
      pendingRestoreRef.current = saved
        ? {
            key: viewStateKey,
            scrollTop: saved.scrollTop,
            scrollRatio: saved.scrollRatio,
            currentPage: saved.currentPage,
          }
        : null;
      restoredForKeyRef.current = saved ? null : viewStateKey;

      if (!isSameDocument) {
        setLoading(true);
        setError(null);
        setPasswordNeeded(null);
        setSubmittedPassword(undefined);
        setPasswordDraft("");
        setPageDraft(null);
        setSearchQuery("");
        setActiveMatchIndex(0);
        setPageTexts(new Map());
        lastValidatorRef.current = null;
      }
      setCurrentPage(saved?.currentPage ?? 1);
      setReadingProgress(saved?.scrollRatio ?? 0);
      setZoomMode(saved?.zoomMode ?? "fit-width");
      setCustomScale(saved?.customScale ?? 1);
      setRotation(saved?.rotation ?? 0);
    } else {
      setError(null);
      setPasswordNeeded(null);
    }

    const abortController = new AbortController();
    let loadingTask: PDFDocumentLoadingTask | null = null;

    void (async () => {
      try {
        // If only props.src changed for the same already-loaded URL document (e.g., a re-minted
        // signed token or an unrelated workspace-revision query bump), validate via HEAD before
        // re-downloading or re-parsing so the viewer stays completely still.
        if (
          !hasLoadData &&
          isSameDocument &&
          !isExplicitTrigger &&
          loadedDocRef.current?.identity === identity
        ) {
          const nextValidator = await probePdfValidator(props.src, abortController.signal);
          if (cancelled) return;
          if (
            nextValidator !== null &&
            lastValidatorRef.current?.identity === identity &&
            lastValidatorRef.current.validator === nextValidator
          ) {
            return;
          }
          if (nextValidator !== null) {
            lastValidatorRef.current = { identity, validator: nextValidator };
          }
        }

        lastLoadTriggerRef.current = {
          identity,
          manualReload: effectiveReloadRevision,
          liveRefresh: liveRefreshCounter,
          password: submittedPassword,
        };

        let documentSource: { url: string } | { data: Uint8Array };
        if (hasLoadData) {
          const loaded = await invokeLoadData(abortController.signal);
          if (cancelled) return;
          if (!(loaded instanceof Uint8Array)) {
            if (loaded.kind === "not-pdf") {
              setLoading(false);
              notifyNotPdf();
              return;
            }
            documentSource = { data: loaded.data };
          } else {
            documentSource = { data: loaded };
          }
        } else {
          const isManualReload =
            prevTrigger !== null &&
            prevTrigger.identity === identity &&
            prevTrigger.manualReload !== effectiveReloadRevision;
          let activeValidator =
            lastValidatorRef.current?.identity === identity
              ? lastValidatorRef.current.validator
              : null;

          // Probe HEAD with cache: "no-store" before PDF.js fetches bytes so the
          // document URL carries the live validator (never serving an older cached
          // revision or poisoning lastValidatorRef with a newer ETag than rendered).
          if (activeValidator === null || isManualReload) {
            const probedValidator = await probePdfValidator(props.src, abortController.signal);
            if (cancelled) return;
            if (probedValidator !== null) {
              lastValidatorRef.current = { identity, validator: probedValidator };
              activeValidator = probedValidator;
            }
          }

          const forceCacheBustNonce =
            activeValidator === null || isManualReload ? ++nextPdfCacheBusterNonce : undefined;
          const requestUrl = appendPdfRequestParams(props.src, {
            validator: activeValidator,
            revision: liveRefreshCounter + effectiveReloadRevision,
            ...(forceCacheBustNonce !== undefined ? { nonce: forceCacheBustNonce } : {}),
          });
          documentSource = { url: requestUrl };
        }

        loadingTask = getDocument({
          ...documentSource,
          ...(submittedPassword !== undefined ? { password: submittedPassword } : {}),
        });
        const activeLoadingTask = loadingTask;
        const proxy = await activeLoadingTask.promise;
        if (cancelled) {
          void activeLoadingTask.destroy();
          return;
        }

        const firstPage = await proxy.getPage(1);
        if (cancelled) {
          void activeLoadingTask.destroy();
          return;
        }
        const firstViewport = firstPage.getViewport({ scale: 1 });
        const fallbackDims: PdfPageDimensions = {
          width: firstViewport.width,
          height: firstViewport.height,
        };
        const initialDimensions: PdfPageDimensions[] = Array.from(
          { length: proxy.numPages },
          () => fallbackDims,
        );

        const rawOutline = await proxy.getOutline().catch(() => null);
        if (cancelled) {
          void activeLoadingTask.destroy();
          return;
        }
        const outline = normalizeOutlineNodes(rawOutline);

        const nextLoaded: LoadedPdfDocument = {
          src: props.src,
          identity,
          loadingTask: activeLoadingTask,
          proxy,
          pageDimensions: initialDimensions,
          outline,
        };

        const previous = loadedDocRef.current;
        loadedDocRef.current = nextLoaded;
        setDoc(nextLoaded);
        setLoading(false);
        setPasswordNeeded(null);
        setCurrentPage((page) => clampPageNumber(page, proxy.numPages));
        setPageTexts(new Map());

        if (previous && previous.loadingTask !== activeLoadingTask) {
          void previous.loadingTask.destroy();
        }

        // Refine dimensions for mixed portrait/landscape PDFs in small batches without blocking first paint.
        if (proxy.numPages > 1) {
          const refined = [...initialDimensions];
          let changed = false;
          const batchSize = 8;
          for (let start = 2; start <= proxy.numPages; start += batchSize) {
            if (cancelled) return;
            const end = Math.min(proxy.numPages, start + batchSize - 1);
            const batchIndices = Array.from(
              { length: end - start + 1 },
              (_, offset) => start + offset,
            );
            const results = await Promise.all(
              batchIndices.map(async (pageNum) => {
                const page = await proxy.getPage(pageNum);
                const vp = page.getViewport({ scale: 1 });
                return { pageNum, width: vp.width, height: vp.height };
              }),
            );
            if (cancelled) return;
            for (const entry of results) {
              const existing = refined[entry.pageNum - 1];
              if (
                existing &&
                (Math.abs(existing.width - entry.width) > 1 ||
                  Math.abs(existing.height - entry.height) > 1)
              ) {
                refined[entry.pageNum - 1] = { width: entry.width, height: entry.height };
                changed = true;
              }
            }
          }
          if (changed && !cancelled && loadedDocRef.current === nextLoaded) {
            const updated: LoadedPdfDocument = {
              ...nextLoaded,
              pageDimensions: refined,
            };
            loadedDocRef.current = updated;
            setDoc(updated);
          }
        }
      } catch (cause: unknown) {
        if (cancelled) return;
        if (cause instanceof PasswordException) {
          setLoading(false);
          setPasswordNeeded({
            incorrect: cause.code === PasswordResponses.INCORRECT_PASSWORD,
          });
          return;
        }
        setLoading(false);
        setError(cause instanceof Error ? cause.message : "Unable to render PDF document.");
      }
    })();

    return () => {
      cancelled = true;
      abortController.abort();
      if (loadingTask && loadedDocRef.current?.loadingTask !== loadingTask) {
        void loadingTask.destroy();
      }
    };
  }, [
    props.src,
    identity,
    viewStateKey,
    hasLoadData,
    effectiveReloadRevision,
    liveRefreshCounter,
    submittedPassword,
  ]);

  // Destroy the active PDF loading task + worker only when the viewer unmounts.
  useEffect(() => {
    return () => {
      const active = loadedDocRef.current;
      loadedDocRef.current = null;
      if (active) {
        void active.loadingTask.destroy();
      }
    };
  }, []);

  // Lazily extract page text when the user opens search.
  useEffect(() => {
    if (!searchOpen || !doc || pageTexts.size === doc.proxy.numPages) return;
    let cancelled = false;
    // oxlint-disable-next-line react/set-state-in-effect -- Signal search text indexing while extracting text in the background.
    setIndexingSearch(true);

    void (async () => {
      const extracted = new Map<number, string>();
      const batchSize = 6;
      for (let start = 1; start <= doc.proxy.numPages; start += batchSize) {
        if (cancelled) return;
        const end = Math.min(doc.proxy.numPages, start + batchSize - 1);
        const batch = Array.from({ length: end - start + 1 }, (_, offset) => start + offset);
        const entries = await Promise.all(
          batch.map(async (pageNum) => {
            const page = await doc.proxy.getPage(pageNum);
            const content = await page.getTextContent();
            const joined = content.items.map((item) => ("str" in item ? item.str : "")).join("");
            return [pageNum, joined] as const;
          }),
        );
        if (cancelled) return;
        for (const [pageNum, text] of entries) {
          extracted.set(pageNum, text);
        }
      }
      if (!cancelled) {
        setPageTexts(extracted);
        setIndexingSearch(false);
      }
    })();

    return () => {
      cancelled = true;
      setIndexingSearch(false);
    };
  }, [searchOpen, doc, pageTexts.size]);

  const pageCount = doc?.proxy.numPages ?? 0;
  const referencePage = doc?.pageDimensions[currentPage - 1] ?? doc?.pageDimensions[0] ?? null;

  const effectiveScale = useMemo(
    () =>
      resolveEffectiveScale({
        mode: zoomMode,
        customScale,
        referencePage,
        container: containerSize,
        rotation,
      }),
    [zoomMode, customScale, referencePage, containerSize, rotation],
  );

  const searchMatches = useMemo(
    () => (searchOpen ? findPdfTextMatches(pageTexts, searchQuery) : []),
    [searchOpen, pageTexts, searchQuery],
  );

  const safeMatchIndex =
    searchMatches.length === 0
      ? -1
      : Math.min(Math.max(0, activeMatchIndex), searchMatches.length - 1);
  const activeMatch = safeMatchIndex >= 0 ? (searchMatches[safeMatchIndex] ?? null) : null;

  const registerPageElement = useCallback((pageNumber: number, element: HTMLDivElement | null) => {
    if (element) {
      pageElementsRef.current.set(pageNumber, element);
    } else {
      pageElementsRef.current.delete(pageNumber);
    }
  }, []);

  const scrollToPage = useCallback(
    (targetPage: number, behavior: ScrollBehavior = "smooth") => {
      const clamped = clampPageNumber(targetPage, pageCount);
      setCurrentPage(clamped);
      const pageEl = pageElementsRef.current.get(clamped);
      if (pageEl && scrollEl) {
        const top = Math.max(0, pageEl.offsetTop - 20);
        scrollEl.scrollTo({ top, behavior });
      }
    },
    [pageCount, scrollEl],
  );

  const navigateToDestination = useCallback(
    (dest: string | ReadonlyArray<unknown>) => {
      if (!doc) return;
      void (async () => {
        try {
          const explicit = typeof dest === "string" ? await doc.proxy.getDestination(dest) : dest;
          if (!Array.isArray(explicit) || explicit.length === 0) return;
          const ref = explicit[0];
          if (typeof ref === "number") {
            scrollToPage(ref + 1);
            return;
          }
          if (ref !== null && typeof ref === "object") {
            const pageIndex = await doc.proxy.getPageIndex(
              ref as Parameters<PDFDocumentProxy["getPageIndex"]>[0],
            );
            scrollToPage(pageIndex + 1);
          }
        } catch {
          // Ignore broken destinations in malformed PDFs.
        }
      })();
    },
    [doc, scrollToPage],
  );

  // When the active search match moves to another page, bring that page into view.
  useEffect(() => {
    if (!activeMatch || !scrollEl) return;
    const pageEl = pageElementsRef.current.get(activeMatch.pageNumber);
    if (!pageEl) return;
    const top = pageEl.offsetTop;
    const bottom = top + pageEl.offsetHeight;
    const viewTop = scrollEl.scrollTop;
    const viewBottom = viewTop + scrollEl.clientHeight;
    if (bottom < viewTop || top > viewBottom) {
      scrollToPage(activeMatch.pageNumber, "smooth");
    }
  }, [activeMatch, scrollEl, scrollToPage]);

  // Restore saved scroll position immediately once the document pages are laid out.
  useLayoutEffect(() => {
    if (
      restoredForKeyRef.current !== viewStateKey &&
      pendingRestoreRef.current?.key !== viewStateKey
    ) {
      const saved = usePdfViewStateStore.getState().getSaved(viewStateKey);
      pendingRestoreRef.current = saved
        ? {
            key: viewStateKey,
            scrollTop: saved.scrollTop,
            scrollRatio: saved.scrollRatio,
            currentPage: saved.currentPage,
          }
        : null;
      if (!saved) {
        restoredForKeyRef.current = viewStateKey;
      }
    }
    const pending = pendingRestoreRef.current;
    if (
      !pending ||
      pending.key !== viewStateKey ||
      !scrollEl ||
      !doc ||
      doc.identity !== identity
    ) {
      return;
    }
    const applyRestore = (): boolean => {
      const maxScroll = Math.max(0, scrollEl.scrollHeight - scrollEl.clientHeight);
      const targetTop =
        maxScroll > 0
          ? Math.min(
              maxScroll,
              pending.scrollTop > 0
                ? pending.scrollTop
                : Math.round(pending.scrollRatio * maxScroll),
            )
          : pending.scrollTop;
      scrollEl.scrollTop = targetTop;
      setReadingProgress(
        computeReadingProgress(targetTop, scrollEl.scrollHeight, scrollEl.clientHeight),
      );
      setCurrentPage(clampPageNumber(pending.currentPage, doc.proxy.numPages));
      return maxScroll > 0 || pending.scrollTop === 0;
    };

    const applied = applyRestore();
    if (applied) {
      pendingRestoreRef.current = null;
      restoredForKeyRef.current = viewStateKey;
      return;
    }
    // If layout has not measured scrollHeight yet (e.g. first frame), retry on next animation frame.
    let frameId: number | null = null;
    if (typeof requestAnimationFrame === "function") {
      frameId = requestAnimationFrame(() => {
        if (pendingRestoreRef.current?.key !== viewStateKey) return;
        applyRestore();
        pendingRestoreRef.current = null;
        restoredForKeyRef.current = viewStateKey;
      });
    } else {
      pendingRestoreRef.current = null;
      restoredForKeyRef.current = viewStateKey;
    }
    return () => {
      if (frameId !== null && typeof cancelAnimationFrame === "function") {
        cancelAnimationFrame(frameId);
      }
    };
  }, [doc, identity, scrollEl, viewStateKey]);

  const currentPageRef = useRef(currentPage);
  currentPageRef.current = currentPage;
  const readingProgressRef = useRef(readingProgress);
  readingProgressRef.current = readingProgress;

  // Persist zoom/rotation changes immediately once initial scroll restoration has settled.
  useEffect(() => {
    if (!doc || doc.identity !== identity || restoredForKeyRef.current !== viewStateKey) return;
    const scrollTop = scrollEl?.scrollTop ?? 0;
    const scrollRatio = scrollEl
      ? computeReadingProgress(scrollEl.scrollTop, scrollEl.scrollHeight, scrollEl.clientHeight)
      : readingProgressRef.current;
    scheduleSaveViewState(
      viewStateKey,
      {
        scrollTop,
        scrollRatio,
        currentPage: currentPageRef.current,
        zoomMode,
        customScale,
        rotation,
      },
      true,
    );
  }, [
    customScale,
    doc,
    identity,
    rotation,
    scheduleSaveViewState,
    scrollEl,
    viewStateKey,
    zoomMode,
  ]);

  const handleScroll = useCallback(() => {
    if (!scrollEl) return;
    const nextProgress = computeReadingProgress(
      scrollEl.scrollTop,
      scrollEl.scrollHeight,
      scrollEl.clientHeight,
    );
    setReadingProgress(nextProgress);
    const entries: Array<{ pageNumber: number; top: number; height: number }> = [];
    for (const [pageNumber, element] of pageElementsRef.current) {
      entries.push({
        pageNumber,
        top: element.offsetTop,
        height: element.offsetHeight,
      });
    }
    let nextPage = currentPage;
    if (entries.length > 0) {
      entries.sort((a, b) => a.pageNumber - b.pageNumber);
      nextPage = computeVisiblePageNumber(entries, scrollEl.scrollTop, scrollEl.clientHeight);
      setCurrentPage(nextPage);
    }
    if (doc && doc.identity === identity && restoredForKeyRef.current === viewStateKey) {
      scheduleSaveViewState(viewStateKey, {
        scrollTop: scrollEl.scrollTop,
        scrollRatio: nextProgress,
        currentPage: nextPage,
        zoomMode,
        customScale,
        rotation,
      });
    }
  }, [
    currentPage,
    customScale,
    doc,
    identity,
    rotation,
    scheduleSaveViewState,
    scrollEl,
    viewStateKey,
    zoomMode,
  ]);

  // Trackpad pinch-to-zoom (ctrlKey + wheel) inside the PDF canvas.
  useEffect(() => {
    if (!scrollEl) return;
    const onWheel = (event: WheelEvent) => {
      if (!event.ctrlKey && !event.metaKey) return;
      event.preventDefault();
      const factor = Math.exp(-event.deltaY * 0.004);
      setZoomMode("custom");
      setCustomScale((current) =>
        clampZoom((zoomMode === "custom" ? current : effectiveScale) * factor),
      );
    };
    scrollEl.addEventListener("wheel", onWheel, { passive: false });
    return () => scrollEl.removeEventListener("wheel", onWheel);
  }, [effectiveScale, scrollEl, zoomMode]);

  const zoomIn = useCallback(() => {
    const next = stepZoom(effectiveScale, "in");
    setZoomMode("custom");
    setCustomScale(next);
  }, [effectiveScale]);

  const zoomOut = useCallback(() => {
    const next = stepZoom(effectiveScale, "out");
    setZoomMode("custom");
    setCustomScale(next);
  }, [effectiveScale]);

  const resetZoom = useCallback(() => {
    setZoomMode("fit-width");
  }, []);

  const triggerReload = useCallback(() => {
    setReloadCounter((count) => count + 1);
  }, []);

  useImperativeHandle(
    props.viewerRef,
    () => ({
      zoomIn,
      zoomOut,
      resetZoom,
      reload: triggerReload,
    }),
    [resetZoom, triggerReload, zoomIn, zoomOut],
  );

  const openSearch = useCallback(() => {
    setSearchOpen(true);
    requestAnimationFrame(() => {
      searchInputRef.current?.focus();
      searchInputRef.current?.select();
    });
  }, []);

  const closeSearch = useCallback(() => {
    setSearchOpen(false);
    setSearchQuery("");
    setActiveMatchIndex(0);
    rootRef.current?.focus();
  }, []);

  const stepMatch = useCallback(
    (direction: "next" | "prev") => {
      setActiveMatchIndex((current) =>
        stepSearchMatchIndex(current, searchMatches.length, direction),
      );
    },
    [searchMatches.length],
  );

  const handleViewerKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLDivElement>) => {
      const target = event.target as HTMLElement | null;
      const isTextInput =
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        target?.isContentEditable === true;

      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "f") {
        event.preventDefault();
        openSearch();
        return;
      }
      if ((event.metaKey || event.ctrlKey) && (event.key === "=" || event.key === "+")) {
        event.preventDefault();
        zoomIn();
        return;
      }
      if ((event.metaKey || event.ctrlKey) && event.key === "-") {
        event.preventDefault();
        zoomOut();
        return;
      }
      if ((event.metaKey || event.ctrlKey) && event.key === "0") {
        event.preventDefault();
        setZoomMode("fit-width");
        return;
      }
      if (event.key === "Escape" && searchOpen) {
        event.preventDefault();
        closeSearch();
        return;
      }
      if (isTextInput) return;

      if (event.key === "ArrowRight" || event.key === "PageDown") {
        if (currentPage < pageCount) {
          event.preventDefault();
          scrollToPage(currentPage + 1);
        }
      } else if (event.key === "ArrowLeft" || event.key === "PageUp") {
        if (currentPage > 1) {
          event.preventDefault();
          scrollToPage(currentPage - 1);
        }
      }
    },
    [closeSearch, currentPage, openSearch, pageCount, scrollToPage, searchOpen, zoomIn, zoomOut],
  );

  const commitPageDraft = () => {
    if (pageDraft === null) return;
    const parsed = Number.parseInt(pageDraft, 10);
    setPageDraft(null);
    if (!Number.isNaN(parsed)) {
      scrollToPage(parsed);
    }
  };

  const handlePasswordSubmit = (event: FormEvent) => {
    event.preventDefault();
    setSubmittedPassword(passwordDraft);
  };

  if (passwordNeeded) {
    return (
      <div data-pdf-slot="stage" className="flex min-h-0 flex-1 items-center justify-center p-6">
        <form
          onSubmit={handlePasswordSubmit}
          data-pdf-slot="dock"
          className="surface-glass flex w-full max-w-xs flex-col gap-3 rounded-2xl border border-border/60 p-5"
        >
          <div className="flex items-center gap-2.5">
            <div className="flex size-8 shrink-0 items-center justify-center rounded-full bg-primary/10 text-primary">
              <LockIcon className="size-4" />
            </div>
            <div className="min-w-0">
              <p className="truncate text-sm font-medium text-foreground">Protected PDF</p>
              <p className="truncate text-2xs text-muted-foreground">{props.title}</p>
            </div>
          </div>
          <Input
            nativeInput
            type="password"
            size="sm"
            placeholder="Enter password"
            aria-label="PDF password"
            value={passwordDraft}
            onChange={(event) => setPasswordDraft(event.currentTarget.value)}
            autoFocus
          />
          {passwordNeeded.incorrect ? (
            <p role="alert" className="text-2xs text-destructive">
              Incorrect password. Please try again.
            </p>
          ) : null}
          <Button type="submit" size="sm" disabled={passwordDraft.length === 0}>
            Unlock document
          </Button>
        </form>
      </div>
    );
  }

  if (error && !doc) {
    return (
      <FileSurfaceFailure
        message={`Unable to display PDF: ${error}`}
        onRetry={() => setReloadCounter((count) => count + 1)}
      />
    );
  }

  const zoomPercentLabel =
    zoomMode === "fit-width"
      ? "Fit"
      : zoomMode === "fit-page"
        ? "Page"
        : `${Math.round(effectiveScale * 100)}%`;

  const darkToggleLabel = darkPages
    ? "Switch to original paper (light pages)"
    : "Switch to dark ink pages";

  return (
    <div
      ref={rootRef}
      tabIndex={-1}
      onKeyDown={handleViewerKeyDown}
      data-pdf-viewer="true"
      data-pdf-dark={darkPages ? "true" : "false"}
      aria-label={`PDF viewer: ${props.title}`}
      className="relative flex min-h-0 flex-1 flex-col overflow-hidden outline-none"
    >
      {/* Subtle top reading progress hairline for multi-page documents */}
      {pageCount > 1 ? (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 top-0 z-20 h-[2px] bg-transparent"
        >
          <div
            className="h-full bg-primary/65 transition-[width] duration-150 ease-out"
            style={{ width: `${Math.round(readingProgress * 100)}%` }}
          />
        </div>
      ) : null}

      <div className="relative flex min-h-0 flex-1 overflow-hidden">
        {railOpen && doc ? (
          <PdfNavigationRail
            pdf={doc.proxy}
            pageDimensions={doc.pageDimensions}
            currentPage={currentPage}
            rotation={rotation}
            darkPages={darkPages}
            outline={doc.outline}
            onSelectPage={(page) => scrollToPage(page)}
            onNavigateDestination={navigateToDestination}
          />
        ) : null}

        <div
          data-pdf-slot="stage"
          className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
        >
          {/* Floating frosted-glass search capsule */}
          {searchOpen && doc ? (
            <div
              role="search"
              aria-label="Find in PDF"
              data-pdf-slot="dock"
              className="surface-glass absolute top-3 right-3 z-20 flex items-center gap-1 rounded-xl border border-border/60 px-2 py-1"
            >
              <SearchIcon className="ml-1 size-3.5 shrink-0 text-muted-foreground" />
              <input
                ref={searchInputRef}
                type="text"
                value={searchQuery}
                onChange={(event) => {
                  setSearchQuery(event.currentTarget.value);
                  setActiveMatchIndex(0);
                }}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    event.preventDefault();
                    stepMatch(event.shiftKey ? "prev" : "next");
                  } else if (event.key === "Escape") {
                    event.preventDefault();
                    closeSearch();
                  }
                }}
                placeholder="Find in PDF…"
                aria-label="Search PDF text"
                className="h-6 w-40 bg-transparent px-1.5 text-xs text-foreground placeholder:text-muted-foreground/70 outline-none"
              />
              <span className="min-w-[3.25rem] text-right font-mono text-3xs tabular-nums text-muted-foreground">
                {indexingSearch
                  ? "…"
                  : searchQuery.trim().length === 0
                    ? ""
                    : searchMatches.length === 0
                      ? "0 / 0"
                      : `${safeMatchIndex + 1} / ${searchMatches.length}`}
              </span>
              <DockActionButton
                label="Previous match"
                disabled={searchMatches.length === 0}
                onClick={() => stepMatch("prev")}
              >
                <ChevronUpIcon className="size-3.5" />
              </DockActionButton>
              <DockActionButton
                label="Next match"
                disabled={searchMatches.length === 0}
                onClick={() => stepMatch("next")}
              >
                <ChevronDownIcon className="size-3.5" />
              </DockActionButton>
              <DockActionButton label="Close search" onClick={closeSearch}>
                <XIcon className="size-3.5" />
              </DockActionButton>
            </div>
          ) : null}

          {/* Main scrollable page stage */}
          <div
            ref={setScrollEl}
            data-pdf-viewport="true"
            onScroll={handleScroll}
            className="min-h-0 flex-1 overflow-auto"
          >
            {loading && !doc ? (
              <div className="flex h-full min-h-48 flex-col items-center justify-center gap-3 p-8 text-muted-foreground">
                <Spinner size="lg" />
                <span className="text-xs">Rendering document…</span>
              </div>
            ) : doc ? (
              <div className="mx-auto flex min-w-fit flex-col items-center gap-5 px-6 pt-6 pb-20">
                {doc.pageDimensions.map((dims, index) => {
                  const pageNumber = index + 1;
                  const activeMatchInPage =
                    activeMatch && activeMatch.pageNumber === pageNumber
                      ? activeMatch.matchIndexInPage
                      : -1;
                  return (
                    <PdfPageView
                      key={`${doc.identity}:${pageNumber}`}
                      pdf={doc.proxy}
                      pageNumber={pageNumber}
                      baseDimensions={dims}
                      scale={effectiveScale}
                      rotation={rotation}
                      darkPages={darkPages}
                      searchQuery={searchOpen ? searchQuery : ""}
                      activeMatchInPage={activeMatchInPage}
                      initialVisiblePage={initialSavedState?.currentPage ?? 1}
                      active={active}
                      scrollRoot={scrollEl}
                      registerPageElement={registerPageElement}
                      onNavigateDestination={navigateToDestination}
                    />
                  );
                })}
              </div>
            ) : null}
          </div>

          {/* Floating frosted-glass bottom control dock */}
          {doc ? (
            <div className="pointer-events-none absolute inset-x-0 bottom-4 z-20 flex justify-center px-3">
              <div
                role="toolbar"
                aria-label="PDF controls"
                data-pdf-slot="dock"
                className="surface-glass pointer-events-auto flex max-w-full items-center gap-0.5 rounded-xl border border-border/60 px-1.5 py-1"
              >
                <DockActionButton
                  label={railOpen ? "Hide pages & outline" : "Show pages & outline"}
                  active={railOpen}
                  onClick={() => setRailOpen((open) => !open)}
                >
                  <PanelLeftIcon className="size-3.5" />
                </DockActionButton>

                <DockDivider />

                <DockActionButton
                  label="Previous page"
                  disabled={currentPage <= 1}
                  onClick={() => scrollToPage(currentPage - 1)}
                >
                  <ChevronLeftIcon className="size-3.5" />
                </DockActionButton>

                <div className="flex items-center gap-1 px-0.5 font-mono text-2xs tabular-nums text-muted-foreground">
                  <input
                    type="text"
                    inputMode="numeric"
                    aria-label="Current page"
                    value={pageDraft ?? String(currentPage)}
                    onFocus={(event) => {
                      setPageDraft(String(currentPage));
                      event.currentTarget.select();
                    }}
                    onChange={(event) =>
                      setPageDraft(event.currentTarget.value.replace(/[^0-9]/g, ""))
                    }
                    onBlur={commitPageDraft}
                    onKeyDown={(event) => {
                      if (event.key === "Enter") {
                        commitPageDraft();
                        event.currentTarget.blur();
                      } else if (event.key === "Escape") {
                        setPageDraft(null);
                        event.currentTarget.blur();
                      }
                    }}
                    className="h-5 w-8 rounded-md bg-foreground/5 text-center text-foreground outline-none transition-colors hover:bg-foreground/10 focus:bg-foreground/10 focus:ring-1 focus:ring-ring"
                  />
                  <span className="select-none opacity-65">/</span>
                  <span className="min-w-4 text-center select-none">{pageCount}</span>
                </div>

                <DockActionButton
                  label="Next page"
                  disabled={currentPage >= pageCount}
                  onClick={() => scrollToPage(currentPage + 1)}
                >
                  <ChevronRightIcon className="size-3.5" />
                </DockActionButton>

                <DockDivider />

                <DockActionButton label="Zoom out" onClick={zoomOut}>
                  <MinusIcon className="size-3.5" />
                </DockActionButton>

                <Popover open={zoomMenuOpen} onOpenChange={setZoomMenuOpen}>
                  <PopoverTrigger
                    render={
                      <Button
                        type="button"
                        variant="ghost"
                        size="xs"
                        aria-label={`Zoom level ${Math.round(effectiveScale * 100)}%`}
                        className="min-w-11"
                      >
                        <span className="font-mono text-2xs tabular-nums">{zoomPercentLabel}</span>
                      </Button>
                    }
                  />
                  <PopoverPopup side="top" sideOffset={10} padding="compact" className="w-36">
                    <div className="flex flex-col gap-0.5">
                      <button
                        type="button"
                        onClick={() => {
                          setZoomMode("fit-width");
                          setZoomMenuOpen(false);
                        }}
                        className="flex w-full cursor-pointer items-center justify-between rounded-md px-2 py-1.5 text-left text-xs text-foreground hover:bg-accent"
                      >
                        <span className="flex items-center gap-1.5">
                          <Maximize2Icon className="size-3 text-muted-foreground" />
                          Fit width
                        </span>
                        {zoomMode === "fit-width" ? (
                          <CheckIcon className="size-3 text-primary" />
                        ) : null}
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setZoomMode("fit-page");
                          setZoomMenuOpen(false);
                        }}
                        className="flex w-full cursor-pointer items-center justify-between rounded-md px-2 py-1.5 text-left text-xs text-foreground hover:bg-accent"
                      >
                        <span>Fit page</span>
                        {zoomMode === "fit-page" ? (
                          <CheckIcon className="size-3 text-primary" />
                        ) : null}
                      </button>
                      <div className="my-1 h-px bg-border/60" />
                      {PDF_ZOOM_PRESETS.map((preset) => {
                        const selected =
                          zoomMode === "custom" && Math.abs(customScale - preset) < 0.01;
                        return (
                          <button
                            key={preset}
                            type="button"
                            onClick={() => {
                              setZoomMode("custom");
                              setCustomScale(preset);
                              setZoomMenuOpen(false);
                            }}
                            className="flex w-full cursor-pointer items-center justify-between rounded-md px-2 py-1 text-left font-mono text-xs tabular-nums text-foreground hover:bg-accent"
                          >
                            <span>{Math.round(preset * 100)}%</span>
                            {selected ? <CheckIcon className="size-3 text-primary" /> : null}
                          </button>
                        );
                      })}
                    </div>
                  </PopoverPopup>
                </Popover>

                <DockActionButton label="Zoom in" onClick={zoomIn}>
                  <PlusIcon className="size-3.5" />
                </DockActionButton>

                <DockDivider />

                <DockActionButton
                  label="Rotate clockwise"
                  onClick={() => setRotation((current) => normalizeRotation(current + 90))}
                >
                  <RotateCwIcon className="size-3.5" />
                </DockActionButton>

                <DockActionButton
                  label="Find in PDF (⌘F)"
                  active={searchOpen}
                  onClick={() => (searchOpen ? closeSearch() : openSearch())}
                >
                  <SearchIcon className="size-3.5" />
                </DockActionButton>

                <DockDivider />

                <DockActionButton
                  label={darkToggleLabel}
                  active={darkPages}
                  onClick={() =>
                    setPageAppearance((current) => togglePdfDarkPages(current, appAppearance))
                  }
                >
                  {darkPages ? <SunIcon className="size-3.5" /> : <MoonIcon className="size-3.5" />}
                </DockActionButton>
              </div>
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}
