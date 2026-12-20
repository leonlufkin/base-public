import { createFileRoute, redirect } from "@tanstack/react-router";

import { IS_BASE_PRODUCT } from "../baseProduct";
import { VaultIndexPage } from "../components/vault/VaultIndexPage";

export interface VaultIndexSearch {
  /** Keeps the list of vaults open instead of going straight to the only one. */
  readonly manage?: boolean;
}

function VaultIndexRoute() {
  const { manage } = Route.useSearch();
  return <VaultIndexPage manage={manage === true} />;
}

export const Route = createFileRoute("/vault/")({
  validateSearch: (raw: Record<string, unknown>): VaultIndexSearch =>
    raw.manage === true || raw.manage === "true" || raw.manage === 1 ? { manage: true } : {},
  beforeLoad: () => {
    if (!IS_BASE_PRODUCT) throw redirect({ to: "/", replace: true });
  },
  component: VaultIndexRoute,
});
