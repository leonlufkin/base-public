// @vitest-environment jsdom
import { RegistryContext } from "@effect/atom-react";
import { EnvironmentId, type SuCreditsStatus } from "@t3tools/contracts";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

import { SidebarSuCredits } from "./SidebarSuCredits";

const laptop = EnvironmentId.make("laptop");
const mini = EnvironmentId.make("mini");
const environments = [laptop, mini];
const unmonitored: SuCreditsStatus = { monitored: false, hosts: [], capturedAt: null };
const status = Atom.family((id: EnvironmentId) =>
  Atom.make(
    AsyncResult.success(id === mini ? monitored("aces", 19628.25, 2, 3, 840) : unmonitored),
  ),
);
vi.mock("../../state/baseSurfaces", () => ({ useBaseSurfaceEnvironmentIds: () => environments }));
vi.mock("../../state/base", () => ({
  baseEnvironment: {
    suCredits: {
      status: ({ environmentId }: { environmentId: EnvironmentId }) => status(environmentId),
    },
  },
}));
vi.mock("../../hooks/useSettings", () => ({ usePrimarySettings: () => "locale" }));

function monitored(
  host: string,
  balance: number,
  running: number,
  queued: number,
  waitSeconds: number | null,
): SuCreditsStatus {
  return {
    monitored: true,
    capturedAt: "2026-12-20T03:29:51.804Z",
    hosts: [
      {
        host,
        ok: true,
        authFailed: false,
        detail: null,
        accounts: [
          {
            account: "100000000001",
            project: "PROJ26001",
            fiscalYear: "2027",
            isDefault: true,
            allocation: 20000,
            used: 20000 - balance,
            balance,
            pi: "Rivera, Jordan",
          },
        ],
        queue: {
          running,
          queued,
          waitSeconds,
          waitSource: queued > 0 ? "jobs" : "queue",
        },
      },
    ],
  };
}

it("shows a paired server's compact cluster bar when primary has none and follows live changes", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const registry = AtomRegistry.make();
  const container = document.createElement("div");
  const root = createRoot(container);
  const local = status(laptop);
  const remote = status(mini);
  try {
    await act(() =>
      root.render(
        <RegistryContext.Provider value={registry}>
          <SidebarSuCredits />
        </RegistryContext.Provider>,
      ),
    );
    const chips = () =>
      Array.from(container.querySelectorAll('[role="img"]'), (chip) => chip.textContent);
    expect(chips()).toEqual(["19K2 run·3 q·~14m"]);
    await act(() => registry.set(local, AsyncResult.success(monitored("grace", 420, 0, 0, 1980))));
    expect(chips()).toEqual(["4200 run·0 q·~33m"]);
    await act(() => registry.set(local, AsyncResult.success(unmonitored)));
    expect(chips()).toEqual(["19K2 run·3 q·~14m"]);
    await act(() => registry.set(remote, AsyncResult.success(unmonitored)));
    expect(container.querySelector('[aria-label="SU credits"]')).toBeNull();
  } finally {
    await act(() => root.unmount());
    registry.dispose();
    vi.unstubAllGlobals();
  }
});
