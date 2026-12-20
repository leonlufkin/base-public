import * as NodeModule from "node:module";
import { describe, expect, it, vi } from "vite-plus/test";

function loadRouters() {
  const require = NodeModule.createRequire(import.meta.url);
  const nativePackage = require.resolve("@react-navigation/native/package.json");
  const requireFromNative = NodeModule.createRequire(nativePackage);
  const corePackage = requireFromNative.resolve("@react-navigation/core/package.json");
  const requireFromCore = NodeModule.createRequire(corePackage);
  return requireFromCore("@react-navigation/routers") as {
    readonly CommonActions: typeof import("@react-navigation/native").CommonActions;
    readonly StackActions: typeof import("@react-navigation/native").StackActions;
  };
}

vi.mock("@react-navigation/native", () => loadRouters());

import { createBaseDetailNavigationAction } from "./baseDetailNavigation";

const home = { key: "home", name: "Home" };
const params = { environmentId: "mini", projectId: "vault", path: "ideas/a.md" };

function action(input: {
  readonly routes: ReadonlyArray<{ readonly key: string; readonly name: string }>;
  readonly usesSplitView: boolean;
  readonly dismissingRouteKey?: string;
}) {
  return createBaseDetailNavigationAction({
    state: { index: input.routes.length - 1, routes: input.routes as never },
    usesSplitView: input.usesSplitView,
    dismissingRouteKey: input.dismissingRouteKey ?? null,
    name: "VaultNote",
    params,
  });
}

describe("createBaseDetailNavigationAction", () => {
  it("drills in from Home so Back returns to the list", () => {
    expect(action({ routes: [home], usesSplitView: false })).toMatchObject({
      type: "NAVIGATE",
      payload: { name: "VaultNote", params },
    });
  });

  it("updates the detail column in place when it already shows the same kind", () => {
    expect(
      action({ routes: [home, { key: "note", name: "VaultNote" }], usesSplitView: true }),
    ).toMatchObject({ type: "NAVIGATE", payload: { name: "VaultNote", params } });
  });

  it("replaces a different detail destination beside a persistent primary column", () => {
    expect(
      action({ routes: [home, { key: "thread", name: "Thread" }], usesSplitView: true }),
    ).toMatchObject({ type: "REPLACE", payload: { name: "VaultNote", params } });
  });

  it("pushes instead of reusing a route that is being swiped away", () => {
    expect(
      action({
        routes: [home, { key: "note", name: "VaultNote" }],
        usesSplitView: false,
        dismissingRouteKey: "note",
      }),
    ).toMatchObject({ type: "PUSH", payload: { name: "VaultNote", params } });
  });
});
