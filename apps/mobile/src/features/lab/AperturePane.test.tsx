import { act, Children, useLayoutEffect, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { EnvironmentId, type ApertureLabRunsResult } from "@t3tools/contracts";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

import { AperturePane } from "./AperturePane";

const harness = vi.hoisted(() => ({
  request: vi.fn(),
  useCommand: vi.fn(),
  environments: vi.fn(),
  permitted: new Set<string>(),
  visible: new Set<string>(),
  refresh: undefined as (() => void) | undefined,
}));
vi.mock("../../state/base", () => ({ apertureLabRuns: "labRuns" }));
vi.mock("../../state/use-atom-command", () => ({ useAtomCommand: harness.useCommand }));
vi.mock("../../state/session", () => ({ useEnvironmentsWithScope: () => harness.permitted }));
vi.mock("../../state/environments", () => ({ useEnvironments: harness.environments }));
vi.mock("../../components/AppText", () => ({
  AppText: ({ children }: { children: ReactNode }) => {
    const text = Children.toArray(children).join("");
    useLayoutEffect(() => {
      harness.visible.add(text);
      return () => {
        harness.visible.delete(text);
      };
    }, [text]);
    return null;
  },
}));
vi.mock("react-native", () => {
  const Container = ({ children }: { children: ReactNode }) => children;
  return {
    View: Container,
    ScrollView: Container,
    ActivityIndicator: () => null,
    Pressable: ({
      children,
      accessibilityLabel,
      disabled,
      onPress,
    }: {
      children: ReactNode;
      accessibilityLabel?: string;
      disabled?: boolean;
      onPress: () => void;
    }) => {
      if (accessibilityLabel === "Refresh Aperture runs")
        harness.refresh = disabled ? undefined : onPress;
      return children;
    },
  };
});

let root: Root;
const mini = EnvironmentId.make("mini");
const laptop = EnvironmentId.make("laptop");
function host(
  id = mini,
  options: {
    connected?: boolean;
    enabled?: boolean;
    supportsLab?: boolean;
    labEnabled?: boolean;
    project?: string;
  } = {},
) {
  return {
    label: id,
    environmentId: id,
    entry: { enabled: options.enabled ?? true },
    connection: { phase: options.connected === false ? "reconnecting" : "connected" },
    serverConfig: {
      environment: { capabilities: { apertureLab: options.supportsLab ?? true } },
      settings: {
        aperture: {
          enabled: false,
          labEnabled: options.labEnabled ?? true,
          apiUrl: "https://aperture.invalid",
          apiKey: "••••••",
          defaultEntity: "owner",
          defaultProject: options.project ?? "project",
        },
      },
    },
  };
}
function render(
  hosts: readonly { environmentId: EnvironmentId }[],
  preferredId = mini,
  networkStatus = "online",
) {
  harness.environments.mockReturnValue({ isReady: true, networkStatus, environments: hosts });
  return act(() => root.render(<AperturePane preferredId={preferredId} />));
}
type Success = { _tag: "Success"; value: ApertureLabRunsResult };
const success = (name?: string): Success => ({
  _tag: "Success",
  value: {
    entity: "owner",
    project: "project",
    runs: name ? [{ id: "id-1", name, state: "running" }] : [],
  },
});
function pendingRequest() {
  const { promise, resolve } = Promise.withResolvers<Success>();
  harness.request.mockReturnValueOnce(promise);
  return (name: string) => act(() => resolve(success(name)));
}
beforeEach(() => {
  harness.request.mockReset();
  harness.useCommand.mockReset().mockReturnValue(harness.request);
  harness.permitted.clear();
  harness.permitted.add(mini);
  harness.permitted.add(laptop);
  harness.refresh = undefined;
  const document = { nodeType: 9, addEventListener() {}, removeEventListener() {} };
  const container = {
    nodeType: 1,
    tagName: "DIV",
    namespaceURI: "http://www.w3.org/1999/xhtml",
    ownerDocument: document,
    addEventListener() {},
    removeEventListener() {},
  };
  vi.stubGlobal("document", document);
  vi.stubGlobal("window", { document, HTMLIFrameElement: EventTarget });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  root = createRoot(container as unknown as HTMLElement);
});
afterEach(async () => {
  await act(() => root.unmount());
  vi.unstubAllGlobals();
});

it("never queries an offline, disabled, unsupported, unconfigured or restricted pairing", async () => {
  for (const options of [
    { connected: false },
    { enabled: false },
    { supportsLab: false },
    { labEnabled: false },
    { project: "" },
  ]) {
    await render([host(mini, options)]);
    expect(harness.visible.has("Aperture")).toBe(true);
  }
  await render([host()], mini, "offline");
  harness.permitted.clear();
  await render([host()]);
  expect([...harness.visible].join(" ")).toContain("permission");
  expect(harness.request).not.toHaveBeenCalled();
});

it("uses the configured pairing, then discards a late reply after the preferred pairing becomes eligible", async () => {
  const late = pendingRequest();
  await render([host(mini, { labEnabled: false }), host(laptop)]);
  expect(harness.request).toHaveBeenCalledWith({ environmentId: laptop, input: {} });
  expect(harness.visible.has("Loading runs…")).toBe(true);
  harness.request.mockResolvedValueOnce(success("Mini run"));
  await render([host(laptop), host(mini)]);
  expect(harness.request).toHaveBeenLastCalledWith({ environmentId: mini, input: {} });
  await late("Laptop run");
  expect(harness.visible.has("Laptop run")).toBe(false);
  expect(harness.visible.has("Mini run")).toBe(true);
  expect(harness.visible.has("ID: id-1")).toBe(true);
  expect(harness.visible.has("State: running")).toBe(true);
  expect(harness.useCommand).toHaveBeenCalledWith("labRuns", {
    reportFailure: false,
    reportDefect: false,
  });
});

it.each(["disconnect", "disable Lab", "revoke permission", "switch project"])(
  "drops displayed and pending runs on %s",
  async (transition) => {
    harness.request.mockResolvedValueOnce(success("Previous result"));
    await render([host()]);
    expect(harness.visible.has("Previous result")).toBe(true);
    const late = pendingRequest();
    await act(() => harness.refresh!());
    if (transition === "revoke permission") harness.permitted.clear();
    if (transition === "switch project")
      harness.request.mockResolvedValueOnce(success("New result"));
    await render([
      host(mini, {
        connected: transition !== "disconnect",
        labEnabled: transition !== "disable Lab",
        project: transition === "switch project" ? "new-project" : "project",
      }),
    ]);
    await late("Old pending result");
    expect(harness.visible.has("Old pending result")).toBe(false);
    expect(harness.visible.has("Previous result")).toBe(false);
    expect(harness.request).toHaveBeenCalledTimes(transition === "switch project" ? 3 : 2);
  },
);

it("shows an actionable error and refreshes to an empty project", async () => {
  harness.request.mockResolvedValueOnce({ _tag: "Failure" });
  await render([host()]);
  expect(harness.visible.has("Could not load runs")).toBe(true);
  harness.request.mockResolvedValueOnce(success());
  await act(() => harness.refresh!());
  expect(harness.visible.has("No runs yet")).toBe(true);
  expect(harness.visible.has("owner / project")).toBe(true);
});
