import type { LimitAccount } from "@t3tools/shared/usageLimits";
import { describe, expect, it } from "vite-plus/test";

import { USAGE_LIMIT_METER_LIMIT, usageLimitMeters, usageLimitTone } from "./usageLimitMeters";

type Window = LimitAccount["limits"]["windows"][number];

function window(kind: Window["kind"], usedPercent: number, id = `${kind}-${usedPercent}`): Window {
  return { id, kind, label: kind, usedPercent } as Window;
}

function account(overrides: Partial<LimitAccount> & { readonly windows: Window[] }): LimitAccount {
  const { windows, ...rest } = overrides;
  return {
    key: "codex:one",
    driver: "codex",
    displayName: null,
    email: undefined,
    plan: undefined,
    accentColor: undefined,
    environments: [],
    sourceLabel: null,
    redeem: null,
    limits: { checkedAt: "2026-11-23T10:00:00.000Z", windows } as LimitAccount["limits"],
    ...rest,
  } as LimitAccount;
}

describe("usageLimitMeters", () => {
  it("draws only the tightest weekly window when weekly limits are reported", () => {
    const [meter] = usageLimitMeters([
      account({
        windows: [
          window("weekly", 40),
          window("session", 20),
          window("session", 85),
          window("weekly", 10),
          window("monthly", 99),
        ],
      }),
    ]);
    expect(meter?.bars).toEqual([{ kind: "weekly", remaining: 60 }]);
  });

  it("falls back to the tightest window when the account reports no weekly window", () => {
    const [sessionOnly] = usageLimitMeters([account({ windows: [window("session", 30)] })]);
    expect(sessionOnly?.bars).toEqual([{ kind: "session", remaining: 70 }]);

    const [monthly] = usageLimitMeters([
      account({ windows: [window("monthly", 50), window("other", 80)] }),
    ]);
    expect(monthly?.bars).toEqual([{ kind: "other", remaining: 20 }]);
  });

  it("skips an account that reports no window", () => {
    expect(usageLimitMeters([account({ windows: [] })])).toEqual([]);
  });

  it("never keeps an email as the account name", () => {
    const meters = usageLimitMeters([
      account({ key: "a", displayName: "owner@example.com", windows: [window("session", 1)] }),
      account({ key: "b", displayName: "  Work  ", windows: [window("session", 1)] }),
    ]);
    expect(meters.map((meter) => meter.name)).toEqual([null, "Work"]);
  });

  it("bounds the number of meters", () => {
    const accounts = Array.from({ length: USAGE_LIMIT_METER_LIMIT + 5 }, (_, index) =>
      account({ key: `account-${index}`, windows: [window("session", 10)] }),
    );
    expect(usageLimitMeters(accounts)).toHaveLength(USAGE_LIMIT_METER_LIMIT);
  });
});

describe("usageLimitTone", () => {
  it("uses the Usage screen's thresholds", () => {
    expect(usageLimitTone(10)).toBe("critical");
    expect(usageLimitTone(11)).toBe("low");
    expect(usageLimitTone(30)).toBe("low");
    expect(usageLimitTone(31)).toBe("normal");
  });
});
