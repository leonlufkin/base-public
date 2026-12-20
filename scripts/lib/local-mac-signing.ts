// @effect-diagnostics nodeBuiltinImport:off - Shared by the standalone Electron launcher and the packaging preflight.
import * as NodeChildProcess from "node:child_process";

const setting = "T3CODE_DESKTOP_MAC_LOCAL_SIGN_IDENTITY";

function listIdentities() {
  const keychain = process.env.CSC_KEYCHAIN?.trim();
  return NodeChildProcess.execFileSync(
    "/usr/bin/security",
    ["find-identity", "-v", "-p", "codesigning", ...(keychain ? [keychain] : [])],
    { encoding: "utf8" },
  );
}

export function resolveLocalMacSigningIdentity(
  target: "launcher" | "package",
  requested = process.env[setting]?.trim(),
  list = listIdentities,
): string {
  if (requested === "-") return "-";

  // Even `security find-identity -v` lists revoked identities on some systems,
  // with a status after the closing quote. Never match those, or select a
  // distribution key for development unless the owner named it explicitly.
  let selected: string | undefined;
  for (const line of list().split("\n")) {
    const [, hash, name] =
      /^\s*\d+\) ([\dA-Fa-f]{40}) "((?:Apple Development|Developer ID Application): [^"]+)"\s*$/.exec(
        line,
      ) ?? [];
    if (!name || !hash) continue;
    const matches = requested
      ? name === requested || hash.toUpperCase() === requested.toUpperCase()
      : name.startsWith("Apple Development:");
    if (!matches) continue;
    if (selected && selected !== hash) {
      throw new Error(
        `Multiple local signing identities match. Set ${setting} to the exact fingerprint from security find-identity -v -p codesigning.`,
      );
    }
    selected = hash;
  }
  if (selected) return selected;
  if (requested) {
    throw new Error(`No valid Apple code-signing identity matches ${setting}=${requested}.`);
  }
  // A checkout runs its JS outside the cached bundle, so normal JS rebuilds
  // do not change even an ad-hoc launcher's code-directory hash.
  if (target === "launcher") return "-";
  throw new Error(
    `No valid Apple Development signing identity. Use vp run dev:desktop for iteration, or create an Apple Development certificate in Xcode > Settings > Accounts > Manage Certificates. Set ${setting}=- only for an intentional ad-hoc package; its Keychain grants do not survive changed builds.`,
  );
}
