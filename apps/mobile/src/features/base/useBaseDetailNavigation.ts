import { StackActions, useNavigation } from "@react-navigation/native";
import type { NativeStackNavigationProp } from "@react-navigation/native-stack";
import { useCallback, useEffect, useRef } from "react";

import { useAdaptiveWorkspaceLayout } from "../layout/AdaptiveWorkspaceLayout";
import { createBaseDetailNavigationAction } from "./baseDetailNavigation";

/** Params of the Base routes registered in `Stack.tsx`. */
export interface BaseDetailRouteParams {
  readonly Aperture: { readonly preferredId?: string };
  /** No environment shows notes of the first environment that stores them. */
  readonly Notes: { readonly environmentId?: string };
  readonly Note: { readonly environmentId: string; readonly noteId: string };
  readonly Vault: { readonly environmentId: string; readonly projectId: string };
  readonly VaultNote: {
    readonly environmentId: string;
    readonly projectId: string;
    readonly path: string;
  };
}

export type OpenBaseDetail = <Name extends keyof BaseDetailRouteParams>(
  name: Name,
  params: BaseDetailRouteParams[Name],
) => void;

/**
 * Opens a Base detail screen from Home: pushed on a compact layout, shown in
 * the detail column beside a persistent primary column.
 */
export function useBaseHomeDetailNavigation(): OpenBaseDetail {
  const navigation =
    useNavigation<NativeStackNavigationProp<ReactNavigation.RootParamList, "Home">>();
  const { layout } = useAdaptiveWorkspaceLayout();
  const dismissingRouteKey = useRef<string | null>(null);

  useEffect(() => {
    const clear = () => {
      dismissingRouteKey.current = null;
    };
    // The listener is Home's, so Home opening is the detail screen being swiped away.
    const removeTransitionStart = navigation.addListener("transitionStart", ({ data }) => {
      const state = navigation.getState();
      const currentRoute = state.routes[state.index];
      dismissingRouteKey.current =
        !data.closing && currentRoute !== undefined && currentRoute.name !== "Home"
          ? currentRoute.key
          : null;
    });
    const removeFocus = navigation.addListener("focus", clear);
    return () => {
      clear();
      removeTransitionStart();
      removeFocus();
    };
  }, [navigation]);

  return useCallback(
    (name, params) => {
      navigation.dispatch((state) =>
        createBaseDetailNavigationAction({
          state,
          usesSplitView: layout.usesSplitView,
          dismissingRouteKey: dismissingRouteKey.current,
          name,
          params,
        }),
      );
    },
    [layout.usesSplitView, navigation],
  );
}

/**
 * Opens a Base detail screen from another detail screen, such as a note a
 * vault document links to. A compact layout pushes so Back returns to the
 * document; a split layout keeps one detail destination and updates it.
 */
export function useBaseDetailLinkNavigation(): OpenBaseDetail {
  const navigation = useNavigation();
  const { layout } = useAdaptiveWorkspaceLayout();
  return useCallback(
    (name, params) => {
      navigation.dispatch((state) =>
        layout.usesSplitView
          ? createBaseDetailNavigationAction({
              state,
              usesSplitView: true,
              dismissingRouteKey: null,
              name,
              params,
            })
          : StackActions.push(name, params),
      );
    },
    [layout.usesSplitView, navigation],
  );
}
