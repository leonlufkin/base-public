import { View } from "react-native";

import { SegmentedControl } from "../../components/SegmentedControl";
import { BASE_LIBRARY_SOURCES } from "./homeSection";
import { useBaseHomeSection } from "./useBaseHomeSection";

export function BaseLibrarySourceControl() {
  const { librarySource, setLibrarySource } = useBaseHomeSection();
  return (
    <View className="px-4 py-2">
      <SegmentedControl
        options={BASE_LIBRARY_SOURCES}
        selected={librarySource}
        onSelect={setLibrarySource}
        role="tab"
        size="compact"
      />
    </View>
  );
}
