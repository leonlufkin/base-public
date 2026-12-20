import { useNavigation } from "@react-navigation/native";
import { AuthFilesystemWriteScope, AuthOrchestrationOperateScope } from "@t3tools/contracts";
import {
  BaseNotesLibraryView,
  type BaseNotesConnection,
  type BaseNotesHandoffSession,
} from "@t3tools/mobile-base-notes";
import * as Device from "expo-device";
import { useCallback, useMemo, useState } from "react";
import { View } from "react-native";

import { AppText as Text } from "../../components/AppText";
import { useProjects, useThreadShells } from "../../state/entities";
import { useEnvironmentScope } from "../../state/session";
import { parseThreadId } from "../base/routeIds";
import type { BaseSurfaceEnvironment } from "../base/useBaseSurfaceEnvironment";
import {
  notesConnectionNotice,
  notesHandoffDirectories,
  notesHandoffSessions,
} from "./notesHandoff";
import { useNotesHttpAccess } from "./useNotesAccess";

/**
 * Keeps the previous array while its content is unchanged. The thread list
 * republishes on every status tick, and a new prop identity would cross the
 * native bridge each time for the same handoff targets.
 */
function useStableList<Item>(next: ReadonlyArray<Item>): ReadonlyArray<Item> {
  const key = JSON.stringify(next);
  const [held, setHeld] = useState({ key, value: next });
  if (held.key === key) return held.value;
  // Adopted during render, so the render that follows already returns this array.
  setHeld({ key, value: next });
  return next;
}

/**
 * The native notes library: its own grid of notebooks, the handwriting editor
 * and the handoff sheet. It keeps notes on the device and syncs them with
 * `environment` while this view can hand it a write grant.
 */
export function NotesLibrary(props: { readonly environment: BaseSurfaceEnvironment | null }) {
  const { environment } = props;
  const navigation = useNavigation();
  const environmentId = environment?.environmentId ?? null;
  const connected = environment?.connected === true;
  const canWrite = useEnvironmentScope(environmentId, AuthFilesystemWriteScope);
  // Handing a note to an agent starts agent work, so only a session that may operate threads
  // gets a grant that allows it; any other syncs notes and is offered no handoff target.
  const canHandOff = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const access = useNotesHttpAccess(
    environmentId,
    canHandOff ? "handoff" : "write",
    connected && canWrite,
  );
  const threads = useThreadShells();
  const projects = useProjects();

  const handoffSessions = useStableList<BaseNotesHandoffSession>(
    useMemo(
      () =>
        environmentId === null || !canHandOff ? [] : notesHandoffSessions(threads, environmentId),
      [canHandOff, environmentId, threads],
    ),
  );
  const handoffDirectories = useStableList(
    useMemo(
      () =>
        environmentId === null || !canHandOff
          ? []
          : notesHandoffDirectories(projects, environmentId),
      [canHandOff, environmentId, projects],
    ),
  );
  const hostName = environment?.label ?? "";
  const baseUrl = connected && canWrite ? access.baseUrl : null;
  const connection = useMemo<BaseNotesConnection | null>(
    () =>
      environmentId === null || baseUrl === null
        ? null
        : { baseUrl, hostKey: environmentId, hostName },
    [baseUrl, environmentId, hostName],
  );
  const deviceName = useMemo(
    () => Device.deviceName?.trim() || Device.modelName?.trim() || "This device",
    [],
  );
  const handleOpenThread = useCallback(
    (event: { readonly nativeEvent: { readonly threadId: string } }) => {
      const threadId = parseThreadId(event.nativeEvent.threadId);
      if (environmentId === null || threadId === null) return;
      navigation.navigate("Thread", { environmentId, threadId });
    },
    [environmentId, navigation],
  );
  const notice = notesConnectionNotice({
    environmentLabel: environment?.label ?? null,
    connected,
    canWrite,
    grantError: access.error,
  });

  return (
    <View className="flex-1">
      {notice === null ? null : (
        <View className="border-b border-border-subtle bg-subtle px-4 py-2">
          <Text accessibilityRole="alert" className="text-xs text-foreground-muted">
            {notice}
          </Text>
        </View>
      )}
      <BaseNotesLibraryView
        connection={connection}
        deviceName={deviceName}
        handoffSessions={handoffSessions}
        handoffDirectories={handoffDirectories}
        onOpenThread={handleOpenThread}
        onAccessDenied={access.refresh}
        style={{ flex: 1 }}
      />
    </View>
  );
}
