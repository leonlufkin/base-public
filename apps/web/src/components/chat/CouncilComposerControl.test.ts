import {
  COUNCIL_SEAT_PRESETS,
  DEFAULT_COUNCIL_SEATS,
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProvider,
} from "@t3tools/contracts";
import { resolveCouncilSeatsPreview } from "@t3tools/shared/council";
import { describe, expect, it } from "vite-plus/test";

import {
  DEFAULT_COUNCIL_COMPOSER_CONFIG,
  formatCouncilTriggerLabel,
  getActiveCouncilSeats,
} from "./CouncilComposerControl";

const SAMPLE_PROVIDERS: ReadonlyArray<ServerProvider> = [
  {
    instanceId: ProviderInstanceId.make("antigravity"),
    driver: ProviderDriverKind.make("antigravity"),
    enabled: true,
    installed: true,
    version: "1.1.1",
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-12-13T00:00:00.000Z",
    availability: "available",
    models: [
      {
        slug: "gemini-4-neon-high",
        name: "Gemini 4 Neon (High)",
        isCustom: false,
        capabilities: null,
      },
      {
        slug: "gemini-4-neon-xhigh",
        name: "Gemini 4 Neon (XHigh)",
        isCustom: false,
        capabilities: null,
      },
    ],
    slashCommands: [],
    skills: [],
  },
  {
    instanceId: ProviderInstanceId.make("omp"),
    driver: ProviderDriverKind.make("omp"),
    enabled: true,
    installed: true,
    version: "1.0.0",
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-12-13T00:00:00.000Z",
    availability: "available",
    models: [
      {
        slug: "openai-codex/gpt-6.3-astra",
        name: "GPT-6.3 Astra",
        isCustom: false,
        capabilities: {
          optionDescriptors: [
            {
              id: "thinking",
              label: "Thinking",
              type: "select",
              options: [
                { id: "high", label: "High" },
                { id: "xhigh", label: "Extra High" },
              ],
            },
          ],
        },
      },
      {
        slug: "opencode-zen/gpt-6.3-astra",
        name: "GPT-6.3 Astra (Zen)",
        isCustom: false,
        capabilities: {
          optionDescriptors: [
            {
              id: "thinking",
              label: "Thinking",
              type: "select",
              options: [
                { id: "high", label: "High" },
                { id: "xhigh", label: "Extra High" },
              ],
            },
          ],
        },
      },
      {
        slug: "anthropic/claude-opus-5-5",
        name: "Claude Opus 5.5",
        isCustom: false,
        capabilities: {
          optionDescriptors: [
            {
              id: "thinking",
              label: "Thinking",
              type: "select",
              options: [
                { id: "high", label: "High" },
                { id: "xhigh", label: "Extra High" },
              ],
            },
          ],
        },
      },
      {
        slug: "anthropic/claude-fable-5-2",
        name: "Claude Fable 5.2",
        isCustom: false,
        capabilities: {
          optionDescriptors: [
            {
              id: "thinking",
              label: "Thinking",
              type: "select",
              options: [
                { id: "high", label: "High" },
                { id: "xhigh", label: "Extra High" },
              ],
            },
          ],
        },
      },
    ],
    slashCommands: [],
    skills: [],
  },
];

describe("CouncilComposerControl helpers", () => {
  it("defaults to no-timer single-pass with Neon High, Astra High, and Opus High", () => {
    expect(DEFAULT_COUNCIL_COMPOSER_CONFIG.enabled).toBe(false);
    expect(DEFAULT_COUNCIL_COMPOSER_CONFIG.durationMinutes).toBeNull();
    expect(DEFAULT_COUNCIL_COMPOSER_CONFIG.syncIntervalMinutes).toBe(30);
    expect(getActiveCouncilSeats(DEFAULT_COUNCIL_COMPOSER_CONFIG).map((s) => s.seatId)).toEqual([
      "neon-high",
      "astra-high",
      "opus-high",
    ]);
    expect(
      formatCouncilTriggerLabel({
        ...DEFAULT_COUNCIL_COMPOSER_CONFIG,
        enabled: true,
      }),
    ).toBe("Council · 1 pass");
    expect(
      formatCouncilTriggerLabel({
        ...DEFAULT_COUNCIL_COMPOSER_CONFIG,
        enabled: true,
        durationMinutes: 60,
      }),
    ).toBe("Council · 1h");
  });

  it("supports selecting any subset from 2 models up to all 6 permitted seats", () => {
    const twoModels = getActiveCouncilSeats({
      ...DEFAULT_COUNCIL_COMPOSER_CONFIG,
      selectedSeatIds: ["neon-high", "opus-high"],
    });
    expect(twoModels.map((seat) => seat.seatId)).toEqual(["neon-high", "opus-high"]);

    const allSix = getActiveCouncilSeats({
      ...DEFAULT_COUNCIL_COMPOSER_CONFIG,
      selectedSeatIds: COUNCIL_SEAT_PRESETS.map((seat) => seat.seatId),
    });
    expect(allSix.map((seat) => seat.seatId)).toEqual([
      "neon-high",
      "neon-xhigh",
      "astra-high",
      "astra-xhigh",
      "opus-high",
      "fable-high",
    ]);
  });

  it("resolves live previews for the 3 defaults and all 6 permitted seats", () => {
    const defaultPreviews = resolveCouncilSeatsPreview(SAMPLE_PROVIDERS, DEFAULT_COUNCIL_SEATS);
    expect(defaultPreviews.map((p) => p.modelSelection)).toEqual([
      {
        instanceId: ProviderInstanceId.make("antigravity"),
        model: "gemini-4-neon-high",
      },
      {
        instanceId: ProviderInstanceId.make("omp"),
        model: "openai-codex/gpt-6.3-astra",
        options: [{ id: "thinking", value: "high" }],
      },
      {
        instanceId: ProviderInstanceId.make("omp"),
        model: "anthropic/claude-opus-5-5",
        options: [{ id: "thinking", value: "high" }],
      },
    ]);

    const allPreviews = resolveCouncilSeatsPreview(SAMPLE_PROVIDERS, COUNCIL_SEAT_PRESETS);
    expect(allPreviews).toHaveLength(6);
    expect(allPreviews.every((p) => p.error === null && p.modelSelection !== null)).toBe(true);
  });

  it("falls back to native claudeAgent in previews when OMP lacks anthropic models", () => {
    const providersWithOmpFallback: ReadonlyArray<ServerProvider> = [
      SAMPLE_PROVIDERS[0]!,
      {
        ...SAMPLE_PROVIDERS[1]!,
        models: [
          SAMPLE_PROVIDERS[1]!.models[0]!,
          {
            slug: "opencode-zen/claude-opus-5-5",
            name: "Claude Opus 5.5 (Zen)",
            isCustom: false,
            capabilities: null,
          },
        ],
      },
      {
        instanceId: ProviderInstanceId.make("claudeAgent"),
        driver: ProviderDriverKind.make("claudeAgent"),
        enabled: true,
        installed: true,
        version: "1.0.0",
        status: "ready",
        auth: { status: "authenticated" },
        checkedAt: "2026-12-13T00:00:00.000Z",
        availability: "available",
        models: [
          {
            slug: "claude-opus-5-5",
            name: "Claude Opus 5.5",
            isCustom: false,
            capabilities: {
              optionDescriptors: [
                {
                  id: "effort",
                  label: "Effort",
                  type: "select",
                  options: [{ id: "high", label: "High" }],
                },
              ],
            },
          },
        ],
        slashCommands: [],
        skills: [],
      },
    ];

    const previews = resolveCouncilSeatsPreview(providersWithOmpFallback, DEFAULT_COUNCIL_SEATS);
    expect(
      previews.map((p) => ({
        seatId: p.seat.seatId,
        selection: p.modelSelection,
        isFallback: p.isFallback,
      })),
    ).toEqual([
      {
        seatId: "neon-high",
        selection: {
          instanceId: ProviderInstanceId.make("antigravity"),
          model: "gemini-4-neon-high",
        },
        isFallback: false,
      },
      {
        seatId: "astra-high",
        selection: {
          instanceId: ProviderInstanceId.make("omp"),
          model: "openai-codex/gpt-6.3-astra",
          options: [{ id: "thinking", value: "high" }],
        },
        isFallback: false,
      },
      {
        seatId: "opus-high",
        selection: {
          instanceId: ProviderInstanceId.make("claudeAgent"),
          model: "claude-opus-5-5",
          options: [{ id: "effort", value: "high" }],
        },
        isFallback: true,
      },
    ]);
  });

  it("automatically selects available non-preset provider seats for users without the built-in models", () => {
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

    const seats = getActiveCouncilSeats(DEFAULT_COUNCIL_COMPOSER_CONFIG, friendProviders);
    expect(seats.map((seat) => seat.seatId)).toEqual(["provider:codex", "provider:cursor"]);
    expect(seats.map((seat) => seat.modelSelection?.model)).toEqual(["gpt-5.4", "composer-2"]);
  });
});
