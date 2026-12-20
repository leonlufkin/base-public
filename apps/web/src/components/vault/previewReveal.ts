/** How long a reveal waits for the preview to render the line it is looking for. */
const REVEAL_WAIT_MS = 2_000;
const MINIMUM_SNIPPET_CHARACTERS = 4;
const MAXIMUM_SNIPPET_CHARACTERS = 80;

/**
 * The longest run of plain text in a Markdown line: what the rendered note
 * shows for it in one text node, with markup and link syntax left out.
 * Null when the line has nothing distinctive enough to look for.
 */
export function previewSnippetOfLine(line: string): string | null {
  const withoutMarkers = line
    .slice(0, 2_000)
    .replace(
      /^[ \t]*(?:>[ \t]?)*(?:(?:[-*+]|\d{1,9}[.)])[ \t]+(?:\[[ xX]\][ \t]+)?|#{1,6}[ \t]+)?/,
      "",
    );
  let best = "";
  for (const run of withoutMarkers.split(/[*_`~[\]()<>|$!\\]+|https?:\/\/\S+/)) {
    const candidate = run.trim();
    if (candidate.length > best.length) best = candidate;
  }
  return best.length < MINIMUM_SNIPPET_CHARACTERS
    ? null
    : best.slice(0, MAXIMUM_SNIPPET_CHARACTERS);
}

function findTextElement(container: HTMLElement, snippet: string): HTMLElement | null {
  const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
    if (node.nodeValue?.includes(snippet)) return node.parentElement;
  }
  return null;
}

/**
 * Scrolls a rendered note to where a source line shows. The preview renders
 * a moment after its text arrives, so the line is looked for until it appears
 * or a short wait runs out. The returned function gives up early.
 */
export function revealLineInPreview(container: HTMLElement, line: string): () => void {
  const snippet = previewSnippetOfLine(line);
  if (snippet === null) return () => undefined;
  const scrollTo = (element: HTMLElement | null) => {
    element?.scrollIntoView({ block: "center" });
    return element !== null;
  };
  if (scrollTo(findTextElement(container, snippet))) return () => undefined;
  const observer = new MutationObserver(() => {
    if (scrollTo(findTextElement(container, snippet))) stop();
  });
  const timer = window.setTimeout(() => observer.disconnect(), REVEAL_WAIT_MS);
  const stop = () => {
    observer.disconnect();
    window.clearTimeout(timer);
  };
  observer.observe(container, { childList: true, subtree: true, characterData: true });
  return stop;
}
