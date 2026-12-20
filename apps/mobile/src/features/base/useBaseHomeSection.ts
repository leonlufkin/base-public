import { useAtomSet, useAtomValue } from "@effect/atom-react";
import { AsyncResult } from "effect/reactivity";
import { useCallback, useMemo } from "react";

import { IS_BASE_PRODUCT } from "../../lib/baseProduct";
import { useServerConfigs } from "../../state/entities";
import { mobilePreferencesAtom, updateMobilePreferencesAtom } from "../../state/preferences";
import {
  resolveBaseHomeSection,
  visibleBaseHomeSections,
  type BaseHomeSection,
  type BaseLibrarySource,
} from "./homeSection";

/**
 * The Home section this device last showed, kept in the device preferences.
 * `enabled` is false outside the Base product, where the section is always
 * Agents and choosing another does nothing.
 */
export function useBaseHomeSection() {
  const preferencesResult = useAtomValue(mobilePreferencesAtom);
  const savePreferences = useAtomSet(updateMobilePreferencesAtom);
  const serverConfigs = useServerConfigs();
  const showLab = useMemo(
    () =>
      Array.from(serverConfigs.values()).some(
        (config) =>
          config.environment.capabilities.apertureLab === true &&
          config.settings.aperture.labEnabled === true,
      ),
    [serverConfigs],
  );
  const sections = useMemo(() => visibleBaseHomeSections(showLab), [showLab]);
  const preferences = AsyncResult.isSuccess(preferencesResult) ? preferencesResult.value : null;
  const section = resolveBaseHomeSection({
    isBaseProduct: IS_BASE_PRODUCT,
    stored: preferences?.baseHomeSection,
    showLab,
  });
  const setSection = useCallback(
    (next: BaseHomeSection) => {
      if (IS_BASE_PRODUCT) savePreferences({ baseHomeSection: next });
    },
    [savePreferences],
  );
  const setLibrarySource = useCallback(
    (next: BaseLibrarySource) => {
      if (IS_BASE_PRODUCT) savePreferences({ baseLibrarySource: next });
    },
    [savePreferences],
  );
  return {
    enabled: IS_BASE_PRODUCT,
    section,
    sections,
    showLab,
    setSection,
    librarySource: preferences?.baseLibrarySource ?? "notes",
    setLibrarySource,
  } as const;
}
