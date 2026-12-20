import { Link } from "@tanstack/react-router";
import {
  AuthSettingsWriteScope,
  type ApertureLabRunsResult,
  type EnvironmentId,
} from "@t3tools/contracts";
import {
  ArrowLeftIcon,
  ArrowRightIcon,
  ExternalLinkIcon,
  HomeIcon,
  RotateCwIcon,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { usePreviewWebviewConfig } from "../../browser/previewWebviewConfigState";
import { isElectron } from "../../env";
import { readLocalApi } from "../../localApi";
import { apertureEnvironment } from "../../state/aperture";
import { useEnvironments } from "../../state/environments";
import { useEnvironmentsWithScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { WorkspacePageContainer } from "../WorkspacePageContainer";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import { Button } from "../ui/button";
import { SidebarInset } from "../ui/sidebar";

function bounded(text: string, limit = 160) {
  return text.length > limit ? `${text.slice(0, limit - 1)}…` : text;
}

/**
 * Only allow HTTPS origins (or loopback HTTP for local development) with no
 * embedded credentials before handing a URL to an Electron `<webview>` or
 * external-open call.
 */
export function parseSafeApertureWebUrl(raw: string | undefined): string | null {
  const trimmed = raw?.trim() ?? "";
  if (trimmed.length === 0) return null;
  try {
    const url = new URL(trimmed);
    const loopbackHttp =
      url.protocol === "http:" &&
      (url.hostname === "localhost" || url.hostname === "127.0.0.1" || url.hostname === "[::1]");
    if ((url.protocol !== "https:" && !loopbackHttp) || url.username || url.password) {
      return null;
    }
    return url.toString();
  } catch {
    return null;
  }
}

function openExternalApertureUrl(url: string) {
  const api = readLocalApi();
  if (api) {
    void api.shell.openExternal(url).catch(() => {
      window.open(url, "_blank", "noopener,noreferrer");
    });
    return;
  }
  window.open(url, "_blank", "noopener,noreferrer");
}

interface ElectronApertureWebviewElement extends HTMLElement {
  src: string;
  partition: string;
  webpreferences?: string;
  canGoBack?: () => boolean;
  canGoForward?: () => boolean;
  goBack?: () => void;
  goForward?: () => void;
  reload?: () => void;
  loadURL?: (url: string) => Promise<void>;
  getURL?: () => string;
}

interface WebviewNavigateEvent extends Event {
  readonly url?: string;
}

interface WebviewFailLoadEvent extends Event {
  readonly errorCode?: number;
  readonly errorDescription?: string;
  readonly isMainFrame?: boolean;
}

interface ApertureWebviewControls {
  readonly canGoBack: boolean;
  readonly canGoForward: boolean;
  readonly loading: boolean;
  readonly currentUrl: string;
  readonly goBack: () => void;
  readonly goForward: () => void;
  readonly reload: () => void;
  readonly goHome: () => void;
}

type RunList =
  | { status: "loading" | "failed" }
  | { status: "ready"; result: ApertureLabRunsResult };

/** Only mounted for a connected, permitted, enabled server. Nothing is persisted or sent to chat. */
function ApertureRuns({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const listRuns = useAtomCommand(apertureEnvironment.labRuns, {
    reportDefect: false,
    reportFailure: false,
  });
  const [list, setList] = useState<RunList>({ status: "loading" });
  const [refresh, setRefresh] = useState(0);
  useEffect(() => {
    let active = true;
    void listRuns({ environmentId, input: {} }).then((reply) => {
      if (!active) return;
      setList(
        reply._tag === "Success" ? { status: "ready", result: reply.value } : { status: "failed" },
      );
    });
    return () => {
      active = false;
    };
  }, [environmentId, listRuns, refresh]);

  return (
    <section aria-label="Aperture runs" className="flex flex-col gap-3">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-base font-medium">Recent runs</h2>
        <Button
          disabled={list.status === "loading"}
          onClick={() => {
            setList({ status: "loading" });
            setRefresh((n) => n + 1);
          }}
          size="sm"
          variant="outline"
        >
          Refresh
        </Button>
      </div>
      {list.status === "loading" ? <p role="status">Loading runs…</p> : null}
      {list.status === "failed" ? (
        <p role="alert">Could not load runs. Check this server’s Aperture settings and refresh.</p>
      ) : null}
      {list.status === "ready" ? (
        <>
          <p className="break-all text-sm text-muted-foreground">
            Project:{" "}
            <bdi>
              {bounded(list.result.entity)} / {bounded(list.result.project)}
            </bdi>
          </p>
          {list.result.runs.length === 0 ? (
            <p>No runs in this project yet.</p>
          ) : (
            <ul className="divide-y divide-border rounded-md border border-border">
              {list.result.runs.map((run) => (
                <li
                  className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 px-3 py-2"
                  key={run.id}
                >
                  <div className="min-w-0 flex-1 basis-48 break-all">
                    <bdi className="font-medium">{bounded(run.name) || "Unnamed run"}</bdi>
                    <div className="text-xs text-muted-foreground">
                      ID: <bdi>{bounded(run.id)}</bdi>
                    </div>
                  </div>
                  <span className="max-w-full break-all text-sm">
                    State: <bdi>{bounded(run.state || "Unknown", 64)}</bdi>
                  </span>
                </li>
              ))}
            </ul>
          )}
        </>
      ) : null}
    </section>
  );
}

/**
 * Full Aperture web app embedded in an Electron `<webview>` using the environment's
 * approved persistent preview partition so logins persist across restarts and
 * Aperture's `X-Frame-Options` / `frame-ancestors` headers do not block rendering.
 */
function ApertureWebview({
  environmentId,
  webUrl,
  onControlsChange,
}: {
  readonly environmentId: EnvironmentId;
  readonly webUrl: string;
  readonly onControlsChange: (controls: ApertureWebviewControls | null) => void;
}) {
  const webviewConfig = usePreviewWebviewConfig(environmentId);
  const webviewRef = useRef<ElectronApertureWebviewElement | null>(null);
  const [canGoBack, setCanGoBack] = useState(false);
  const [canGoForward, setCanGoForward] = useState(false);
  const [loading, setLoading] = useState(true);
  const [currentUrl, setCurrentUrl] = useState(webUrl);
  const [loadError, setLoadError] = useState<string | null>(null);

  const syncHistory = useCallback(() => {
    const el = webviewRef.current;
    if (!el) return;
    try {
      setCanGoBack(Boolean(el.canGoBack?.()));
      setCanGoForward(Boolean(el.canGoForward?.()));
      const nextUrl = el.getURL?.();
      if (nextUrl && nextUrl !== "about:blank") {
        setCurrentUrl(nextUrl);
      }
    } catch {
      // Guest webContents may not be ready yet during initial attach.
    }
  }, []);

  const goBack = useCallback(() => {
    const el = webviewRef.current;
    if (!el) return;
    try {
      if (el.canGoBack?.()) el.goBack?.();
    } catch {
      // Ignore navigation errors while guest is re-attaching.
    }
  }, []);

  const goForward = useCallback(() => {
    const el = webviewRef.current;
    if (!el) return;
    try {
      if (el.canGoForward?.()) el.goForward?.();
    } catch {
      // Ignore navigation errors while guest is re-attaching.
    }
  }, []);

  const reload = useCallback(() => {
    const el = webviewRef.current;
    setLoadError(null);
    if (!el) return;
    try {
      el.reload?.();
    } catch {
      el.src = webUrl;
    }
  }, [webUrl]);

  const goHome = useCallback(() => {
    const el = webviewRef.current;
    setLoadError(null);
    if (!el) return;
    try {
      if (el.loadURL) {
        void el.loadURL(webUrl);
      } else {
        el.src = webUrl;
      }
    } catch {
      el.src = webUrl;
    }
  }, [webUrl]);

  useEffect(() => {
    onControlsChange({
      canGoBack,
      canGoForward,
      loading,
      currentUrl,
      goBack,
      goForward,
      reload,
      goHome,
    });
  }, [
    canGoBack,
    canGoForward,
    currentUrl,
    goBack,
    goForward,
    goHome,
    loading,
    onControlsChange,
    reload,
  ]);

  useEffect(() => () => onControlsChange(null), [onControlsChange]);

  useEffect(() => {
    const el = webviewRef.current;
    if (!el) return;

    const handleStartLoading = () => {
      setLoading(true);
      setLoadError(null);
    };
    const handleStopLoading = () => {
      setLoading(false);
      syncHistory();
    };
    const handleNavigate = (event: Event) => {
      const url = (event as WebviewNavigateEvent).url;
      if (url && url !== "about:blank") {
        setCurrentUrl(url);
      }
      syncHistory();
    };
    const handleFailLoad = (event: Event) => {
      const fail = event as WebviewFailLoadEvent;
      // Chromium emits -3 (ERR_ABORTED) during normal redirects (e.g. / -> /shell).
      if (fail.isMainFrame === false || fail.errorCode === -3) return;
      setLoading(false);
      setLoadError(fail.errorDescription || "Could not load Aperture.");
    };

    el.addEventListener("did-start-loading", handleStartLoading);
    el.addEventListener("did-stop-loading", handleStopLoading);
    el.addEventListener("did-navigate", handleNavigate);
    el.addEventListener("did-navigate-in-page", handleNavigate);
    el.addEventListener("did-fail-load", handleFailLoad);
    return () => {
      el.removeEventListener("did-start-loading", handleStartLoading);
      el.removeEventListener("did-stop-loading", handleStopLoading);
      el.removeEventListener("did-navigate", handleNavigate);
      el.removeEventListener("did-navigate-in-page", handleNavigate);
      el.removeEventListener("did-fail-load", handleFailLoad);
    };
  }, [syncHistory, webviewConfig]);

  if (!webviewConfig) {
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center p-6">
        <p role="status" className="text-sm text-muted-foreground">
          Opening Aperture…
        </p>
      </div>
    );
  }

  return (
    <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden bg-background">
      {loading ? (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 top-0 z-10 h-0.5 animate-pulse bg-primary/70"
        />
      ) : null}
      {loadError ? (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-2 border-b border-destructive/30 bg-destructive/10 px-4 py-2 text-sm"
        >
          <span className="min-w-0 break-all">
            Could not load Aperture ({bounded(loadError, 120)}).
          </span>
          <div className="flex shrink-0 items-center gap-2">
            <Button onClick={reload} size="xs" variant="outline">
              Retry
            </Button>
            <Button
              onClick={() => openExternalApertureUrl(currentUrl || webUrl)}
              size="xs"
              variant="ghost"
            >
              Open in browser
            </Button>
          </div>
        </div>
      ) : null}
      <webview
        ref={(node) => {
          webviewRef.current = node as ElectronApertureWebviewElement | null;
        }}
        src={webUrl}
        partition={webviewConfig.partition}
        webpreferences={webviewConfig.webPreferences}
        data-aperture-webview="true"
        className="h-full w-full flex-1 border-0"
      />
    </div>
  );
}

export function ApertureLabPage() {
  const { environments, isReady, networkStatus } = useEnvironments();
  const supported = useMemo(
    () =>
      environments.filter(
        (env) =>
          isReady &&
          networkStatus !== "offline" &&
          env.entry.enabled &&
          env.connection.phase === "connected" &&
          env.serverConfig?.environment.capabilities.apertureLab === true,
      ),
    [environments, isReady, networkStatus],
  );
  const permitted = useEnvironmentsWithScope(supported, AuthSettingsWriteScope);
  const servers = supported.filter((env) => permitted.has(env.environmentId));
  const [choice, setChoice] = useState<EnvironmentId | null>(null);
  const selected =
    servers.find((env) => env.environmentId === choice) ??
    servers.find((env) => {
      const a = env.serverConfig?.settings.aperture;
      return a?.labEnabled && a.apiUrl && a.defaultEntity && a.defaultProject && a.apiKey;
    }) ??
    servers.find((env) => {
      const a = env.serverConfig?.settings.aperture;
      return a?.labEnabled && parseSafeApertureWebUrl(a.webUrl) !== null;
    }) ??
    servers.find((env) => env.serverConfig?.settings.aperture.labEnabled === true) ??
    servers[0];
  const settings = selected?.serverConfig?.settings.aperture;
  const webUrl = useMemo(() => parseSafeApertureWebUrl(settings?.webUrl), [settings?.webUrl]);
  const canEmbedWebUi = Boolean(isElectron && settings?.labEnabled && webUrl);
  const [viewMode, setViewMode] = useState<"web" | "runs">("web");
  const activeView: "web" | "runs" = canEmbedWebUi && viewMode === "web" ? "web" : "runs";
  const [webviewControls, setWebviewControls] = useState<ApertureWebviewControls | null>(null);

  const hasRunsConfig = Boolean(
    settings?.apiUrl && settings.defaultEntity && settings.defaultProject && settings.apiKey,
  );
  const externalUrl =
    activeView === "web" && webviewControls?.currentUrl ? webviewControls.currentUrl : webUrl;

  return (
    <SidebarInset className="flex h-dvh min-h-0 flex-col overflow-hidden overscroll-y-none">
      <WorkspacePageHeader className="border-b border-border" electron={isElectron}>
        <h1 className="shrink-0 text-sm font-medium">
          <span className="text-muted-foreground">Lab / </span>Aperture
        </h1>
        {selected && settings && (canEmbedWebUi || webUrl) ? (
          <div className="ms-auto flex min-w-0 items-center gap-1.5 [-webkit-app-region:no-drag]">
            {activeView === "web" && webviewControls ? (
              <div className="flex items-center gap-0.5">
                <Button
                  aria-label="Back"
                  disabled={!webviewControls.canGoBack}
                  onClick={webviewControls.goBack}
                  size="icon-xs"
                  title="Back"
                  variant="ghost"
                >
                  <ArrowLeftIcon className="size-3.5" />
                </Button>
                <Button
                  aria-label="Forward"
                  disabled={!webviewControls.canGoForward}
                  onClick={webviewControls.goForward}
                  size="icon-xs"
                  title="Forward"
                  variant="ghost"
                >
                  <ArrowRightIcon className="size-3.5" />
                </Button>
                <Button
                  aria-label="Reload Aperture"
                  onClick={webviewControls.reload}
                  size="icon-xs"
                  title="Reload"
                  variant="ghost"
                >
                  <RotateCwIcon
                    className={webviewControls.loading ? "size-3.5 animate-spin" : "size-3.5"}
                  />
                </Button>
                <Button
                  aria-label="Aperture Home"
                  onClick={webviewControls.goHome}
                  size="icon-xs"
                  title="Aperture Home"
                  variant="ghost"
                >
                  <HomeIcon className="size-3.5" />
                </Button>
              </div>
            ) : null}
            {canEmbedWebUi ? (
              <div
                aria-label="Aperture view"
                className="flex items-center rounded-md border border-border bg-muted/40 p-0.5 text-xs"
                role="group"
              >
                <button
                  aria-pressed={activeView === "web"}
                  className={
                    activeView === "web"
                      ? "rounded px-2 py-0.5 font-medium bg-background text-foreground shadow-xs"
                      : "rounded px-2 py-0.5 text-muted-foreground hover:text-foreground"
                  }
                  onClick={() => setViewMode("web")}
                  type="button"
                >
                  Web UI
                </button>
                <button
                  aria-pressed={activeView === "runs"}
                  className={
                    activeView === "runs"
                      ? "rounded px-2 py-0.5 font-medium bg-background text-foreground shadow-xs"
                      : "rounded px-2 py-0.5 text-muted-foreground hover:text-foreground"
                  }
                  onClick={() => setViewMode("runs")}
                  type="button"
                >
                  Runs
                </button>
              </div>
            ) : null}
            {activeView === "web" && servers.length > 1 ? (
              <select
                aria-label="Aperture server"
                className="h-6 max-w-40 rounded border border-border bg-background px-1.5 text-xs"
                onChange={(event) => {
                  const server = servers.find((env) => env.environmentId === event.target.value);
                  if (server) setChoice(server.environmentId);
                }}
                value={selected.environmentId}
              >
                {servers.map((server) => (
                  <option key={server.environmentId} value={server.environmentId}>
                    {bounded(server.label, 48)}
                  </option>
                ))}
              </select>
            ) : null}
            {externalUrl ? (
              <Button
                aria-label="Open Aperture in browser"
                onClick={() => openExternalApertureUrl(externalUrl)}
                size="xs"
                title="Open in browser"
                variant="ghost"
              >
                <ExternalLinkIcon className="size-3.5" />
                {!canEmbedWebUi ? <span>Open Aperture</span> : null}
              </Button>
            ) : null}
            {activeView === "web" ? (
              <Link
                className="px-1.5 text-xs text-muted-foreground underline hover:text-foreground"
                hash="aperture"
                search={{ machine: selected.environmentId }}
                to="/settings/integrations"
              >
                Settings
              </Link>
            ) : null}
          </div>
        ) : null}
      </WorkspacePageHeader>

      {selected && settings && activeView === "web" && webUrl ? (
        <ApertureWebview
          key={`${selected.environmentId}:${webUrl}`}
          environmentId={selected.environmentId}
          webUrl={webUrl}
          onControlsChange={setWebviewControls}
        />
      ) : (
        <div className="min-h-0 flex-1 overflow-y-auto">
          <WorkspacePageContainer>
            {!selected || !settings ? (
              <p role="status">
                {!isReady
                  ? "Connecting…"
                  : supported.length === 0
                    ? "Connect a server that supports Aperture Lab to view its runs."
                    : "Aperture Lab requires a connection with permission to manage server settings."}
              </p>
            ) : (
              <>
                <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
                  {servers.length > 1 ? (
                    <label className="flex min-w-0 items-center gap-2">
                      Server
                      <select
                        className="min-w-0 max-w-full rounded border border-border bg-background px-2 py-1"
                        onChange={(event) => {
                          const server = servers.find(
                            (env) => env.environmentId === event.target.value,
                          );
                          if (server) setChoice(server.environmentId);
                        }}
                        value={selected.environmentId}
                      >
                        {servers.map((server) => (
                          <option key={server.environmentId} value={server.environmentId}>
                            {bounded(server.label)}
                          </option>
                        ))}
                      </select>
                    </label>
                  ) : (
                    <span className="break-all">
                      Server: <bdi>{bounded(selected.label)}</bdi>
                    </span>
                  )}
                  <Link
                    className="underline"
                    hash="aperture"
                    search={{ machine: selected.environmentId }}
                    to="/settings/integrations"
                  >
                    Aperture settings
                  </Link>
                </div>
                {!settings.labEnabled ? (
                  <p>
                    Aperture Lab is off on this server. Enable it in Aperture settings to view runs
                    here.
                  </p>
                ) : !hasRunsConfig ? (
                  <p>
                    Set an API URL, entity, project, and read key in Aperture settings to load runs.
                  </p>
                ) : (
                  <ApertureRuns
                    key={JSON.stringify([
                      selected.environmentId,
                      settings.apiUrl,
                      settings.defaultEntity,
                      settings.defaultProject,
                    ])}
                    environmentId={selected.environmentId}
                  />
                )}
              </>
            )}
          </WorkspacePageContainer>
        </div>
      )}
    </SidebarInset>
  );
}
