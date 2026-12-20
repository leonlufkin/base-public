import { use, useMemo } from "react";
import { Platform } from "react-native";

import { createNativeHeaderMenu } from "../../components/nativeHeaderMenu.ios";
import {
  ScreenHeader,
  type ScreenHeaderAction,
  type ScreenHeaderMenu,
} from "../../components/ScreenHeader";
import { useUniwindTheme } from "../../lib/useUniwindTheme";
import { NativeHeaderToolbar, NativeStackScreenOptions } from "../../native/StackHeader";
import { NativePrimaryColumnContext } from "../../native/v5-workspace-context";
import { BaseHomeSectionControlRow } from "./baseHomeHeader";

export interface BaseHomeSectionSearch {
  readonly value: string;
  readonly onChangeText: (value: string) => void;
  readonly placeholder: string;
}

interface BaseHomeSectionHeaderProps {
  /** Names the section where the header shows a title of its own. */
  readonly title: string;
  readonly subtitle?: string;
  readonly search?: BaseHomeSectionSearch;
  /** Memoize: a new array re-applies the native header items. */
  readonly actions?: ReadonlyArray<ScreenHeaderAction>;
  /** Memoize: a new object re-applies the native header items. */
  readonly menu?: ScreenHeaderMenu;
  readonly onOpenSettings: () => void;
}

/**
 * Header chrome of a Notes or Vault section shown inside Home. Home keeps one
 * native header for every section, and screen options merge, so this replaces
 * each option the thread list sets (its search, filter and toolbar) instead of
 * leaving them behind when the section changes.
 */
export function BaseHomeSectionHeader(props: BaseHomeSectionHeaderProps) {
  const primaryColumn = use(NativePrimaryColumnContext);
  const iconColor = useUniwindTheme()["--color-icon"];
  const { actions, menu, onOpenSettings, search } = props;
  // Settings joins the section's menu, so the bar never holds more than the
  // two trailing items the section switch in the title leaves room for.
  const menuWithSettings = useMemo<ScreenHeaderMenu | undefined>(
    () =>
      menu === undefined
        ? undefined
        : {
            ...menu,
            items: [
              ...menu.items,
              { id: "settings", title: "Settings", icon: "gearshape", onPress: onOpenSettings },
            ],
          },
    [menu, onOpenSettings],
  );
  const trailingItems = useMemo(
    () => (
      <NativeHeaderToolbar placement="right">
        {actions?.map((action) => (
          <NativeHeaderToolbar.Button
            key={action.accessibilityLabel}
            accessibilityLabel={action.accessibilityLabel}
            disabled={action.disabled}
            icon={typeof action.icon === "string" ? action.icon : action.icon.ios}
            onPress={action.onPress}
          />
        ))}
        {menuWithSettings === undefined ? (
          <NativeHeaderToolbar.Button
            accessibilityLabel="Open settings"
            icon="gearshape"
            onPress={onOpenSettings}
          />
        ) : (
          createNativeHeaderMenu({ ...menuWithSettings, separateBackground: false })
        )}
      </NativeHeaderToolbar>
    ),
    [actions, menuWithSettings, onOpenSettings],
  );

  if (Platform.OS === "android") {
    return (
      <>
        <ScreenHeader
          title={props.title}
          subtitle={props.subtitle}
          hideBottomBorder
          sidebar={false}
          search={search}
          actions={
            menuWithSettings === undefined
              ? [
                  ...(actions ?? []),
                  {
                    accessibilityLabel: "Open settings",
                    icon: "gearshape",
                    onPress: onOpenSettings,
                  },
                ]
              : actions
          }
          menus={menuWithSettings === undefined ? undefined : [menuWithSettings]}
        />
        <BaseHomeSectionControlRow />
      </>
    );
  }

  const stackedSearch = Platform.OS === "ios" && Platform.isPad && primaryColumn !== null;
  return (
    <>
      <NativeStackScreenOptions
        optionsVersion={[search !== undefined, stackedSearch]}
        options={{
          headerTintColor: iconColor,
          headerSearchBarOptions:
            search === undefined
              ? undefined
              : {
                  autoCapitalize: "none",
                  hideNavigationBar: false,
                  hideWhenScrolling: false,
                  obscureBackground: false,
                  placeholder: search.placeholder,
                  onCancelButtonPress: () => search.onChangeText(""),
                  onChangeText: (event) => search.onChangeText(event.nativeEvent.text),
                  // A narrow sidebar column keeps search under its title, as the thread list does.
                  ...(stackedSearch
                    ? { placement: "stacked" as const, allowToolbarIntegration: false }
                    : {}),
                },
          unstable_headerToolbarItems: () => [],
        }}
      />
      {trailingItems}
    </>
  );
}
