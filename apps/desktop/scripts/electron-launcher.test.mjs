import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { resolveProductIdentity } from "@t3tools/contracts";
import { assert, describe, it } from "vite-plus/test";

import {
  makeDevelopmentEnvironmentScript,
  makeDevelopmentLauncherScript,
  resolveElectronBinaryPath,
  resolveMacBundleInfoPlistStrings,
  resolveMacLauncherIconPaths,
  resolveMacLauncherIdentity,
  resolveMacLauncherPaths,
  writeDevelopmentLauncherScript,
} from "./electron-launcher.mjs";

describe("electron development launcher", () => {
  it.each(["upstream", "base"])(
    "keeps the %s checkout launchers distinct from the installed macOS app",
    (profile) => {
      const installed = resolveProductIdentity(profile);
      const dev = resolveMacLauncherIdentity(profile, true, "My Checkout");
      const source = resolveMacLauncherIdentity(profile, false, "My Checkout");

      assert.equal(new Set([installed.bundleIdentifier, dev.bundleId, source.bundleId]).size, 3);
      assert.equal(new Set([installed.baseName, dev.displayName, source.displayName]).size, 3);
      assert.equal(dev.bundleId, `${installed.bundleIdentifier}.dev.mycheckout`);
      assert.notEqual(
        source.bundleId,
        resolveMacLauncherIdentity(profile, false, "Other").bundleId,
      );
    },
  );

  it("gives every product's launchers identities no other product or the Swift Base app has", () => {
    const profiles = ["upstream", "base"];
    const bundleIds = profiles.flatMap((profile) => [
      resolveProductIdentity(profile).bundleIdentifier,
      resolveMacLauncherIdentity(profile, true, "My Checkout").bundleId,
      resolveMacLauncherIdentity(profile, false, "My Checkout").bundleId,
    ]);
    assert.equal(new Set(bundleIds).size, bundleIds.length);

    const swiftBase = "com.leonlufkin.base";
    for (const bundleId of bundleIds) {
      assert.notEqual(bundleId, swiftBase);
      assert.isFalse(bundleId.startsWith(`${swiftBase}.`));
    }

    assert.deepEqual(resolveMacLauncherIdentity("base", true, "My Checkout"), {
      displayName: "Base (Dev)",
      bundleId: "com.leonlufkin.baseapp.dev.mycheckout",
    });
    assert.deepEqual(resolveMacLauncherIdentity("base", false, "My Checkout"), {
      displayName: "Base (Preview)",
      bundleId: "com.leonlufkin.baseapp.source.mycheckout",
    });
    assert.notEqual(
      resolveMacLauncherIdentity("base", true, "My Checkout").displayName,
      resolveMacLauncherIdentity("upstream", true, "My Checkout").displayName,
    );
  });

  it("uses captured values only as fallbacks for a live runner environment", () => {
    const environmentScript = makeDevelopmentEnvironmentScript({
      VITE_DEV_SERVER_URL: "http://127.0.0.1:8526",
      T3CODE_PORT: "16566",
      T3CODE_HOME: "/tmp/t3",
      T3CODE_OTLP_PROTOCOL: "http/protobuf",
    });

    assert.include(
      environmentScript,
      "if [ -z \"${VITE_DEV_SERVER_URL:-}\" ]; then export VITE_DEV_SERVER_URL='http://127.0.0.1:8526'; fi",
    );
    assert.include(
      environmentScript,
      "if [ -z \"${T3CODE_OTLP_PROTOCOL:-}\" ]; then export T3CODE_OTLP_PROTOCOL='http/protobuf'; fi",
    );
    assert.notInclude(environmentScript, "\nexport VITE_DEV_SERVER_URL=");
  });

  it("keeps the launcher script free of volatile environment values", () => {
    const script = makeDevelopmentLauncherScript({
      electronBinaryPath: "/repo/node_modules/electron/Electron",
      mainEntryPath: "/repo/apps/desktop/dist-electron/main.cjs",
      desktopRoot: "/repo/apps/desktop",
      environmentFilePath: "/repo/apps/desktop/.electron-runtime/dev-environment.sh",
    });

    assert.include(
      script,
      "if [ -f '/repo/apps/desktop/.electron-runtime/dev-environment.sh' ]; then . '/repo/apps/desktop/.electron-runtime/dev-environment.sh'; fi",
    );
    assert.notInclude(script, "VITE_DEV_SERVER_URL");
    assert.include(
      script,
      "exec '/repo/node_modules/electron/Electron' --t3code-dev-root='/repo/apps/desktop' '/repo/apps/desktop/dist-electron/main.cjs' \"$@\"",
    );
  });

  it("repairs Electron before loading the package entrypoint", () => {
    const calls = [];
    const electronPath = resolveElectronBinaryPath({
      ensureRuntime: () => {
        calls.push("ensure");
      },
      createRequire: () => (specifier) => {
        calls.push(`require:${specifier}`);
        return "/repo/node_modules/electron/dist/Electron.app/Contents/MacOS/Electron";
      },
      moduleUrl: import.meta.url,
    });

    assert.equal(
      electronPath,
      "/repo/node_modules/electron/dist/Electron.app/Contents/MacOS/Electron",
    );
    assert.deepEqual(calls, ["ensure", "require:electron"]);
  });

  it("keeps the native Electron executable name inside the branded macOS bundle", () => {
    const paths = resolveMacLauncherPaths(
      "/repo/apps/desktop/.electron-runtime/Code (Dev).app",
      "Code (Dev)",
    );

    assert.equal(paths.launcherExecutableName, "Code (Dev) Launcher");
    assert.equal(
      paths.launcherBinaryPath,
      "/repo/apps/desktop/.electron-runtime/Code (Dev).app/Contents/MacOS/Code (Dev) Launcher",
    );
    assert.equal(
      paths.runtimeElectronBinaryPath,
      "/repo/apps/desktop/.electron-runtime/Code (Dev).app/Contents/MacOS/Electron",
    );

    const script = makeDevelopmentLauncherScript({
      electronBinaryPath: paths.runtimeElectronBinaryPath,
      mainEntryPath: "/repo/apps/desktop/dist-electron/main.cjs",
      desktopRoot: "/repo/apps/desktop",
      environmentFilePath: "/repo/apps/desktop/.electron-runtime/dev-environment.sh",
    });
    assert.include(
      script,
      "exec '/repo/apps/desktop/.electron-runtime/Code (Dev).app/Contents/MacOS/Electron'",
    );
    assert.notInclude(script, "node_modules/electron");
  });

  it("declares why the macOS app needs protected access", () => {
    const values = resolveMacBundleInfoPlistStrings("T3 Code (Dev) Launcher");

    assert.match(
      values.NSAppleEventsUsageDescription,
      /start helper apps and run requested agent actions/,
    );
    assert.match(values.NSMicrophoneUsageDescription, /local dictation/);
    assert.equal(
      values.NSScreenCaptureUsageDescription,
      "Base captures the active window when you use the snapshot shortcut.",
    );
    assert.equal(
      values.NSDocumentsFolderUsageDescription,
      "Base reads project files you open in the desktop app.",
    );
  });

  it("names the product that asks for protected access", () => {
    const values = resolveMacBundleInfoPlistStrings("Base (Dev) Launcher", "Base");

    for (const key of [
      "NSAppleEventsUsageDescription",
      "NSMicrophoneUsageDescription",
      "NSScreenCaptureUsageDescription",
      "NSDocumentsFolderUsageDescription",
    ]) {
      assert.match(values[key], /^Base /);
      assert.notInclude(values[key], "Code");
    }
  });

  it("restores execute permissions on an unchanged launcher", () => {
    const directory = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-launcher-"));
    const launcherPath = NodePath.join(directory, "launcher");
    try {
      writeDevelopmentLauncherScript(launcherPath, "/runtime/Electron");
      NodeFS.chmodSync(launcherPath, 0o644);

      assert.isFalse(writeDevelopmentLauncherScript(launcherPath, "/runtime/Electron"));
      assert.equal(NodeFS.statSync(launcherPath).mode & 0o777, 0o755);
    } finally {
      NodeFS.rmSync(directory, { recursive: true, force: true });
    }
  });

  it("derives launcher icons from canonical development and production assets", () => {
    const development = resolveMacLauncherIconPaths("/runtime", true, "upstream");
    const production = resolveMacLauncherIconPaths("/runtime", false, "upstream");

    // The source icons are real repo paths, joined for the host.
    assert.match(development.sourceIconPath, /assets[\\/]dev[\\/]blueprint-macos-1024\.png$/);
    assert.equal(development.generatedIconPath, "/runtime/icon-dev.icns");
    assert.match(production.sourceIconPath, /assets[\\/]prod[\\/]black-macos-1024\.png$/);
    assert.equal(production.generatedIconPath, "/runtime/icon-prod.icns");
  });

  it("gives Base launchers the Base icon at every stage", () => {
    for (const development of [true, false]) {
      const { sourceIconPath } = resolveMacLauncherIconPaths("/runtime", development, "base");
      assert.match(sourceIconPath, /assets[\\/]base[\\/]base-macos-1024\.png$/);
      assert.isTrue(NodeFS.existsSync(sourceIconPath));
    }
  });
});
