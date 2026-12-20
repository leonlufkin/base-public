// @vitest-environment jsdom
import { AuthSettingsWriteScope } from "@t3tools/contracts";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

import { ApertureLabPage, parseSafeApertureWebUrl } from "./ApertureLabPage";

const { envState, list, useEnvironments, useEnvironmentsWithScope, usePreviewWebviewConfig } =
  vi.hoisted(() => ({
    envState: { isElectron: false },
    list: vi.fn(),
    useEnvironments: vi.fn(),
    useEnvironmentsWithScope: vi.fn(),
    usePreviewWebviewConfig: vi.fn(),
  }));
vi.mock("@tanstack/react-router", () => ({
  Link: ({ children, to }: { children: ReactNode; to: string }) => <a href={to}>{children}</a>,
}));
vi.mock("../../env", () => ({
  get isElectron() {
    return envState.isElectron;
  },
}));
vi.mock("../../browser/previewWebviewConfigState", () => ({
  usePreviewWebviewConfig,
}));
vi.mock("../../state/environments", () => ({ useEnvironments }));
vi.mock("../../state/session", () => ({ useEnvironmentsWithScope }));
vi.mock("../../state/aperture", () => ({ apertureEnvironment: { labRuns: "labRuns" } }));
vi.mock("../../state/use-atom-command", () => ({ useAtomCommand: () => list }));

function server(
  id: string,
  labEnabled: boolean,
  supported = true,
  phase = "connected",
  webUrl = "",
) {
  return {
    label: id,
    environmentId: id,
    entry: { enabled: true },
    connection: { phase },
    serverConfig: {
      environment: { capabilities: { apertureLab: supported } },
      settings: {
        aperture: {
          labEnabled,
          apiUrl: "https://api.example.test",
          webUrl,
          apiKey: "••••••",
          defaultEntity: "owner",
          defaultProject: "project",
        },
      },
    },
  };
}
function success(name?: string) {
  return {
    _tag: "Success",
    value: {
      entity: "owner",
      project: "project",
      runs: name ? [{ name, id: "123", state: "finished" }] : [],
    },
  };
}

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  envState.isElectron = false;
  list.mockReset();
  usePreviewWebviewConfig.mockReset();
  usePreviewWebviewConfig.mockReturnValue({
    partition: "persist:t3code-preview-abc123",
    webPreferences: "contextIsolation=false,sandbox=true,nodeIntegration=false",
    preloadUrl: "file:///tmp/preload.js",
  });
  container = document.createElement("div");
  root = createRoot(container);
});
afterEach(async () => {
  await act(() => root.unmount());
  vi.unstubAllGlobals();
});
const render = () => act(() => root.render(<ApertureLabPage />));
const arrange = (environments: ReadonlyArray<{ environmentId: string }>, permitted: string[]) => {
  useEnvironments.mockReturnValue({ environments, isReady: true });
  useEnvironmentsWithScope.mockReturnValue(new Set(permitted));
};

it("validates safe Aperture web URLs", () => {
  expect(parseSafeApertureWebUrl("https://lab.example.ts.net:9443")).toBe(
    "https://lab.example.ts.net:9443/",
  );
  expect(parseSafeApertureWebUrl("http://127.0.0.1:3000/shell")).toBe(
    "http://127.0.0.1:3000/shell",
  );
  expect(parseSafeApertureWebUrl("http://localhost:3000")).toBe("http://localhost:3000/");
  expect(parseSafeApertureWebUrl("http://aperture.example.test")).toBeNull();
  expect(parseSafeApertureWebUrl("https://user:pass@aperture.example.test")).toBeNull();
  expect(parseSafeApertureWebUrl("javascript:alert(1)")).toBeNull();
  expect(parseSafeApertureWebUrl("")).toBeNull();
});

it("never requests runs from a disconnected, unsupported, disabled or unprivileged server", async () => {
  const environments = [
    server("offline", true, true, "disconnected"),
    server("older", true, false),
    server("off", false),
    server("limited", true),
  ];
  arrange(environments, ["offline", "older", "off"]);
  await render();
  expect(container.textContent).toContain("Aperture Lab is off");
  expect(useEnvironmentsWithScope).toHaveBeenCalledWith(
    [environments[2], environments[3]],
    AuthSettingsWriteScope,
  );
  arrange(environments, []);
  await render();
  expect(container.textContent).toContain("permission to manage server settings");
  expect(list).not.toHaveBeenCalled();
});

it("prefers an enabled server, discards superseded replies and clears rows as soon as Lab is disabled", async () => {
  const environments = [server("off", false), server("mini", true), server("other", true)];
  const permitted = environments.map((env) => env.environmentId);
  arrange(environments, permitted);
  const first = Promise.withResolvers<void>();
  list
    .mockReturnValueOnce(first.promise.then(() => success("Superseded run")))
    .mockResolvedValueOnce(success("Other run"));
  await render();
  expect(list).toHaveBeenCalledWith({ environmentId: "mini", input: {} });
  expect(container.textContent).toContain("Loading runs");
  const select = container.querySelector("select")!;
  await act(() => {
    select.value = "other";
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
  expect(list).toHaveBeenCalledWith({ environmentId: "other", input: {} });
  await act(() => first.resolve());
  expect(container.textContent).toContain("Other run");
  expect(container.textContent).not.toContain("Superseded run");
  expect(container.textContent).toContain("ID: 123");
  expect(container.textContent).toContain("finished");
  arrange([server("other", false)], permitted);
  await render();
  expect(container.textContent).toContain("Aperture Lab is off");
  expect(container.textContent).not.toContain("Other run");
  expect(list).toHaveBeenCalledTimes(2);
});

it("refreshes an unsuccessful request and distinguishes an empty project from an error", async () => {
  arrange([server("mini", true)], ["mini"]);
  list.mockResolvedValueOnce({ _tag: "Failure" }).mockResolvedValueOnce(success());
  await render();
  expect(container.querySelector('[role="alert"]')?.textContent).toContain("Could not load runs");
  await act(() => container.querySelector("button")!.click());
  expect(container.textContent).toContain("No runs in this project yet");
  expect(container.textContent).toContain("owner / project");
  expect(container.querySelector('[role="alert"]')).toBeNull();
});

it("embeds the full Aperture web UI in an Electron webview and lets the user switch to Runs", async () => {
  envState.isElectron = true;
  arrange([server("h5", true, true, "connected", "https://lab.example.ts.net:9443")], ["h5"]);
  list.mockResolvedValueOnce(success("h5-setup-check"));
  await render();

  const webview = container.querySelector("webview");
  expect(webview).not.toBeNull();
  expect(webview?.getAttribute("src")).toBe("https://lab.example.ts.net:9443/");
  expect(webview?.getAttribute("partition")).toBe("persist:t3code-preview-abc123");
  expect(webview?.getAttribute("webpreferences")).toBe(
    "contextIsolation=false,sandbox=true,nodeIntegration=false",
  );
  expect(webview?.getAttribute("preload")).toBeNull();
  expect(list).not.toHaveBeenCalled();

  // Ignores ERR_ABORTED (-3) from redirects, surfaces real load errors.
  await act(() => {
    const aborted = Object.assign(new Event("did-fail-load"), {
      errorCode: -3,
      errorDescription: "ERR_ABORTED",
      isMainFrame: true,
    });
    webview!.dispatchEvent(aborted);
  });
  expect(container.querySelector('[role="alert"]')).toBeNull();

  await act(() => {
    const failed = Object.assign(new Event("did-fail-load"), {
      errorCode: -105,
      errorDescription: "ERR_NAME_NOT_RESOLVED",
      isMainFrame: true,
    });
    webview!.dispatchEvent(failed);
  });
  expect(container.querySelector('[role="alert"]')?.textContent).toContain("ERR_NAME_NOT_RESOLVED");

  // Switch to Runs list.
  const runsButton = Array.from(container.querySelectorAll("button")).find(
    (b) => b.textContent === "Runs",
  )!;
  await act(() => runsButton.click());
  expect(container.querySelector("webview")).toBeNull();
  expect(list).toHaveBeenCalledWith({ environmentId: "h5", input: {} });
  expect(container.textContent).toContain("h5-setup-check");
});
