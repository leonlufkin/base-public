import { LegendList } from "@legendapp/list/react-native";
import type { NoteId, NoteSummary } from "@t3tools/contracts";
import { noteDisplayTitle } from "@t3tools/shared/baseNotes";
import { Image } from "expo-image";
import { memo, useCallback, useMemo, type ReactElement } from "react";
import { ActivityIndicator, Platform, Pressable, RefreshControl, View } from "react-native";

import { SymbolView } from "../../components/AppSymbol";
import { AppText as Text } from "../../components/AppText";
import { cn } from "../../lib/cn";
import { relativeTime } from "../../lib/time";
import { baseEnvironment } from "../../state/base";
import { useEnvironmentQuery } from "../../state/query";
import type { BaseSurfaceEnvironment } from "../base/useBaseSurfaceEnvironment";
import { useNotesHttpAccess } from "./useNotesAccess";

/** Rows the list builds; an environment holding more shows its most recently edited notes. */
const NOTES_LIST_LIMIT = 2_000;
const TITLE_LIMIT = 120;
const PREVIEW_LIMIT = 280;
const SESSION_NAME_LIMIT = 80;

export function NoteCover(props: {
  readonly uri: string | null;
  readonly cacheKey: string;
  readonly width: number;
  readonly height: number;
  readonly onError?: () => void;
}) {
  return (
    <View
      className="items-center justify-center overflow-hidden rounded-md border border-border-subtle bg-card"
      style={{ width: props.width, height: props.height }}
    >
      {props.uri === null ? (
        <SymbolView
          name="doc.text"
          size={Math.round(props.width * 0.4)}
          tintColorClassName="accent-icon-subtle"
          type="monochrome"
        />
      ) : (
        <Image
          // Blobs are content-addressed, so the cache is keyed by digest and
          // outlives the grant in the URL.
          source={{ uri: props.uri, cacheKey: props.cacheKey }}
          cachePolicy="memory-disk"
          recyclingKey={props.cacheKey}
          contentFit="cover"
          accessible={false}
          onError={props.onError}
          style={{ width: props.width, height: props.height }}
        />
      )}
    </View>
  );
}

const NoteRow = memo(function NoteRow(props: {
  readonly note: NoteSummary;
  readonly coverUri: string | null;
  readonly selected: boolean;
  readonly onPress: (noteId: NoteId) => void;
  readonly onCoverError: () => void;
}) {
  const { note } = props;
  const title = noteDisplayTitle(note).slice(0, TITLE_LIMIT);
  const preview = note.previewText.trim().slice(0, PREVIEW_LIMIT);
  const sentTo =
    note.lastHandoff?.state === "sent"
      ? note.lastHandoff.sessionName.trim().slice(0, SESSION_NAME_LIMIT)
      : "";
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={title}
      accessibilityState={{ selected: props.selected }}
      onPress={() => props.onPress(note.id)}
      className={cn(
        "mx-2 flex-row gap-3 rounded-[12px] px-2 py-2 active:bg-subtle",
        props.selected && "bg-subtle-strong",
      )}
    >
      <NoteCover
        uri={props.coverUri}
        cacheKey={`note-blob:${note.id}:${note.coverImageSha256}`}
        width={48}
        height={64}
        onError={props.onCoverError}
      />
      <View className="min-w-0 flex-1 justify-center gap-0.5">
        <Text className="text-sm font-t3-bold text-foreground" numberOfLines={1}>
          {title}
        </Text>
        {preview.length > 0 ? (
          <Text className="text-xs leading-normal text-foreground-muted" numberOfLines={2}>
            {preview}
          </Text>
        ) : null}
        <Text className="text-2xs text-foreground-tertiary" numberOfLines={1}>
          {note.pageCount === 1 ? "1 page" : `${note.pageCount} pages`} ·{" "}
          {relativeTime(note.updated)}
          {sentTo.length > 0 ? ` · sent to ${sentTo}` : ""}
        </Text>
      </View>
    </Pressable>
  );
});

/**
 * Every note an environment holds, newest edit first, as it stores them. The
 * list only reads: writing and drawing happen in the native editor or on a
 * desktop.
 */
export function NotesList(props: {
  readonly environment: BaseSurfaceEnvironment;
  readonly selectedNoteId: string | null;
  readonly onSelectNote: (noteId: NoteId) => void;
  /** Rows shown above the notes. */
  readonly header?: ReactElement;
  readonly bottomInset: number;
}) {
  const { environment, onSelectNote } = props;
  const list = useEnvironmentQuery(
    baseEnvironment.notes.list({ environmentId: environment.environmentId, input: {} }),
  );
  const access = useNotesHttpAccess(environment.environmentId, "read", environment.connected);
  const notes = useMemo(() => list.data?.notes.slice(0, NOTES_LIST_LIMIT) ?? [], [list.data]);
  const { blobUrl, refresh: refreshAccess } = access;
  const renderItem = useCallback(
    ({ item }: { readonly item: NoteSummary }) => (
      <NoteRow
        note={item}
        coverUri={blobUrl(item.id, item.coverImageSha256)}
        selected={item.id === props.selectedNoteId}
        onPress={onSelectNote}
        onCoverError={refreshAccess}
      />
    ),
    [blobUrl, onSelectNote, props.selectedNoteId, refreshAccess],
  );
  const extraData = useMemo(
    () => ({ blobUrl, selectedNoteId: props.selectedNoteId }),
    [blobUrl, props.selectedNoteId],
  );

  return (
    <LegendList
      className="flex-1"
      data={notes}
      keyExtractor={(note) => note.id}
      renderItem={renderItem}
      extraData={extraData}
      estimatedItemSize={80}
      recycleItems
      contentInsetAdjustmentBehavior={Platform.OS === "ios" ? "automatic" : "never"}
      keyboardShouldPersistTaps="handled"
      contentContainerStyle={{ paddingTop: 8, paddingBottom: props.bottomInset + 8 }}
      refreshControl={<RefreshControl refreshing={false} onRefresh={list.refresh} />}
      ListHeaderComponent={
        <>
          {props.header}
          {!environment.connected ? (
            <Text className="mx-4 my-2 text-xs text-foreground-muted">
              {environment.label} is not connected. This list is as it last arrived.
            </Text>
          ) : null}
          {list.error !== null && notes.length > 0 ? (
            <Text accessibilityRole="alert" className="mx-4 my-2 text-xs text-foreground-muted">
              {list.error}
            </Text>
          ) : null}
        </>
      }
      ListEmptyComponent={
        <View className="px-4 py-5">
          {list.error !== null ? (
            <>
              <Text className="text-sm font-t3-bold text-foreground">Notes unavailable</Text>
              <Text
                accessibilityRole="alert"
                className="mt-1 text-xs leading-normal text-foreground-muted"
              >
                {list.error}
              </Text>
            </>
          ) : list.data === null && environment.connected ? (
            <ActivityIndicator size="small" />
          ) : (
            <>
              <Text className="text-sm font-t3-bold text-foreground">No notes yet</Text>
              <Text className="mt-1 text-xs leading-normal text-foreground-muted">
                Notes written on an iPad, an iPhone or a desktop appear here.
              </Text>
            </>
          )}
        </View>
      }
    />
  );
}
