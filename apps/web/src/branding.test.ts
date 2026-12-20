import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import {
  resolveServerBackedAppDisplayName,
  resolveServerBackedAppStageLabel,
} from "./branding.logic";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe("branding", () => {
  it.each([
    ["Local", "Base"],
    ["Dev", "Base (Dev)"],
    ["Nightly", "Base (Nightly)"],
  ])(
    "keeps the %s stage without inheriting an older shell's name",
    async (stageLabel, expected) => {
      vi.stubGlobal("window", {
        desktopBridge: {
          getAppBranding: () => ({ baseName: "Code", displayName: "Code", stageLabel }),
        },
      });
      // Branding reads the shell once at module load, after the bridge exists.
      const branding = await import("./branding");
      expect(branding.APP_BASE_NAME).toBe("Base");
      expect(branding.APP_DISPLAY_NAME).toBe(expected);
    },
  );

  it.each([
    ["Local", "Base"],
    ["Dev", "Base (Dev)"],
    ["Nightly", "Base (Nightly)"],
  ])("names a Base bundle Base at the %s stage", async (stageLabel, expected) => {
    vi.stubEnv("VITE_PRODUCT_PROFILE", "base");
    vi.stubGlobal("window", {
      desktopBridge: {
        getAppBranding: () => ({ baseName: "Code", displayName: "Code", stageLabel }),
      },
    });

    const branding = await import("./branding");

    expect(branding.APP_BASE_NAME).toBe("Base");
    expect(branding.APP_DISPLAY_NAME).toBe(expected);
  });

  it("falls back to Base for an unset or unknown profile", async () => {
    vi.stubEnv("VITE_PRODUCT_PROFILE", "something-else");

    const branding = await import("./branding");

    expect(branding.APP_BASE_NAME).toBe("Base");
  });

  it("normalizes hosted app channel metadata", async () => {
    vi.stubEnv("VITE_HOSTED_APP_CHANNEL", " NiGhTlY ");

    const branding = await import("./branding");

    expect(branding.HOSTED_APP_CHANNEL).toBe("nightly");
    expect(branding.APP_STAGE_LABEL).toBe("Nightly");
    expect(branding.APP_DISPLAY_NAME).toBe("Base (Nightly)");
  });

  it("ignores unknown hosted app channels", async () => {
    vi.stubEnv("VITE_HOSTED_APP_CHANNEL", "preview");

    const branding = await import("./branding");

    expect(branding.HOSTED_APP_CHANNEL).toBeNull();
    expect(branding.HOSTED_APP_CHANNEL_LABEL).toBeNull();
  });
});

describe("branding logic", () => {
  it("returns Nightly for nightly primary server versions", () => {
    expect(
      resolveServerBackedAppStageLabel({
        primaryServerVersion: "0.0.28-nightly.20260616.12",
        fallbackStageLabel: "Alpha",
      }),
    ).toBe("Nightly");
  });

  it("updates the display name for nightly primary server versions", () => {
    expect(
      resolveServerBackedAppDisplayName({
        baseName: "Code",
        fallbackDisplayName: "Code (Alpha)",
        fallbackStageLabel: "Alpha",
        primaryServerVersion: "0.0.28-nightly.20260616.12",
      }),
    ).toBe("Code (Nightly)");
  });

  it("keeps the fallback display name for stable primary server versions", () => {
    expect(
      resolveServerBackedAppDisplayName({
        baseName: "Code",
        fallbackDisplayName: "Code (Alpha)",
        fallbackStageLabel: "Alpha",
        primaryServerVersion: "0.0.27",
      }),
    ).toBe("Code (Alpha)");
  });

  it("keeps the fallback display name for malformed nightly primary server versions", () => {
    expect(
      resolveServerBackedAppDisplayName({
        baseName: "Code",
        fallbackDisplayName: "Code (Alpha)",
        fallbackStageLabel: "Alpha",
        primaryServerVersion: "0.0.28-nightly.20260616",
      }),
    ).toBe("Code (Alpha)");
  });
});
