import { useNavigationState } from "@react-navigation/native";
import type { EnvironmentId, NoteId } from "@t3tools/contracts";
import { isBaseNotesAvailable } from "@t3tools/mobile-base-notes";
import { use, useCallback, useEffect, useRef } from "react";
import { Pressable, View } from "react-native";

import { SymbolView } from "../../components/AppSymbol";
import { AppText as Text } from "../../components/AppText";
import { EmptyState } from "../../components/EmptyState";
import { cn } from "../../lib/cn";
import { NativePrimaryColumnContext } from "../../native/v5-workspace-context";
import { BaseHomeSectionHeader } from "../base/BaseHomeSectionHeader";
import { BaseLibrarySourceControl } from "../base/BaseLibrarySourceControl";
import { useBaseHomeDetailNavigation } from "../base/useBaseDetailNavigation";
import { useBaseHomeContentInsets } from "../base/useBaseHomeContentInsets";
import { useBaseSurfaceEnvironment } from "../base/useBaseSurfaceEnvironment";
import { NotesLibrary } from "./NotesLibrary";
import { NotesList } from "./NotesList";
import { NotesReadOnlyNotice } from "./NotesReadOnlyNotice";

function LibraryRow(props: { readonly selected: boolean; readonly onPress: () => void }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ selected: props.selected }}
      onPress={props.onPress}
      className={cn(
        "mx-2 mb-2 min-h-12 flex-row items-center gap-3 rounded-[12px] px-3 active:bg-subtle",
        props.selected && "bg-subtle-strong",
      )}
    >
      <SymbolView
        name="square.and.pencil"
        size={18}
        tintColorClassName="accent-icon"
        type="monochrome"
      />
      <View className="min-w-0 flex-1">
        <Text className="text-sm font-t3-bold text-foreground">Notebook library</Text>
        <Text className="text-xs text-foreground-muted" numberOfLines={1}>
          Write, draw and hand notes to an agent
        </Text>
      </View>
    </Pressable>
  );
}

/**
 * The Notes section of Home.
 *
 * Filling the screen, it is the native library itself (or the read-only list
 * where the app has no native editor). As the primary column of a split
 * layout it is an index: the library opens in the detail column, where
 * handwriting has room, and a note in the list opens the copy its environment
 * holds.
 */
export function NotesHomeSection(props: {
  readonly placement: "full" | "primary";
  readonly selectedEnvironmentId: EnvironmentId | null;
  readonly onOpenSettings: () => void;
}) {
  const environment = useBaseSurfaceEnvironment("notes", props.selectedEnvironmentId);
  const environmentId = environment?.environmentId ?? null;
  const insets = useBaseHomeContentInsets();
  const openDetail = useBaseHomeDetailNavigation();
  const primaryColumn = use(NativePrimaryColumnContext);
  // Each selector returns a primitive, so a navigation change that leaves
  // them alone does not re-render the section.
  const detailEmpty = useNavigationState((state) => state.routes.length === 1);
  const detailName = useNavigationState((state) => state.routes[state.index]?.name ?? null);
  const selectedNoteId = useNavigationState((state) => {
    const route = state.routes[state.index];
    const params = route?.params as { readonly noteId?: unknown } | undefined;
    return route?.name === "Note" && typeof params?.noteId === "string" ? params.noteId : null;
  });
  // A second library must not run beside the one a Notes screen already shows.
  const libraryOpen = useNavigationState((state) =>
    state.routes.some((candidate) => candidate.name === "Notes"),
  );

  const openLibrary = useCallback(() => {
    openDetail("Notes", environmentId === null ? {} : { environmentId });
  }, [environmentId, openDetail]);
  const handleSelectNote = useCallback(
    (noteId: NoteId) => {
      if (environmentId !== null) openDetail("Note", { environmentId, noteId });
    },
    [environmentId, openDetail],
  );

  // Beside an empty detail column the library is what Notes shows, once per
  // visit to the section; closing it afterwards leaves the column empty.
  const openedLibrary = useRef(false);
  const showsLibraryInDetail = props.placement === "primary" && isBaseNotesAvailable;
  useEffect(() => {
    if (!showsLibraryInDetail || openedLibrary.current || !detailEmpty) return;
    openedLibrary.current = true;
    openLibrary();
  }, [detailEmpty, openLibrary, showsLibraryInDetail]);

  const libraryRow = showsLibraryInDetail ? (
    <LibraryRow selected={detailName === "Notes"} onPress={openLibrary} />
  ) : undefined;

  return (
    <View
      className={cn("flex-1", primaryColumn ? "bg-drawer" : "bg-screen")}
      style={{ paddingTop: insets.top }}
    >
      <BaseHomeSectionHeader
        title="Notes"
        subtitle={environment?.label}
        onOpenSettings={props.onOpenSettings}
      />
      <BaseLibrarySourceControl />
      {props.placement === "full" && isBaseNotesAvailable ? (
        libraryOpen ? null : (
          <View className="flex-1" style={{ paddingBottom: insets.bottom }}>
            <NotesLibrary environment={environment} />
          </View>
        )
      ) : environment === null ? (
        <View className="flex-1">
          {libraryRow === undefined ? null : <View className="pt-2">{libraryRow}</View>}
          <View className="flex-1 items-center justify-center px-6">
            <EmptyState
              variant="plain"
              title="No notes here"
              detail={
                showsLibraryInDetail
                  ? "No saved environment stores notes. Notes written in the library stay on this device."
                  : "No saved environment stores notes. Connect one that does to read them."
              }
            />
          </View>
        </View>
      ) : (
        <NotesList
          environment={environment}
          selectedNoteId={selectedNoteId}
          onSelectNote={handleSelectNote}
          header={libraryRow ?? <NotesReadOnlyNotice />}
          bottomInset={insets.bottom}
        />
      )}
    </View>
  );
}
