import { Host, Picker, Text } from "@expo/ui/swift-ui";
import { labelsHidden, pickerStyle, tag } from "@expo/ui/swift-ui/modifiers";

import { useAppearancePreferences } from "../settings/appearance/AppearancePreferencesProvider";
import type { BaseHomeSection } from "./homeSection";
import { useBaseHomeSection } from "./useBaseHomeSection";

const CONTROL_MAX_WIDTH = 260;
const CONTROL_MIN_WIDTH = 150;
const CONTROL_HEIGHT = 32;

/**
 * Home's section switch as UIKit's segmented control. It reads and writes the
 * stored section itself, so a header that renders it once stays current.
 */
export function BaseHomeSectionControl(props: { readonly maxWidth?: number }) {
  const { section, sections, setSection } = useBaseHomeSection();
  const { themeAppearance } = useAppearancePreferences();
  const width = Math.max(
    CONTROL_MIN_WIDTH,
    Math.min(props.maxWidth ?? CONTROL_MAX_WIDTH, CONTROL_MAX_WIDTH),
  );
  return (
    <Host colorScheme={themeAppearance} style={{ width, height: CONTROL_HEIGHT }}>
      <Picker
        label="Section"
        selection={section}
        onSelectionChange={(value: BaseHomeSection) => setSection(value)}
        modifiers={[pickerStyle("segmented"), labelsHidden()]}
      >
        {sections.map((option) => (
          <Text key={option.value} modifiers={[tag(option.value)]}>
            {option.label}
          </Text>
        ))}
      </Picker>
    </Host>
  );
}
