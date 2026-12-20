import { assert, it } from "@effect/vitest";

import {
  parseProductProfile,
  productHasBaseSurfaces,
  type ProductIdentity,
  ProductProfile,
  resolveProductDisplayName,
  resolveProductIdentity,
  resolveProductUpdateRepository,
} from "./productIdentity.ts";

it("keeps Base distinct from the upstream profile", () => {
  const upstream = resolveProductIdentity("upstream");
  const base = resolveProductIdentity("base");

  assert.notEqual(upstream.packageName, base.packageName);
  assert.notEqual(upstream.cliBinaryName, base.cliBinaryName);
  assert.notEqual(upstream.bundleIdentifier, base.bundleIdentifier);
  assert.notEqual(upstream.stateDirectoryName, base.stateDirectoryName);
  assert.notEqual(upstream.productionScheme, base.productionScheme);
  assert.notEqual(upstream.releaseTagPrefix, base.releaseTagPrefix);
  assert.notEqual(upstream.artifactNamePrefix, base.artifactNamePrefix);
  assert.equal(upstream.baseName, "Code");
  assert.equal(base.baseName, "Base");
  assert.equal(upstream.artifactNamePrefix, "Code");
  assert.equal(base.artifactNamePrefix, "Base");
  assert.equal(base.packageName, "t3-base");
  assert.equal(base.cliBinaryName, "t3-base");
  assert.equal(base.bundleIdentifier, "com.leonlufkin.baseapp");
  assert.equal(base.productionScheme, "leon-base");
  assert.equal(base.developmentScheme, "leon-base-dev");
  assert.equal(base.stateDirectoryName, "leon-base");
  assert.equal(base.releaseTagPrefix, "base-v");
});

it("keeps legacy display names available for state migration", () => {
  assert.equal(resolveProductIdentity("upstream").legacyStableDisplayName, "T3 Code (Alpha)");
  assert.equal(resolveProductIdentity("upstream").legacyDevelopmentDisplayName, "T3 Code (Dev)");
  assert.equal(resolveProductIdentity("base").legacyStableDisplayName, "Base (Alpha)");
  assert.equal(resolveProductIdentity("base").legacyDevelopmentDisplayName, "Base (Dev)");
});

it("uses the unqualified stable name and qualifies non-stable stages", () => {
  assert.equal(resolveProductDisplayName("upstream", "Local"), "Code");
  assert.equal(resolveProductDisplayName("base", "Nightly"), "Base (Nightly)");
});

it("requires an explicit owner-controlled updater repository", () => {
  assert.equal(resolveProductUpdateRepository("base", {}), undefined);
  assert.equal(
    resolveProductUpdateRepository("base", {
      T3CODE_DESKTOP_UPDATE_REPOSITORY: "leonlufkin/base-releases",
    }),
    "leonlufkin/base-releases",
  );
});

it("defaults to Base unless upstream is explicitly selected", () => {
  assert.equal(parseProductProfile(undefined), "base");
  assert.equal(parseProductProfile(""), "base");
  assert.equal(parseProductProfile(" upstream "), "upstream");
  assert.equal(parseProductProfile(" base "), "base");
  assert.equal(parseProductProfile("unknown"), "base");
  assert.equal(parseProductProfile("Base"), "base");
  assert.equal(parseProductProfile("basement"), "base");
});

// Two installed products that agree on any of these share a bundle, a URL
// handler, a state directory, a service record, a release, or a port.
const COLLISION_SENSITIVE_FIELDS = [
  "packageName",
  "cliBinaryName",
  "bundleIdentifier",
  "productionScheme",
  "developmentScheme",
  "stateDirectoryName",
  "legacyStableDisplayName",
  "legacyDevelopmentDisplayName",
  "linuxDesktopEntryName",
  "linuxWmClass",
  "linuxUrlHandlerDesktopEntryName",
  "releaseTagPrefix",
  "artifactNamePrefix",
] as const;

// The names each surface builds from an identity, grouped by the namespace they live in.
const derivedNames = (identity: ProductIdentity) => ({
  bundleIdentifiers: [
    identity.bundleIdentifier,
    `${identity.bundleIdentifier}.dev`,
    `${identity.bundleIdentifier}.preview`,
    `${identity.bundleIdentifier}.service`,
  ],
  schemes: [
    identity.productionScheme,
    identity.developmentScheme,
    `${identity.productionScheme}-preview`,
  ],
  stateDirectories: [
    identity.stateDirectoryName,
    `${identity.stateDirectoryName}-dev`,
    `${identity.stateDirectoryName}-v2`,
    identity.legacyStableDisplayName,
    identity.legacyDevelopmentDisplayName,
  ],
  systemdUnits: [`${identity.linuxWmClass}.service`],
  desktopEntries: [identity.linuxDesktopEntryName, identity.linuxUrlHandlerDesktopEntryName],
});

it("gives Base an identity no other profile shares", () => {
  const base = resolveProductIdentity("base");
  assert.equal(base.profile, "base");

  for (const other of ProductProfile.literals.filter((profile) => profile !== "base")) {
    const identity = resolveProductIdentity(other);
    for (const field of COLLISION_SENSITIVE_FIELDS) {
      // macOS volumes and URL scheme lookups ignore case.
      assert.notEqual(
        base[field].toLowerCase(),
        identity[field].toLowerCase(),
        `${field} is shared with ${other}`,
      );
    }
    assert.notEqual(base.baseName, identity.baseName);
    assert.notEqual(base.defaultServerPort, identity.defaultServerPort);
    for (const stage of ["Dev", "Nightly", "Local", "Preview"] as const) {
      assert.notEqual(
        resolveProductDisplayName("base", stage),
        resolveProductDisplayName(other, stage),
      );
    }

    const baseNames = derivedNames(base);
    const otherNames = derivedNames(identity);
    for (const namespace of Object.keys(baseNames) as Array<keyof typeof baseNames>) {
      const taken = new Set(otherNames[namespace].map((name) => name.toLowerCase()));
      for (const name of baseNames[namespace]) {
        assert.isFalse(taken.has(name.toLowerCase()), `${namespace}: ${name} is used by ${other}`);
      }
    }
  }
});

it("keeps Base apart from the Swift Base app and its daemon", () => {
  const base = resolveProductIdentity("base");
  const swiftBundleIdentifier = "com.leonlufkin.base";

  assert.equal(base.bundleIdentifier, "com.leonlufkin.baseapp");
  assert.notEqual(base.bundleIdentifier, swiftBundleIdentifier);
  // A child identifier would fall under the Swift app's own extensions and app group.
  assert.isFalse(base.bundleIdentifier.startsWith(`${swiftBundleIdentifier}.`));
  // `~/Library/Application Support/base` and `~/.t3/base` on a case-insensitive volume.
  for (const directory of derivedNames(base).stateDirectories) {
    assert.notEqual(directory.toLowerCase(), "base");
  }
  for (const scheme of derivedNames(base).schemes) {
    assert.notEqual(scheme, "base");
  }
  assert.equal(base.defaultServerPort, 3973);
  assert.notEqual(base.defaultServerPort, 8737);
  // Android package segments and Expo bundle identifiers take the same value.
  assert.match(base.bundleIdentifier, /^[a-z][a-z0-9]*(?:\.[a-z][a-z0-9]*)+$/);
});

it("names Base by stage and shows its surfaces only there", () => {
  assert.equal(resolveProductDisplayName("base", "Local"), "Base");
  assert.equal(resolveProductDisplayName("base", "Nightly"), "Base (Nightly)");
  assert.equal(resolveProductDisplayName("base", "Dev"), "Base (Dev)");
  assert.equal(resolveProductDisplayName("base", "Preview"), "Base (Preview)");
  assert.isTrue(productHasBaseSurfaces("base"));
  assert.isFalse(productHasBaseSurfaces("upstream"));
});

it("gives Base no update repository unless the owner names one", () => {
  assert.equal(resolveProductUpdateRepository("base", {}), undefined);
  assert.equal(
    resolveProductUpdateRepository("base", { T3CODE_DESKTOP_UPDATE_REPOSITORY: "  " }),
    undefined,
  );
});
