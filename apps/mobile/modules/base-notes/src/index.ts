import { requireNativeView, requireOptionalNativeModule } from "expo";
import { createElement, type ComponentType } from "react";
import type { NativeSyntheticEvent, StyleProp, ViewStyle } from "react-native";

const MODULE_NAME = "BaseNotes";
const LIBRARY_VIEW_NAME = "BaseNotesLibraryView";

/** The environment notes sync with. */
export interface BaseNotesConnection {
  /**
   * Absolute URL of the notes API root, including the access grant's path.
   * It is a bearer credential: never log it.
   */
  readonly baseUrl: string;
  /** Stable identifier of the environment; what the device records sync state under. */
  readonly hostKey: string;
  readonly hostName: string;
}

/** A thread a note can be handed to. */
export interface BaseNotesHandoffSession {
  readonly id: string;
  readonly name: string;
}

export interface BaseNotesOpenThreadEvent {
  readonly threadId: string;
}

export interface BaseNotesLibraryViewProps {
  /** Null while no environment can take notes: they stay on the device and sync is idle. */
  readonly connection: BaseNotesConnection | null;
  /** Written into each revision saved here. Read once, when the library first opens. */
  readonly deviceName: string;
  readonly handoffSessions: ReadonlyArray<BaseNotesHandoffSession>;
  /** Project folders a new thread can start in, most recent first. */
  readonly handoffDirectories: ReadonlyArray<string>;
  /** The owner asked to see the thread a note was handed to. */
  readonly onOpenThread?: (event: NativeSyntheticEvent<BaseNotesOpenThreadEvent>) => void;
  /**
   * The server refused the connection's access grant. Supply a fresh
   * `connection`; sent at most once every ten seconds.
   */
  readonly onAccessDenied?: (event: NativeSyntheticEvent<Record<string, never>>) => void;
  readonly style?: StyleProp<ViewStyle>;
}

function resolveLibraryView(): ComponentType<BaseNotesLibraryViewProps> | null {
  try {
    const module = requireOptionalNativeModule<{ readonly isAvailable?: boolean }>(MODULE_NAME);
    if (module?.isAvailable !== true) return null;
    return requireNativeView<BaseNotesLibraryViewProps>(MODULE_NAME, LIBRARY_VIEW_NAME);
  } catch {
    // A development client built before the module existed.
    return null;
  }
}

const NativeLibraryView = resolveLibraryView();

/** Whether this binary has the native note library and editor (iPhone and iPad). */
export const isBaseNotesAvailable: boolean = NativeLibraryView !== null;

/**
 * The on-device note library with its PencilKit editor, sync and handoff.
 * It draws its own navigation bar, so mount it in a screen without a header.
 * Renders nothing where `isBaseNotesAvailable` is false.
 */
export function BaseNotesLibraryView(props: BaseNotesLibraryViewProps) {
  return NativeLibraryView === null ? null : createElement(NativeLibraryView, props);
}
