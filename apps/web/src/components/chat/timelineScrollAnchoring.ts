import type { RunAttemptId, RunId } from "@t3tools/contracts";

// Account for the titlebar fade when measuring the unobscured viewport.
export const CHAT_TIMELINE_ANCHOR_OFFSET = 24;

export interface TimelineListMeasurementState {
  readonly data: readonly unknown[];
  readonly scrollLength: number;
  readonly positionAtIndex: (index: number) => number | undefined;
  readonly sizeAtIndex: (index: number) => number | undefined;
}

export function getRowBottom(state: TimelineListMeasurementState, index: number): number | null {
  const top = state.positionAtIndex(index);
  const height = state.sizeAtIndex(index);
  if (
    typeof top !== "number" ||
    typeof height !== "number" ||
    !Number.isFinite(top) ||
    !Number.isFinite(height)
  ) {
    return null;
  }

  return top + Math.max(1, height);
}

/**
 * Whether the timeline's real rows extend past the viewport left above the
 * composer. The list's own content length includes the composer inset
 * spacer, so this measures from the last row instead. Unknown row geometry
 * or an unmeasured viewport counts as fitting.
 */
export function timelineContentOverflowsViewport(
  state: TimelineListMeasurementState | undefined,
  input: { readonly composerInset: number; readonly anchorOffset: number },
): boolean {
  if (!state || !state.data || state.data.length === 0) {
    return false;
  }
  const scrollLength = state.scrollLength;
  if (typeof scrollLength !== "number" || !Number.isFinite(scrollLength) || scrollLength <= 0) {
    return false;
  }
  const lastBottom = getRowBottom(state, state.data.length - 1);
  if (lastBottom === null) {
    return false;
  }
  const visibleScrollLength = Math.max(0, scrollLength - input.composerInset - input.anchorOffset);
  return lastBottom > visibleScrollLength;
}

export interface TimelineDisclosures {
  readonly runs: ReadonlySet<RunId>;
  readonly workGroups: ReadonlySet<string>;
  readonly attempts: ReadonlySet<RunAttemptId>;
  readonly activityGroups?: ReadonlySet<string>;
  readonly workGroupState: {
    scrollPositions: Map<string, { readonly entryId: string; readonly offset: number }>;
    expandedEntries: Set<string>;
  };
}

// Scoped thread keys keep separate environments independent. Bound the session cache.
const disclosuresByThread = new Map<string, TimelineDisclosures>();

export function readTimelineDisclosures(threadKey: string) {
  return disclosuresByThread.get(threadKey);
}

export function rememberTimelineDisclosures(threadKey: string, disclosures: TimelineDisclosures) {
  disclosuresByThread.delete(threadKey);
  disclosuresByThread.set(threadKey, disclosures);
  if (disclosuresByThread.size > 100) {
    const oldest = disclosuresByThread.keys().next().value;
    if (oldest !== undefined) disclosuresByThread.delete(oldest);
  }
}
