import type { RightPanelSurface } from "./rightPanelStore";

/**
 * Maximum number of right-panel surfaces kept mounted per active thread for
 * instant hide/reveal and tab switching (e.g. a council plus several PDFs).
 * Evicts the least-recently-used surface first and clears completely on
 * thread switch or tab close.
 */
export const MAX_RETAINED_RIGHT_PANEL_SURFACES = 6;

/**
 * Browser preview and native device tabs hold external WebView/stream leases
 * and coordinate with the floating mini-player when hidden or inactive, so
 * they must unmount rather than stay retained in the background.
 */
export function isRetainableRightPanelSurface(surface: RightPanelSurface): boolean {
  return surface.kind !== "preview" && surface.kind !== "device";
}

export interface RightPanelRetentionState {
  readonly threadKey: string | null;
  readonly retainedIds: readonly string[];
}

export const EMPTY_RIGHT_PANEL_RETENTION: RightPanelRetentionState = {
  threadKey: null,
  retainedIds: [],
};

export function reconcileRightPanelRetention(
  current: RightPanelRetentionState,
  input: {
    readonly activeThreadKey: string | null;
    readonly surfaces: readonly RightPanelSurface[];
    readonly activeSurfaceId: string | null;
    readonly panelOpen: boolean;
    readonly maxRetained?: number;
  },
): RightPanelRetentionState {
  const {
    activeThreadKey,
    surfaces,
    activeSurfaceId,
    panelOpen,
    maxRetained = MAX_RETAINED_RIGHT_PANEL_SURFACES,
  } = input;

  if (activeThreadKey === null || surfaces.length === 0 || maxRetained <= 0) {
    return current.threadKey === null && current.retainedIds.length === 0
      ? current
      : EMPTY_RIGHT_PANEL_RETENTION;
  }

  const retainableIds = new Set<string>();
  for (const surface of surfaces) {
    if (isRetainableRightPanelSurface(surface)) {
      retainableIds.add(surface.id);
    }
  }

  const baseIds = current.threadKey === activeThreadKey ? current.retainedIds : [];
  const nextIds: string[] = [];
  for (const id of baseIds) {
    if (retainableIds.has(id) && !nextIds.includes(id)) {
      nextIds.push(id);
    }
  }

  if (panelOpen && activeSurfaceId !== null && retainableIds.has(activeSurfaceId)) {
    const existingIndex = nextIds.indexOf(activeSurfaceId);
    if (existingIndex >= 0) {
      nextIds.splice(existingIndex, 1);
    }
    nextIds.push(activeSurfaceId);
  }

  if (nextIds.length > maxRetained) {
    nextIds.splice(0, nextIds.length - maxRetained);
  }

  const nextThreadKey = nextIds.length > 0 ? activeThreadKey : null;
  if (
    current.threadKey === nextThreadKey &&
    current.retainedIds.length === nextIds.length &&
    current.retainedIds.every((id, index) => id === nextIds[index])
  ) {
    return current;
  }

  return {
    threadKey: nextThreadKey,
    retainedIds: nextIds,
  };
}

/**
 * Returns the surfaces that should remain mounted in the right panel, ordered
 * by their tab order in `surfaces` (not LRU order) so switching tabs never
 * reorders sibling DOM nodes and resets their scroll positions.
 */
export function selectMountedRightPanelSurfaces(input: {
  readonly surfaces: readonly RightPanelSurface[];
  readonly activeSurface: RightPanelSurface | null;
  readonly retainedIds: readonly string[];
  readonly panelPresent: boolean;
}): readonly RightPanelSurface[] {
  const { surfaces, activeSurface, retainedIds, panelPresent } = input;
  const retainedSet = new Set(retainedIds);
  const mounted: RightPanelSurface[] = [];
  let includedActive = false;

  for (const surface of surfaces) {
    const isActive = activeSurface?.id === surface.id;
    const retainable = isRetainableRightPanelSurface(surface);
    if ((retainable && retainedSet.has(surface.id)) || (panelPresent && isActive)) {
      mounted.push(surface);
      if (isActive) includedActive = true;
    }
  }

  if (panelPresent && activeSurface && !includedActive) {
    mounted.push(activeSurface);
  }

  return mounted;
}
