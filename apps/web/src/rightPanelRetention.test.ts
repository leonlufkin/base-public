import { describe, expect, it } from "vite-plus/test";

import {
  EMPTY_RIGHT_PANEL_RETENTION,
  isRetainableRightPanelSurface,
  reconcileRightPanelRetention,
  selectMountedRightPanelSurfaces,
} from "./rightPanelRetention";
import type { RightPanelSurface } from "./rightPanelStore";

const pdfA: RightPanelSurface = {
  id: "file:rg_theory.pdf",
  kind: "file",
  relativePath: "rg_theory.pdf",
  revealLine: null,
  revealRequestId: 1,
};

const pdfB: RightPanelSurface = {
  id: "file:context_ablation.pdf",
  kind: "file",
  relativePath: "context_ablation.pdf",
  revealLine: null,
  revealRequestId: 1,
};

const pdfC: RightPanelSurface = {
  id: "file:rg_results.pdf",
  kind: "file",
  relativePath: "rg_results.pdf",
  revealLine: null,
  revealRequestId: 1,
};

const councilSurface: RightPanelSurface = {
  id: "council:c-1",
  kind: "council",
  councilId: "c-1",
  activeMemberThreadId: null,
  layout: "tabs",
};

const previewSurface: RightPanelSurface = {
  id: "browser:tab-1",
  kind: "preview",
  resourceId: "tab-1",
};

const deviceSurface: RightPanelSurface = {
  id: "device:sim-1",
  kind: "device",
};

describe("rightPanelRetention", () => {
  it("excludes browser preview and native device surfaces from background retention", () => {
    expect(isRetainableRightPanelSurface(pdfA)).toBe(true);
    expect(isRetainableRightPanelSurface(councilSurface)).toBe(true);
    expect(isRetainableRightPanelSurface({ id: "diff", kind: "diff" })).toBe(true);
    expect(isRetainableRightPanelSurface(previewSurface)).toBe(false);
    expect(isRetainableRightPanelSurface(deviceSurface)).toBe(false);
  });

  it("stays empty before the panel is opened and retains visited surfaces across tab switches and hide/reveal", () => {
    const surfaces = [pdfA, pdfB, pdfC, councilSurface];

    const unopened = reconcileRightPanelRetention(EMPTY_RIGHT_PANEL_RETENTION, {
      activeThreadKey: "env:thread-1",
      surfaces,
      activeSurfaceId: councilSurface.id,
      panelOpen: false,
    });
    expect(unopened).toBe(EMPTY_RIGHT_PANEL_RETENTION);

    const openedCouncil = reconcileRightPanelRetention(unopened, {
      activeThreadKey: "env:thread-1",
      surfaces,
      activeSurfaceId: councilSurface.id,
      panelOpen: true,
    });
    expect(openedCouncil).toEqual({
      threadKey: "env:thread-1",
      retainedIds: [councilSurface.id],
    });

    const switchedToPdfA = reconcileRightPanelRetention(openedCouncil, {
      activeThreadKey: "env:thread-1",
      surfaces,
      activeSurfaceId: pdfA.id,
      panelOpen: true,
    });
    expect(switchedToPdfA.retainedIds).toEqual([councilSurface.id, pdfA.id]);

    // Hiding keeps both visited surfaces retained for instant reveal.
    const hidden = reconcileRightPanelRetention(switchedToPdfA, {
      activeThreadKey: "env:thread-1",
      surfaces,
      activeSurfaceId: pdfA.id,
      panelOpen: false,
    });
    expect(hidden).toBe(switchedToPdfA);

    // Switching back to the council updates LRU order without dropping pdfA.
    const revealedCouncil = reconcileRightPanelRetention(hidden, {
      activeThreadKey: "env:thread-1",
      surfaces,
      activeSurfaceId: councilSurface.id,
      panelOpen: true,
    });
    expect(revealedCouncil.retainedIds).toEqual([pdfA.id, councilSurface.id]);
  });

  it("evicts least-recently-used surfaces when exceeding maxRetained", () => {
    const surfaces = [pdfA, pdfB, pdfC, councilSurface];
    let state = EMPTY_RIGHT_PANEL_RETENTION;
    for (const surface of [councilSurface, pdfA, pdfB, pdfC]) {
      state = reconcileRightPanelRetention(state, {
        activeThreadKey: "env:thread-1",
        surfaces,
        activeSurfaceId: surface.id,
        panelOpen: true,
        maxRetained: 3,
      });
    }
    expect(state.retainedIds).toEqual([pdfA.id, pdfB.id, pdfC.id]);
  });

  it("evicts closed tabs immediately and resets on thread switch or empty surface list", () => {
    const surfaces = [pdfA, councilSurface];
    let state = reconcileRightPanelRetention(EMPTY_RIGHT_PANEL_RETENTION, {
      activeThreadKey: "env:thread-1",
      surfaces,
      activeSurfaceId: councilSurface.id,
      panelOpen: true,
    });
    state = reconcileRightPanelRetention(state, {
      activeThreadKey: "env:thread-1",
      surfaces,
      activeSurfaceId: pdfA.id,
      panelOpen: true,
    });

    // Closing pdfA removes it immediately.
    const afterClose = reconcileRightPanelRetention(state, {
      activeThreadKey: "env:thread-1",
      surfaces: [councilSurface],
      activeSurfaceId: councilSurface.id,
      panelOpen: false,
    });
    expect(afterClose.retainedIds).toEqual([councilSurface.id]);

    // Switching threads clears previous thread's retention.
    const afterThreadSwitch = reconcileRightPanelRetention(afterClose, {
      activeThreadKey: "env:thread-2",
      surfaces: [pdfB],
      activeSurfaceId: pdfB.id,
      panelOpen: false,
    });
    expect(afterThreadSwitch).toEqual(EMPTY_RIGHT_PANEL_RETENTION);

    // Closing all tabs clears retention.
    const afterCloseAll = reconcileRightPanelRetention(afterClose, {
      activeThreadKey: "env:thread-1",
      surfaces: [],
      activeSurfaceId: null,
      panelOpen: false,
    });
    expect(afterCloseAll).toEqual(EMPTY_RIGHT_PANEL_RETENTION);
  });

  it("orders mounted surfaces by tab order (not LRU) and unmounts non-retainable surfaces when hidden", () => {
    const surfaces = [pdfA, previewSurface, councilSurface];

    // LRU order is [council, pdfA], but mounted order stays [pdfA, preview, council].
    const whileOpenOnPreview = selectMountedRightPanelSurfaces({
      surfaces,
      activeSurface: previewSurface,
      retainedIds: [councilSurface.id, pdfA.id],
      panelPresent: true,
    });
    expect(whileOpenOnPreview.map((surface) => surface.id)).toEqual([
      pdfA.id,
      previewSurface.id,
      councilSurface.id,
    ]);

    // When hidden, preview unmounts immediately while retained surfaces stay in tab order.
    const whileHidden = selectMountedRightPanelSurfaces({
      surfaces,
      activeSurface: previewSurface,
      retainedIds: [councilSurface.id, pdfA.id],
      panelPresent: false,
    });
    expect(whileHidden.map((surface) => surface.id)).toEqual([pdfA.id, councilSurface.id]);
  });
});
