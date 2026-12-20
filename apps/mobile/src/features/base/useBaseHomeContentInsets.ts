import { Platform } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { NATIVE_LIQUID_GLASS_SUPPORTED } from "../../native/native-glass";
import { useNativeColumnLayoutMetrics } from "../../native/native-layout-metrics";

/**
 * Clearance a Home section needs around content that does not scroll under the
 * bars. Home's header is transparent where Liquid Glass exists, so the screen's
 * safe area then includes the navigation bar; elsewhere content starts below it.
 * A scroll view with automatic inset adjustment needs neither.
 */
export function useBaseHomeContentInsets(): { readonly top: number; readonly bottom: number } {
  const insets = useSafeAreaInsets();
  const columnMetrics = useNativeColumnLayoutMetrics();
  if (Platform.OS !== "ios") return { top: 0, bottom: insets.bottom };
  return {
    top: NATIVE_LIQUID_GLASS_SUPPORTED ? insets.top : 0,
    // UIKit's column safe area already includes its bottom toolbar.
    bottom: columnMetrics?.safeArea.bottom ?? insets.bottom,
  };
}
