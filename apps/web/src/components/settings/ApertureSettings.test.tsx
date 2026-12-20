// @vitest-environment jsdom
import { EnvironmentId } from "@t3tools/contracts";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

import { ApertureSettings } from "./ApertureSettings";

const { save, testLab, testAgents } = vi.hoisted(() => ({
  save: vi.fn(),
  testLab: vi.fn(),
  testAgents: vi.fn(),
}));
vi.mock("../../state/server", () => ({
  serverEnvironment: { updateSettings: save, testApertureConnection: testAgents },
}));
vi.mock("../../state/aperture", () => ({ apertureEnvironment: { labRuns: testLab } }));
vi.mock("../../state/session", () => ({ useEnvironmentScope: () => true }));
vi.mock("../../state/environments", () => ({
  useEnvironment: () => ({
    serverConfig: { environment: { capabilities: { apertureLab: true } } },
  }),
}));
vi.mock("../../hooks/useSettings", () => ({
  useEnvironmentSettings: () => ({
    enabled: false,
    labEnabled: false,
    apiUrl: "https://lab.example.test",
    webUrl: "",
    defaultEntity: "team",
    defaultProject: "runs",
    apiKey: "••••••",
  }),
}));
vi.mock("../../state/use-atom-command", () => ({ useAtomCommand: (command: unknown) => command }));

it("saves Lab browsing without enabling agent tools or replacing the stored key", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  save.mockResolvedValue({ _tag: "Success" });
  testLab.mockResolvedValue({
    _tag: "Success",
    value: { entity: "team", project: "runs", runs: [] },
  });
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    const environmentId = EnvironmentId.make("paired");
    await act(() => root.render(<ApertureSettings environmentId={environmentId} />));
    await act(() =>
      container
        .querySelector<HTMLElement>('[role="switch"][aria-label="Show runs in Lab"]')!
        .click(),
    );
    expect(
      container.querySelector('[aria-label="Allow agent tools"]')?.getAttribute("aria-checked"),
    ).toBe("false");
    const testButton = Array.from(container.querySelectorAll("button")).find((button) =>
      button.textContent?.includes("Test connection"),
    );
    await act(() => testButton!.click());
    expect(save).toHaveBeenCalledWith({
      environmentId,
      input: {
        patch: {
          aperture: expect.objectContaining({ labEnabled: true, enabled: false, apiKey: "••••••" }),
        },
      },
    });
    expect(testLab).toHaveBeenCalledWith({ environmentId, input: {} });
    expect(testAgents).not.toHaveBeenCalled();
    expect(container.querySelector('[role="status"]')?.textContent).toBe(
      "Lab can read the configured project.",
    );
  } finally {
    await act(() => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  }
});
