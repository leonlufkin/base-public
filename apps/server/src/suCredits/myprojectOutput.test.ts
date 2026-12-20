import { describe, expect, it } from "vite-plus/test";

import {
  MYJOBS_SECTION_MARKER,
  MYSTART_SECTION_MARKER,
  QUEUE_SECTION_MARKER,
  SU_SECTION_MARKER,
  TIME_SECTION_MARKER,
  parseClusterProbeOutput,
  parseMyprojectOutput,
} from "./myprojectOutput.ts";

const ACES_SAMPLE = `================================================================================================
                List of researcher's Project Accounts
------------------------------------------------------------------------------------------------
|  Account   |  FY  | Default | Allocation |Used & Pending SUs|   Balance  |          PI        |
------------------------------------------------------------------------------------------------
|100000000001|  2027|        Y|    20000.00|            371.75|    19628.25|Rivera, Jordan      |
------------------------------------------------------------------------------------------------
===========================
   Account       Project   
---------------------------
 100000000001   PROJ26001    
---------------------------
`;

describe("parseMyprojectOutput", () => {
  it("parses TAMU ACES myproject -m output with project code mapping", () => {
    expect(parseMyprojectOutput(ACES_SAMPLE)).toEqual([
      {
        account: "100000000001",
        project: "PROJ26001",
        fiscalYear: "2027",
        isDefault: true,
        allocation: 20000,
        used: 371.75,
        balance: 19628.25,
        pi: "Rivera, Jordan",
      },
    ]);
  });

  it("orders default accounts first, supports commas and negative balances, and ignores MOTD banners", () => {
    const stdout = [
      "Welcome to ACES login node!",
      "------------------------------------------------------------------------------------------------",
      "|  Account   |  FY  | Default | Allocation |Used & Pending SUs|   Balance  |          PI        |",
      "|111111111111|  2027|        N|   1,000.00 |         1,025.50 |     -25.50 |Doe, Jane           |",
      "|222222222222|  2027|        Y| 250,000.00 |        10,000.00 | 240,000.00 |Smith, Alex         |",
      "------------------------------------------------------------------------------------------------",
      "Account       Project",
      "---------------------------",
      " 111111111111   BIO250001",
      " 222222222222   PROJ26001",
    ].join("\n");

    expect(parseMyprojectOutput(stdout)).toEqual([
      {
        account: "222222222222",
        project: "PROJ26001",
        fiscalYear: "2027",
        isDefault: true,
        allocation: 250000,
        used: 10000,
        balance: 240000,
        pi: "Smith, Alex",
      },
      {
        account: "111111111111",
        project: "BIO250001",
        fiscalYear: "2027",
        isDefault: false,
        allocation: 1000,
        used: 1025.5,
        balance: -25.5,
        pi: "Doe, Jane",
      },
    ]);
  });

  it("handles output without a project mapping table and strips control characters", () => {
    const stdout = "|100000000001|  2027|        Y|    5000.00|            0.00|    5000.00|  |\n";
    expect(parseMyprojectOutput(stdout)).toEqual([
      {
        account: "100000000001",
        project: null,
        fiscalYear: "2027",
        isDefault: true,
        allocation: 5000,
        used: 0,
        balance: 5000,
        pi: null,
      },
    ]);
  });

  it("returns an empty array when no valid account rows are present", () => {
    expect(parseMyprojectOutput("No active project accounts found.\n")).toEqual([]);
  });
});

describe("parseClusterProbeOutput", () => {
  const baseTime = Math.floor(Date.parse("2026-12-19T23:30:00-06:00") / 1000);

  it("uses soonest user queued job start time when jobs are queued", () => {
    const stdout = [
      TIME_SECTION_MARKER,
      String(baseTime),
      "-0600",
      SU_SECTION_MARKER,
      ACES_SAMPLE,
      MYJOBS_SECTION_MARKER,
      "2586001|RUNNING|2026-12-19T22:00:00",
      "2586002|RUNNING|2026-12-19T22:15:00",
      "2586003|PENDING|2026-12-19T23:55:00",
      "2586004|PENDING|N/A",
      MYSTART_SECTION_MARKER,
      "2586003|2026-12-19T23:44:00|(Priority)",
      "2586004|2026-12-20T00:10:00|(Resources)",
      QUEUE_SECTION_MARKER,
      "2026-12-20T01:00:00|(Priority)",
    ].join("\n");

    const parsed = parseClusterProbeOutput(stdout);
    expect(parsed.accounts[0]?.balance).toBe(19628.25);
    expect(parsed.queue).toEqual({
      running: 2,
      queued: 2,
      waitSeconds: 14 * 60,
      waitSource: "jobs",
    });
  });

  it("falls back to general partition queue wait when user has no queued jobs", () => {
    const stdout = [
      TIME_SECTION_MARKER,
      String(baseTime),
      "-0600",
      SU_SECTION_MARKER,
      ACES_SAMPLE,
      MYJOBS_SECTION_MARKER,
      "2586001|RUNNING|2026-12-19T22:00:00",
      MYSTART_SECTION_MARKER,
      QUEUE_SECTION_MARKER,
      "2026-12-19T23:35:00|(BeginTime)",
      "2026-12-19T23:40:00|(QOSMaxGRESPerUser)",
      "2026-12-20T00:03:00|(Priority)",
      "2026-12-20T00:20:00|(Resources)",
    ].join("\n");

    expect(parseClusterProbeOutput(stdout).queue).toEqual({
      running: 1,
      queued: 0,
      waitSeconds: 33 * 60,
      waitSource: "queue",
    });
  });

  it("reports zero general wait when the partition queue has no eligible pending jobs", () => {
    const stdout = [
      TIME_SECTION_MARKER,
      String(baseTime),
      "-0600",
      SU_SECTION_MARKER,
      ACES_SAMPLE,
      MYJOBS_SECTION_MARKER,
      MYSTART_SECTION_MARKER,
      QUEUE_SECTION_MARKER,
    ].join("\n");

    expect(parseClusterProbeOutput(stdout).queue).toEqual({
      running: 0,
      queued: 0,
      waitSeconds: 0,
      waitSource: "queue",
    });
  });

  it("returns null queue when squeue is absent", () => {
    const stdout = [
      TIME_SECTION_MARKER,
      String(baseTime),
      "-0600",
      SU_SECTION_MARKER,
      ACES_SAMPLE,
    ].join("\n");
    expect(parseClusterProbeOutput(stdout).queue).toBeNull();
  });
});
