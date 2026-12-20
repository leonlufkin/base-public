import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { resolveDesktopProductProfile } from "./DesktopConfig.ts";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("resolveDesktopProductProfile", () => {
  it("keeps a packaged app the product it was built as", () => {
    vi.stubGlobal("__T3CODE_BUILD_PRODUCT_PROFILE__", "base");

    // The shell of an agent that Code's server started exports Code's profile.
    expect(resolveDesktopProductProfile("upstream", false)).toBe("base");
    expect(resolveDesktopProductProfile("upstream", false)).toBe("base");
    expect(resolveDesktopProductProfile(undefined, false)).toBe("base");
  });

  it("follows the runner's environment in a checkout launch", () => {
    vi.stubGlobal("__T3CODE_BUILD_PRODUCT_PROFILE__", "upstream");

    expect(resolveDesktopProductProfile("base", true)).toBe("base");
    expect(resolveDesktopProductProfile("  ", true)).toBe("upstream");
  });

  it("uses the environment when the build recorded no profile", () => {
    vi.stubGlobal("__T3CODE_BUILD_PRODUCT_PROFILE__", "");

    expect(resolveDesktopProductProfile("base", false)).toBe("base");
    expect(resolveDesktopProductProfile("unknown", false)).toBe("base");
    expect(resolveDesktopProductProfile(undefined, false)).toBe("base");
  });
});
