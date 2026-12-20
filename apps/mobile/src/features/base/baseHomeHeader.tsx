import type { NativeStackNavigationOptions } from "@react-navigation/native-stack";
import { View } from "react-native";

import { BaseHomeSectionControl } from "./BaseHomeSectionControl";

/** The section switch on platforms whose Home header is drawn in the screen, below its toolbar. */
export function BaseHomeSectionControlRow() {
  return (
    <View className="bg-header px-4 pb-2">
      <BaseHomeSectionControl />
    </View>
  );
}

/**
 * Home's native title slot in the Base product: the section switch in place of
 * the brand. The switch stays put while an environment reconnects, because
 * Notes works offline and must remain reachable.
 */
export function getBaseHomeHeaderOptions(opts: {
  readonly headerWidth: number;
}): NativeStackNavigationOptions {
  // Bar margins, title spacing and two 44-point trailing actions.
  const maxWidth = Math.max(0, opts.headerWidth - 64 - 88);
  return {
    headerTitle: () => <BaseHomeSectionControl maxWidth={maxWidth} />,
    title: "Base",
  };
}

/** The title slot of Home when it is the detail pane beside a separate thread sidebar. */
export function renderBaseHomeDetailTitle() {
  return <BaseHomeSectionControl />;
}
