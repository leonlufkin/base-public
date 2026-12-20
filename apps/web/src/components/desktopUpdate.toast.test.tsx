import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

const testState = vi.hoisted(() => ({
  addToast: vi.fn(),
}));

vi.mock("./ui/toast", () => ({
  toastManager: { add: testState.addToast },
}));

import { openDesktopUpdateReleaseNotes } from "./desktopUpdate.toast";

const RELEASES_URL = "https://github.com/example/public-app/releases";

describe("openDesktopUpdateReleaseNotes", () => {
  beforeEach(() => {
    testState.addToast.mockReset();
  });

  it("opens the release URL without showing an error toast when openExternal succeeds", async () => {
    const openExternal = vi.fn().mockResolvedValue(true);

    await openDesktopUpdateReleaseNotes({ openExternal }, RELEASES_URL);

    expect(openExternal).toHaveBeenCalledWith(RELEASES_URL);
    expect(testState.addToast).not.toHaveBeenCalled();
  });

  it.each([
    ["returns false", { openExternal: vi.fn().mockResolvedValue(false) }],
    ["rejects", { openExternal: vi.fn().mockRejectedValue(new Error("open failed")) }],
    ["is unavailable", undefined],
  ])("shows an error toast when opening release history %s", async (_description, shell) => {
    await openDesktopUpdateReleaseNotes(shell, RELEASES_URL);

    expect(testState.addToast).toHaveBeenCalledWith({
      type: "error",
      title: "Unable to open release history",
    });
  });
});
