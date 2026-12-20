import { View } from "react-native";

import { SegmentedControl } from "../../components/SegmentedControl";
import { useBaseHomeSection } from "./useBaseHomeSection";

/**
 * Home's section switch. It reads and writes the stored section itself, so a
 * header that renders it once stays current.
 */
export function BaseHomeSectionControl(props: { readonly maxWidth?: number }) {
  const { section, sections, setSection } = useBaseHomeSection();
  return (
    <View style={{ width: "100%", maxWidth: props.maxWidth }}>
      <SegmentedControl
        options={sections}
        selected={section}
        onSelect={setSection}
        role="tab"
        size="compact"
      />
    </View>
  );
}
