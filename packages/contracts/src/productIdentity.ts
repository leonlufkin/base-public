import * as Schema from "effect/Schema";

/**
 * Build-time product profiles. `base` is the default independent Base identity:
 * agent threads beside handwritten notes and a Markdown vault. Every field of
 * its identity differs from `upstream` and from the Swift Base app
 * (`com.leonlufkin.base`), so they install and run side by side.
 */
export const ProductProfile = Schema.Literals(["base", "upstream"]);
export type ProductProfile = typeof ProductProfile.Type;

export type ProductBuildStage = "Dev" | "Nightly" | "Local" | "Preview";

export interface ProductIdentity {
  readonly profile: ProductProfile;
  readonly baseName: string;
  readonly packageName: string;
  readonly cliBinaryName: string;
  readonly bundleIdentifier: string;
  readonly productionScheme: string;
  readonly developmentScheme: string;
  readonly stateDirectoryName: string;
  readonly legacyStableDisplayName: string;
  readonly legacyDevelopmentDisplayName: string;
  readonly linuxDesktopEntryName: string;
  readonly linuxWmClass: string;
  readonly linuxUrlHandlerDesktopEntryName: string;
  readonly releaseTagPrefix: string;
  readonly artifactNamePrefix: string;
  /**
   * Where a desktop build starts looking for a free backend port. Profiles
   * differ so that one app launched first never takes the port another
   * app's paired devices expect.
   */
  readonly defaultServerPort: number;
}

/** The owner-controlled repository used for private desktop update metadata. */
export const PRODUCT_UPDATE_REPOSITORY_ENV = "T3CODE_DESKTOP_UPDATE_REPOSITORY";

export type ProductEnvironment = Readonly<Record<string, string | undefined>>;

export function resolveProductUpdateRepository(
  _profile: ProductProfile,
  environment: ProductEnvironment = {},
): string | undefined {
  const configured = environment[PRODUCT_UPDATE_REPOSITORY_ENV]?.trim();
  return configured && configured.length > 0 ? configured : undefined;
}

const UPSTREAM_IDENTITY: ProductIdentity = {
  profile: "upstream",
  baseName: "Code",
  packageName: "t3",
  cliBinaryName: "t3",
  bundleIdentifier: "com.t3tools.t3code",
  productionScheme: "t3code",
  developmentScheme: "t3code-dev",
  stateDirectoryName: "t3code",
  legacyStableDisplayName: "T3 Code (Alpha)",
  legacyDevelopmentDisplayName: "T3 Code (Dev)",
  linuxDesktopEntryName: "com.t3tools.T3Code.desktop",
  linuxWmClass: "t3code",
  linuxUrlHandlerDesktopEntryName: "t3code-url-handler.desktop",
  releaseTagPrefix: "v",
  artifactNamePrefix: "Code",
  defaultServerPort: 3773,
};

const BASE_IDENTITY: ProductIdentity = {
  profile: "base",
  baseName: "Base",
  packageName: "t3-base",
  cliBinaryName: "t3-base",
  // No hyphen: Android package names take this value too.
  bundleIdentifier: "com.leonlufkin.baseapp",
  productionScheme: "leon-base",
  developmentScheme: "leon-base-dev",
  stateDirectoryName: "leon-base",
  legacyStableDisplayName: "Base (Alpha)",
  legacyDevelopmentDisplayName: "Base (Dev)",
  linuxDesktopEntryName: "com.leonlufkin.baseapp.desktop",
  linuxWmClass: "leon-base",
  linuxUrlHandlerDesktopEntryName: "leon-base-url-handler.desktop",
  releaseTagPrefix: "base-v",
  artifactNamePrefix: "Base",
  defaultServerPort: 3973,
};

const IDENTITIES: Readonly<Record<ProductProfile, ProductIdentity>> = {
  base: BASE_IDENTITY,
  upstream: UPSTREAM_IDENTITY,
};

export function resolveProductIdentity(profile: ProductProfile = "base"): ProductIdentity {
  return IDENTITIES[profile];
}

/** An unset or unknown value defaults to Base: a build never guesses another identity. */
export function parseProductProfile(value: string | undefined): ProductProfile {
  const profile = value?.trim();
  return profile === "upstream" ? "upstream" : "base";
}

/** Whether a build of this profile shows Notes, the vault and GPU status. */
export function productHasBaseSurfaces(profile: ProductProfile): boolean {
  return profile === "base";
}

export function resolveProductDisplayName(
  profile: ProductProfile,
  stage: ProductBuildStage,
): string {
  const identity = resolveProductIdentity(profile);
  return stage === "Local" ? identity.baseName : `${identity.baseName} (${stage})`;
}
