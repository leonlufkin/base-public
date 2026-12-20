import { beforeEach, describe, expect, it } from "vite-plus/test";

import { isSidebarThreadHidden, useSidebarHiddenThreadsStore } from "./sidebarHiddenThreadsStore";

describe("sidebarHiddenThreadsStore", () => {
  beforeEach(() => {
    useSidebarHiddenThreadsStore.setState({
      hiddenThreadKeys: {},
      unhiddenThreadKeys: {},
    });
  });

  it("hides and unhides individual threads", () => {
    const store = useSidebarHiddenThreadsStore.getState();
    expect(store.isHidden("env-1:thread-a")).toBe(false);

    store.hideThreads(["env-1:thread-a", "env-1:thread-b"]);
    expect(useSidebarHiddenThreadsStore.getState().isHidden("env-1:thread-a")).toBe(true);
    expect(useSidebarHiddenThreadsStore.getState().isHidden("env-1:thread-b")).toBe(true);

    store.unhideThreads(["env-1:thread-a"]);
    expect(useSidebarHiddenThreadsStore.getState().isHidden("env-1:thread-a")).toBe(false);
    expect(useSidebarHiddenThreadsStore.getState().isHidden("env-1:thread-b")).toBe(true);

    store.clearHidden();
    expect(useSidebarHiddenThreadsStore.getState().hiddenThreadKeys).toEqual({});
    expect(useSidebarHiddenThreadsStore.getState().unhiddenThreadKeys).toEqual({});
  });

  it("hides all threads on a hidden environment and supports per-thread unhide overrides", () => {
    const hiddenEnvironments = new Set(["env-mini"]);
    const store = useSidebarHiddenThreadsStore.getState();

    expect(store.isHidden("env-mini:thread-1", hiddenEnvironments)).toBe(true);
    expect(store.isHidden("env-local:thread-1", hiddenEnvironments)).toBe(false);

    // Explicitly unhiding a thread on a hidden environment brings only that thread out.
    store.unhideThreads(["env-mini:thread-1"], hiddenEnvironments);
    expect(
      useSidebarHiddenThreadsStore.getState().isHidden("env-mini:thread-1", hiddenEnvironments),
    ).toBe(false);
    expect(
      useSidebarHiddenThreadsStore.getState().isHidden("env-mini:thread-2", hiddenEnvironments),
    ).toBe(true);

    // Re-hiding that thread removes the unhide override.
    store.hideThreads(["env-mini:thread-1"]);
    expect(
      useSidebarHiddenThreadsStore.getState().isHidden("env-mini:thread-1", hiddenEnvironments),
    ).toBe(true);
    expect(useSidebarHiddenThreadsStore.getState().unhiddenThreadKeys).toEqual({});

    // Clearing environment overrides resets per-thread state for that environment only.
    store.hideThreads(["env-local:thread-9"]);
    store.unhideThreads(["env-mini:thread-2"], hiddenEnvironments);
    store.clearEnvironmentOverrides("env-mini", { clearHiddenThreads: true });
    expect(useSidebarHiddenThreadsStore.getState().isHidden("env-mini:thread-1", [])).toBe(false);
    expect(
      useSidebarHiddenThreadsStore.getState().isHidden("env-mini:thread-2", hiddenEnvironments),
    ).toBe(true);
    expect(
      useSidebarHiddenThreadsStore.getState().isHidden("env-local:thread-9", hiddenEnvironments),
    ).toBe(true);
  });

  it("computes hidden state via isSidebarThreadHidden helper", () => {
    expect(
      isSidebarThreadHidden({
        threadKey: "env-mini:t1",
        environmentId: "env-mini",
        hiddenThreadKeys: {},
        unhiddenThreadKeys: {},
        hiddenEnvironmentIds: ["env-mini"],
      }),
    ).toBe(true);

    expect(
      isSidebarThreadHidden({
        threadKey: "env-mini:t1",
        environmentId: "env-mini",
        hiddenThreadKeys: {},
        unhiddenThreadKeys: { "env-mini:t1": true },
        hiddenEnvironmentIds: ["env-mini"],
      }),
    ).toBe(false);
  });

  it("does not hide settled threads via environment-level hiding unless explicitly hidden per-thread", () => {
    expect(
      isSidebarThreadHidden({
        threadKey: "env-mini:settled-1",
        environmentId: "env-mini",
        isSettled: true,
        hiddenThreadKeys: {},
        unhiddenThreadKeys: {},
        hiddenEnvironmentIds: ["env-mini"],
      }),
    ).toBe(false);

    // Explicit per-thread hide still hides a settled thread if specifically requested.
    expect(
      isSidebarThreadHidden({
        threadKey: "env-mini:settled-1",
        environmentId: "env-mini",
        isSettled: true,
        hiddenThreadKeys: { "env-mini:settled-1": true },
        unhiddenThreadKeys: {},
        hiddenEnvironmentIds: ["env-mini"],
      }),
    ).toBe(true);
  });

  it("replaces hidden and unhidden state cleanly via replaceAll", () => {
    const store = useSidebarHiddenThreadsStore.getState();
    store.replaceAll({ hiddenThreadKeys: ["env-a:t1"], unhiddenThreadKeys: ["env-b:t2"] });
    expect(useSidebarHiddenThreadsStore.getState().hiddenThreadKeys).toEqual({
      "env-a:t1": true,
    });
    expect(useSidebarHiddenThreadsStore.getState().unhiddenThreadKeys).toEqual({
      "env-b:t2": true,
    });
  });
});
