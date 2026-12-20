import { CouncilId, EnvironmentId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  matchComposerCouncilItems,
  matchComposerThreadItems,
  type ComposerCouncilCandidate,
} from "./composerThreadItems.ts";

const env = EnvironmentId.make("env-1");
const otherEnv = EnvironmentId.make("env-2");
const shell = (
  id: string,
  title: string,
  overrides: Partial<Parameters<typeof matchComposerThreadItems>[0]["shells"][number]> = {},
) => ({
  environmentId: env,
  id: ThreadId.make(id),
  title,
  updatedAt: "2026-01-01T00:00:00.000Z",
  archivedAt: null,
  ...overrides,
});

const council = (
  id: string,
  title: string,
  overrides: Partial<ComposerCouncilCandidate> = {},
): ComposerCouncilCandidate => ({
  environmentId: env,
  id: CouncilId.make(id),
  title,
  updatedAt: "2026-01-01T00:00:00.000Z",
  archivedAt: null,
  members: [
    { seatId: "fable", label: "Fable", threadId: ThreadId.make(`${id}-fable`) },
    { seatId: "astra", label: "Astra", threadId: ThreadId.make(`${id}-astra`) },
    { seatId: "neon", label: "Neon", threadId: ThreadId.make(`${id}-neon`) },
  ],
  ...overrides,
});

describe("matchComposerThreadItems", () => {
  it("offers nothing for a bare @ so the picker stays a file picker", () => {
    expect(
      matchComposerThreadItems({
        shells: [shell("t1", "Fix login")],
        environmentId: env,
        excludeThreadId: null,
        query: "  ",
      }),
    ).toEqual([]);
  });

  it("matches titles across environments, newest first, skipping self and archived", () => {
    const items = matchComposerThreadItems({
      shells: [
        shell("old", "Login flow", { updatedAt: "2026-01-01T00:00:00.000Z" }),
        shell("new", "Login redesign", { updatedAt: "2026-02-01T00:00:00.000Z" }),
        shell("self", "Login self"),
        shell("gone", "Login archived", { archivedAt: "2026-01-02T00:00:00.000Z" }),
        shell("foreign", "Login elsewhere", {
          environmentId: otherEnv,
          updatedAt: "2026-01-15T00:00:00.000Z",
        }),
        shell("nope", "Unrelated"),
      ],
      environmentId: env,
      excludeThreadId: ThreadId.make("self"),
      query: "LOGIN",
      environmentLabels: new Map([[otherEnv, "MacBook Pro"]]),
    });
    expect(items.map((item) => item.thread.threadId)).toEqual(["new", "foreign", "old"]);
    expect(items[0]).toMatchObject({
      type: "thread",
      label: "Login redesign",
      description: "Thread",
    });
    expect(items[1]).toMatchObject({
      type: "thread",
      label: "Login elsewhere",
      description: "Thread · MacBook Pro",
      environmentLabel: "MacBook Pro",
      thread: { environmentId: otherEnv, threadId: "foreign" },
    });
  });

  it("falls back to a generic other-device label when environmentLabels omits a foreign environment", () => {
    const items = matchComposerThreadItems({
      shells: [shell("foreign", "Login elsewhere", { environmentId: otherEnv })],
      environmentId: env,
      excludeThreadId: null,
      query: "login",
    });
    expect(items).toHaveLength(1);
    expect(items[0]?.description).toBe("Thread · Other device");
    expect(items[0]?.environmentLabel).toBeUndefined();
  });

  it("only excludes the current thread in the active environment", () => {
    const items = matchComposerThreadItems({
      shells: [
        shell("same-id", "Login local"),
        shell("same-id", "Login remote", { environmentId: otherEnv }),
      ],
      environmentId: env,
      excludeThreadId: ThreadId.make("same-id"),
      query: "login",
    });
    expect(items.map((item) => item.thread)).toEqual([
      { environmentId: otherEnv, threadId: ThreadId.make("same-id") },
    ]);
  });

  it("annotates member threads with their council label", () => {
    const items = matchComposerThreadItems({
      shells: [shell("c1-fable", "[Fable] Auth refactor")],
      environmentId: env,
      excludeThreadId: null,
      query: "auth",
      councilLabelByThreadKey: new Map([[`${env}:c1-fable`, "Auth refactor"]]),
    });
    expect(items).toHaveLength(1);
    expect(items[0]?.description).toBe("Council (Auth refactor)");
  });
});

describe("matchComposerCouncilItems", () => {
  it("offers nothing for a bare @", () => {
    expect(
      matchComposerCouncilItems({
        councils: [council("c1", "Auth refactor")],
        environmentId: env,
        excludeThreadId: null,
        query: " ",
      }),
    ).toEqual([]);
  });

  it("surfaces all active councils on @council or prefix like @cou, newest first", () => {
    const items = matchComposerCouncilItems({
      councils: [
        council("old", "Auth refactor", { updatedAt: "2026-01-01T00:00:00.000Z" }),
        council("new", "Cache redesign", { updatedAt: "2026-02-01T00:00:00.000Z" }),
        council("arch", "Archived council", { archivedAt: "2026-02-02T00:00:00.000Z" }),
      ],
      environmentId: env,
      excludeThreadId: null,
      query: "cou",
    });
    expect(items.map((item) => item.councilId)).toEqual(["new", "old"]);
    expect(items[0]).toMatchObject({
      type: "council",
      label: "Cache redesign",
      description: "Council · 3 threads (Fable, Astra, Neon)",
    });
    expect(items[0]?.memberThreads.map((m) => m.label)).toEqual(["Fable", "Astra", "Neon"]);
  });

  it("narrows councils by title or seat label and excludes the active member thread", () => {
    const items = matchComposerCouncilItems({
      councils: [council("c1", "Auth refactor"), council("c2", "Billing migration")],
      environmentId: env,
      excludeThreadId: ThreadId.make("c1-fable"),
      query: "council auth",
    });
    expect(items).toHaveLength(1);
    expect(items[0]?.councilId).toBe("c1");
    expect(items[0]?.memberThreads.map((m) => m.label)).toEqual(["Astra", "Neon"]);
    expect(items[0]?.description).toBe("Council · 2 threads (Astra, Neon)");
  });

  it("includes cross-environment labels for remote councils", () => {
    const items = matchComposerCouncilItems({
      councils: [council("c-remote", "Perf investigation", { environmentId: otherEnv })],
      environmentId: env,
      excludeThreadId: null,
      query: "perf",
      environmentLabels: new Map([[otherEnv, "Studio"]]),
    });
    expect(items).toHaveLength(1);
    expect(items[0]?.description).toBe("Council · 3 threads (Fable, Astra, Neon) · Studio");
    expect(items[0]?.environmentLabel).toBe("Studio");
  });
});
