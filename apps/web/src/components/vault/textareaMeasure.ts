const MIRRORED_STYLES = [
  "fontFamily",
  "fontSize",
  "fontWeight",
  "fontStyle",
  "fontVariantLigatures",
  "letterSpacing",
  "lineHeight",
  "tabSize",
  "textIndent",
  "wordSpacing",
  "paddingTop",
  "paddingRight",
  "paddingBottom",
  "paddingLeft",
] as const;

/**
 * Height in pixels of a soft-wrapped textarea's content up to a character
 * offset, padding included: where the caret's line ends when the caret is at
 * that offset. Measured in a hidden copy laid out like the textarea, because
 * a textarea does not say where its wrapped lines fall.
 */
export function measureTextareaHeightTo(textarea: HTMLTextAreaElement, offset: number): number {
  const mirror = document.createElement("div");
  const computed = getComputedStyle(textarea);
  for (const property of MIRRORED_STYLES) mirror.style[property] = computed[property];
  mirror.style.position = "absolute";
  mirror.style.visibility = "hidden";
  mirror.style.pointerEvents = "none";
  mirror.style.top = "0";
  mirror.style.left = "-99999px";
  mirror.style.boxSizing = "border-box";
  mirror.style.width = `${textarea.clientWidth}px`;
  mirror.style.whiteSpace = "pre-wrap";
  mirror.style.overflowWrap = "break-word";
  // A trailing newline has no height of its own in a block; the marker gives the last line one.
  mirror.textContent = `${textarea.value.slice(0, offset)}\u200b`;
  document.body.append(mirror);
  const height = mirror.offsetHeight;
  mirror.remove();
  return height;
}
