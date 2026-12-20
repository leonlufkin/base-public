// @vitest-environment jsdom
import { EnvironmentId } from "@t3tools/contracts";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

import { LibraryPage } from "./LibraryPage";

vi.mock("@tanstack/react-router", () => ({
  Link: ({ children, to }: { children: ReactNode; to: string }) => <a href={to}>{children}</a>,
}));
vi.mock("../../state/baseSurfaces", () => ({
  useBaseSurfaceEnvironmentId: () => EnvironmentId.make("mini"),
}));
vi.mock("./BaseHomeNotesPane", () => ({
  BaseHomeNotesPane: () => <input aria-label="Notes search" />,
}));
vi.mock("./BaseHomeVaultPane", () => ({ BaseHomeVaultPane: () => <p>Vault contents</p> }));

it("switches the compact Library collection without losing Notes state or changing its full-page links", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(() => root.render(<LibraryPage />));
    const field = container.querySelector<HTMLInputElement>('input[aria-label="Notes search"]')!;
    const switchTo = async (name: string) => {
      const button = Array.from(container.querySelectorAll("button")).find(
        (b) => b.textContent === name,
      )!;
      await act(() => button.click());
    };
    field.value = "keep my search";
    expect(container.querySelector('[data-shown="true"]')?.contains(field)).toBe(true);
    await switchTo("Vault");
    expect(container.querySelector('[data-shown="true"]')?.textContent).toBe("Vault contents");
    await switchTo("Notes");
    expect(container.querySelector('[data-shown="true"]')?.contains(field)).toBe(true);
    expect(field.value).toBe("keep my search");
    expect(
      Array.from(container.querySelectorAll("nav a"), (link) => link.getAttribute("href")),
    ).toEqual(["/notes", "/vault"]);
  } finally {
    await act(() => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  }
});
