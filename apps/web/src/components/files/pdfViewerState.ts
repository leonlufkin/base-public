/**
 * Pure state and geometry helpers for the Base PDF viewer.
 * Kept DOM-free so zoom math, dark-page resolution, search indexing, and
 * revision-preserving document identity can be unit-tested directly.
 */

export type PdfZoomMode = "fit-width" | "fit-page" | "custom";

export type PdfPageAppearance = "auto" | "original" | "dark";

export const PDF_MIN_ZOOM = 0.4;
export const PDF_MAX_ZOOM = 3.5;
export const PDF_ZOOM_PRESETS = [0.5, 0.75, 1, 1.25, 1.5, 2, 2.5] as const;

export interface PdfPageDimensions {
  readonly width: number;
  readonly height: number;
}

export interface PdfSearchMatch {
  /** 1-based page number. */
  readonly pageNumber: number;
  /** Match index within the page (0-based). */
  readonly matchIndexInPage: number;
  /** Character start index inside the concatenated page text. */
  readonly start: number;
  /** Character end index (exclusive) inside the concatenated page text. */
  readonly end: number;
}

export function clampZoom(scale: number): number {
  if (!Number.isFinite(scale)) return 1;
  return Math.min(PDF_MAX_ZOOM, Math.max(PDF_MIN_ZOOM, Math.round(scale * 1000) / 1000));
}

export function stepZoom(currentScale: number, direction: "in" | "out"): number {
  const safe = clampZoom(currentScale);
  if (direction === "in") {
    const nextPreset = PDF_ZOOM_PRESETS.find((preset) => preset > safe + 0.02);
    return clampZoom(nextPreset ?? safe * 1.2);
  }
  for (let i = PDF_ZOOM_PRESETS.length - 1; i >= 0; i -= 1) {
    const preset = PDF_ZOOM_PRESETS[i];
    if (preset !== undefined && preset < safe - 0.02) {
      return clampZoom(preset);
    }
  }
  return clampZoom(safe / 1.2);
}

export function normalizeRotation(degrees: number): 0 | 90 | 180 | 270 {
  const normalized = (((Math.round(degrees / 90) * 90) % 360) + 360) % 360;
  if (normalized === 90 || normalized === 180 || normalized === 270) return normalized;
  return 0;
}

export function rotatedDimensions(
  base: PdfPageDimensions,
  rotation: 0 | 90 | 180 | 270,
): PdfPageDimensions {
  return rotation === 90 || rotation === 270 ? { width: base.height, height: base.width } : base;
}

export function computeFitWidthScale(
  pageWidth: number,
  containerWidth: number,
  horizontalPadding = 48,
): number {
  if (pageWidth <= 0 || containerWidth <= horizontalPadding) return 1;
  return clampZoom((containerWidth - horizontalPadding) / pageWidth);
}

export function computeFitPageScale(
  page: PdfPageDimensions,
  container: PdfPageDimensions,
  horizontalPadding = 48,
  verticalPadding = 96,
): number {
  if (
    page.width <= 0 ||
    page.height <= 0 ||
    container.width <= horizontalPadding ||
    container.height <= verticalPadding
  ) {
    return 1;
  }
  const widthScale = (container.width - horizontalPadding) / page.width;
  const heightScale = (container.height - verticalPadding) / page.height;
  return clampZoom(Math.min(widthScale, heightScale));
}

export function resolveEffectiveScale(input: {
  readonly mode: PdfZoomMode;
  readonly customScale: number;
  readonly referencePage: PdfPageDimensions | null;
  readonly container: PdfPageDimensions;
  readonly rotation: 0 | 90 | 180 | 270;
}): number {
  if (input.mode === "custom" || input.referencePage === null) {
    return clampZoom(input.customScale);
  }
  const page = rotatedDimensions(input.referencePage, input.rotation);
  if (input.mode === "fit-page") {
    return computeFitPageScale(page, input.container);
  }
  return computeFitWidthScale(page.width, input.container.width);
}

/**
 * Resolves whether PDF pages should render in dark ink mode.
 * By default (`auto`), PDF pages follow the active Base appearance so dark mode
 * feels native without blinding white sheets.
 */
export function resolvePdfDarkPages(
  appearance: PdfPageAppearance,
  resolvedTheme: "light" | "dark",
): boolean {
  if (appearance === "dark") return true;
  if (appearance === "original") return false;
  return resolvedTheme === "dark";
}

/**
 * Toggles page dark mode relative to the active app theme.
 * Returning to the theme's natural state restores `"auto"` so later theme
 * switches continue to follow the app automatically.
 */
export function togglePdfDarkPages(
  current: PdfPageAppearance,
  resolvedTheme: "light" | "dark",
): PdfPageAppearance {
  const currentlyDark = resolvePdfDarkPages(current, resolvedTheme);
  const nextDark = !currentlyDark;
  const naturalDark = resolvedTheme === "dark";
  if (nextDark === naturalDark) return "auto";
  return nextDark ? "dark" : "original";
}

/**
 * Normalizes a PDF URL for identity comparison by stripping the workspace
 * revision parameter so live recompiles (e.g. LaTeX / Typst) preserve the
 * reader's current page and zoom level.
 */
export function pdfSourceIdentity(src: string): string {
  try {
    const parsed = new URL(src, "https://base.invalid");
    parsed.searchParams.delete("workspace-revision");
    parsed.hash = "";
    return `${parsed.origin}${parsed.pathname}${parsed.search}`;
  } catch {
    return src.split("#", 1)[0] ?? src;
  }
}

/** Only open safe web or mailto destinations from PDF link annotations. */
export function isSafePdfExternalUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return (
      parsed.protocol === "http:" || parsed.protocol === "https:" || parsed.protocol === "mailto:"
    );
  } catch {
    return false;
  }
}

export function findPdfTextMatches(
  pageTexts: ReadonlyMap<number, string>,
  rawQuery: string,
): ReadonlyArray<PdfSearchMatch> {
  const query = rawQuery.trim().toLowerCase();
  if (query.length === 0) return [];

  const matches: PdfSearchMatch[] = [];
  const sortedPages = [...pageTexts.keys()].toSorted((a, b) => a - b);
  for (const pageNumber of sortedPages) {
    const text = pageTexts.get(pageNumber);
    if (!text) continue;
    const lower = text.toLowerCase();
    let searchFrom = 0;
    let matchIndexInPage = 0;
    while (searchFrom <= lower.length - query.length) {
      const found = lower.indexOf(query, searchFrom);
      if (found < 0) break;
      matches.push({
        pageNumber,
        matchIndexInPage,
        start: found,
        end: found + query.length,
      });
      matchIndexInPage += 1;
      searchFrom = found + Math.max(1, query.length);
    }
  }
  return matches;
}

export function stepSearchMatchIndex(
  currentIndex: number,
  totalMatches: number,
  direction: "next" | "prev",
): number {
  if (totalMatches <= 0) return -1;
  if (currentIndex < 0 || currentIndex >= totalMatches) {
    return direction === "next" ? 0 : totalMatches - 1;
  }
  return direction === "next"
    ? (currentIndex + 1) % totalMatches
    : (currentIndex - 1 + totalMatches) % totalMatches;
}

export function clampPageNumber(page: number, pageCount: number): number {
  if (pageCount <= 0) return 1;
  if (!Number.isFinite(page)) return 1;
  return Math.min(pageCount, Math.max(1, Math.round(page)));
}

export function computeReadingProgress(
  scrollTop: number,
  scrollHeight: number,
  clientHeight: number,
): number {
  const maxScroll = scrollHeight - clientHeight;
  if (maxScroll <= 0) return 1;
  return Math.min(1, Math.max(0, scrollTop / maxScroll));
}

export function computeVisiblePageNumber(
  pageTops: ReadonlyArray<{
    readonly pageNumber: number;
    readonly top: number;
    readonly height: number;
  }>,
  viewportTop: number,
  viewportHeight: number,
): number {
  if (pageTops.length === 0) return 1;
  const anchorY = viewportTop + viewportHeight * 0.35;
  let bestPage = pageTops[0]?.pageNumber ?? 1;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const page of pageTops) {
    if (anchorY >= page.top && anchorY <= page.top + page.height) {
      return page.pageNumber;
    }
    const center = page.top + page.height / 2;
    const distance = Math.abs(center - anchorY);
    if (distance < bestDistance) {
      bestDistance = distance;
      bestPage = page.pageNumber;
    }
  }
  return bestPage;
}
