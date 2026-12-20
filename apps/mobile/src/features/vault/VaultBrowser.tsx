import { useAtomValue } from "@effect/atom-react";
import { LegendList } from "@legendapp/list/react-native";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import {
  VAULT_LIMITS,
  type EnvironmentId,
  type VaultSearchMatch,
  type VaultTask,
} from "@t3tools/contracts";
import { useCallback, useEffect, useMemo, useState } from "react";
import { ActivityIndicator, Platform, Pressable, View } from "react-native";

import { AppText as Text } from "../../components/AppText";
import { EmptyState } from "../../components/EmptyState";
import { baseEnvironment } from "../../state/base";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { FileTreeBrowser } from "../files/FileTreeBrowser";
import { vaultFailure } from "./vaultErrors";
import { vaultDirectoryPaths, vaultTreeEntries } from "./vaultPaths";
import { useVaultTaskToggle, vaultTaskKey, VaultTaskRow } from "./VaultTaskRow";

export type VaultBrowserMode = "notes" | "tasks";

const SEARCH_DEBOUNCE_MS = 300;
const SEARCH_QUERY_LIMIT = 256;
const EXCERPT_LIMIT = 240;
const TITLE_LIMIT = 120;
/** Open tasks the list builds; a vault with more shows the first in file order. */
const TASK_LIST_LIMIT = 1_000;
const NO_DIRECTORIES: ReadonlySet<string> = new Set();

interface SearchState {
  readonly query: string;
  readonly matches: ReadonlyArray<VaultSearchMatch>;
  readonly truncated: boolean;
  readonly error: string | null;
}

function ignoreDirectoryLoad() {
  // The index already holds every folder; there is nothing to fetch on expand.
}

/** Searches note names and text on the environment, a short pause after typing stops. */
function useVaultSearch(input: {
  readonly environmentId: EnvironmentId;
  readonly project: EnvironmentProject;
  readonly searchQuery: string;
}) {
  const { environmentId } = input;
  const projectId = input.project.id;
  const search = useAtomCommand(baseEnvironment.vault.search, { reportFailure: false });
  const query = input.searchQuery.trim().slice(0, SEARCH_QUERY_LIMIT);
  const [result, setResult] = useState<SearchState | null>(null);
  useEffect(() => {
    if (query.length === 0) {
      setResult(null);
      return;
    }
    let cancelled = false;
    const timer = setTimeout(() => {
      void search({
        environmentId,
        input: { projectId, query, limit: VAULT_LIMITS.maximumSearchResults },
      }).then((outcome) => {
        if (cancelled) return;
        setResult(
          outcome._tag === "Success"
            ? {
                query,
                matches: outcome.value.matches.slice(0, VAULT_LIMITS.maximumSearchResults),
                truncated: outcome.value.truncated,
                error: null,
              }
            : { query, matches: [], truncated: false, error: vaultFailure(outcome).message },
        );
      });
    }, SEARCH_DEBOUNCE_MS);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [environmentId, projectId, query, search]);
  return { query, result: result?.query === query ? result : null } as const;
}

function SearchMatchRow(props: {
  readonly match: VaultSearchMatch;
  readonly onPress: (path: string) => void;
}) {
  const { match } = props;
  const excerpt = match.excerpt.trim().slice(0, EXCERPT_LIMIT);
  return (
    <Pressable
      accessibilityRole="button"
      onPress={() => props.onPress(match.path)}
      className="mx-2 min-h-11 justify-center gap-0.5 rounded-[12px] px-3 py-2 active:bg-subtle"
    >
      <Text className="text-sm font-t3-bold text-foreground" numberOfLines={1}>
        {match.title.trim().slice(0, TITLE_LIMIT) || match.path}
      </Text>
      {excerpt.length > 0 ? (
        <Text className="text-xs leading-normal text-foreground-muted" numberOfLines={2}>
          {excerpt}
        </Text>
      ) : null}
      <Text className="text-2xs text-foreground-tertiary" numberOfLines={1}>
        {match.path}
        {match.line === null ? "" : ` · line ${match.line}`}
      </Text>
    </Pressable>
  );
}

function ListNotice(props: { readonly children: string; readonly alert?: boolean }) {
  return (
    <Text
      accessibilityRole={props.alert ? "alert" : undefined}
      className="mx-4 my-2 text-xs leading-normal text-foreground-muted"
    >
      {props.children}
    </Text>
  );
}

/**
 * One vault: its folders and notes as a tree, the environment's search over
 * note names and text, or every open task. It lays itself out below whatever
 * bars its parent has.
 */
export function VaultBrowser(props: {
  readonly environmentId: EnvironmentId;
  readonly project: EnvironmentProject;
  readonly connected: boolean;
  readonly environmentLabel: string;
  readonly mode: VaultBrowserMode;
  readonly searchQuery: string;
  readonly selectedPath: string | null;
  readonly bottomInset: number;
  readonly onSelectNote: (path: string) => void;
}) {
  const { environmentId, project, onSelectNote } = props;
  const index = useEnvironmentQuery(
    baseEnvironment.vault.index({ environmentId, input: { projectId: project.id } }),
  );
  const canWrite = useAtomValue(baseEnvironment.vault.setTask.permissionAtom(environmentId));
  const search = useVaultSearch({ environmentId, project, searchQuery: props.searchQuery });
  const tasks = useVaultTaskToggle({ environmentId, projectId: project.id });
  const entries = useMemo(
    () => (index.data === null ? [] : vaultTreeEntries(index.data)),
    [index.data],
  );
  const directories = useMemo(() => vaultDirectoryPaths(entries), [entries]);
  const openTasks = useMemo(
    () => index.data?.tasks.filter((task) => !task.completed).slice(0, TASK_LIST_LIMIT) ?? [],
    [index.data],
  );
  const listInsets = {
    contentInsetAdjustmentBehavior:
      Platform.OS === "ios" ? ("automatic" as const) : ("never" as const),
    contentContainerStyle: { paddingTop: 8, paddingBottom: props.bottomInset + 8 },
    keyboardDismissMode: "on-drag" as const,
    keyboardShouldPersistTaps: "handled" as const,
  };
  const renderMatch = useCallback(
    ({ item }: { readonly item: VaultSearchMatch }) => (
      <SearchMatchRow match={item} onPress={onSelectNote} />
    ),
    [onSelectNote],
  );
  const { pending, toggle } = tasks;
  const renderTask = useCallback(
    ({ item }: { readonly item: VaultTask }) => (
      <VaultTaskRow
        task={item}
        pending={pending.has(vaultTaskKey(item))}
        disabled={!canWrite}
        showNote
        onToggle={(task) => void toggle(task)}
        onOpenNote={onSelectNote}
      />
    ),
    [canWrite, onSelectNote, pending, toggle],
  );

  if (search.query.length > 0) {
    return (
      <LegendList
        className="flex-1"
        data={search.result?.matches ?? []}
        keyExtractor={(match, position) => `${position}:${match.path}:${match.line ?? 0}`}
        renderItem={renderMatch}
        estimatedItemSize={64}
        {...listInsets}
        ListHeaderComponent={
          search.result?.truncated ? (
            <ListNotice>More notes match. Refine the search to see them.</ListNotice>
          ) : null
        }
        ListEmptyComponent={
          <View className="px-4 py-5">
            {search.result === null ? (
              <ActivityIndicator size="small" />
            ) : search.result.error !== null ? (
              <ListNotice alert>{search.result.error}</ListNotice>
            ) : (
              <>
                <Text className="text-sm font-t3-bold text-foreground">No notes match</Text>
                <Text className="mt-1 text-xs leading-normal text-foreground-muted">
                  Nothing in {project.title} contains “{search.query.slice(0, 60)}”.
                </Text>
              </>
            )}
          </View>
        }
      />
    );
  }

  if (index.data === null) {
    return (
      <View className="flex-1 items-center justify-center px-6">
        {index.error !== null ? (
          <EmptyState variant="plain" title="Vault unavailable" detail={index.error} />
        ) : props.connected ? (
          <ActivityIndicator size="small" />
        ) : (
          <EmptyState
            variant="plain"
            title="Not connected"
            detail={`${props.environmentLabel} is not connected, so ${project.title} cannot be read.`}
          />
        )}
      </View>
    );
  }

  if (props.mode === "tasks") {
    return (
      <LegendList
        className="flex-1"
        data={openTasks}
        keyExtractor={vaultTaskKey}
        renderItem={renderTask}
        extraData={pending}
        estimatedItemSize={52}
        {...listInsets}
        ListHeaderComponent={
          !canWrite ? (
            <ListNotice>This connection cannot write files, so tasks cannot be checked.</ListNotice>
          ) : null
        }
        ListEmptyComponent={
          <View className="px-4 py-5">
            <Text className="text-sm font-t3-bold text-foreground">No open tasks</Text>
            <Text className="mt-1 text-xs leading-normal text-foreground-muted">
              Checkbox lines in the vault’s notes are listed here until they are checked.
            </Text>
          </View>
        }
      />
    );
  }

  if (entries.length === 0) {
    return (
      <View className="flex-1 items-center justify-center px-6">
        <EmptyState
          variant="plain"
          title="No notes yet"
          detail={`${project.title} holds no Markdown notes. Create one to start.`}
        />
      </View>
    );
  }

  return (
    <FileTreeBrowser
      key={JSON.stringify([environmentId, project.id])}
      entries={entries}
      loadedDirectories={directories}
      loadingDirectories={NO_DIRECTORIES}
      onLoadDirectory={ignoreDirectoryLoad}
      error={
        index.error ??
        (index.data.truncated
          ? "This vault is larger than the index holds, so some notes are not listed."
          : (index.data.warnings[0]?.slice(0, EXCERPT_LIMIT) ?? null))
      }
      isPending={index.isPending}
      isRefreshing={false}
      searchQuery=""
      searchTruncated={false}
      selectedPath={props.selectedPath}
      onRefresh={index.refresh}
      onSelectFile={onSelectNote}
    />
  );
}
