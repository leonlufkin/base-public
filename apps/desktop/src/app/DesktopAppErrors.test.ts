import { assert, describe, it } from "@effect/vitest";
import { resolveProductIdentity } from "@t3tools/contracts";
import * as NetService from "@t3tools/shared/Net";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import {
  DesktopBackendPortUnavailableError,
  DesktopDevelopmentBackendPortRequiredError,
  resolveDesktopBackendPort,
} from "./DesktopApp.ts";

describe("DesktopApp errors", () => {
  it("preserves unavailable backend port context", () => {
    const error = new DesktopBackendPortUnavailableError({
      startPort: 3_773,
      maxPort: 65_535,
      hosts: ["127.0.0.1", "0.0.0.0", "::"],
    });

    assert.equal(error.startPort, 3_773);
    assert.equal(error.maxPort, 65_535);
    assert.deepEqual(error.hosts, ["127.0.0.1", "0.0.0.0", "::"]);
    assert.equal(
      error.message,
      "No desktop backend port is available on hosts 127.0.0.1, 0.0.0.0, :: between 3773 and 65535.",
    );
  });

  it("reports the required development port", () => {
    const error = new DesktopDevelopmentBackendPortRequiredError();

    assert.equal(error.message, "T3CODE_PORT is required in desktop development.");
  });
});

describe("DesktopApp backend port", () => {
  const layerNet = (taken: ReadonlySet<number>, probed: Array<number>) =>
    Layer.succeed(NetService.NetService, {
      canListenOnHost: (port) =>
        Effect.sync(() => {
          probed.push(port);
          return !taken.has(port);
        }),
      isPortAvailableOnLoopback: () => Effect.succeed(true),
      hasListenerOnHost: () => Effect.succeed(false),
      reserveLoopbackPort: () => Effect.succeed(0),
      findAvailablePort: (preferred) => Effect.succeed(preferred),
    } satisfies NetService.NetService["Service"]);

  it.effect("starts each product's scan at its own port, so Base never takes Code's", () =>
    Effect.gen(function* () {
      const baseStart = resolveProductIdentity("base").defaultServerPort;
      const codeStart = resolveProductIdentity("upstream").defaultServerPort;
      const probed: Array<number> = [];

      // Code is not running, so its port is free; Base must still not take it.
      const base = yield* resolveDesktopBackendPort(Option.none(), baseStart).pipe(
        Effect.provide(layerNet(new Set(), probed)),
      );
      assert.deepEqual(base, { port: 3973, selectedByScan: true });
      assert.isFalse(probed.includes(codeStart));

      const code = yield* resolveDesktopBackendPort(Option.none(), codeStart).pipe(
        Effect.provide(layerNet(new Set(), [])),
      );
      assert.deepEqual(code, { port: 3773, selectedByScan: true });

      const nextFree = yield* resolveDesktopBackendPort(Option.none(), baseStart).pipe(
        Effect.provide(layerNet(new Set([3973, 3974]), [])),
      );
      assert.equal(nextFree.port, 3975);
    }),
  );

  it.effect("uses a configured port without scanning", () =>
    Effect.gen(function* () {
      const probed: Array<number> = [];
      const selection = yield* resolveDesktopBackendPort(Option.some(4100), 3973).pipe(
        Effect.provide(layerNet(new Set(), probed)),
      );
      assert.deepEqual(selection, { port: 4100, selectedByScan: false });
      assert.deepEqual(probed, []);
    }),
  );
});
