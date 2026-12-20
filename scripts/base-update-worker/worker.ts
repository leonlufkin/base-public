// @effect-diagnostics globalFetch:off

export type R2Range =
  | { readonly offset: number; readonly length?: number }
  | { readonly suffix: number };

export interface R2GetOptions {
  readonly range?: R2Range;
}

export interface R2ObjectLike {
  readonly key: string;
  readonly size: number;
  readonly httpEtag: string;
  readonly uploaded: Date;
}

export interface R2ObjectBodyLike extends R2ObjectLike {
  readonly body: ReadableStream<Uint8Array>;
  text(): Promise<string>;
}

export interface R2BucketLike {
  head(key: string): Promise<R2ObjectLike | null>;
  get(key: string, options?: R2GetOptions): Promise<R2ObjectBodyLike | null>;
}

export interface BaseUpdateWorkerEnv {
  readonly BASE_UPDATES: R2BucketLike;
  readonly FEED_TOKEN?: string;
}

interface ParsedManifestSummary {
  readonly version: string | null;
  readonly releaseDate: string | null;
  readonly urls: ReadonlyArray<string>;
}

const ALLOWED_ARTIFACT_KEY_PATTERN =
  /^Base-\d+\.\d+\.\d+(?:-[A-Za-z0-9.]+)?-(?:arm64|x64)\.(?:zip|dmg)(?:\.blockmap)?$/;

const CONTENT_TYPES: Readonly<Record<string, string>> = {
  ".yml": "text/yaml; charset=utf-8",
  ".yaml": "text/yaml; charset=utf-8",
  ".zip": "application/zip",
  ".dmg": "application/x-apple-diskimage",
  ".blockmap": "application/octet-stream",
};

const BASE_SECURITY_HEADERS: Readonly<Record<string, string>> = {
  "X-Robots-Tag": "noindex, nofollow",
  "X-Content-Type-Options": "nosniff",
};

function getContentType(key: string): string {
  const dot = key.lastIndexOf(".");
  const ext = dot >= 0 ? key.slice(dot).toLowerCase() : "";
  return CONTENT_TYPES[ext] ?? "application/octet-stream";
}

function isMutableMetadataKey(key: string): boolean {
  return key === "latest-mac.yml";
}

export function isAllowedArtifactKey(key: string): boolean {
  return key === "latest-mac.yml" || ALLOWED_ARTIFACT_KEY_PATTERN.test(key);
}

function timingSafeEqualStrings(a: string, b: string): boolean {
  const maxLen = Math.max(a.length, b.length);
  let diff = a.length ^ b.length;
  for (let i = 0; i < maxLen; i++) {
    const charA = i < a.length ? a.charCodeAt(i) : 0;
    const charB = i < b.length ? b.charCodeAt(i) : 0;
    diff |= charA ^ charB;
  }
  return diff === 0;
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

export function parseLatestMacManifestSummary(raw: string): ParsedManifestSummary {
  const versionMatch = /^version:\s*['"]?([^'"\r\n]+)['"]?\s*$/m.exec(raw);
  const releaseDateMatch = /^releaseDate:\s*['"]?([^'"\r\n]+)['"]?\s*$/m.exec(raw);
  const urls: string[] = [];
  for (const match of raw.matchAll(/^\s*-\s+url:\s*['"]?([^'"\r\n]+)['"]?\s*$/gm)) {
    const url = match[1]?.trim();
    if (url) urls.push(url);
  }
  return {
    version: versionMatch?.[1]?.trim() ?? null,
    releaseDate: releaseDateMatch?.[1]?.trim() ?? null,
    urls,
  };
}

type ParsedByteRangeRequest =
  | { readonly kind: "open"; readonly start: number }
  | { readonly kind: "closed"; readonly start: number; readonly end: number }
  | { readonly kind: "suffix"; readonly suffixLength: number }
  | { readonly kind: "multi" }
  | { readonly kind: "unsatisfiable" }
  | null;

type SingleByteRangeRequest = Exclude<
  ParsedByteRangeRequest,
  null | { readonly kind: "unsatisfiable" } | { readonly kind: "multi" }
>;

function parseByteRangeHeader(header: string): ParsedByteRangeRequest {
  const trimmed = header.trim();
  if (/^bytes=/i.test(trimmed) && trimmed.includes(",")) {
    return { kind: "multi" };
  }
  const match = /^bytes=(\d*)-(\d*)$/i.exec(trimmed);
  if (!match) return null;
  const rawStart = match[1] ?? "";
  const rawEnd = match[2] ?? "";
  if (rawStart === "" && rawEnd === "") return { kind: "unsatisfiable" };

  if (rawStart === "") {
    const suffixLength = Number(rawEnd);
    if (!Number.isSafeInteger(suffixLength) || suffixLength <= 0) {
      return { kind: "unsatisfiable" };
    }
    return { kind: "suffix", suffixLength };
  }

  const start = Number(rawStart);
  if (!Number.isSafeInteger(start) || start < 0) {
    return { kind: "unsatisfiable" };
  }

  if (rawEnd === "") {
    return { kind: "open", start };
  }

  const end = Number(rawEnd);
  if (!Number.isSafeInteger(end) || end < start) {
    return { kind: "unsatisfiable" };
  }
  return { kind: "closed", start, end };
}

function resolveRangeBounds(
  parsed: SingleByteRangeRequest,
  totalSize: number,
): { readonly start: number; readonly end: number } | "unsatisfiable" {
  if (totalSize <= 0) return "unsatisfiable";

  if (parsed.kind === "suffix") {
    const start = Math.max(0, totalSize - parsed.suffixLength);
    return { start, end: totalSize - 1 };
  }

  if (parsed.start >= totalSize) return "unsatisfiable";
  const end = parsed.kind === "open" ? totalSize - 1 : Math.min(parsed.end, totalSize - 1);
  if (end < parsed.start) return "unsatisfiable";
  return { start: parsed.start, end };
}

function toR2Range(parsed: SingleByteRangeRequest): R2Range {
  switch (parsed.kind) {
    case "suffix":
      return { suffix: parsed.suffixLength };
    case "open":
      return { offset: parsed.start };
    case "closed":
      return { offset: parsed.start, length: parsed.end - parsed.start + 1 };
  }
}

function textResponse(
  status: number,
  body: string,
  extraHeaders?: Record<string, string>,
): Response {
  return new Response(body, {
    status,
    headers: {
      ...BASE_SECURITY_HEADERS,
      "Content-Type": "text/plain; charset=utf-8",
      ...extraHeaders,
    },
  });
}

// Builds are signed for development, not notarized, so macOS asks once before
// the first launch. Everything else a new Mac needs is set up inside the app.
const FIRST_LAUNCH_HTML = `<h2>First launch</h2>
    <ol>
      <li>Open the disk image and drag <strong>Base</strong> to Applications.</li>
      <li>Open Base. macOS says it cannot verify the developer: open <strong>System Settings → Privacy &amp; Security</strong>, choose <strong>Open Anyway</strong> for Base, and confirm. This is needed once; updates install on their own.</li>
      <li>In Base, open <strong>Settings → Providers</strong> and sign in to the agents you use (Claude Code, Codex, and others) with your own accounts.</li>
    </ol>`;

function renderIndexHtml(input: {
  readonly basePath: string;
  readonly version: string | null;
  readonly releaseDate: string | null;
  readonly dmgs: { readonly arm64: string | null; readonly x64: string | null };
}): string {
  const versionLabel = input.version ? `v${escapeHtml(input.version)}` : "No release published yet";
  const releaseDateLine = input.releaseDate
    ? `<p class="meta">Published: ${escapeHtml(input.releaseDate)}</p>`
    : "";
  const dmgLinks = [
    input.dmgs.arm64
      ? `<li><a href="${input.basePath}/${encodeURIComponent(input.dmgs.arm64)}">Download Base for Apple Silicon (arm64) — ${escapeHtml(input.dmgs.arm64)}</a></li>`
      : "",
    input.dmgs.x64
      ? `<li><a href="${input.basePath}/${encodeURIComponent(input.dmgs.x64)}">Download Base for Intel Mac (x64) — ${escapeHtml(input.dmgs.x64)}</a></li>`
      : "",
  ]
    .filter(Boolean)
    .join("\n        ");

  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>Base Desktop Updates</title>
    <style>
      body { font-family: -apple-system, BlinkMacSystemFont, sans-serif; max-width: 640px; margin: 48px auto; padding: 0 20px; color: #111; line-height: 1.5; }
      h1 { margin-bottom: 4px; }
      .meta { color: #555; margin-top: 0; }
      ul { padding-left: 20px; }
      li { margin: 8px 0; }
      code { background: #f2f2f2; padding: 2px 6px; border-radius: 4px; }
    </style>
  </head>
  <body>
    <h1>Base Desktop Updates (${versionLabel})</h1>
    ${releaseDateLine}
    <p>Installed copies of Base automatically check this Cloudflare R2 feed and download updates in the background.</p>
    ${dmgLinks ? `<h2>Bootstrap Installers (First-Time Setup)</h2>\n    <ul>\n        ${dmgLinks}\n    </ul>\n    ${FIRST_LAUNCH_HTML}` : "<p>Run <code>vp run release:base</code> to publish a build.</p>"}
    <p class="meta">Feed manifest: <a href="${input.basePath}/latest-mac.yml"><code>latest-mac.yml</code></a> &middot; <a href="${input.basePath}/healthz"><code>healthz</code></a></p>
  </body>
</html>
`;
}

async function readManifestFromBucket(bucket: R2BucketLike): Promise<ParsedManifestSummary> {
  const object = await bucket.get("latest-mac.yml");
  if (!object) {
    return { version: null, releaseDate: null, urls: [] };
  }
  const raw = await object.text();
  return parseLatestMacManifestSummary(raw);
}

async function findPublishedDmgs(
  bucket: R2BucketLike,
  version: string | null,
): Promise<{ readonly arm64: string | null; readonly x64: string | null }> {
  if (!version) {
    return { arm64: null, x64: null };
  }
  const arm64Key = `Base-${version}-arm64.dmg`;
  const x64Key = `Base-${version}-x64.dmg`;
  const [arm64Head, x64Head] = await Promise.all([bucket.head(arm64Key), bucket.head(x64Key)]);
  return {
    arm64: arm64Head ? arm64Key : null,
    x64: x64Head ? x64Key : null,
  };
}

function buildObjectHeaders(object: R2ObjectLike): Headers {
  const headers = new Headers(BASE_SECURITY_HEADERS);
  headers.set("Content-Type", getContentType(object.key));
  headers.set("Accept-Ranges", "bytes");
  headers.set(
    "Cache-Control",
    isMutableMetadataKey(object.key)
      ? "no-cache, no-store, must-revalidate"
      : "public, max-age=31536000, immutable",
  );
  headers.set("ETag", object.httpEtag);
  headers.set("Last-Modified", object.uploaded.toUTCString());
  return headers;
}

export async function handleBaseUpdateRequest(
  request: Request,
  env: BaseUpdateWorkerEnv,
): Promise<Response> {
  const method = request.method.toUpperCase();
  if (method !== "GET" && method !== "HEAD") {
    return textResponse(405, "Method Not Allowed", { Allow: "GET, HEAD" });
  }

  const configuredToken = env.FEED_TOKEN?.trim();
  if (!configuredToken) {
    return textResponse(503, "Feed not configured");
  }

  const url = new URL(request.url);
  const segments = url.pathname.split("/").filter((segment) => segment.length > 0);
  const candidateToken = segments[0];
  if (!candidateToken || !timingSafeEqualStrings(candidateToken, configuredToken)) {
    return textResponse(404, "Not Found");
  }

  // Only a single path level beneath /<token>/ is valid. Reject nested paths before touching R2.
  if (segments.length > 2) {
    return textResponse(404, "Not Found");
  }

  const basePath = `/${encodeURIComponent(configuredToken)}`;
  if (segments.length === 1 && !url.pathname.endsWith("/")) {
    return new Response(null, {
      status: 302,
      headers: {
        ...BASE_SECURITY_HEADERS,
        Location: `${basePath}/`,
        "Cache-Control": "no-cache, no-store, must-revalidate",
      },
    });
  }

  let subPath = segments[1] ?? "";
  try {
    subPath = decodeURIComponent(subPath);
  } catch {
    return textResponse(404, "Not Found");
  }

  if (subPath === "healthz") {
    const manifest = await readManifestFromBucket(env.BASE_UPDATES);
    const body = `${JSON.stringify({ ok: true, ...manifest })}\n`;
    return new Response(method === "HEAD" ? null : body, {
      status: 200,
      headers: {
        ...BASE_SECURITY_HEADERS,
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-cache, no-store, must-revalidate",
      },
    });
  }

  if (subPath === "" || subPath === "index.html") {
    const manifest = await readManifestFromBucket(env.BASE_UPDATES);
    const dmgs = await findPublishedDmgs(env.BASE_UPDATES, manifest.version);
    const html = renderIndexHtml({
      basePath,
      version: manifest.version,
      releaseDate: manifest.releaseDate,
      dmgs,
    });
    return new Response(method === "HEAD" ? null : html, {
      status: 200,
      headers: {
        ...BASE_SECURITY_HEADERS,
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-cache, no-store, must-revalidate",
      },
    });
  }

  if (subPath === "Base-latest-arm64.dmg" || subPath === "Base-latest-x64.dmg") {
    const arch = subPath.endsWith("-arm64.dmg") ? "arm64" : "x64";
    const manifest = await readManifestFromBucket(env.BASE_UPDATES);
    if (!manifest.version) {
      return textResponse(404, "Not Found");
    }
    const targetKey = `Base-${manifest.version}-${arch}.dmg`;
    const head = await env.BASE_UPDATES.head(targetKey);
    if (!head) {
      return textResponse(404, "Not Found");
    }
    return new Response(null, {
      status: 302,
      headers: {
        ...BASE_SECURITY_HEADERS,
        Location: `${basePath}/${encodeURIComponent(targetKey)}`,
        "Cache-Control": "no-cache, no-store, must-revalidate",
      },
    });
  }

  if (!isAllowedArtifactKey(subPath)) {
    return textResponse(404, "Not Found");
  }

  const rangeHeader = request.headers.get("Range");
  const parsedRange = rangeHeader ? parseByteRangeHeader(rangeHeader) : null;

  // Reject multi-range requests cleanly without streaming the full object:
  // electron-updater's multipleRangeDownloader rejects non-multipart 200
  // responses without aborting the stream, which can leak a 150MB+ unread
  // HTTP/3 stream on the shared Chromium net session before falling back.
  if (parsedRange?.kind === "multi") {
    return textResponse(501, "Multiple byte ranges are not supported", {
      "Accept-Ranges": "bytes",
      "Cache-Control": "no-store",
    });
  }

  if (method === "HEAD") {
    const head = await env.BASE_UPDATES.head(subPath);
    if (!head) {
      return textResponse(404, "Not Found");
    }
    const headers = buildObjectHeaders(head);
    if (parsedRange?.kind === "unsatisfiable") {
      headers.set("Content-Range", `bytes */${head.size}`);
      return new Response(null, { status: 416, headers });
    }
    if (parsedRange) {
      const bounds = resolveRangeBounds(parsedRange, head.size);
      if (bounds === "unsatisfiable") {
        headers.set("Content-Range", `bytes */${head.size}`);
        return new Response(null, { status: 416, headers });
      }
      headers.set("Content-Range", `bytes ${bounds.start}-${bounds.end}/${head.size}`);
      headers.set("Content-Length", String(bounds.end - bounds.start + 1));
      return new Response(null, { status: 206, headers });
    }
    headers.set("Content-Length", String(head.size));
    return new Response(null, { status: 200, headers });
  }

  if (parsedRange?.kind === "unsatisfiable") {
    const head = await env.BASE_UPDATES.head(subPath);
    if (!head) {
      return textResponse(404, "Not Found");
    }
    const headers = buildObjectHeaders(head);
    headers.set("Content-Range", `bytes */${head.size}`);
    return new Response(null, { status: 416, headers });
  }

  if (parsedRange) {
    let object: R2ObjectBodyLike | null;
    try {
      object = await env.BASE_UPDATES.get(subPath, { range: toR2Range(parsedRange) });
    } catch {
      const head = await env.BASE_UPDATES.head(subPath);
      if (!head) {
        return textResponse(404, "Not Found");
      }
      const headers = buildObjectHeaders(head);
      headers.set("Content-Range", `bytes */${head.size}`);
      return new Response(null, { status: 416, headers });
    }
    if (!object) {
      return textResponse(404, "Not Found");
    }
    const headers = buildObjectHeaders(object);
    const bounds = resolveRangeBounds(parsedRange, object.size);
    if (bounds === "unsatisfiable") {
      await object.body.cancel().catch(() => undefined);
      headers.set("Content-Range", `bytes */${object.size}`);
      return new Response(null, { status: 416, headers });
    }
    headers.set("Content-Range", `bytes ${bounds.start}-${bounds.end}/${object.size}`);
    headers.set("Content-Length", String(bounds.end - bounds.start + 1));
    return new Response(object.body, { status: 206, headers });
  }

  const object = await env.BASE_UPDATES.get(subPath);
  if (!object) {
    return textResponse(404, "Not Found");
  }

  const headers = buildObjectHeaders(object);
  const ifNoneMatch = request.headers.get("If-None-Match");
  if (ifNoneMatch && ifNoneMatch.trim() === object.httpEtag) {
    await object.body.cancel().catch(() => undefined);
    return new Response(null, { status: 304, headers });
  }

  headers.set("Content-Length", String(object.size));
  return new Response(object.body, { status: 200, headers });
}

export default {
  fetch(request: Request, env: BaseUpdateWorkerEnv): Promise<Response> {
    return handleBaseUpdateRequest(request, env);
  },
};
