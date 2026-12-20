import { RunId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";
import {
  getRowBottom,
  readTimelineDisclosures,
  rememberTimelineDisclosures,
  type TimelineDisclosures,
  timelineContentOverflowsViewport,
} from "./timelineScrollAnchoring";

function buildState({
  positions,
  sizes,
  scrollLength = 700,
}: {
  readonly positions: readonly number[];
  readonly sizes: readonly number[];
  readonly scrollLength?: number;
}) {
  return {
    data: positions.map((_, index) => index),
    scrollLength,
    positionAtIndex: (index: number) => positions[index],
    sizeAtIndex: (index: number) => sizes[index],
  };
}

describe("timelineContentOverflowsViewport", () => {
  const inset = { composerInset: 100, anchorOffset: 24 };

  it("reports overflow from the last row, not the inset spacer", () => {
    const fits = buildState({ positions: [0, 200], sizes: [200, 300], scrollLength: 700 });
    expect(timelineContentOverflowsViewport(fits, inset)).toBe(false);

    const overflows = buildState({ positions: [0, 200], sizes: [200, 400], scrollLength: 700 });
    expect(timelineContentOverflowsViewport(overflows, inset)).toBe(true);
  });

  it("treats an empty or unmeasured list as fitting", () => {
    expect(timelineContentOverflowsViewport(undefined, inset)).toBe(false);
    expect(
      timelineContentOverflowsViewport(
        buildState({ positions: [0, 200], sizes: [200, 400], scrollLength: 0 }),
        inset,
      ),
    ).toBe(false);
    expect(timelineContentOverflowsViewport(buildState({ positions: [], sizes: [] }), inset)).toBe(
      false,
    );
    expect(
      timelineContentOverflowsViewport(
        buildState({ positions: [0, 200], sizes: [200, Number.NaN] }),
        inset,
      ),
    ).toBe(false);
  });
});

describe("getRowBottom", () => {
  it("measures row bottoms from LegendList row position and size", () => {
    const state = buildState({
      positions: [0, 120],
      sizes: [80, 40],
    });

    expect(getRowBottom(state, 1)).toBe(160);
  });
});

describe("remembered timeline disclosures", () => {
  it("keeps expanded items independent across threads and environments", () => {
    const expanded: TimelineDisclosures = {
      runs: new Set([RunId.make("expanded-run")]),
      workGroups: new Set(["expanded-group"]),
      attempts: new Set(),
      workGroupState: { scrollPositions: new Map(), expandedEntries: new Set(["entry"]) },
    };
    const collapsed: TimelineDisclosures = { ...expanded, runs: new Set(), workGroups: new Set() };
    rememberTimelineDisclosures("a:thread-1", expanded);
    rememberTimelineDisclosures("a:thread-2", collapsed);
    rememberTimelineDisclosures("b:thread-1", collapsed);
    expect(readTimelineDisclosures("a:thread-1")).toEqual(expanded);
    expect(readTimelineDisclosures("a:thread-2")).toEqual(collapsed);
    expect(readTimelineDisclosures("b:thread-1")).toEqual(collapsed);
    expect(readTimelineDisclosures("a:unvisited")).toBeUndefined();
    rememberTimelineDisclosures("a:thread-1", collapsed);
    expect(readTimelineDisclosures("a:thread-1")).toEqual(collapsed);
  });
});
