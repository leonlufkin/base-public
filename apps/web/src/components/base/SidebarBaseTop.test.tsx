// @vitest-environment jsdom
import { act, type ComponentProps } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

import { SidebarProvider, useSidebar } from "../ui/sidebar";
import { SidebarBaseTop } from "./SidebarBaseTop";

vi.mock("@tanstack/react-router", () => ({
  Link: ({ to, ...props }: ComponentProps<"a"> & { to: string }) => <a href={to} {...props} />,
  useLocation: ({ select }: { select: (location: { pathname: string }) => unknown }) =>
    select({ pathname: "/vault/mini/project" }),
}));
const apertureMock = vi.hoisted(() => ({ enabled: true }));
vi.mock("../../state/baseSurfaces", () => ({
  useHasApertureLabEnabled: () => apertureMock.enabled,
}));
vi.mock("./SidebarGpuStatus", () => ({ SidebarGpuStatus: () => null }));
vi.mock("./SidebarUsageLimits", () => ({ SidebarUsageLimits: () => null }));
vi.mock("./SidebarSuCredits", () => ({ SidebarSuCredits: () => null }));

function DrawerContents() {
  const { openMobile, toggleSidebar } = useSidebar();
  return openMobile ? <SidebarBaseTop /> : <button onClick={toggleSidebar}>Open menu</button>;
}

it("groups a Vault deep link under Library and closes the narrow drawer when Lab is opened", async () => {
  apertureMock.enabled = true;
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query === "(max-width: 767px)",
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));
  const container = document.createElement("div");
  const root = createRoot(container);
  try {
    await act(() =>
      root.render(
        <SidebarProvider>
          <DrawerContents />
        </SidebarProvider>,
      ),
    );
    await act(() => container.querySelector("button")!.click());
    expect(container.querySelector('a[data-active="true"]')?.textContent).toBe("Library");
    const lab = container.querySelector<HTMLAnchorElement>('a[href="/lab/aperture"]')!;
    expect(lab.textContent).toBe("Lab");
    container.addEventListener("click", (event) => event.preventDefault(), { once: true });
    await act(() => lab.click());
    expect(container.querySelector("nav")).toBeNull();
    expect(container.querySelector("button")?.textContent).toBe("Open menu");
  } finally {
    await act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});

it("hides the Lab destination until an environment enables Aperture", async () => {
  apertureMock.enabled = false;
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("matchMedia", () => ({
    matches: false,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));
  const container = document.createElement("div");
  const root = createRoot(container);
  try {
    await act(() =>
      root.render(
        <SidebarProvider>
          <SidebarBaseTop />
        </SidebarProvider>,
      ),
    );
    expect(container.querySelector('a[href="/"]')?.textContent).toBe("Home");
    expect(container.querySelector('a[href="/library"]')?.textContent).toBe("Library");
    expect(container.querySelector('a[href="/lab/aperture"]')).toBeNull();
  } finally {
    await act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});
