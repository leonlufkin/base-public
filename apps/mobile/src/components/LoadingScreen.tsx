import { ActivityIndicator, Platform, StatusBar, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useAppearancePreferences } from "../features/settings/appearance/AppearancePreferencesProvider";

import { AppText as Text } from "./AppText";

const fontFamily = Platform.OS === "ios" ? "Times New Roman" : "serif";

export function LoadingScreen(props: {
  readonly message: string;
  readonly messagePlacement?: "above-spinner" | "below-spinner";
}) {
  const { themeAppearance: colorScheme } = useAppearancePreferences();
  const insets = useSafeAreaInsets();
  const messagePlacement = props.messagePlacement ?? "below-spinner";

  return (
    <View className="flex-1 bg-screen" style={{ paddingTop: insets.top }}>
      <StatusBar barStyle={colorScheme === "dark" ? "light-content" : "dark-content"} />
      <View className="flex-1 items-center justify-center gap-5 px-6">
        <Text accessibilityRole="header" style={{ fontFamily, fontSize: 64, letterSpacing: -2 }}>
          Code
        </Text>
        {messagePlacement === "below-spinner" ? <ActivityIndicator size="large" /> : null}
        <Text
          accessibilityLiveRegion="polite"
          style={{ fontFamily, fontSize: 24, fontStyle: "italic", textAlign: "center" }}
        >
          {props.message}
        </Text>
        {messagePlacement === "above-spinner" ? <ActivityIndicator size="large" /> : null}
      </View>
    </View>
  );
}
