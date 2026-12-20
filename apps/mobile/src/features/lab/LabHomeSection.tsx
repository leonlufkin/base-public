import { useIsFocused, useNavigationState } from "@react-navigation/native";
import type { EnvironmentId } from "@t3tools/contracts";
import { useCallback, useEffect, useRef } from "react";
import { Pressable, View } from "react-native";

import { AppText as Text } from "../../components/AppText";
import { cn } from "../../lib/cn";
import { BaseHomeSectionHeader } from "../base/BaseHomeSectionHeader";
import { useBaseHomeDetailNavigation } from "../base/useBaseDetailNavigation";
import { useBaseHomeContentInsets } from "../base/useBaseHomeContentInsets";
import { AperturePane } from "./AperturePane";

function LabIndex(props: { preferredId: EnvironmentId | null }) {
  const openDetail = useBaseHomeDetailNavigation();
  const activeRoute = useNavigationState((state) => state.routes[state.index]?.name);
  const open = useCallback(() => {
    openDetail("Aperture", props.preferredId === null ? {} : { preferredId: props.preferredId });
  }, [openDetail, props.preferredId]);
  // Fill an empty detail column when restoring Lab, without taking over a deep link.
  const visited = useRef(false);
  useEffect(() => {
    if (visited.current) return;
    visited.current = true;
    if (activeRoute === "Home") open();
  }, [activeRoute, open]);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ selected: activeRoute === "Aperture" }}
      onPress={open}
      className="mx-2 min-h-12 justify-center rounded-[12px] px-3 py-2 active:bg-subtle"
    >
      <Text className="text-base font-t3-bold text-foreground">Aperture</Text>
      <Text className="text-sm text-foreground-muted">Project runs</Text>
    </Pressable>
  );
}

export function LabHomeSection(props: {
  placement: "full" | "primary";
  selectedEnvironmentId: EnvironmentId | null;
  onOpenSettings: () => void;
}) {
  const insets = useBaseHomeContentInsets();
  const focused = useIsFocused();
  return (
    <View
      className={cn("flex-1", props.placement === "primary" ? "bg-drawer" : "bg-screen")}
      style={{ paddingTop: insets.top, paddingBottom: insets.bottom }}
    >
      <BaseHomeSectionHeader title="Lab" onOpenSettings={props.onOpenSettings} />
      {props.placement === "primary" ? (
        <LabIndex preferredId={props.selectedEnvironmentId} />
      ) : focused ? (
        <AperturePane preferredId={props.selectedEnvironmentId} />
      ) : null}
    </View>
  );
}
