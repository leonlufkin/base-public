// @vitest-environment jsdom
import { RegistryContext } from "@effect/atom-react";
import { EnvironmentId, type GpuStatus } from "@t3tools/contracts";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

import { SidebarGpuStatus } from "./SidebarGpuStatus";

const laptop = EnvironmentId.make("laptop");
const mini = EnvironmentId.make("mini");
const environments = [laptop, mini];
const unmonitored: GpuStatus = { monitored: false, nodes: [], capturedAt: null };
const status = Atom.family((id: EnvironmentId) =>
  Atom.make(AsyncResult.success(id === mini ? monitored("h5", 3) : unmonitored)),
);
vi.mock("../../state/baseSurfaces", () => ({ useBaseSurfaceEnvironmentIds: () => environments }));
vi.mock("../../state/base", () => ({
  baseEnvironment: {
    gpuStatus: {
      status: ({ environmentId }: { environmentId: EnvironmentId }) => status(environmentId),
    },
  },
}));
vi.mock("../../hooks/useSettings", () => ({ usePrimarySettings: () => "locale" }));

function monitored(node: string, free: number): GpuStatus {
  return {
    monitored: true,
    capturedAt: null,
    nodes: [
      {
        node,
        free,
        total: 8,
        ok: true,
        powerWatts: null,
        idleSeconds: null,
        users: [],
        state: null,
        detail: null,
        gpus: [],
      },
    ],
  };
}

it("shows a paired server's GPUs when the primary has none and follows live source changes", async () => {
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
          <SidebarGpuStatus />
        </RegistryContext.Provider>,
      ),
    );
    const chips = () =>
      Array.from(container.querySelectorAll('[role="img"]'), (chip) => chip.textContent);
    expect(chips()).toEqual(["3/8"]);
    await act(() => registry.set(local, AsyncResult.success(monitored("local-host", 1))));
    expect(chips()).toEqual(["1/8"]);
    await act(() => registry.set(local, AsyncResult.success(unmonitored)));
    expect(chips()).toEqual(["3/8"]);
    await act(() => registry.set(remote, AsyncResult.success(unmonitored)));
    expect(container.querySelector('[aria-label="GPUs"]')).toBeNull();
  } finally {
    await act(() => root.unmount());
    registry.dispose();
    vi.unstubAllGlobals();
  }
});
