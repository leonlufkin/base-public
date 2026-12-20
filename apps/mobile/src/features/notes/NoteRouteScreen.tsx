import { LegendList } from "@legendapp/list/react-native";
import { useNavigation, type StaticScreenProps } from "@react-navigation/native";
import { NOTE_LIMITS, type Note, type NotePage } from "@t3tools/contracts";
import { noteDisplayTitle } from "@t3tools/shared/baseNotes";
import { isBaseNotesAvailable } from "@t3tools/mobile-base-notes";
import { Image } from "expo-image";
import { useCallback, useEffect, useMemo, useRef } from "react";
import { ActivityIndicator, Platform, Pressable, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppText as Text } from "../../components/AppText";
import { EmptyState } from "../../components/EmptyState";
import { MaterialScreenContent } from "../../components/MaterialScreenContent";
import { ScreenHeader, type ScreenHeaderMenu } from "../../components/ScreenHeader";
import { relativeTime } from "../../lib/time";
import { baseEnvironment } from "../../state/base";
import { useEnvironmentQuery } from "../../state/query";
import { parseEnvironmentId, parseNoteId, parseThreadId } from "../base/routeIds";
import { useBaseDetailLinkNavigation } from "../base/useBaseDetailNavigation";
import { useBaseRouteEnvironment } from "../base/useBaseSurfaceEnvironment";
import { useNotesHttpAccess } from "./useNotesAccess";

const TITLE_LIMIT = 80;
const PAGE_MAX_WIDTH = 760;
/** A page taller or wider than this ratio is drawn at the bound, so one page cannot take the list. */
const PAGE_ASPECT_BOUNDS = { minimum: 0.25, maximum: 4 } as const;
const ACCESS_REFRESH_INTERVAL_MS = 30_000;

type NoteRouteScreenProps = StaticScreenProps<{
  readonly environmentId: string;
  readonly noteId: string;
}>;

function pageAspectRatio(page: NotePage): number {
  const ratio = page.width > 0 && page.height > 0 ? page.width / page.height : 0.75;
  return Number.isFinite(ratio)
    ? Math.min(PAGE_ASPECT_BOUNDS.maximum, Math.max(PAGE_ASPECT_BOUNDS.minimum, ratio))
    : 0.75;
}

function NotePageImage(props: {
  readonly page: NotePage;
  readonly number: number;
  readonly uri: string | null;
  readonly cacheKey: string;
  readonly onError: () => void;
}) {
  return (
    <View className="mx-auto w-full px-4 pb-4" style={{ maxWidth: PAGE_MAX_WIDTH }}>
      <View
        className="items-center justify-center overflow-hidden rounded-lg border border-border-subtle bg-card"
        style={{ aspectRatio: pageAspectRatio(props.page) }}
      >
        {props.page.imageSha256.length === 0 ? (
          <Text className="text-xs text-foreground-tertiary">Blank page</Text>
        ) : props.uri === null ? (
          <ActivityIndicator size="small" />
        ) : (
          <Image
            source={{ uri: props.uri, cacheKey: props.cacheKey }}
            cachePolicy="memory-disk"
            recyclingKey={props.cacheKey}
            contentFit="contain"
            accessibilityLabel={`Page ${props.number}`}
            onError={props.onError}
            style={{ width: "100%", height: "100%" }}
          />
        )}
      </View>
    </View>
  );
}

function NoteFooter(props: { readonly note: Note; readonly bottomInset: number }) {
  const text = props.note.text.slice(0, NOTE_LIMITS.maximumTextBytes).trim();
  return (
    <View
      className="mx-auto w-full gap-2 px-4"
      style={{ maxWidth: PAGE_MAX_WIDTH, paddingBottom: props.bottomInset + 16 }}
    >
      {text.length > 0 ? (
        <>
          <Text className="text-xs font-t3-bold uppercase text-foreground-tertiary">Text</Text>
          <Text selectable className="text-base leading-relaxed text-foreground">
            {text}
          </Text>
        </>
      ) : null}
    </View>
  );
}

/** One note as its environment holds it: the rendered pages and the typed text, read-only. */
export function NoteRouteScreen(props: NoteRouteScreenProps) {
  const navigation = useNavigation();
  const openDetail = useBaseDetailLinkNavigation();
  const insets = useSafeAreaInsets();
  const environmentId = parseEnvironmentId(props.route.params.environmentId);
  const noteId = parseNoteId(props.route.params.noteId);
  const environment = useBaseRouteEnvironment("notes", environmentId);
  const supported = environment?.advertises === true;
  const query = useEnvironmentQuery(
    supported && environmentId !== null && noteId !== null
      ? baseEnvironment.notes.note({ environmentId, input: { noteId } })
      : null,
  );
  // The list is pushed on every change; a revision other than the loaded one
  // means this note was edited elsewhere.
  const list = useEnvironmentQuery(
    supported && environmentId !== null
      ? baseEnvironment.notes.list({ environmentId, input: {} })
      : null,
  );
  const access = useNotesHttpAccess(supported ? environmentId : null, "read");
  const note = query.data?.note ?? null;
  const listedRevision = list.data?.notes.find((summary) => summary.id === noteId)?.revision;
  const refreshNote = query.refresh;
  useEffect(() => {
    if (note !== null && listedRevision !== undefined && listedRevision !== note.revision) {
      refreshNote();
    }
  }, [listedRevision, note, refreshNote]);

  // An expired grant fails every image at once; one new grant answers them all.
  const lastAccessRefresh = useRef(0);
  const refreshAccess = access.refresh;
  const handleImageError = useCallback(() => {
    const now = Date.now();
    if (now - lastAccessRefresh.current < ACCESS_REFRESH_INTERVAL_MS) return;
    lastAccessRefresh.current = now;
    refreshAccess();
  }, [refreshAccess]);

  const pages = useMemo(() => note?.pages.slice(0, NOTE_LIMITS.maximumPages) ?? [], [note]);
  const handoffThreadId =
    note === null
      ? null
      : parseThreadId(
          list.data?.notes.find((summary) => summary.id === note.id)?.lastHandoff?.session,
        );
  const menu = useMemo<ScreenHeaderMenu | undefined>(
    () =>
      environmentId === null || handoffThreadId === null
        ? undefined
        : {
            title: "Note actions",
            icon: "ellipsis",
            items: [
              {
                id: "open-thread",
                title: "Open the thread it was sent to",
                onPress: () =>
                  navigation.navigate("Thread", { environmentId, threadId: handoffThreadId }),
              },
            ],
          },
    [environmentId, handoffThreadId, navigation],
  );
  const { blobUrl } = access;
  const renderPage = useCallback(
    ({ item, index }: { readonly item: NotePage; readonly index: number }) => (
      <NotePageImage
        page={item}
        number={index + 1}
        uri={note === null ? null : blobUrl(note.id, item.imageSha256)}
        cacheKey={`note-blob:${note?.id ?? ""}:${item.imageSha256}`}
        onError={handleImageError}
      />
    ),
    [blobUrl, handleImageError, note],
  );

  const title = note === null ? "Note" : noteDisplayTitle(note).slice(0, TITLE_LIMIT);
  const header = (
    <ScreenHeader
      title={title}
      subtitle={environment?.label}
      onBack={() => navigation.goBack()}
      hideBottomBorder
      menus={menu ? [menu] : undefined}
    />
  );

  if (environmentId === null || noteId === null || environment === null || !supported) {
    return (
      <View className="flex-1 bg-sheet">
        {header}
        <View className="flex-1 items-center justify-center px-6">
          <EmptyState
            title="Note unavailable"
            detail={
              environment !== null && !supported
                ? `${environment.label} does not store notes.`
                : "This link does not name a note on a saved environment."
            }
          />
        </View>
      </View>
    );
  }

  if (note === null) {
    return (
      <View className="flex-1 bg-sheet">
        {header}
        <View className="flex-1 items-center justify-center px-6">
          {query.error !== null ? (
            <EmptyState title="Note unavailable" detail={query.error} />
          ) : query.data !== null ? (
            <EmptyState
              title="Note not found"
              detail={`${environment.label} no longer holds this note.`}
            />
          ) : environment.connected ? (
            <ActivityIndicator size="small" />
          ) : (
            <EmptyState
              title="Not connected"
              detail={`${environment.label} is not connected, so the note cannot be loaded.`}
            />
          )}
        </View>
      </View>
    );
  }

  return (
    <View className="flex-1 bg-sheet">
      {header}
      <MaterialScreenContent>
        <LegendList
          className="flex-1"
          data={pages}
          keyExtractor={(page) => page.id}
          renderItem={renderPage}
          extraData={blobUrl}
          estimatedItemSize={480}
          contentInsetAdjustmentBehavior={Platform.OS === "ios" ? "automatic" : "never"}
          ListHeaderComponent={
            <View className="mx-auto w-full gap-2 px-4 py-3" style={{ maxWidth: PAGE_MAX_WIDTH }}>
              <Text className="text-xs text-foreground-muted">
                {isBaseNotesAvailable
                  ? "Read-only copy from the environment. Write and draw in the notebook library."
                  : "Read-only. Editing a note needs the iPhone or iPad app, or a desktop."}{" "}
                Edited {relativeTime(note.updated)} ago
                {note.device.trim().length > 0 ? ` on ${note.device.trim().slice(0, 60)}` : ""}.
              </Text>
              {isBaseNotesAvailable ? (
                <Pressable
                  accessibilityRole="button"
                  className="min-h-11 self-start justify-center rounded-full bg-subtle px-4 active:opacity-70"
                  onPress={() => openDetail("Notes", { environmentId })}
                >
                  <Text className="text-sm font-t3-medium text-foreground">
                    Open notebook library
                  </Text>
                </Pressable>
              ) : null}
            </View>
          }
          ListFooterComponent={<NoteFooter note={note} bottomInset={insets.bottom} />}
        />
      </MaterialScreenContent>
    </View>
  );
}
