import { isVaultNotePathShape } from "@t3tools/shared/vaultTree";
import { createFileRoute, redirect } from "@tanstack/react-router";

import { IS_BASE_PRODUCT } from "../baseProduct";
import { VaultWorkspacePage } from "../components/vault/VaultWorkspacePage";

export interface VaultWorkspaceSearch {
  /** Vault-relative path of the open note, such as `ideas/free energy.md`. */
  readonly path?: string;
  /** One-based line of that note to bring into view. */
  readonly line?: number;
}

/** A URL can say anything; a line past this is not one a note has. */
const MAXIMUM_LINE = 10_000_000;

function parseLine(raw: unknown): number | undefined {
  const line = typeof raw === "string" && /^\d{1,8}$/.test(raw) ? Number(raw) : raw;
  return typeof line === "number" && Number.isInteger(line) && line >= 1 && line <= MAXIMUM_LINE
    ? line
    : undefined;
}

function VaultWorkspaceRoute() {
  const { environmentId, projectId } = Route.useParams();
  const { path, line } = Route.useSearch();
  return (
    <VaultWorkspacePage
      environmentId={environmentId}
      projectId={projectId}
      path={path ?? null}
      line={path === undefined ? null : (line ?? null)}
    />
  );
}

export const Route = createFileRoute("/vault/$environmentId/$projectId")({
  validateSearch: (raw: Record<string, unknown>): VaultWorkspaceSearch => {
    // The path names a file on the environment's host: only a vault-relative shape gets through.
    const path = isVaultNotePathShape(raw.path) ? raw.path : undefined;
    const line = parseLine(raw.line);
    return {
      ...(path === undefined ? {} : { path }),
      ...(line === undefined ? {} : { line }),
    };
  },
  beforeLoad: () => {
    if (!IS_BASE_PRODUCT) throw redirect({ to: "/", replace: true });
  },
  component: VaultWorkspaceRoute,
});
