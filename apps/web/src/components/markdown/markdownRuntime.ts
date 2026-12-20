import {
  createMarkdownSnapshotCompiler,
  type MarkdownSnapshotCompiler,
} from "@stream-mdx/worker/direct";
import {
  defaultUrlTransform,
  type Block,
  type CodeHighlightTheme,
  type ContentPolicy,
  type HtmlOptions,
  type LinkDestinationOptions,
  type MathParseOptions,
  type SyntaxExtensionDescriptor,
  type UrlTransform,
} from "@stream-mdx/core";
import type { EngineExtensions } from "@stream-mdx/worker/engine";
import type {
  AnimatedOptions,
  MathEngine,
  MermaidEngine,
  StreamingFeatureFlags,
} from "@stream-mdx/react";
import { defaultSchema } from "rehype-sanitize";
import { useMemo } from "react";
import { THREAD_LINK_PROTOCOL } from "@t3tools/shared/threadLinks";
import { resolveAppearanceForMode } from "../../appearanceRuntime";
import { useClientSettings } from "../../hooks/useSettings";
import { useTheme } from "../../hooks/useTheme";
import {
  usesHighContrastSyntaxTheme,
  syntaxThemeRegistration,
  VS_CODE_HIGH_CONTRAST,
  VS_CODE_HIGH_CONTRAST_LIGHT,
} from "../../lib/syntaxHighlighting";
import { chatMarkdownMathEngine } from "./MarkdownMath";
import BaseMarkdownWorker from "./markdownWorker?worker";
import { useThemedMermaidEngine } from "../chat/ThemedMermaidBlock";
import { createBaseMarkdownExtensions, BASE_MARKDOWN_EXTENSION_ID } from "./baseMarkdownExtensions";

const baseMarkdownEngineExtensions = createBaseMarkdownExtensions();
const highContrastThemes = { light: VS_CODE_HIGH_CONTRAST, dark: VS_CODE_HIGH_CONTRAST };
const highContrastLightThemes = {
  light: VS_CODE_HIGH_CONTRAST_LIGHT,
  dark: VS_CODE_HIGH_CONTRAST_LIGHT,
};

// Base renders pure Markdown + sanitized HTML with no registered restricted MDX
// components. Using `contentPolicy: "markdown"` avoids scanning malformed angle
// brackets (such as `[file](</Users/...)`) as JSX/MDX component tags.
export const BASE_MARKDOWN_CONTENT_POLICY: ContentPolicy = "markdown";

// Precompute the static rehype-sanitize -> stream-mdx HTML policy once at
// module load instead of rebuilding it on every mounted message.
const BASE_HTML_SCHEMA_ATTRIBUTES = (() => {
  const attributes = Object.fromEntries(
    Object.entries(defaultSchema.attributes ?? {}).map(([tag, definitions]) => [
      tag,
      (definitions as readonly (string | readonly [string, ...unknown[]])[])
        .map((definition) => (typeof definition === "string" ? definition : definition[0]))
        .filter((name) => tag !== "*" || name !== "title")
        .map((name) =>
          name === "className"
            ? "class"
            : /^(?:data|aria)[A-Z]/u.test(name)
              ? name.replace(/[A-Z]/gu, (letter) => `-${letter.toLowerCase()}`)
              : name,
        ),
    ]),
  );
  return {
    ...attributes,
    code: [...(attributes.code ?? []), "data-code-meta", "data-inline-code"],
    blockquote: [...(attributes.blockquote ?? []), "data-alert"],
    div: [
      ...(attributes.div ?? []),
      "data-codex-artifact-template",
      "data-artifact-kind",
      "data-display-name",
      "data-gallery-kind",
      "data-skill-directory",
      "data-skill-name",
    ],
    a: [...(attributes.a ?? []), "data-pull-request-autolink"],
    img: [...(attributes.img ?? []), "data-local-src", "data-markdown-title", "data-standalone"],
  };
})();

const BASE_HTML_SANITIZATION = {
  tagNames: [...(defaultSchema.tagNames ?? [])],
  attributes: BASE_HTML_SCHEMA_ATTRIBUTES,
  protocols: {
    href: [
      ...(defaultSchema.protocols?.href ?? []),
      "file",
      "t3-citation",
      "t3-context",
      THREAD_LINK_PROTOCOL,
    ],
    src: [...(defaultSchema.protocols?.src ?? []), "file", "t3-context"],
  },
};

const BASE_SANITIZED_HTML_OPTIONS: HtmlOptions = {
  mode: "sanitize",
  sanitization: BASE_HTML_SANITIZATION,
  unmatchedAnchors: "literal-bare",
  standaloneSvg: "code",
};

const BASE_LITERAL_HTML_OPTIONS: HtmlOptions = {
  mode: "literal",
  sanitization: BASE_HTML_SANITIZATION,
  unmatchedAnchors: "literal-bare",
  standaloneSvg: "code",
};

const BASE_LINK_DESTINATIONS: LinkDestinationOptions = { windowsDrivePaths: "preserve" };
const BASE_MATH_OPTIONS: MathParseOptions = { singleDollar: "currency-safe" };
const BASE_FEATURES_PRESERVE_BREAKS: StreamingFeatureFlags = {
  tables: true,
  math: true,
  html: true,
  footnotes: true,
  callouts: "github-alerts",
  softBreaks: "preserve",
  codeHighlighting: "incremental",
  listIndentation: true,
};
const BASE_FEATURES_HARD_BREAKS: StreamingFeatureFlags = {
  ...BASE_FEATURES_PRESERVE_BREAKS,
  softBreaks: "hard",
};
const BASE_ANIMATED_LAST_BLOCK: AnimatedOptions = {
  scope: "last-block",
  className: "stream-word",
};

export interface BaseMarkdownRenderOptions {
  readonly lineBreaks: boolean;
  readonly parseRawHtml: boolean;
  readonly streamWordFade: boolean;
  readonly isStreaming: boolean;
  readonly pullRequestRepositoryUrl: string | null;
  readonly skillNames: readonly string[];
  readonly urlTransform?: UrlTransform;
}

export interface BaseMarkdownRenderConfig {
  readonly contentPolicy: ContentPolicy;
  readonly features: StreamingFeatureFlags;
  readonly mathOptions: MathParseOptions;
  readonly linkDestinations: LinkDestinationOptions;
  readonly html: HtmlOptions;
  readonly themes: { readonly light: CodeHighlightTheme; readonly dark: CodeHighlightTheme };
  readonly highlightEngine: "oniguruma";
  readonly extensionId: string;
  readonly engineExtensions: EngineExtensions;
  readonly syntax?: SyntaxExtensionDescriptor;
  readonly urlTransform: UrlTransform;
  readonly animated: AnimatedOptions | false;
  readonly engines: { readonly math: MathEngine; readonly mermaid: MermaidEngine };
}

export function createBaseMarkdownWorker(): Worker {
  return new BaseMarkdownWorker();
}

export interface BaseMarkdownAppendStream extends AsyncIterable<string> {
  readonly sent: string;
  readonly closed: boolean;
  push(chunk: string): void;
  close(): void;
}

/** An append-only, replayable source for a renderer that may restart or resubscribe. */
export function createBaseMarkdownAppendStream(
  initialText: string,
  initiallyClosed: boolean,
): BaseMarkdownAppendStream {
  const chunks: string[] = initialText.length > 0 ? [initialText] : [];
  const waiters = new Set<() => void>();
  let sent = initialText;
  let done = initiallyClosed;
  const wake = () => {
    for (const waiter of waiters) waiter();
    waiters.clear();
  };
  return {
    get sent() {
      return sent;
    },
    get closed() {
      return done;
    },
    push(chunk) {
      if (done || chunk.length === 0) return;
      chunks.push(chunk);
      sent += chunk;
      wake();
    },
    close() {
      if (done) return;
      done = true;
      wake();
    },
    [Symbol.asyncIterator]() {
      let index = 0;
      return {
        async next(): Promise<IteratorResult<string>> {
          while (index >= chunks.length) {
            if (done) return { value: undefined, done: true };
            await new Promise<void>((resolve) => waiters.add(resolve));
          }
          const chunk = chunks[index] ?? "";
          index += 1;
          return { value: chunk, done: false };
        },
      };
    },
  };
}

const MAX_SNAPSHOT_CACHE_ENTRIES = 512;

class MarkdownSnapshotLru {
  private readonly entries = new Map<string, Block[]>();

  get(key: string): Block[] | undefined {
    const blocks = this.entries.get(key);
    if (blocks === undefined) return undefined;
    this.entries.delete(key);
    this.entries.set(key, blocks);
    return blocks;
  }

  set(key: string, blocks: Block[]): void {
    this.entries.delete(key);
    this.entries.set(key, blocks);
    if (this.entries.size > MAX_SNAPSHOT_CACHE_ENTRIES) {
      const oldest = this.entries.keys().next().value;
      if (oldest !== undefined) this.entries.delete(oldest);
    }
  }

  get size(): number {
    return this.entries.size;
  }
}

export const baseMarkdownSnapshotCache = new MarkdownSnapshotLru();

export type MarkdownSnapshotPriority = "high" | "low";

class MarkdownSnapshotAbortError extends Error {
  constructor() {
    super("Markdown snapshot compilation aborted");
    this.name = "MarkdownSnapshotAbortError";
  }
}

export function isMarkdownSnapshotAbortError(error: unknown): boolean {
  return error instanceof MarkdownSnapshotAbortError;
}

interface QueuedSnapshotTask {
  readonly key: string | null;
  readonly run: () => Promise<void>;
  readonly cancel: (reason: unknown) => void;
}

/**
 * Two-lane admission queue that admits one snapshot compilation at a time
 * (so the worker never rejects bursts beyond `maxQueueSize`) while always
 * draining mounted/visible `"high"` requests ahead of idle `"low"` warm-up
 * batches, promoting queued `"low"` entries when a mounted message requests
 * them, demoting unmounted `"high"` entries when only low-priority callers
 * remain, and canceling unstarted entries when all callers abort.
 */
export function createSnapshotAdmissionQueue() {
  const highQueue: QueuedSnapshotTask[] = [];
  const lowQueue: QueuedSnapshotTask[] = [];
  let running = false;

  const drain = (): void => {
    if (running) return;
    const next = highQueue.shift() ?? lowQueue.shift();
    if (next === undefined) return;
    running = true;
    void Promise.resolve()
      .then(() => next.run())
      .finally(() => {
        running = false;
        drain();
      });
  };

  return {
    enqueue<T>(
      compile: () => Promise<T>,
      priority: MarkdownSnapshotPriority = "high",
      key: string | null = null,
    ): Promise<T> {
      return new Promise<T>((resolve, reject) => {
        const task: QueuedSnapshotTask = {
          key,
          run: () => Promise.resolve().then(compile).then(resolve, reject),
          cancel: reject,
        };
        if (priority === "high") {
          highQueue.push(task);
        } else {
          lowQueue.push(task);
        }
        drain();
      });
    },
    promote(key: string): boolean {
      const index = lowQueue.findIndex((task) => task.key === key);
      if (index === -1) return false;
      const [task] = lowQueue.splice(index, 1);
      if (task !== undefined) {
        highQueue.push(task);
        return true;
      }
      return false;
    },
    demote(key: string): boolean {
      const index = highQueue.findIndex((task) => task.key === key);
      if (index === -1) return false;
      const [task] = highQueue.splice(index, 1);
      if (task !== undefined) {
        lowQueue.push(task);
        return true;
      }
      return false;
    },
    cancel(key: string, reason: unknown): boolean {
      for (const queue of [highQueue, lowQueue]) {
        const index = queue.findIndex((task) => task.key === key);
        if (index !== -1) {
          const [task] = queue.splice(index, 1);
          task?.cancel(reason);
          return true;
        }
      }
      return false;
    },
  };
}

let snapshotCompiler: MarkdownSnapshotCompiler | undefined;
const snapshotAdmissionQueue = createSnapshotAdmissionQueue();
const pendingSnapshots = new Map<string, Promise<Block[]>>();
const pendingWaiters = new Map<string, { high: number; low: number }>();

function getSnapshotCompiler(): MarkdownSnapshotCompiler {
  if (snapshotCompiler === undefined) {
    const options = {
      extensions: createBaseMarkdownExtensions(),
      extensionId: BASE_MARKDOWN_EXTENSION_ID,
      maxQueueSize: 32,
    };
    snapshotCompiler = createMarkdownSnapshotCompiler(
      typeof window === "undefined" || typeof Worker === "undefined"
        ? options
        : { ...options, worker: createBaseMarkdownWorker() },
    );
  }
  return snapshotCompiler;
}

export const baseMarkdownSnapshotCompiler: MarkdownSnapshotCompiler = {
  compile(options) {
    return snapshotAdmissionQueue.enqueue(() => getSnapshotCompiler().compile(options), "high");
  },
};

function snapshotInit(config: BaseMarkdownRenderConfig) {
  return {
    contentPolicy: config.contentPolicy,
    docPlugins: {
      tables: true,
      math: true,
      html: true,
      footnotes: true,
      callouts: "github-alerts" as const,
      softBreaks: config.features.softBreaks ?? "preserve",
      codeHighlighting: "incremental" as const,
      listIndentation: true,
    },
    themes: config.themes,
    highlightEngine: config.highlightEngine,
    extensionId: config.extensionId,
    ...(config.syntax === undefined ? {} : { syntax: config.syntax }),
    html: config.html,
    mathOptions: config.mathOptions,
    linkDestinations: config.linkDestinations,
  };
}

function serializeThemeCacheKey(theme: CodeHighlightTheme): unknown {
  if (typeof theme === "string") return theme;
  if (
    typeof theme === "object" &&
    theme !== null &&
    "name" in theme &&
    typeof theme.name === "string"
  ) {
    return theme.name;
  }
  return theme;
}

const configCacheKeyPrefixCache = new WeakMap<BaseMarkdownRenderConfig, string>();

function getConfigCacheKeyPrefix(config: BaseMarkdownRenderConfig): string {
  const cached = configCacheKeyPrefixCache.get(config);
  if (cached !== undefined) return cached;
  const prefix = JSON.stringify({
    contentPolicy: config.contentPolicy,
    extensionId: config.extensionId,
    features: config.features,
    themes:
      config.themes === highContrastThemes
        ? VS_CODE_HIGH_CONTRAST.name
        : config.themes === highContrastLightThemes
          ? VS_CODE_HIGH_CONTRAST_LIGHT.name
          : {
              light: serializeThemeCacheKey(config.themes.light),
              dark: serializeThemeCacheKey(config.themes.dark),
            },
    highlightEngine: config.highlightEngine,
    syntax: config.syntax,
    html:
      config.html === BASE_SANITIZED_HTML_OPTIONS
        ? "base-sanitize"
        : config.html === BASE_LITERAL_HTML_OPTIONS
          ? "base-literal"
          : config.html,
    mathOptions: config.mathOptions,
    linkDestinations: config.linkDestinations,
  });
  configCacheKeyPrefixCache.set(config, prefix);
  return prefix;
}

export function baseMarkdownSnapshotCacheKey(
  text: string,
  config: BaseMarkdownRenderConfig,
): string {
  return `${getConfigCacheKeyPrefix(config)}\u0000${text}`;
}

function trackPendingWaiter(
  key: string,
  priority: MarkdownSnapshotPriority,
  signal: AbortSignal | undefined,
  compilation: Promise<Block[]>,
): void {
  let counts = pendingWaiters.get(key);
  if (counts === undefined) {
    counts = { high: 0, low: 0 };
    pendingWaiters.set(key, counts);
  }
  counts[priority] += 1;

  if (signal === undefined) return;
  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    const current = pendingWaiters.get(key);
    if (current === undefined) return;
    current[priority] = Math.max(0, current[priority] - 1);
    if (current.high === 0 && current.low === 0) {
      if (snapshotAdmissionQueue.cancel(key, new MarkdownSnapshotAbortError())) {
        pendingSnapshots.delete(key);
        pendingWaiters.delete(key);
      }
    } else if (current.high === 0 && current.low > 0) {
      snapshotAdmissionQueue.demote(key);
    }
  };
  signal.addEventListener("abort", release, { once: true });
  void compilation.then(
    () => {
      signal.removeEventListener("abort", release);
    },
    () => {
      signal.removeEventListener("abort", release);
    },
  );
}

export function compileBaseMarkdownSnapshot(
  text: string,
  config: BaseMarkdownRenderConfig,
  options?: {
    readonly priority?: MarkdownSnapshotPriority;
    readonly signal?: AbortSignal;
  },
): Promise<Block[]> {
  const signal = options?.signal;
  if (signal?.aborted) {
    return Promise.reject(new MarkdownSnapshotAbortError());
  }
  const priority: MarkdownSnapshotPriority = options?.priority ?? "high";
  const key = baseMarkdownSnapshotCacheKey(text, config);
  const cached = baseMarkdownSnapshotCache.get(key);
  if (cached !== undefined) return Promise.resolve(cached);
  const pending = pendingSnapshots.get(key);
  if (pending !== undefined) {
    if (priority === "high") {
      snapshotAdmissionQueue.promote(key);
    }
    trackPendingWaiter(key, priority, signal, pending);
    return pending;
  }

  const compilation = snapshotAdmissionQueue
    .enqueue(
      () => getSnapshotCompiler().compile({ text, init: snapshotInit(config) }),
      priority,
      key,
    )
    .then(({ blocks }) => {
      baseMarkdownSnapshotCache.set(key, blocks);
      return blocks;
    })
    .finally(() => {
      if (pendingSnapshots.get(key) === compilation) {
        pendingSnapshots.delete(key);
        pendingWaiters.delete(key);
      }
    });
  pendingSnapshots.set(key, compilation);
  trackPendingWaiter(key, priority, signal, compilation);
  return compilation;
}

function createSyntaxDescriptor(
  skillNames: readonly string[],
): SyntaxExtensionDescriptor | undefined {
  const inline: NonNullable<SyntaxExtensionDescriptor["inline"]>[number][] = [];
  const skills = [...new Set(skillNames.filter((name) => name.length > 0))].sort();
  if (skills.length > 0) {
    const names = skills.map((name) => name.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&"));
    inline.push({
      name: "skill",
      pattern: {
        source: `(?<![\\p{L}\\p{N}_])\\$(${names.join("|")})(?![\\p{L}\\p{N}_-])`,
        flags: "u",
      },
      trigger: "$",
      before: "Math",
      attrs: { name: 1 },
    });
  }

  return inline.length === 0 ? undefined : { contractVersion: 1, inline };
}

function stableThemeName(appearance: "light" | "dark", variantId: string, source: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < source.length; index += 1) {
    hash = Math.imul(hash ^ source.charCodeAt(index), 0x01000193);
  }
  const safeVariant = variantId.replace(/[^A-Za-z0-9_-]/gu, "-");
  return `t3-markdown-${appearance}-${safeVariant}-${(hash >>> 0).toString(36)}`;
}

interface CachedMarkdownTheme {
  readonly variant: unknown;
  readonly activePackageId: string | null | undefined;
  readonly theme: CodeHighlightTheme;
}

const markdownThemeCache: Record<"light" | "dark", CachedMarkdownTheme | undefined> = {
  light: undefined,
  dark: undefined,
};

function markdownTheme(appearance: "light" | "dark"): CodeHighlightTheme {
  const resolved = resolveAppearanceForMode(appearance);
  const variant = resolved?.variant;
  const activePackageId = resolved?.previewPackageId ?? resolved?.basePackageId;
  const cached = markdownThemeCache[appearance];
  if (
    cached !== undefined &&
    cached.variant === variant &&
    cached.activePackageId === activePackageId
  ) {
    return cached.theme;
  }

  let theme: CodeHighlightTheme;
  if (variant === null || variant === undefined || variant.syntax.tokens.length === 0) {
    if (usesHighContrastSyntaxTheme(activePackageId)) {
      theme = appearance === "dark" ? VS_CODE_HIGH_CONTRAST : VS_CODE_HIGH_CONTRAST_LIGHT;
    } else {
      theme = `github-${appearance}`;
    }
  } else {
    const source = JSON.stringify([variant.appearance, variant.syntax, variant.diff]);
    theme = syntaxThemeRegistration(stableThemeName(appearance, variant.id, source), variant);
  }
  markdownThemeCache[appearance] = { variant, activePackageId, theme };
  return theme;
}

export function useBaseMarkdownRenderConfig(
  options: BaseMarkdownRenderOptions,
): BaseMarkdownRenderConfig {
  const mermaidEngine = useThemedMermaidEngine();
  const { theme, appearanceMode, themeHalves, resolvedTheme } = useTheme();
  const codeTheme = useClientSettings((settings) => settings.codeTheme);
  const { lineBreaks, parseRawHtml, streamWordFade, isStreaming, skillNames, urlTransform } =
    options;
  const skillNamesKey = skillNames.join("\u0000");
  return useMemo(() => {
    const themes =
      codeTheme === VS_CODE_HIGH_CONTRAST.name
        ? highContrastThemes
        : codeTheme === VS_CODE_HIGH_CONTRAST_LIGHT.name
          ? highContrastLightThemes
          : { light: markdownTheme("light"), dark: markdownTheme("dark") };
    const features = lineBreaks ? BASE_FEATURES_HARD_BREAKS : BASE_FEATURES_PRESERVE_BREAKS;
    const html = parseRawHtml ? BASE_SANITIZED_HTML_OPTIONS : BASE_LITERAL_HTML_OPTIONS;
    const animated: AnimatedOptions | false =
      streamWordFade && isStreaming ? BASE_ANIMATED_LAST_BLOCK : false;
    const syntax = createSyntaxDescriptor(skillNames);
    return {
      contentPolicy: BASE_MARKDOWN_CONTENT_POLICY,
      features,
      mathOptions: BASE_MATH_OPTIONS,
      linkDestinations: BASE_LINK_DESTINATIONS,
      html,
      themes,
      highlightEngine: "oniguruma",
      extensionId: BASE_MARKDOWN_EXTENSION_ID,
      engineExtensions: baseMarkdownEngineExtensions,
      ...(syntax === undefined ? {} : { syntax }),
      urlTransform: urlTransform ?? defaultUrlTransform,
      animated,
      engines: { math: chatMarkdownMathEngine, mermaid: mermaidEngine },
    };
  }, [
    codeTheme,
    isStreaming,
    lineBreaks,
    parseRawHtml,
    resolvedTheme,
    theme,
    appearanceMode,
    themeHalves,
    skillNamesKey,
    streamWordFade,
    mermaidEngine,
    urlTransform,
  ]);
}
