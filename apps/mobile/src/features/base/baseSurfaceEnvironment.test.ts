import { EnvironmentId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  chooseBaseSurfaceEnvironment,
  gpuEnvironmentIds,
  suCreditEnvironmentIds,
} from "./baseSurfaceEnvironment";

const mini = EnvironmentId.make("mini");
const laptop = EnvironmentId.make("laptop");
const old = EnvironmentId.make("old");

it("considers every connected GPU-capable and SU-credit-capable environment in label order", () => {
  const host = (
    label: string,
    enabled = true,
    phase = "connected",
    gpuStatus = true,
    suCredits = true,
  ) => ({
    entry: { enabled, target: { label } },
    connection: { phase },
    serverConfig: { environment: { capabilities: { gpuStatus, suCredits } } },
  });
  const environments = new Map([
    [mini, host("Mini")],
    [old, host("Old", true, "connected", false, false)],
    [laptop, host("Laptop")],
    [EnvironmentId.make("offline"), host("Offline", true, "disconnected")],
    [EnvironmentId.make("disabled"), host("Disabled", false)],
  ]);
  expect(gpuEnvironmentIds(environments)).toEqual([laptop, mini]);
  expect(suCreditEnvironmentIds(environments)).toEqual([laptop, mini]);
  expect(gpuEnvironmentIds(new Map([[old, host("Old", true, "connected", false, false)]]))).toEqual(
    [],
  );
  expect(
    suCreditEnvironmentIds(new Map([[old, host("Old", true, "connected", true, false)]])),
  ).toEqual([]);
});

describe("chooseBaseSurfaceEnvironment", () => {
  const candidates = [
    { environmentId: old, connected: true, advertises: false },
    { environmentId: laptop, connected: false, advertises: true },
    { environmentId: mini, connected: true, advertises: true },
  ];

  it("uses the environment Home is filtered to when it offers the surface", () => {
    expect(chooseBaseSurfaceEnvironment({ selectedEnvironmentId: laptop, candidates })).toBe(
      laptop,
    );
  });

  it("falls back to the first connected environment that offers it", () => {
    expect(chooseBaseSurfaceEnvironment({ selectedEnvironmentId: null, candidates })).toBe(mini);
    // An older server is filtered to, but does not have the methods.
    expect(chooseBaseSurfaceEnvironment({ selectedEnvironmentId: old, candidates })).toBe(mini);
  });

  it("keeps a disconnected host rather than none", () => {
    expect(
      chooseBaseSurfaceEnvironment({
        selectedEnvironmentId: null,
        candidates: candidates.slice(0, 2),
      }),
    ).toBe(laptop);
  });

  it("is null when no environment advertises the surface", () => {
    expect(
      chooseBaseSurfaceEnvironment({
        selectedEnvironmentId: old,
        candidates: candidates.slice(0, 1),
      }),
    ).toBeNull();
  });
});
