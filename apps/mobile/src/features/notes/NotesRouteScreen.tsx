import { useNavigation, type StaticScreenProps } from "@react-navigation/native";
import type { NoteId } from "@t3tools/contracts";
import { isBaseNotesAvailable } from "@t3tools/mobile-base-notes";
import { useCallback } from "react";
import { View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { EmptyState } from "../../components/EmptyState";
import { MaterialScreenContent } from "../../components/MaterialScreenContent";
import { ScreenHeader } from "../../components/ScreenHeader";
import { parseEnvironmentId } from "../base/routeIds";
import { useBaseDetailLinkNavigation } from "../base/useBaseDetailNavigation";
import {
  useBaseRouteEnvironment,
  useBaseSurfaceEnvironment,
} from "../base/useBaseSurfaceEnvironment";
import { NotesLibrary } from "./NotesLibrary";
import { NotesList } from "./NotesList";
import { NotesReadOnlyNotice } from "./NotesReadOnlyNotice";

type NotesRouteScreenProps = StaticScreenProps<{ readonly environmentId?: string } | undefined>;

/**
 * Notes as a screen of their own: the native library where the app has it, the
 * read-only list elsewhere. A split layout shows it in the detail column, where
 * the handwriting editor has room.
 */
export function NotesRouteScreen(props: NotesRouteScreenProps) {
  const navigation = useNavigation();
  const openDetail = useBaseDetailLinkNavigation();
  const insets = useSafeAreaInsets();
  const routeEnvironmentId = parseEnvironmentId(props.route.params?.environmentId);
  const routeEnvironment = useBaseRouteEnvironment("notes", routeEnvironmentId);
  const defaultEnvironment = useBaseSurfaceEnvironment("notes", null);
  const environment =
    routeEnvironment !== null && routeEnvironment.advertises
      ? routeEnvironment
      : defaultEnvironment;
  const environmentId = environment?.environmentId ?? null;
  const handleSelectNote = useCallback(
    (noteId: NoteId) => {
      if (environmentId !== null) openDetail("Note", { environmentId, noteId });
    },
    [environmentId, openDetail],
  );

  return (
    <View className="flex-1 bg-sheet">
      <ScreenHeader
        title="Notes"
        subtitle={environment?.label}
        onBack={() => navigation.goBack()}
        hideBottomBorder
      />
      <MaterialScreenContent>
        {isBaseNotesAvailable ? (
          <NotesLibrary environment={environment} />
        ) : environment === null ? (
          <View className="flex-1 items-center justify-center px-6">
            <EmptyState
              title="No notes here"
              detail="No saved environment stores notes. Connect one that does to read them."
            />
          </View>
        ) : (
          <NotesList
            environment={environment}
            selectedNoteId={null}
            onSelectNote={handleSelectNote}
            header={<NotesReadOnlyNotice />}
            bottomInset={insets.bottom}
          />
        )}
      </MaterialScreenContent>
    </View>
  );
}
