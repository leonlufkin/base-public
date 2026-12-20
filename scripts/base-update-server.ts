#!/usr/bin/env node
// @effect-diagnostics nodeBuiltinImport:off globalConsole:off globalDate:off globalFetch:off

import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodeHttp from "node:http";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

export const DEFAULT_BASE_UPDATE_HOST = "127.0.0.1";
export const DEFAULT_BASE_UPDATE_PORT = 8449;
export const DEFAULT_BASE_UPDATE_FEED_DIR = NodePath.join(
  NodeOS.homedir(),
  ".local",
  "share",
  "base-updates",
);

export interface BaseUpdateServerOptions {
  readonly feedDir: string;
  readonly host?: string;
  readonly port?: number;
}

interface ParsedManifestSummary {
  readonly version: string | null;
  readonly releaseDate: string | null;
  readonly urls: ReadonlyArray<string>;
}

const CONTENT_TYPES: Readonly<Record<string, string>> = {
  ".yml": "text/yaml; charset=utf-8",
  ".yaml": "text/yaml; charset=utf-8",
  ".zip": "application/zip",
  ".dmg": "application/x-apple-diskimage",
  ".blockmap": "application/octet-stream",
  ".json": "application/json; charset=utf-8",
  ".sha256": "text/plain; charset=utf-8",
};

function getContentType(filePath: string): string {
  const ext = NodePath.extname(filePath).toLowerCase();
  return CONTENT_TYPES[ext] ?? "application/octet-stream";
}

function isMutableMetadataFile(filePath: string): boolean {
  const ext = NodePath.extname(filePath).toLowerCase();
  return ext === ".yml" || ext === ".yaml" || ext === ".json";
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function isWithinRoot(rootRealPath: string, candidateRealPath: string): boolean {
  const relative = NodePath.relative(rootRealPath, candidateRealPath);
  return relative === "" || (!relative.startsWith("..") && !NodePath.isAbsolute(relative));
}

async function resolveServableFile(
  rootRealPath: string,
  requestPathname: string,
): Promise<{ readonly realPath: string; readonly stat: NodeFS.Stats } | undefined> {
  let decoded: string;
  try {
    decoded = decodeURIComponent(requestPathname);
  } catch {
    return undefined;
  }
  if (!decoded || decoded.includes("\0")) return undefined;

  const candidate = NodePath.resolve(
    rootRealPath,
    `.${decoded.startsWith("/") ? decoded : `/${decoded}`}`,
  );
  if (!isWithinRoot(rootRealPath, candidate)) return undefined;

  try {
    const realPath = await NodeFSP.realpath(candidate);
    if (!isWithinRoot(rootRealPath, realPath)) return undefined;
    const stat = await NodeFSP.stat(realPath);
    if (!stat.isFile()) return undefined;
    return { realPath, stat };
  } catch {
    return undefined;
  }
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

async function readFeedStatus(rootRealPath: string): Promise<{
  readonly version: string | null;
  readonly releaseDate: string | null;
  readonly files: ReadonlyArray<string>;
  readonly dmgs: { readonly arm64: string | null; readonly x64: string | null };
}> {
  let manifest: ParsedManifestSummary = { version: null, releaseDate: null, urls: [] };
  try {
    const raw = await NodeFSP.readFile(NodePath.join(rootRealPath, "latest-mac.yml"), "utf8");
    manifest = parseLatestMacManifestSummary(raw);
  } catch {
    // No release published yet.
  }

  let entries: string[] = [];
  try {
    entries = (await NodeFSP.readdir(rootRealPath)).sort();
  } catch {
    entries = [];
  }

  const versionPrefix = manifest.version ? `Base-${manifest.version}-` : null;
  const findDmg = (arch: "arm64" | "x64"): string | null => {
    if (versionPrefix) {
      const exact = `${versionPrefix}${arch}.dmg`;
      if (entries.includes(exact)) return exact;
    }
    const matching = entries.filter((name) => name.endsWith(`-${arch}.dmg`));
    return matching.at(-1) ?? null;
  };

  return {
    version: manifest.version,
    releaseDate: manifest.releaseDate,
    files: entries,
    dmgs: {
      arm64: findDmg("arm64"),
      x64: findDmg("x64"),
    },
  };
}

interface ParsedByteRange {
  readonly start: number;
  readonly end: number;
}

function parseSingleByteRange(
  header: string,
  totalSize: number,
): ParsedByteRange | "unsatisfiable" | null {
  const match = /^bytes=(\d*)-(\d*)$/i.exec(header.trim());
  if (!match) return null;
  const rawStart = match[1] ?? "";
  const rawEnd = match[2] ?? "";
  if (rawStart === "" && rawEnd === "") return "unsatisfiable";
  if (totalSize === 0) return "unsatisfiable";

  if (rawStart === "") {
    const suffixLength = Number(rawEnd);
    if (!Number.isSafeInteger(suffixLength) || suffixLength <= 0) return "unsatisfiable";
    const start = Math.max(0, totalSize - suffixLength);
    return { start, end: totalSize - 1 };
  }

  const start = Number(rawStart);
  const end = rawEnd === "" ? totalSize - 1 : Math.min(Number(rawEnd), totalSize - 1);
  if (
    !Number.isSafeInteger(start) ||
    !Number.isSafeInteger(end) ||
    start < 0 ||
    start >= totalSize ||
    end < start
  ) {
    return "unsatisfiable";
  }
  return { start, end };
}

function renderIndexHtml(status: Awaited<ReturnType<typeof readFeedStatus>>): string {
  const versionLabel = status.version
    ? `v${escapeHtml(status.version)}`
    : "No release published yet";
  const releaseDateLine = status.releaseDate
    ? `<p class="meta">Published: ${escapeHtml(status.releaseDate)}</p>`
    : "";
  const dmgLinks = [
    status.dmgs.arm64
      ? `<li><a href="/${encodeURIComponent(status.dmgs.arm64)}">Download Base for Apple Silicon (arm64) — ${escapeHtml(status.dmgs.arm64)}</a></li>`
      : "",
    status.dmgs.x64
      ? `<li><a href="/${encodeURIComponent(status.dmgs.x64)}">Download Base for Intel Mac (x64) — ${escapeHtml(status.dmgs.x64)}</a></li>`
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
    <p>Installed copies of Base automatically check this tailnet feed and download updates in the background.</p>
    ${dmgLinks ? `<h2>Bootstrap Installers (First-Time Setup)</h2>\n    <ul>\n        ${dmgLinks}\n    </ul>` : "<p>Run <code>vp run release:base</code> on the Mac mini to publish a build.</p>"}
    <p class="meta">Feed manifest: <a href="/latest-mac.yml"><code>/latest-mac.yml</code></a> &middot; <a href="/healthz"><code>/healthz</code></a></p>
  </body>
</html>
`;
}

export function createBaseUpdateServer(options: BaseUpdateServerOptions): NodeHttp.Server {
  const configuredRoot = NodePath.resolve(options.feedDir);

  return NodeHttp.createServer(async (request, response) => {
    try {
      const method = request.method ?? "GET";
      if (method !== "GET" && method !== "HEAD") {
        response.writeHead(405, {
          Allow: "GET, HEAD",
          "Content-Type": "text/plain; charset=utf-8",
        });
        response.end("Method Not Allowed");
        return;
      }

      const rawUrl = request.url ?? "/";
      const pathname = rawUrl.split("?", 1)[0] ?? "/";
      const rootRealPath = await NodeFSP.realpath(configuredRoot);

      if (pathname === "/healthz") {
        const status = await readFeedStatus(rootRealPath);
        const body = `${JSON.stringify({ ok: true, ...status })}\n`;
        response.writeHead(200, {
          "Content-Type": "application/json; charset=utf-8",
          "Content-Length": Buffer.byteLength(body),
          "Cache-Control": "no-cache, no-store, must-revalidate",
        });
        if (method === "HEAD") {
          response.end();
        } else {
          response.end(body);
        }
        return;
      }

      if (pathname === "/" || pathname === "/index.html") {
        const status = await readFeedStatus(rootRealPath);
        const body = renderIndexHtml(status);
        response.writeHead(200, {
          "Content-Type": "text/html; charset=utf-8",
          "Content-Length": Buffer.byteLength(body),
          "Cache-Control": "no-cache, no-store, must-revalidate",
        });
        if (method === "HEAD") {
          response.end();
        } else {
          response.end(body);
        }
        return;
      }

      if (pathname === "/Base-latest-arm64.dmg" || pathname === "/Base-latest-x64.dmg") {
        const arch = pathname.endsWith("-arm64.dmg") ? "arm64" : "x64";
        const status = await readFeedStatus(rootRealPath);
        const target = status.dmgs[arch];
        if (!target) {
          response.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
          response.end("Not Found");
          return;
        }
        response.writeHead(302, {
          Location: `/${encodeURIComponent(target)}`,
          "Cache-Control": "no-cache, no-store, must-revalidate",
        });
        response.end();
        return;
      }

      const resolved = await resolveServableFile(rootRealPath, pathname);
      if (!resolved) {
        response.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
        response.end("Not Found");
        return;
      }

      const { realPath, stat } = resolved;
      const totalSize = stat.size;
      const contentType = getContentType(realPath);
      const cacheControl = isMutableMetadataFile(realPath)
        ? "no-cache, no-store, must-revalidate"
        : "public, max-age=31536000, immutable";
      const baseHeaders: NodeHttp.OutgoingHttpHeaders = {
        "Content-Type": contentType,
        "Accept-Ranges": "bytes",
        "Cache-Control": cacheControl,
        "Last-Modified": stat.mtime.toUTCString(),
      };

      const rangeHeader = request.headers.range;
      if (typeof rangeHeader === "string" && rangeHeader.trim().length > 0) {
        const parsedRange = parseSingleByteRange(rangeHeader, totalSize);
        if (parsedRange === "unsatisfiable") {
          response.writeHead(416, {
            ...baseHeaders,
            "Content-Range": `bytes */${totalSize}`,
          });
          response.end();
          return;
        }
        if (parsedRange !== null) {
          const chunkLength = parsedRange.end - parsedRange.start + 1;
          response.writeHead(206, {
            ...baseHeaders,
            "Content-Range": `bytes ${parsedRange.start}-${parsedRange.end}/${totalSize}`,
            "Content-Length": chunkLength,
          });
          if (method === "HEAD") {
            response.end();
            return;
          }
          const stream = NodeFS.createReadStream(realPath, {
            start: parsedRange.start,
            end: parsedRange.end,
          });
          stream.on("error", () => {
            if (!response.headersSent) {
              response.writeHead(500, { "Content-Type": "text/plain; charset=utf-8" });
            }
            response.end();
          });
          stream.pipe(response);
          return;
        }
      }

      response.writeHead(200, {
        ...baseHeaders,
        "Content-Length": totalSize,
      });
      if (method === "HEAD") {
        response.end();
        return;
      }
      const stream = NodeFS.createReadStream(realPath);
      stream.on("error", () => {
        if (!response.headersSent) {
          response.writeHead(500, { "Content-Type": "text/plain; charset=utf-8" });
        }
        response.end();
      });
      stream.pipe(response);
    } catch (error) {
      console.error("[base-update-server] request failed:", error);
      if (!response.headersSent) {
        response.writeHead(500, { "Content-Type": "text/plain; charset=utf-8" });
      }
      response.end("Internal Server Error");
    }
  });
}

if (import.meta.main) {
  const host = process.env.BASE_UPDATE_SERVER_HOST?.trim() || DEFAULT_BASE_UPDATE_HOST;
  const rawPort = process.env.BASE_UPDATE_SERVER_PORT?.trim();
  const port = rawPort ? Number(rawPort) : DEFAULT_BASE_UPDATE_PORT;
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    console.error(`[base-update-server] invalid BASE_UPDATE_SERVER_PORT: ${rawPort}`);
    process.exit(1);
  }
  const feedDir = NodePath.resolve(
    process.env.BASE_UPDATE_FEED_DIR?.trim() || DEFAULT_BASE_UPDATE_FEED_DIR,
  );
  NodeFS.mkdirSync(feedDir, { recursive: true });

  const server = createBaseUpdateServer({ feedDir, host, port });
  server.listen(port, host, () => {
    console.log(`[base-update-server] serving ${feedDir} on http://${host}:${port}`);
  });

  const shutdown = (signal: string) => {
    console.log(`[base-update-server] received ${signal}, shutting down`);
    server.close(() => process.exit(0));
  };
  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));
}
