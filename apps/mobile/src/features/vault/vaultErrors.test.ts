import { VaultError } from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import { describe, expect, it } from "vite-plus/test";

import { vaultFailure } from "./vaultErrors";

describe("vaultFailure", () => {
  it("reads a conflict and the revision the file has now", () => {
    const revision = "a".repeat(64);
    expect(
      vaultFailure({
        cause: Cause.fail(
          new VaultError({ code: "conflict", message: "changed", currentRevision: revision }),
        ),
      }),
    ).toEqual({ code: "conflict", message: "changed", currentRevision: revision });
  });

  it("drops a revision that is not a digest and bounds the message", () => {
    const failure = vaultFailure({
      cause: Cause.fail(
        new VaultError({
          code: "conflict",
          message: "m".repeat(5_000),
          currentRevision: "../../etc",
        }),
      ),
    });
    expect(failure.currentRevision).toBeNull();
    expect(failure.message.length).toBeLessThanOrEqual(300);
  });

  it("gives every failure something to show", () => {
    expect(
      vaultFailure({ cause: Cause.fail(new VaultError({ code: "not_found", message: "" })) }),
    ).toEqual({ code: "not_found", message: "The note no longer exists.", currentRevision: null });
    expect(vaultFailure({ cause: Cause.die("boom") })).toEqual({
      code: null,
      message: "The environment could not complete the request.",
      currentRevision: null,
    });
  });
});
