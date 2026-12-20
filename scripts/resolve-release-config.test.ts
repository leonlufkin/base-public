import { assert, it } from "@effect/vitest";

import { normalizeRepository, resolveReleaseConfig } from "./resolve-release-config.ts";

it("requires an explicit fork release repository but permits manual updates", () => {
  assert.throws(
    () =>
      resolveReleaseConfig({
        profile: "base",
        currentRepository: "owner/t3-private",
      }),
    /T3_BASE_RELEASE_REPOSITORY/,
  );

  assert.equal(
    resolveReleaseConfig({
      profile: "base",
      currentRepository: "owner/t3-private",
      forkReleaseRepository: "owner/t3-private",
    }).updaterRepository,
    "",
  );
});

it("keeps private releases separate from public source and rejects the archived repository", () => {
  const base = {
    profile: "base",
    currentRepository: "leonlufkin/base",
    forkReleaseRepository: "leonlufkin/base",
  };
  assert.equal(resolveReleaseConfig(base).updaterRepository, "");
  for (const updaterRepository of ["leonlufkin/base", "https://github.com/LeonLufkin/Code.git"]) {
    assert.throws(
      () => resolveReleaseConfig({ ...base, updaterRepository }),
      /Private desktop updates are unsupported/,
    );
  }
  assert.throws(
    () =>
      resolveReleaseConfig({
        ...base,
        currentRepository: "leonlufkin/code",
        forkReleaseRepository: "leonlufkin/code",
      }),
    /repository is retired/,
  );
  assert.throws(
    () => resolveReleaseConfig({ ...base, forkReleaseRepository: "leonlufkin/base-public" }),
    /must match the workflow repository/,
  );
});

it("keeps fork release and updater repositories explicit and isolated", () => {
  assert.deepEqual(
    resolveReleaseConfig({
      profile: "base",
      currentRepository: "owner/t3-private",
      forkReleaseRepository: "https://github.com/owner/t3-private.git",
      updaterRepository: "owner/t3-private",
    }),
    {
      profile: "base",
      packageName: "t3-base",
      binaryName: "t3-base",
      tagPrefix: "base-v",
      releaseRepository: "owner/t3-private",
      updaterRepository: "owner/t3-private",
    },
  );

  assert.throws(
    () =>
      resolveReleaseConfig({
        profile: "base",
        currentRepository: "owner/t3-private",
        forkReleaseRepository: "other/t3-private",
        updaterRepository: "other/t3-private",
      }),
    /must match the workflow repository/,
  );
});

it("requires an explicit updater repository for upstream releases", () => {
  assert.throws(
    () =>
      resolveReleaseConfig({
        profile: "upstream",
        currentRepository: "owner/t3code",
      }),
    /T3CODE_DESKTOP_UPDATE_REPOSITORY/,
  );

  assert.deepEqual(
    resolveReleaseConfig({
      profile: "upstream",
      currentRepository: "owner/t3code",
      updaterRepository: "owner/t3code",
    }),
    {
      profile: "upstream",
      packageName: "t3",
      binaryName: "t3",
      tagPrefix: "v",
      releaseRepository: "owner/t3code",
      updaterRepository: "owner/t3code",
    },
  );

  assert.equal(
    normalizeRepository("https://github.com/owner/t3code", "repository"),
    "owner/t3code",
  );
});
