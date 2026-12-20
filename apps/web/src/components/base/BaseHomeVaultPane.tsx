import { isAtomCommandInterrupted } from "@t3tools/client-runtime/state/runtime";
import {
  VAULT_LIMITS,
  type EnvironmentId,
  type ProjectId,
  type UnifiedSettings,
  type VaultIndex,
  type VaultSearchResult,
} from "@t3tools/contracts";
import { Link } from "@tanstack/react-router";
import { LibraryBigIcon, SearchIcon } from "lucide-react";
import { useEffect, useMemo, useState } from "react";

import { useNowMinute } from "../../hooks/useNowMinute";
import { useEnvironmentSettings } from "../../hooks/useSettings";
import { baseEnvironment } from "../../state/base";
import { useAllEnvironmentShellsBootstrapped, useProjects } from "../../state/entities";
import { useDebouncedValue } from "../../state/queries";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { formatRelativeTimeLabel } from "../../timestampFormat";
import { Button } from "../ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "../ui/empty";
import { InputGroup, InputGroupAddon, InputGroupInput } from "../ui/input-group";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Spinner } from "../ui/spinner";
import { BaseHomePane } from "./BaseHomePane";

/** Bounds on what the pane draws; the vault page shows everything. */
const VAULT_PANE_LIMITS = {
  vaults: 16,
  recentNotes: 12,
  searchResults: 20,
  queryCharacters: 256,
  titleCharacters: 160,
  excerptCharacters: 240,
} as const;

const SEARCH_DEBOUNCE_MS = 250;

const selectVaultProjectIds = (settings: UnifiedSettings) => settings.vaultProjectIds;

function bounded(text: string, maximum: number): string {
  return Array.from(text).slice(0, maximum).join("");
}

type VaultSearchState =
  | { readonly status: "idle" }
  | { readonly status: "done"; readonly query: string; readonly result: VaultSearchResult }
  | { readonly status: "failed"; readonly query: string };

/**
 * Searches one vault as the owner types. `pending` is true from the first
 * keystroke until the answer for exactly what the field now holds has arrived,
 * so results of an earlier query are never shown as the current ones.
 */
function useVaultSearch(environmentId: EnvironmentId, projectId: ProjectId, text: string) {
  const search = useAtomCommand(baseEnvironment.vault.search, { reportFailure: false });
  const query = bounded(text.trim(), VAULT_PANE_LIMITS.queryCharacters);
  const debouncedQuery = useDebouncedValue(query, SEARCH_DEBOUNCE_MS);
  const [state, setState] = useState<VaultSearchState>({ status: "idle" });

  useEffect(() => {
    if (debouncedQuery.length === 0) return;
    let superseded = false;
    void search({
      environmentId,
      input: { projectId, query: debouncedQuery, limit: VAULT_PANE_LIMITS.searchResults },
    }).then((result) => {
      if (superseded || isAtomCommandInterrupted(result)) return;
      setState(
        result._tag === "Success"
          ? { status: "done", query: debouncedQuery, result: result.value }
          : { status: "failed", query: debouncedQuery },
      );
    });
    return () => {
      superseded = true;
    };
  }, [debouncedQuery, environmentId, projectId, search]);

  const current = state.status !== "idle" && state.query === query ? state : null;
  return { query, pending: query.length > 0 && current === null, current };
}

function recentNotes(index: VaultIndex) {
  return index.notes
    .toSorted((left, right) => (right.modifiedAt ?? "").localeCompare(left.modifiedAt ?? ""))
    .slice(0, VAULT_PANE_LIMITS.recentNotes);
}

function VaultContents({
  environmentId,
  projectId,
}: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
}) {
  const index = useEnvironmentQuery(
    baseEnvironment.vault.index({ environmentId, input: { projectId } }),
  );
  const [searchText, setSearchText] = useState("");
  const search = useVaultSearch(environmentId, projectId, searchText);
  useNowMinute();

  const summary = useMemo(
    () =>
      index.data === null
        ? null
        : {
            recent: recentNotes(index.data),
            openTasks: index.data.tasks.filter((task) => !task.completed).length,
          },
    [index.data],
  );
  const params = { environmentId, projectId };

  return (
    <>
      <BaseHomePane.Toolbar>
        <InputGroup role="search" aria-label="Search the vault">
          <InputGroupAddon align="inline-start">
            <SearchIcon aria-hidden />
          </InputGroupAddon>
          <InputGroupInput
            aria-label="Search the vault"
            autoComplete="off"
            maxLength={VAULT_PANE_LIMITS.queryCharacters}
            onChange={(event) => setSearchText(event.target.value)}
            placeholder="Search notes"
            size="sm"
            spellCheck={false}
            type="search"
            value={searchText}
          />
          {search.pending ? (
            <InputGroupAddon align="inline-end">
              <Spinner size="xs" tone="muted" />
            </InputGroupAddon>
          ) : null}
        </InputGroup>
      </BaseHomePane.Toolbar>
      <BaseHomePane.Body>
        {search.query.length > 0 ? (
          <BaseHomePane.Section aria-live="polite">
            <BaseHomePane.SectionLabel>Results</BaseHomePane.SectionLabel>
            {search.current === null ? (
              <BaseHomePane.Notice>Searching…</BaseHomePane.Notice>
            ) : search.current.status === "failed" ? (
              <BaseHomePane.Notice tone="error">
                The vault could not be searched.
              </BaseHomePane.Notice>
            ) : search.current.result.matches.length === 0 ? (
              <BaseHomePane.Notice>No note matches “{search.query}”.</BaseHomePane.Notice>
            ) : (
              <>
                {search.current.result.matches
                  .slice(0, VAULT_PANE_LIMITS.searchResults)
                  .map((match) => (
                    <BaseHomePane.Row
                      key={`${match.path}:${match.line ?? 0}`}
                      render={
                        <Link
                          params={params}
                          search={{ path: match.path }}
                          to="/vault/$environmentId/$projectId"
                        />
                      }
                    >
                      <BaseHomePane.RowText>
                        <BaseHomePane.RowTitle>
                          {bounded(match.title, VAULT_PANE_LIMITS.titleCharacters)}
                        </BaseHomePane.RowTitle>
                        <BaseHomePane.RowDetail>
                          {bounded(match.excerpt, VAULT_PANE_LIMITS.excerptCharacters) ||
                            bounded(match.path, VAULT_LIMITS.maximumPathLength)}
                        </BaseHomePane.RowDetail>
                      </BaseHomePane.RowText>
                    </BaseHomePane.Row>
                  ))}
                {search.current.result.truncated ? (
                  <BaseHomePane.Notice>
                    More notes match. Open the vault to see all.
                  </BaseHomePane.Notice>
                ) : null}
              </>
            )}
          </BaseHomePane.Section>
        ) : summary === null ? (
          <BaseHomePane.Notice tone={index.error === null ? "muted" : "error"}>
            {index.error ?? "Reading the vault…"}
          </BaseHomePane.Notice>
        ) : (
          <>
            <BaseHomePane.Section>
              <BaseHomePane.Row
                render={<Link params={params} to="/vault/$environmentId/$projectId" />}
              >
                <BaseHomePane.RowTitle>Open tasks</BaseHomePane.RowTitle>
                <BaseHomePane.RowMeta className="ms-auto">{summary.openTasks}</BaseHomePane.RowMeta>
              </BaseHomePane.Row>
            </BaseHomePane.Section>
            <BaseHomePane.Section>
              <BaseHomePane.SectionLabel>Recently changed</BaseHomePane.SectionLabel>
              {summary.recent.length === 0 ? (
                <BaseHomePane.Notice>This vault has no notes yet.</BaseHomePane.Notice>
              ) : (
                summary.recent.map((note) => (
                  <BaseHomePane.Row
                    key={note.path}
                    render={
                      <Link
                        params={params}
                        search={{ path: note.path }}
                        to="/vault/$environmentId/$projectId"
                      />
                    }
                  >
                    <BaseHomePane.RowText>
                      <BaseHomePane.RowTitle>
                        {bounded(note.title, VAULT_PANE_LIMITS.titleCharacters)}
                      </BaseHomePane.RowTitle>
                      <BaseHomePane.RowDetail>
                        {bounded(note.path, VAULT_LIMITS.maximumPathLength)}
                      </BaseHomePane.RowDetail>
                    </BaseHomePane.RowText>
                    {note.modifiedAt === null ? null : (
                      <BaseHomePane.RowMeta>
                        {formatRelativeTimeLabel(note.modifiedAt)}
                      </BaseHomePane.RowMeta>
                    )}
                  </BaseHomePane.Row>
                ))
              )}
            </BaseHomePane.Section>
          </>
        )}
      </BaseHomePane.Body>
    </>
  );
}

/** Home's Vault pane: what changed last in the owner's Markdown notes, and a search over them. */
export function BaseHomeVaultPane({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const vaultProjectIds = useEnvironmentSettings(environmentId, selectVaultProjectIds);
  const projects = useProjects();
  const bootstrapped = useAllEnvironmentShellsBootstrapped();
  const vaults = useMemo(
    () =>
      vaultProjectIds
        .slice(0, VAULT_PANE_LIMITS.vaults)
        .flatMap(
          (projectId) =>
            projects.find(
              (project) => project.environmentId === environmentId && project.id === projectId,
            ) ?? [],
        ),
    [environmentId, projects, vaultProjectIds],
  );
  const [selectedProjectId, setSelectedProjectId] = useState<ProjectId | null>(null);
  const vault = vaults.find((project) => project.id === selectedProjectId) ?? vaults[0] ?? null;

  return (
    <BaseHomePane.Root aria-label="Vault">
      <BaseHomePane.Header>
        <BaseHomePane.Title>
          <LibraryBigIcon aria-hidden />
          Vault
        </BaseHomePane.Title>
        <BaseHomePane.Actions>
          {vaults.length > 1 && vault !== null ? (
            <Select
              onValueChange={(value) => setSelectedProjectId(value as ProjectId)}
              value={vault.id}
            >
              <SelectTrigger aria-label="Vault" className="w-36" size="xs">
                <SelectValue>{bounded(vault.title, VAULT_PANE_LIMITS.titleCharacters)}</SelectValue>
              </SelectTrigger>
              <SelectPopup align="end" alignItemWithTrigger={false}>
                {vaults.map((project) => (
                  <SelectItem hideIndicator key={project.id} value={project.id}>
                    {bounded(project.title, VAULT_PANE_LIMITS.titleCharacters)}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          ) : null}
          <Button
            render={
              vault === null ? (
                <Link to="/vault" />
              ) : (
                <Link
                  params={{ environmentId, projectId: vault.id }}
                  to="/vault/$environmentId/$projectId"
                />
              )
            }
            size="xs"
            variant="ghost"
          >
            Open vault
          </Button>
        </BaseHomePane.Actions>
      </BaseHomePane.Header>
      {vault !== null ? (
        <VaultContents environmentId={environmentId} key={vault.id} projectId={vault.id} />
      ) : vaultProjectIds.length > 0 && !bootstrapped ? (
        <BaseHomePane.Body>
          <BaseHomePane.Notice>Loading the vault…</BaseHomePane.Notice>
        </BaseHomePane.Body>
      ) : (
        <BaseHomePane.Body>
          <Empty size="compact">
            <EmptyHeader>
              <EmptyTitle>No vault yet</EmptyTitle>
              <EmptyDescription>
                Choose the project that holds your Markdown notes to browse, search and edit them
                here.
              </EmptyDescription>
            </EmptyHeader>
            <Button render={<Link to="/vault" />} size="sm">
              Choose a vault
            </Button>
          </Empty>
        </BaseHomePane.Body>
      )}
    </BaseHomePane.Root>
  );
}
