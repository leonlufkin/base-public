import { describe, expect, it } from "vite-plus/test";
import {
  COUNCIL_SEAT_PRESETS,
  DEFAULT_COUNCIL_SEATS,
  ProviderDriverKind,
  ProviderInstanceId,
  ThreadId,
  type ServerProvider,
  type ServerProviderModel,
} from "@t3tools/contracts";

import {
  buildCouncilConsolidationPrompt,
  buildCouncilSeatRoster,
  resolveDefaultCouncilSeats,
  buildCouncilFinalSyncPrompt,
  buildCouncilFollowUpPrompt,
  buildCouncilInitialPrompt,
  buildCouncilSyncPrompt,
  compareVersionVectors,
  extractModelVersionVector,
  formatCouncilDuration,
  formatCouncilModelLabel,
  formatCouncilProviderLabel,
  formatCouncilRemaining,
  formatCouncilSeatLabel,
  resolveCouncilSeatModelSelection,
  resolveCouncilSeatsPreview,
} from "./council.ts";

function makeSelectCapabilities(optionId: string, label: string) {
  return {
    optionDescriptors: [
      {
        id: optionId,
        label,
        type: "select" as const,
        options: [
          { id: "low", label: "Low" },
          { id: "medium", label: "Medium" },
          { id: "high", label: "High", isDefault: true },
          { id: "xhigh", label: "Extra High" },
          { id: "max", label: "Max" },
        ],
      },
    ],
  };
}

function makeModel(
  slug: string,
  name: string,
  overrides: Partial<ServerProviderModel> = {},
): ServerProviderModel {
  return {
    slug,
    name,
    isCustom: false,
    capabilities: null,
    ...overrides,
  };
}

function makeProvider(
  instanceId: string,
  driver: string,
  models: ReadonlyArray<ServerProviderModel>,
  overrides: Partial<ServerProvider> = {},
): ServerProvider {
  return {
    instanceId: ProviderInstanceId.make(instanceId),
    driver: ProviderDriverKind.make(driver),
    enabled: true,
    installed: true,
    version: "1.0.0",
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-12-13T00:00:00.000Z",
    availability: "available",
    models: [...models],
    slashCommands: [],
    skills: [],
    ...overrides,
  };
}

const LIVE_CATALOG: ReadonlyArray<ServerProvider> = [
  makeProvider("antigravity", "antigravity", [
    makeModel("gemini-3.8-neon-xhigh", "Gemini 3.8 Neon (XHigh)"),
    makeModel("gemini-4-neon-low", "Gemini 4 Neon (Low)"),
    makeModel("gemini-4-neon-medium", "Gemini 4 Neon (Medium)"),
    makeModel("gemini-4-neon-high", "Gemini 4 Neon (High)"),
    makeModel("gemini-4-neon-xhigh", "Gemini 4 Neon (XHigh)"),
  ]),
  makeProvider("omp", "omp", [
    makeModel("openai-codex/gpt-6-astra", "GPT-6 Astra", {
      capabilities: makeSelectCapabilities("thinking", "Thinking"),
    }),
    makeModel("openai-codex/gpt-6.2-astra", "GPT-6.2 Astra", {
      capabilities: makeSelectCapabilities("thinking", "Thinking"),
    }),
    makeModel("openai-codex/gpt-6.3-astra", "GPT-6.3 Astra", {
      capabilities: makeSelectCapabilities("thinking", "Thinking"),
    }),
    makeModel("opencode-zen/gpt-6.3-astra", "GPT-6.3 Astra (Zen)", {
      capabilities: makeSelectCapabilities("thinking", "Thinking"),
    }),
    makeModel("opencode-zen/claude-opus-5-5", "Claude Opus 5.5 (Zen)", {
      capabilities: makeSelectCapabilities("thinking", "Thinking"),
    }),
    makeModel("opencode-zen/claude-fable-5-2", "Claude Fable 5.2 (Zen)", {
      capabilities: makeSelectCapabilities("thinking", "Thinking"),
    }),
    makeModel("anthropic/claude-opus-5", "Claude Opus 5", {
      capabilities: makeSelectCapabilities("thinking", "Thinking"),
    }),
    makeModel("anthropic/claude-opus-5-5", "Claude Opus 5.5", {
      capabilities: makeSelectCapabilities("thinking", "Thinking"),
    }),
    makeModel("anthropic/claude-fable-5-1", "Claude Fable 5.1", {
      capabilities: makeSelectCapabilities("thinking", "Thinking"),
    }),
    makeModel("anthropic/claude-fable-5-2", "Claude Fable 5.2", {
      capabilities: makeSelectCapabilities("thinking", "Thinking"),
    }),
  ]),
  makeProvider("codex", "codex", [
    makeModel("gpt-6.3-astra", "GPT-6.3 Astra", {
      capabilities: makeSelectCapabilities("reasoningEffort", "Reasoning"),
    }),
  ]),
  makeProvider("claudeAgent", "claudeAgent", [
    makeModel("claude-opus-5-5", "Claude Opus 5.5", {
      capabilities: makeSelectCapabilities("effort", "Effort"),
    }),
    makeModel("claude-fable-5-2", "Claude Fable 5.2", {
      capabilities: makeSelectCapabilities("effort", "Effort"),
    }),
  ]),
];

describe("extractModelVersionVector & compareVersionVectors", () => {
  it("compares hyphen and dot versions accurately", () => {
    expect(extractModelVersionVector("claude-opus-5-5")).toEqual([5, 5]);
    expect(extractModelVersionVector("claude-fable-5-2")).toEqual([5, 2]);
    expect(extractModelVersionVector("gpt-6.3-astra")).toEqual([6, 3]);
    expect(extractModelVersionVector("gemini-4-neon-high")).toEqual([4]);
    expect(compareVersionVectors([5, 5], [5, 2])).toBeGreaterThan(0);
    expect(compareVersionVectors([5, 1], [5])).toBeGreaterThan(0);
    expect(compareVersionVectors([6, 10], [6, 3])).toBeGreaterThan(0);
  });
});

describe("resolveCouncilSeatsPreview", () => {
  it("resolves the 3 default seats via Antigravity and OMP (openai-codex + anthropic only)", () => {
    const resolved = resolveCouncilSeatsPreview(LIVE_CATALOG, DEFAULT_COUNCIL_SEATS);
    expect(resolved).toHaveLength(3);

    expect(resolved[0]?.error).toBeNull();
    expect(resolved[0]?.seat.seatId).toBe("neon-high");
    expect(resolved[0]?.modelSelection).toEqual({
      instanceId: ProviderInstanceId.make("antigravity"),
      model: "gemini-4-neon-high",
    });

    expect(resolved[1]?.error).toBeNull();
    expect(resolved[1]?.seat.seatId).toBe("astra-high");
    expect(resolved[1]?.modelSelection).toEqual({
      instanceId: ProviderInstanceId.make("omp"),
      model: "openai-codex/gpt-6.3-astra",
      options: [{ id: "thinking", value: "high" }],
    });

    expect(resolved[2]?.error).toBeNull();
    expect(resolved[2]?.seat.seatId).toBe("opus-high");
    expect(resolved[2]?.modelSelection).toEqual({
      instanceId: ProviderInstanceId.make("omp"),
      model: "anthropic/claude-opus-5-5",
      options: [{ id: "thinking", value: "high" }],
    });
  });

  it("resolves all 6 permitted seat presets using only openai-codex and anthropic under OMP", () => {
    const resolved = resolveCouncilSeatsPreview(LIVE_CATALOG, COUNCIL_SEAT_PRESETS);
    expect(resolved).toHaveLength(6);
    expect(resolved.every((entry) => entry.error === null)).toBe(true);

    const bySeat = new Map(resolved.map((entry) => [entry.seat.seatId, entry.modelSelection]));
    expect(bySeat.get("neon-high")).toEqual({
      instanceId: ProviderInstanceId.make("antigravity"),
      model: "gemini-4-neon-high",
    });
    expect(bySeat.get("neon-xhigh")).toEqual({
      instanceId: ProviderInstanceId.make("antigravity"),
      model: "gemini-4-neon-xhigh",
    });
    expect(bySeat.get("astra-high")).toEqual({
      instanceId: ProviderInstanceId.make("omp"),
      model: "openai-codex/gpt-6.3-astra",
      options: [{ id: "thinking", value: "high" }],
    });
    expect(bySeat.get("astra-xhigh")).toEqual({
      instanceId: ProviderInstanceId.make("omp"),
      model: "openai-codex/gpt-6.3-astra",
      options: [{ id: "thinking", value: "xhigh" }],
    });
    expect(bySeat.get("opus-high")).toEqual({
      instanceId: ProviderInstanceId.make("omp"),
      model: "anthropic/claude-opus-5-5",
      options: [{ id: "thinking", value: "high" }],
    });
    expect(bySeat.get("fable-high")).toEqual({
      instanceId: ProviderInstanceId.make("omp"),
      model: "anthropic/claude-fable-5-2",
      options: [{ id: "thinking", value: "high" }],
    });
  });

  it("populates native fallbackSelections while preferring OMP first", () => {
    const resolved = resolveCouncilSeatsPreview(LIVE_CATALOG, DEFAULT_COUNCIL_SEATS);
    expect(resolved[1]?.isFallback).toBe(false);
    expect(resolved[1]?.fallbackSelections).toEqual([
      {
        instanceId: ProviderInstanceId.make("codex"),
        model: "gpt-6.3-astra",
        options: [{ id: "reasoningEffort", value: "high" }],
      },
    ]);
    expect(resolved[2]?.isFallback).toBe(false);
    expect(resolved[2]?.fallbackSelections).toEqual([
      {
        instanceId: ProviderInstanceId.make("claudeAgent"),
        model: "claude-opus-5-5",
        options: [{ id: "effort", value: "high" }],
      },
    ]);
  });

  it("never picks opencode-zen and falls back to native codex/claudeAgent when required OMP providers are absent", () => {
    const zenOnlyCatalog: ReadonlyArray<ServerProvider> = [
      makeProvider("omp", "omp", [
        makeModel("opencode-zen/gpt-6.3-astra", "GPT-6.3 Astra (Zen)", {
          capabilities: makeSelectCapabilities("thinking", "Thinking"),
        }),
        makeModel("opencode-zen/claude-opus-5-5", "Claude Opus 5.5 (Zen)", {
          capabilities: makeSelectCapabilities("thinking", "Thinking"),
        }),
      ]),
      makeProvider("codex", "codex", [
        makeModel("gpt-6.3-astra", "GPT-6.3 Astra", {
          capabilities: makeSelectCapabilities("reasoningEffort", "Reasoning"),
        }),
      ]),
      makeProvider("claudeAgent", "claudeAgent", [
        makeModel("claude-opus-5-5", "Claude Opus 5.5", {
          capabilities: makeSelectCapabilities("effort", "Effort"),
        }),
      ]),
    ];

    const astraResult = resolveCouncilSeatModelSelection(zenOnlyCatalog, DEFAULT_COUNCIL_SEATS[1]!);
    expect(astraResult.error).toBeNull();
    expect(astraResult.isFallback).toBe(true);
    expect(astraResult.modelSelection).toEqual({
      instanceId: ProviderInstanceId.make("codex"),
      model: "gpt-6.3-astra",
      options: [{ id: "reasoningEffort", value: "high" }],
    });

    const opusResult = resolveCouncilSeatModelSelection(zenOnlyCatalog, DEFAULT_COUNCIL_SEATS[2]!);
    expect(opusResult.error).toBeNull();
    expect(opusResult.isFallback).toBe(true);
    expect(opusResult.modelSelection).toEqual({
      instanceId: ProviderInstanceId.make("claudeAgent"),
      model: "claude-opus-5-5",
      options: [{ id: "effort", value: "high" }],
    });
  });

  it("errors clearly when neither OMP nor native fallback has a matching model", () => {
    const zenOnlyNoNative: ReadonlyArray<ServerProvider> = [
      makeProvider("omp", "omp", [
        makeModel("opencode-zen/gpt-6.3-astra", "GPT-6.3 Astra (Zen)", {
          capabilities: makeSelectCapabilities("thinking", "Thinking"),
        }),
        makeModel("opencode-zen/claude-opus-5-5", "Claude Opus 5.5 (Zen)", {
          capabilities: makeSelectCapabilities("thinking", "Thinking"),
        }),
      ]),
    ];

    const astraResult = resolveCouncilSeatModelSelection(
      zenOnlyNoNative,
      DEFAULT_COUNCIL_SEATS[1]!,
    );
    expect(astraResult.modelSelection).toBeNull();
    expect(astraResult.error).toContain("openai-codex");

    const opusResult = resolveCouncilSeatModelSelection(zenOnlyNoNative, DEFAULT_COUNCIL_SEATS[2]!);
    expect(opusResult.modelSelection).toBeNull();
    expect(opusResult.error).toContain("anthropic");
  });

  it("reports clear errors when a provider or model family is unavailable", () => {
    const missingAgy = LIVE_CATALOG.filter(
      (p) => p.driver !== ProviderDriverKind.make("antigravity"),
    );
    const neonSeat = DEFAULT_COUNCIL_SEATS[0]!;
    const result = resolveCouncilSeatModelSelection(missingAgy, neonSeat);
    expect(result.modelSelection).toBeNull();
    expect(result.error).toContain("antigravity");
  });

  it("ignores cached models for missing CLIs and signed-out accounts, including saved seats", () => {
    const ready = makeProvider("team", "opencode", [makeModel("team/model", "Team")]);
    const missing = makeProvider("codex", "codex", [makeModel("gpt-6-astra", "Astra")], {
      installed: false,
    });
    const signedOut = makeProvider("cursor", "cursor", [makeModel("model", "Model")], {
      auth: { status: "unauthenticated" },
    });
    const providers = [missing, signedOut, ready];
    expect(
      resolveDefaultCouncilSeats(providers).map((seat) => seat.modelSelection?.instanceId),
    ).toEqual(["team"]);
    const saved = {
      ...DEFAULT_COUNCIL_SEATS[0]!,
      modelSelection: { instanceId: signedOut.instanceId, model: "model" },
    };
    expect(resolveCouncilSeatModelSelection(providers, saved).modelSelection).toBeNull();
  });

  it("respects explicit modelSelection overrides", () => {
    const explicit = {
      ...DEFAULT_COUNCIL_SEATS[2]!,
      modelSelection: {
        instanceId: ProviderInstanceId.make("claudeAgent"),
        model: "claude-fable-5-1",
        options: [{ id: "effort", value: "medium" }],
      },
    };
    const result = resolveCouncilSeatModelSelection(LIVE_CATALOG, explicit);
    expect(result.error).toBeNull();
    expect(result.modelSelection).toEqual(explicit.modelSelection);
  });
});

describe("council prompt builders & formatters", () => {
  it("formats durations, provider labels, seat labels, remaining labels, and model labels cleanly", () => {
    expect(formatCouncilDuration(30)).toBe("30m");
    expect(formatCouncilDuration(60)).toBe("1h");
    expect(formatCouncilDuration(90)).toBe("1h 30m");
    expect(formatCouncilRemaining(null, Date.parse("2026-12-13T00:00:00.000Z"))).toBe("1 pass");
    expect(formatCouncilProviderLabel("antigravity")).toBe("Gemini");
    expect(formatCouncilProviderLabel("omp", "openai-codex")).toBe("Codex (OMP)");
    expect(formatCouncilProviderLabel("omp", "anthropic")).toBe("Claude (OMP)");
    expect(formatCouncilProviderLabel("codex")).toBe("Codex");
    expect(formatCouncilProviderLabel("claudeAgent")).toBe("Claude");
    expect(formatCouncilSeatLabel("Neon High")).toBe("Neon (High)");
    expect(formatCouncilSeatLabel("Astra XHigh")).toBe("Astra (XHigh)");
    expect(formatCouncilSeatLabel("Opus (high)")).toBe("Opus (High)");
    expect(formatCouncilSeatLabel("Fable (High)")).toBe("Fable (High)");
    expect(formatCouncilSeatLabel("Security Reviewer")).toBe("Security Reviewer");
    expect(
      formatCouncilModelLabel({
        instanceId: ProviderInstanceId.make("claudeAgent"),
        model: "claude-opus-5-5",
        options: [{ id: "effort", value: "high" }],
      }),
    ).toBe("claude-opus-5-5 (high)");
  });

  it("builds single-pass and timed initial, sync, final, and consolidation prompts with sibling links", () => {
    const neonId = ThreadId.make("thread:neon");
    const astraId = ThreadId.make("thread:astra");
    const opusId = ThreadId.make("thread:opus");
    const members = [
      {
        seatId: "neon-high",
        label: "Neon High",
        threadId: neonId,
        modelSelection: {
          instanceId: ProviderInstanceId.make("antigravity"),
          model: "gemini-4-neon-high",
        },
        status: "active" as const,
        error: null,
      },
      {
        seatId: "astra-high",
        label: "Astra High",
        threadId: astraId,
        modelSelection: {
          instanceId: ProviderInstanceId.make("codex"),
          model: "gpt-6.3-astra",
          options: [{ id: "reasoningEffort", value: "high" }],
        },
        status: "active" as const,
        error: null,
      },
      {
        seatId: "opus-high",
        label: "Opus High",
        threadId: opusId,
        modelSelection: {
          instanceId: ProviderInstanceId.make("claudeAgent"),
          model: "claude-opus-5-5",
          options: [{ id: "effort", value: "high" }],
        },
        status: "active" as const,
        error: null,
      },
    ];

    const parentId = ThreadId.make("thread:parent");
    const singlePassInitial = buildCouncilInitialPrompt({
      councilTitle: "Design auth layer",
      selfSeatLabel: "Opus High",
      selfThreadId: opusId,
      parentThreadId: parentId,
      parentThreadTitle: "Auth architecture discussion",
      parentContextSummary: "User: We need zero-downtime JWT key rotation.",
      members,
      durationMinutes: null,
      syncIntervalMinutes: null,
      additionalInstructions: "Focus on security invariants.",
      userPrompt: "Redesign our auth layer.",
    });
    expect(singlePassInitial).toContain("Seat: Opus (High)");
    expect(singlePassInitial).toContain("Neon (High)");
    expect(singlePassInitial).toContain("Astra (High)");
    expect(singlePassInitial).toContain("Single-pass council (no timer)");
    expect(singlePassInitial).toContain("t3-thread://v1/thread:astra");
    expect(singlePassInitial).toContain("t3-thread://v1/thread:neon");
    expect(singlePassInitial).not.toContain("t3-thread://v1/thread:opus");
    expect(singlePassInitial).toContain("Focus on security invariants.");
    expect(singlePassInitial).toContain("Redesign our auth layer.");
    expect(singlePassInitial).toContain("t3-thread://v1/thread:parent");
    expect(singlePassInitial).toContain("We need zero-downtime JWT key rotation.");

    const council = {
      id: "council:1" as never,
      title: "Design auth layer",
      projectId: "project:1" as never,
      parentThreadId: parentId,
      prompt: "Redesign our auth layer.",
      additionalInstructions: null,
      members,
      durationMinutes: null,
      syncIntervalMinutes: null,
      status: "running" as const,
      startedAt: "2026-12-13T00:00:00.000Z",
      endsAt: null,
      nextSyncAt: null,
      lastSyncAt: null,
      syncCount: 0,
      finalSyncTriggeredAt: null,
      consolidationTriggeredAt: null,
      consolidationMessageId: null,
      consolidationError: null,
      completedAt: null,
      settledAt: null,
      createdAt: "2026-12-13T00:00:00.000Z",
      updatedAt: "2026-12-13T00:00:00.000Z",
      archivedAt: null,
    };

    const peers = [
      {
        seatId: "opus-high",
        label: "Opus High",
        threadId: opusId,
        modelLabel: "claude-opus-5-5 (high)",
        status: "idle",
        summary: "Drafted JWT rotation plan.",
      },
      {
        seatId: "astra-high",
        label: "Astra High",
        threadId: astraId,
        modelLabel: "gpt-6.3-astra (high)",
        status: "running",
        summary: "Exploring session-token revocation.",
      },
    ];

    const syncPrompt = buildCouncilSyncPrompt({
      council,
      selfMember: members[2]!,
      syncNumber: 1,
      nowMs: Date.parse("2026-12-13T00:10:00.000Z"),
      peers,
    });
    expect(syncPrompt).toContain("Council Sync #1");
    expect(syncPrompt).toContain("single-pass mode");
    expect(syncPrompt).toContain("Exploring session-token revocation.");
    expect(syncPrompt).not.toContain("Drafted JWT rotation plan.");

    const finalPrompt = buildCouncilFinalSyncPrompt({
      council,
      selfMember: members[2]!,
      syncNumber: 1,
      nowMs: Date.parse("2026-12-13T00:12:00.000Z"),
      peers,
      onePassComplete: true,
    });
    expect(finalPrompt).toContain("Council Final Sync #1");
    expect(finalPrompt).toContain("completed their initial pass");

    const followUp = buildCouncilFollowUpPrompt({
      councilTitle: "Design auth layer",
      selfSeatLabel: "Opus (High)",
      selfThreadId: opusId,
      parentThreadId: parentId,
      parentThreadTitle: "Auth Redesign",
      parentContextSummary: "- **User**: Let us also support passkeys.",
      members,
      durationMinutes: null,
      syncIntervalMinutes: null,
      additionalInstructions: "Keep changes minimal.",
      userPrompt: "Add WebAuthn passkey support to the plan.",
    });
    expect(followUp).toContain("Council Follow-up");
    expect(followUp).toContain("Design auth layer");
    expect(followUp).toContain("Add WebAuthn passkey support to the plan.");
    expect(followUp).toContain("Astra (High)");
    expect(followUp).toContain("Keep changes minimal.");
    expect(finalPrompt).toContain("final output");
    expect(finalPrompt).toContain("thread:parent");

    const consolidationPrompt = buildCouncilConsolidationPrompt({
      council,
      nowMs: Date.parse("2026-12-13T00:15:00.000Z"),
      peers,
    });
    expect(consolidationPrompt).toContain("Council Consolidation");
    expect(consolidationPrompt).toContain("Drafted JWT rotation plan.");
    expect(consolidationPrompt).toContain("Exploring session-token revocation.");
    expect(consolidationPrompt).toContain("t3-thread://v1/thread:opus");
    expect(consolidationPrompt).toContain("t3-thread://v1/thread:astra");
  });

  it("derives dynamic default and roster seats for users with non-preset providers or models", () => {
    const friendProviders: ReadonlyArray<ServerProvider> = [
      {
        instanceId: ProviderInstanceId.make("codex"),
        driver: ProviderDriverKind.make("codex"),
        enabled: true,
        installed: true,
        version: "1.0.0",
        status: "ready",
        auth: { status: "authenticated" },
        checkedAt: "2026-12-20T00:00:00.000Z",
        availability: "available",
        models: [
          {
            slug: "gpt-5.4",
            name: "GPT-5.4",
            isCustom: false,
            isDefault: true,
            capabilities: null,
          },
        ],
        slashCommands: [],
        skills: [],
      },
      {
        instanceId: ProviderInstanceId.make("claudeAgent"),
        driver: ProviderDriverKind.make("claudeAgent"),
        enabled: true,
        installed: true,
        version: "1.0.0",
        status: "ready",
        auth: { status: "authenticated" },
        checkedAt: "2026-12-20T00:00:00.000Z",
        availability: "available",
        models: [
          {
            slug: "claude-sonnet-4-6",
            name: "Claude Sonnet 4.6",
            isCustom: false,
            isDefault: true,
            capabilities: null,
          },
        ],
        slashCommands: [],
        skills: [],
      },
      {
        instanceId: ProviderInstanceId.make("cursor"),
        driver: ProviderDriverKind.make("cursor"),
        enabled: true,
        installed: true,
        version: "1.0.0",
        status: "ready",
        auth: { status: "authenticated" },
        checkedAt: "2026-12-20T00:00:00.000Z",
        availability: "available",
        models: [
          {
            slug: "composer-2",
            name: "Composer 2",
            isCustom: false,
            isDefault: true,
            capabilities: null,
          },
        ],
        slashCommands: [],
        skills: [],
      },
    ];

    const defaults = resolveDefaultCouncilSeats(friendProviders);
    expect(defaults.map((seat) => seat.seatId)).toEqual([
      "provider:codex",
      "provider:claudeAgent",
      "provider:cursor",
    ]);
    expect(defaults.map((seat) => seat.modelSelection?.model)).toEqual([
      "gpt-5.4",
      "claude-sonnet-4-6",
      "composer-2",
    ]);

    const roster = buildCouncilSeatRoster(friendProviders);
    expect(roster.some((seat) => seat.seatId === "provider:cursor")).toBe(true);
    expect(defaults.every((seat) => roster.some((entry) => entry.seatId === seat.seatId))).toBe(
      true,
    );

    // A provider that resolves only a non-default preset (Fable, no Opus) stays aligned between
    // resolveDefaultCouncilSeats and buildCouncilSeatRoster.
    const fableOnlyProviders: ReadonlyArray<ServerProvider> = [
      {
        instanceId: ProviderInstanceId.make("claudeAgent"),
        driver: ProviderDriverKind.make("claudeAgent"),
        enabled: true,
        installed: true,
        version: "1.0.0",
        status: "ready",
        auth: { status: "authenticated" },
        checkedAt: "2026-12-20T00:00:00.000Z",
        availability: "available",
        models: [
          {
            slug: "claude-fable-5-2",
            name: "Claude Fable 5.2",
            isCustom: false,
            isDefault: true,
            capabilities: null,
          },
        ],
        slashCommands: [],
        skills: [],
      },
    ];
    const fableDefaults = resolveDefaultCouncilSeats(fableOnlyProviders);
    const fableRoster = buildCouncilSeatRoster(fableOnlyProviders);
    expect(fableDefaults.map((seat) => seat.seatId)).toEqual(["fable-high"]);
    expect(
      fableDefaults.every((seat) => fableRoster.some((entry) => entry.seatId === seat.seatId)),
    ).toBe(true);
  });
});
