import { sign as signApplication, type SignOptions } from "@electron/osx-sign";
import { expect, it, vi } from "vite-plus/test";

import sign from "./sign-macos.ts";

vi.mock("@electron/osx-sign", () => ({ sign: vi.fn() }));

it("batches codesign calls without changing existing signing options", async () => {
  const options = {
    app: "/tmp/T3 Code.app",
    identity: "Developer ID Application: T3 Tools, Inc.",
    keychain: "/tmp/t3code.keychain",
    provisioningProfile: "/tmp/t3code.provisionprofile",
    optionsForFile: () => ({
      entitlements: "/tmp/t3code.entitlements.plist",
      hardenedRuntime: true,
    }),
  } satisfies SignOptions;

  await sign(options);

  expect(signApplication).toHaveBeenCalledExactlyOnceWith({
    ...options,
    batchCodesignCalls: true,
  });
});

it("uses the preflighted identity for local builds, not the discovery keychain or a release", async () => {
  const identity = "1".repeat(40);
  vi.stubEnv("T3CODE_DESKTOP_MAC_LOCAL_SIGN_IDENTITY", identity);
  vi.stubEnv("T3CODE_DESKTOP_MAC_LOCAL_SIGN_KEYCHAIN", "");
  try {
    const app = "/tmp/Code.app";
    await sign({ app, identity: "-", keychain: "/tmp/discovery.keychain" });
    expect(signApplication).toHaveBeenLastCalledWith({
      app,
      identity,
      identityValidation: false,
      batchCodesignCalls: true,
    });

    const release = {
      app,
      identity: "Developer ID Application: Base",
      keychain: "/tmp/release.keychain",
    };
    await sign(release);
    expect(signApplication).toHaveBeenLastCalledWith({ ...release, batchCodesignCalls: true });
  } finally {
    vi.unstubAllEnvs();
  }
});
