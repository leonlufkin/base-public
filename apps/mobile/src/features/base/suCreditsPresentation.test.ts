import { describe, expect, it } from "vite-plus/test";

import { staleSuReadingAge, suCreditChips } from "./suCreditsPresentation";

describe("suCreditChips", () => {
  it("builds compact mobile chips for ACES accounts, Slurm queue, and auth failures", () => {
    expect(
      suCreditChips({
        monitored: true,
        capturedAt: "2026-12-20T03:29:51.804Z",
        hosts: [
          {
            host: "aces",
            ok: true,
            authFailed: false,
            detail: null,
            accounts: [
              {
                account: "100000000001",
                project: "PROJ26001",
                fiscalYear: "2027",
                isDefault: true,
                allocation: 20_000,
                used: 371.75,
                balance: 19_628.25,
                pi: "Rivera, Jordan",
              },
            ],
            queue: {
              running: 2,
              queued: 3,
              waitSeconds: 14 * 60,
              waitSource: "jobs",
            },
          },
          {
            host: "grace",
            ok: false,
            authFailed: true,
            detail: "auth expired",
            accounts: [],
            queue: null,
          },
        ],
      }),
    ).toEqual([
      {
        key: "0:aces:0:100000000001",
        title: "aces · PROJ26001",
        label: "aces",
        value: "19K",
        summary: "2 run · 3 q · ~14m",
        remainingShare: 19_628.25 / 20_000,
        tone: "healthy",
        authFailed: false,
        detail: ["19,628 / 20,000 SU (98%)", "2 run · 3 queued · ~14m wait"],
        accessibilityLabel:
          "aces · PROJ26001: 19,628 / 20,000 SU (98%), 2 run · 3 queued · ~14m wait",
      },
      {
        key: "1:grace:error",
        title: "grace",
        label: "grace",
        value: null,
        summary: "re-auth",
        remainingShare: 0,
        tone: "error",
        authFailed: true,
        detail: ["Auth failed (auth expired)"],
        accessibilityLabel: "grace: Auth failed (auth expired)",
      },
    ]);
  });

  it("reports stale SU readings only after 5 minutes", () => {
    const captured = "2026-12-20T03:00:00.000Z";
    expect(staleSuReadingAge(captured, Date.parse("2026-12-20T03:05:00.000Z"))).toBe("");
    expect(staleSuReadingAge(captured, Date.parse("2026-12-20T03:06:00.000Z"))).toBe("6m");
  });
});
