import { useIsFocused, useNavigation, type StaticScreenProps } from "@react-navigation/native";
import { View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { ScreenHeader } from "../../components/ScreenHeader";
import { parseEnvironmentId } from "../base/routeIds";
import { useBaseHomeSection } from "../base/useBaseHomeSection";
import { AperturePane } from "./AperturePane";

/** Register the iPad detail only while Lab is selected. Changing section removes it. */
export function useLabDetailAvailable() {
  return useBaseHomeSection().section === "lab";
}

export function ApertureRouteScreen(props: StaticScreenProps<{ preferredId?: string }>) {
  const navigation = useNavigation();
  const focused = useIsFocused();
  const insets = useSafeAreaInsets();
  return (
    <View className="flex-1 bg-screen" style={{ paddingBottom: insets.bottom }}>
      <ScreenHeader title="Lab" onBack={() => navigation.goBack()} />
      {focused ? (
        <AperturePane preferredId={parseEnvironmentId(props.route.params?.preferredId)} />
      ) : null}
    </View>
  );
}
