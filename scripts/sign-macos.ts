import { sign as signApplication, type SignOptions } from "@electron/osx-sign";

/** Batch nested signatures while preserving builder's release signing configuration. */
export default async function sign(options: SignOptions): Promise<void> {
  if (options.identity !== "-") {
    await signApplication({ ...options, batchCodesignCalls: true });
    return;
  }

  // The package preflight passed either an exact fingerprint or an explicit
  // ad-hoc opt-in. Don't use builder's certificate-discovery-only keychain.
  const identity = process.env.T3CODE_DESKTOP_MAC_LOCAL_SIGN_IDENTITY;
  if (!identity || (identity !== "-" && !/^[\da-f]{40}$/i.test(identity))) {
    throw new Error("Missing preflighted local macOS signing identity.");
  }
  const { keychain: _discoveryKeychain, ...localOptions } = options;
  const keychain = process.env.T3CODE_DESKTOP_MAC_LOCAL_SIGN_KEYCHAIN;
  await signApplication({
    ...localOptions,
    identity,
    ...(keychain && { keychain }),
    identityValidation: false,
    batchCodesignCalls: true,
  });
}
