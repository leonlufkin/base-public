import { use, useMemo, type ReactNode } from "react";
import type { InlineNodeViewProps, MathEngine } from "@stream-mdx/react";
import katex from "katex";
import "katex/dist/katex.min.css";
import { ChatMarkdownRendererContext } from "./markdownContext";

const KATEX_ERROR_CLASS = /class\s*=\s*["'][^"']*\bkatex-error\b/iu;
const KATEX_MAX_EXPAND = 200;
const MAX_KATEX_CACHE_ENTRIES = 4_096;

interface KatexRenderResult {
  readonly html: string;
  readonly hasError: boolean;
}

interface MacroSignature {
  readonly hasMacros: boolean;
  readonly key: string;
}

const EMPTY_MACRO_SIGNATURE: MacroSignature = Object.freeze({
  hasMacros: false,
  key: "",
});

const macroSignatureCache = new WeakMap<Readonly<Record<string, string>>, MacroSignature>();
const katexRenderCache = new Map<string, KatexRenderResult>();

function getMacroSignature(macros?: Readonly<Record<string, string>>): MacroSignature {
  if (macros === undefined) return EMPTY_MACRO_SIGNATURE;
  const cached = macroSignatureCache.get(macros);
  if (cached !== undefined) return cached;
  const keys = Object.keys(macros);
  if (keys.length === 0) {
    macroSignatureCache.set(macros, EMPTY_MACRO_SIGNATURE);
    return EMPTY_MACRO_SIGNATURE;
  }
  keys.sort();
  let key = "";
  for (let index = 0; index < keys.length; index += 1) {
    const name = keys[index]!;
    key += `${name}=${macros[name] ?? ""}\u0001`;
  }
  const signature: MacroSignature = { hasMacros: true, key };
  macroSignatureCache.set(macros, signature);
  return signature;
}

function readCachedKatexRender(cacheKey: string): KatexRenderResult | undefined {
  const cached = katexRenderCache.get(cacheKey);
  if (cached === undefined) return undefined;
  katexRenderCache.delete(cacheKey);
  katexRenderCache.set(cacheKey, cached);
  return cached;
}

function writeCachedKatexRender(cacheKey: string, result: KatexRenderResult): void {
  katexRenderCache.delete(cacheKey);
  katexRenderCache.set(cacheKey, result);
  if (katexRenderCache.size > MAX_KATEX_CACHE_ENTRIES) {
    const oldest = katexRenderCache.keys().next().value;
    if (oldest !== undefined) katexRenderCache.delete(oldest);
  }
}

export function clearKatexRenderCacheForTests(): void {
  katexRenderCache.clear();
}

function renderKatexHtml(
  tex: string,
  displayMode: boolean,
  macros?: Readonly<Record<string, string>>,
): KatexRenderResult {
  const macroSignature = getMacroSignature(macros);
  const cacheKey = `${displayMode ? "1" : "0"}:${macroSignature.key}\u0000${tex}`;
  const cached = readCachedKatexRender(cacheKey);
  if (cached !== undefined) return cached;

  let result: KatexRenderResult;
  try {
    const html = katex.renderToString(tex, {
      displayMode,
      trust: false,
      strict: "error",
      throwOnError: false,
      maxExpand: KATEX_MAX_EXPAND,
      ...(macroSignature.hasMacros && macros !== undefined ? { macros: { ...macros } } : {}),
    });
    result = {
      html,
      hasError: KATEX_ERROR_CLASS.test(html),
    };
  } catch {
    result = { html: "", hasError: true };
  }
  writeCachedKatexRender(cacheKey, result);
  return result;
}

function renderKatexOutput(
  tex: string,
  displayMode: boolean,
  macros?: Readonly<Record<string, string>>,
): ReactNode {
  const result = renderKatexHtml(tex, displayMode, macros);
  if (result.hasError && result.html.length === 0) {
    return (
      <span className="katex-error" data-km-katex-error="true">
        {tex}
      </span>
    );
  }
  return (
    <span
      className="chat-markdown-katex-output"
      data-km-katex-error={result.hasError ? "true" : undefined}
      // biome-ignore lint/security/noDangerouslySetInnerHtml: KaTeX output is trusted
      dangerouslySetInnerHTML={{ __html: result.html }}
    />
  );
}

/** Code's KaTeX settings, shared by the native math engine and its presentation wrapper. */
export const chatMarkdownMathEngine: MathEngine = Object.freeze({
  id: "km-katex-v1",
  render(tex: string, { displayMode }: { readonly displayMode: boolean }) {
    return renderKatexOutput(tex, displayMode);
  },
});

export function MarkdownMathPresentation({ node, children }: InlineNodeViewProps) {
  const markdownState = use(ChatMarkdownRendererContext);
  const isMathNode = node.kind === "math-inline" || node.kind === "math-display";
  const display = node.kind === "math-display";
  const tex = isMathNode ? node.tex : "";
  const mathMacros = markdownState?.mathMacros;
  const rendered = useMemo(
    () => (isMathNode ? renderKatexHtml(tex, display, mathMacros) : null),
    [display, isMathNode, mathMacros, tex],
  );

  if (!isMathNode || rendered === null) return children ?? null;

  const copySource = display ? `\\[\n${tex}\n\\]\n\n` : `\\(${tex}\\)`;
  const Wrapper = display ? "div" : "span";

  if (rendered.hasError) {
    return (
      <Wrapper
        className={
          display ? "katex-display chat-markdown-math-source" : "chat-markdown-math-source"
        }
        data-markdown-math={display ? "display" : "inline"}
        data-markdown-copy={copySource}
      >
        {display ? `\\[\n${tex}\n\\]` : `\\(${tex}\\)`}
      </Wrapper>
    );
  }

  return (
    <Wrapper
      className={display ? "chat-markdown-math-display" : undefined}
      data-markdown-math={display ? "display" : "inline"}
      data-markdown-copy={copySource}
    >
      <span
        className="chat-markdown-katex-output"
        // biome-ignore lint/security/noDangerouslySetInnerHtml: KaTeX output is trusted
        dangerouslySetInnerHTML={{ __html: rendered.html }}
      />
    </Wrapper>
  );
}
