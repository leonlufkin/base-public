import type {
  CouncilMember,
  CouncilSeatConfig,
  CouncilSeatTarget,
  CouncilSession,
  ModelSelection,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderOptionSelection,
  ServerProvider,
  ServerProviderModel,
  ThreadId,
} from "@t3tools/contracts";
import {
  COUNCIL_SEAT_PRESETS,
  DEFAULT_COUNCIL_SEATS,
  isProviderAvailable,
  isProviderReadyForSelection,
} from "@t3tools/contracts";

const EFFORT_OPTION_IDS = ["thinking", "effort", "reasoningEffort", "reasoning"] as const;
const EFFORT_SLUGS = ["low", "medium", "high", "xhigh", "max"] as const;
const SLUG_EFFORT_PATTERN = /(?:^|[-_.\s])(low|medium|high|xhigh|max)$/i;
const SEAT_EFFORT_DISPLAY_LABELS: Record<string, string> = {
  low: "Low",
  medium: "Medium",
  high: "High",
  xhigh: "XHigh",
  max: "Max",
};
const PARENTHESIZED_SEAT_EFFORT_PATTERN = /\((low|medium|high|xhigh|max)\)$/i;
const LEGACY_SEAT_EFFORT_PATTERN = /^(.+?)\s+(low|medium|high|xhigh|max)$/i;

/**
 * Formats a council seat label with a parenthesized effort suffix, e.g.
 * `"Neon (High)"`, `"Astra (XHigh)"`, `"Opus (High)"`. Also normalizes
 * legacy persisted labels like `"Neon High"` -> `"Neon (High)"`.
 */
export function formatCouncilSeatLabel(label: string): string {
  const trimmed = label.trim();
  if (!trimmed) return trimmed;
  if (PARENTHESIZED_SEAT_EFFORT_PATTERN.test(trimmed)) {
    return trimmed.replace(
      PARENTHESIZED_SEAT_EFFORT_PATTERN,
      (_match, effort: string) => `(${SEAT_EFFORT_DISPLAY_LABELS[effort.toLowerCase()] ?? effort})`,
    );
  }
  const legacyMatch = LEGACY_SEAT_EFFORT_PATTERN.exec(trimmed);
  if (!legacyMatch) return trimmed;
  const base = legacyMatch[1]!.trim();
  const effort = legacyMatch[2]!;
  const formattedEffort = SEAT_EFFORT_DISPLAY_LABELS[effort.toLowerCase()] ?? effort;
  return `${base} (${formattedEffort})`;
}

export interface CouncilSeatCandidate {
  readonly provider: ServerProvider;
  readonly model: ServerProviderModel;
  readonly modelSelection: ModelSelection;
  readonly isFallback: boolean;
}

export interface ResolvedCouncilSeat {
  readonly seat: CouncilSeatConfig;
  readonly provider: ServerProvider | null;
  readonly model: ServerProviderModel | null;
  readonly modelSelection: ModelSelection | null;
  readonly fallbackSelections: ReadonlyArray<ModelSelection>;
  readonly isFallback: boolean;
  readonly error: string | null;
}

export interface CouncilPeerSnapshot {
  readonly seatId: string;
  readonly label: string;
  readonly threadId: ThreadId;
  readonly modelLabel: string;
  readonly status: string;
  readonly summary: string | null;
}

interface SeatTargetSpec {
  readonly providerInstanceId?: ProviderInstanceId | undefined;
  readonly driver?: ProviderDriverKind | undefined;
  readonly modelProviderPrefix?: string | undefined;
  readonly isFallback: boolean;
}

/**
 * Extracts a comparable numeric version vector from a model slug/name.
 * Handles dot-separated (`gpt-6.3-astra`), hyphen-separated (`claude-opus-5-5`,
 * `claude-fable-5-2`), and single integers (`gemini-4-neon-high`) while ignoring
 * trailing date stamps when a cleaner semver-like version is present.
 */
export function extractModelVersionVector(slugOrName: string): ReadonlyArray<number> {
  const withoutProviderPrefix = slugOrName.includes("/")
    ? slugOrName.slice(slugOrName.lastIndexOf("/") + 1)
    : slugOrName;
  const cleaned = withoutProviderPrefix.replace(SLUG_EFFORT_PATTERN, "");
  const matches = cleaned.match(/\d+(?:[.-]\d+)*/g);
  if (!matches || matches.length === 0) return [];
  // Prefer the first short version cluster (e.g. "5-5", "6.3", "4") over trailing 8-digit dates.
  const chosen = matches.find((token) => !/^\d{8}$/.test(token)) ?? matches[0]!;
  return chosen
    .split(/[.-]/)
    .map((part) => Number.parseInt(part, 10))
    .filter((num) => Number.isFinite(num));
}

export function compareVersionVectors(
  left: ReadonlyArray<number>,
  right: ReadonlyArray<number>,
): number {
  const maxLen = Math.max(left.length, right.length);
  for (let i = 0; i < maxLen; i += 1) {
    const a = left[i] ?? 0;
    const b = right[i] ?? 0;
    if (a !== b) return a - b;
  }
  return 0;
}

function modelMatchesProviderPrefix(
  model: ServerProviderModel,
  providerPrefix: string | undefined,
): boolean {
  if (!providerPrefix) return true;
  const normalizedPrefix = providerPrefix.trim().toLowerCase().replace(/\/+$/, "");
  if (!normalizedPrefix) return true;
  return model.slug.trim().toLowerCase().startsWith(`${normalizedPrefix}/`);
}

function modelMatchesFamily(model: ServerProviderModel, family: string): boolean {
  const needle = family.trim().toLowerCase();
  if (!needle) return false;
  const escaped = needle.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const tokenPattern = new RegExp(`(?:^|[^a-z0-9])${escaped}(?:$|[^a-z0-9])`, "i");
  return (
    tokenPattern.test(model.slug) ||
    tokenPattern.test(model.name) ||
    (model.aliases?.some((alias) => tokenPattern.test(alias)) ?? false)
  );
}

function modelMatchesTarget(
  model: ServerProviderModel,
  family: string,
  modelProviderPrefix: string | undefined,
): boolean {
  return (
    modelMatchesProviderPrefix(model, modelProviderPrefix) && modelMatchesFamily(model, family)
  );
}

function extractSlugEffort(model: ServerProviderModel): string | null {
  const match = SLUG_EFFORT_PATTERN.exec(model.slug.trim());
  return match?.[1]?.toLowerCase() ?? null;
}

function resolveEffortOptions(
  model: ServerProviderModel,
  desiredEffort: string | undefined,
): ReadonlyArray<ProviderOptionSelection> | undefined {
  if (!desiredEffort) return undefined;
  const normalized = desiredEffort.trim().toLowerCase();
  if (!normalized) return undefined;
  const descriptors = model.capabilities?.optionDescriptors ?? [];
  for (const preferredId of EFFORT_OPTION_IDS) {
    const descriptor = descriptors.find(
      (candidate) => candidate.id.toLowerCase() === preferredId.toLowerCase(),
    );
    if (!descriptor || descriptor.type !== "select") continue;
    const exact = descriptor.options.find(
      (opt) => opt.id.toLowerCase() === normalized || opt.label.toLowerCase() === normalized,
    );
    if (exact) {
      return [{ id: descriptor.id, value: exact.id }];
    }
  }
  return undefined;
}

function compareCandidateModels(left: ServerProviderModel, right: ServerProviderModel): number {
  const versionDiff = compareVersionVectors(
    extractModelVersionVector(right.slug),
    extractModelVersionVector(left.slug),
  );
  if (versionDiff !== 0) return versionDiff;
  const nameVersionDiff = compareVersionVectors(
    extractModelVersionVector(right.name),
    extractModelVersionVector(left.name),
  );
  if (nameVersionDiff !== 0) return nameVersionDiff;
  // Prefer non-legacy over legacy.
  const legacyDiff = Number(Boolean(left.isLegacy)) - Number(Boolean(right.isLegacy));
  if (legacyDiff !== 0) return legacyDiff;
  // Prefer non-custom over custom when versions tie.
  const customDiff = Number(left.isCustom) - Number(right.isCustom);
  if (customDiff !== 0) return customDiff;
  return right.slug.localeCompare(left.slug);
}

function inferDefaultFallbackTargets(seat: CouncilSeatConfig): ReadonlyArray<CouncilSeatTarget> {
  if (seat.fallbackTargets !== undefined) {
    return seat.fallbackTargets;
  }
  if (seat.providerInstanceId !== undefined) {
    return [];
  }
  const preferredDriver = seat.preferredDriver?.trim().toLowerCase();
  const prefix = seat.modelProviderPrefix?.trim().toLowerCase();
  if (preferredDriver === "omp" || preferredDriver === "pi") {
    if (prefix === "anthropic") {
      return [{ driver: "claudeAgent" as ProviderDriverKind }];
    }
    if (prefix === "openai-codex") {
      return [{ driver: "codex" as ProviderDriverKind }];
    }
  }
  return [];
}

function buildSeatTargetChain(seat: CouncilSeatConfig): ReadonlyArray<SeatTargetSpec> {
  const primary: SeatTargetSpec = {
    providerInstanceId: seat.providerInstanceId,
    driver: seat.preferredDriver,
    modelProviderPrefix: seat.modelProviderPrefix,
    isFallback: false,
  };
  const fallbacks: SeatTargetSpec[] = inferDefaultFallbackTargets(seat).map((target) => ({
    providerInstanceId: target.providerInstanceId,
    driver: target.driver,
    modelProviderPrefix: target.modelProviderPrefix,
    isFallback: true,
  }));
  return [primary, ...fallbacks];
}

function rankProvidersForTarget(
  providers: ReadonlyArray<ServerProvider>,
  target: SeatTargetSpec,
  family: string,
): ReadonlyArray<ServerProvider> {
  const matching = target.providerInstanceId
    ? providers.filter((p) => p.instanceId === target.providerInstanceId)
    : target.driver
      ? providers.filter((p) => p.driver === target.driver)
      : [...providers];
  if (matching.length === 0) return [];
  return [...matching].sort((left, right) => {
    const leftScore =
      (isProviderAvailable(left) ? 8 : 0) +
      (left.enabled ? 4 : 0) +
      (left.status === "ready" ? 2 : 0) +
      (left.models.some((m) => modelMatchesTarget(m, family, target.modelProviderPrefix)) ? 1 : 0);
    const rightScore =
      (isProviderAvailable(right) ? 8 : 0) +
      (right.enabled ? 4 : 0) +
      (right.status === "ready" ? 2 : 0) +
      (right.models.some((m) => modelMatchesTarget(m, family, target.modelProviderPrefix)) ? 1 : 0);
    if (leftScore !== rightScore) return rightScore - leftScore;
    return left.instanceId.localeCompare(right.instanceId);
  });
}

function pickBestModelForProvider(
  provider: ServerProvider,
  seat: CouncilSeatConfig,
  modelProviderPrefix: string | undefined,
): { readonly model: ServerProviderModel; readonly modelSelection: ModelSelection } | null {
  const familyMatches = provider.models.filter((model) =>
    modelMatchesTarget(model, seat.modelFamily, modelProviderPrefix),
  );
  if (familyMatches.length === 0) {
    return null;
  }

  const desiredEffort = seat.effort?.trim().toLowerCase();
  const hasSlugEffortVariants = familyMatches.some((model) => extractSlugEffort(model) !== null);
  let narrowed = familyMatches;
  if (desiredEffort && hasSlugEffortVariants) {
    const exactEffort = familyMatches.filter((model) => extractSlugEffort(model) === desiredEffort);
    if (exactEffort.length > 0) {
      narrowed = exactEffort;
    } else {
      // Fall back to the closest available effort variant when the exact slug effort isn't present.
      const desiredRank = EFFORT_SLUGS.indexOf(desiredEffort as (typeof EFFORT_SLUGS)[number]);
      narrowed = [...familyMatches].sort((left, right) => {
        const leftRank = EFFORT_SLUGS.indexOf(
          (extractSlugEffort(left) ?? "") as (typeof EFFORT_SLUGS)[number],
        );
        const rightRank = EFFORT_SLUGS.indexOf(
          (extractSlugEffort(right) ?? "") as (typeof EFFORT_SLUGS)[number],
        );
        if (desiredRank >= 0) {
          const leftDist = leftRank >= 0 ? Math.abs(leftRank - desiredRank) : 99;
          const rightDist = rightRank >= 0 ? Math.abs(rightRank - desiredRank) : 99;
          if (leftDist !== rightDist) return leftDist - rightDist;
        }
        return rightRank - leftRank;
      });
      const bestEffort = extractSlugEffort(narrowed[0]!);
      narrowed = familyMatches.filter((model) => extractSlugEffort(model) === bestEffort);
    }
  }

  const sorted = [...narrowed].sort(compareCandidateModels);
  const chosen = sorted[0]!;
  const slugAlreadyEncodesEffort =
    desiredEffort !== undefined && extractSlugEffort(chosen) === desiredEffort;
  const resolvedOptions = slugAlreadyEncodesEffort
    ? undefined
    : resolveEffortOptions(chosen, seat.effort);

  const modelSelection: ModelSelection = {
    instanceId: provider.instanceId,
    model: chosen.slug,
    ...(resolvedOptions && resolvedOptions.length > 0 ? { options: resolvedOptions } : {}),
  };

  return { model: chosen, modelSelection };
}

function candidateKey(selection: ModelSelection): string {
  return `${selection.instanceId}::${selection.model}`;
}

function describeTargetError(
  providers: ReadonlyArray<ServerProvider>,
  seat: CouncilSeatConfig,
  target: SeatTargetSpec,
): string {
  const ranked = rankProvidersForTarget(providers, target, seat.modelFamily);
  const provider = ranked[0] ?? null;
  if (!provider) {
    const driverLabel = target.driver ?? target.providerInstanceId ?? "required provider";
    return `Provider "${driverLabel}" is not configured for ${formatCouncilSeatLabel(seat.label)}.`;
  }
  if (!isProviderReadyForSelection(provider) || !provider.enabled) {
    return `Provider "${provider.displayName ?? provider.instanceId}" is unavailable or disabled.`;
  }
  const providerScope = target.modelProviderPrefix
    ? `${provider.displayName ?? provider.instanceId} (${target.modelProviderPrefix})`
    : (provider.displayName ?? provider.instanceId);
  return `No "${seat.modelFamily}" model found on ${providerScope}.`;
}

/**
 * Resolves the ordered list of viable provider/model candidates for a council
 * seat (preferred driver/prefix first, followed by fallback targets such as
 * native `claudeAgent` or `codex`).
 */
export function resolveCouncilSeatCandidates(
  providers: ReadonlyArray<ServerProvider>,
  seat: CouncilSeatConfig,
): ReadonlyArray<CouncilSeatCandidate> {
  const targets = buildSeatTargetChain(seat);
  const candidates: CouncilSeatCandidate[] = [];
  const seen = new Set<string>();

  for (const target of targets) {
    const rankedProviders = rankProvidersForTarget(providers, target, seat.modelFamily);
    for (const provider of rankedProviders) {
      if (!isProviderReadyForSelection(provider) || !provider.enabled) {
        continue;
      }
      const picked = pickBestModelForProvider(provider, seat, target.modelProviderPrefix);
      if (!picked) {
        continue;
      }
      const key = candidateKey(picked.modelSelection);
      if (seen.has(key)) {
        continue;
      }
      seen.add(key);
      candidates.push({
        provider,
        model: picked.model,
        modelSelection: picked.modelSelection,
        isFallback: target.isFallback,
      });
    }
  }

  return candidates;
}

/**
 * Resolves a council seat (e.g. latest Neon on Antigravity at high/xhigh,
 * latest Astra on OMP openai-codex with native Codex fallback, latest Opus or
 * Fable on OMP anthropic with native Claude fallback) against the live server
 * provider catalog, including ordered runtime fallback selections.
 */
export function resolveCouncilSeatModelSelection(
  providers: ReadonlyArray<ServerProvider>,
  seat: CouncilSeatConfig,
): ResolvedCouncilSeat {
  if (seat.modelSelection) {
    const explicit = seat.modelSelection;
    const provider = providers.find((entry) => entry.instanceId === explicit.instanceId) ?? null;
    const explicitKey = candidateKey(explicit);
    const { modelSelection: _explicitModelSelection, ...seatWithoutExplicit } = seat;
    const fallbackSelections = resolveCouncilSeatCandidates(providers, seatWithoutExplicit)
      .map((candidate) => candidate.modelSelection)
      .filter((candidate) => candidateKey(candidate) !== explicitKey);
    const ready = provider?.enabled && isProviderReadyForSelection(provider);
    return {
      seat,
      provider,
      model: ready
        ? (provider.models.find((entry) => entry.slug === explicit.model) ?? null)
        : null,
      modelSelection: ready ? explicit : null,
      fallbackSelections,
      isFallback: false,
      error: ready
        ? null
        : `Provider "${provider?.displayName ?? explicit.instanceId}" is not ready.`,
    };
  }

  const candidates = resolveCouncilSeatCandidates(providers, seat);
  if (candidates.length > 0) {
    const chosen = candidates[0]!;
    return {
      seat,
      provider: chosen.provider,
      model: chosen.model,
      modelSelection: chosen.modelSelection,
      fallbackSelections: candidates.slice(1).map((candidate) => candidate.modelSelection),
      isFallback: chosen.isFallback,
      error: null,
    };
  }

  const targets = buildSeatTargetChain(seat);
  const primaryTarget = targets[0]!;
  const primaryProvider =
    rankProvidersForTarget(providers, primaryTarget, seat.modelFamily)[0] ?? null;
  return {
    seat,
    provider: primaryProvider,
    model: null,
    modelSelection: null,
    fallbackSelections: [],
    isFallback: false,
    error: describeTargetError(providers, seat, primaryTarget),
  };
}

export function resolveCouncilSeatsPreview(
  providers: ReadonlyArray<ServerProvider>,
  seats: ReadonlyArray<CouncilSeatConfig>,
): ReadonlyArray<ResolvedCouncilSeat> {
  return seats.map((seat) => resolveCouncilSeatModelSelection(providers, seat));
}

const DEFAULT_DYNAMIC_COUNCIL_TARGET_SEATS = 3;

function pickDefaultModelForProvider(provider: ServerProvider): ServerProviderModel | null {
  return (
    provider.models.find((model) => model.isDefault && !model.isLegacy) ??
    provider.models.find((model) => !model.isLegacy) ??
    provider.models[0] ??
    null
  );
}

/**
 * Builds a selectable custom or dynamic council seat for a specific provider
 * instance and model.
 */
export function createCouncilSeatForModel(input: {
  readonly seatId: string;
  readonly provider: ServerProvider;
  readonly model: ServerProviderModel;
  readonly disambiguateInstance?: boolean;
  readonly effort?: string | undefined;
}): CouncilSeatConfig {
  const { seatId, provider, model, disambiguateInstance = false, effort = "high" } = input;
  const baseName = model.shortName?.trim() || model.name.trim() || model.slug;
  const instanceSuffix = provider.displayName?.trim() || provider.instanceId;
  const label = disambiguateInstance ? `${baseName} (${instanceSuffix})` : baseName;
  const slugAlreadyEncodesEffort =
    effort !== undefined && extractSlugEffort(model) === effort.trim().toLowerCase();
  const resolvedOptions = slugAlreadyEncodesEffort
    ? undefined
    : resolveEffortOptions(model, effort);
  const modelSelection: ModelSelection = {
    instanceId: provider.instanceId,
    model: model.slug,
    ...(resolvedOptions && resolvedOptions.length > 0 ? { options: resolvedOptions } : {}),
  };
  return {
    seatId,
    label,
    providerInstanceId: provider.instanceId,
    preferredDriver: provider.driver,
    modelFamily: model.slug,
    ...(resolvedOptions && resolvedOptions.length > 0 && effort ? { effort } : {}),
    modelSelection,
  };
}

/**
 * Synthesizes council seats for ready, enabled provider instances that are not
 * already represented by any resolved built-in preset (e.g. Cursor, OpenCode,
 * Grok, Pi, additional provider accounts, or Codex/Claude catalogs without the
 * built-in Astra/Opus/Fable slugs).
 */
export function deriveDynamicCouncilSeats(
  providers: ReadonlyArray<ServerProvider>,
  coveredInstanceIds: ReadonlySet<string> = new Set(),
): ReadonlyArray<CouncilSeatConfig> {
  const available = providers.filter(
    (provider) =>
      provider.enabled && isProviderReadyForSelection(provider) && provider.models.length > 0,
  );
  const driverCounts = new Map<string, number>();
  for (const provider of available) {
    driverCounts.set(provider.driver, (driverCounts.get(provider.driver) ?? 0) + 1);
  }
  const seats: CouncilSeatConfig[] = [];
  for (const provider of available) {
    if (coveredInstanceIds.has(provider.instanceId)) continue;
    const model = pickDefaultModelForProvider(provider);
    if (!model) continue;
    seats.push(
      createCouncilSeatForModel({
        seatId: `provider:${provider.instanceId}`,
        provider,
        model,
        disambiguateInstance: (driverCounts.get(provider.driver) ?? 0) > 1,
      }),
    );
  }
  return seats;
}

/**
 * Full council seat roster for an environment: the built-in presets plus one
 * dynamic seat per ready provider instance not already covered by a resolved
 * preset.
 */
export function buildCouncilSeatRoster(
  providers: ReadonlyArray<ServerProvider>,
): ReadonlyArray<CouncilSeatConfig> {
  const presetPreviews = resolveCouncilSeatsPreview(providers, COUNCIL_SEAT_PRESETS);
  const coveredInstanceIds = new Set<string>();
  for (const preview of presetPreviews) {
    if (preview.modelSelection !== null && preview.provider !== null) {
      coveredInstanceIds.add(preview.provider.instanceId);
    }
  }
  const dynamicSeats = deriveDynamicCouncilSeats(providers, coveredInstanceIds);
  return [...COUNCIL_SEAT_PRESETS, ...dynamicSeats];
}

/**
 * Resolves the default council seats for an environment. Keeps the built-in
 * defaults (Neon, Astra, Opus) whenever they resolve, and fills up to three
 * seats from any other ready providers so users with different subscriptions
 * or model catalogs can still launch a multi-model council out of the box.
 */
export function resolveDefaultCouncilSeats(
  providers: ReadonlyArray<ServerProvider>,
): ReadonlyArray<CouncilSeatConfig> {
  const defaultPreviews = resolveCouncilSeatsPreview(providers, DEFAULT_COUNCIL_SEATS);
  const resolvedDefaults = defaultPreviews.filter((preview) => preview.modelSelection !== null);
  const selected: CouncilSeatConfig[] = resolvedDefaults.map((preview) => preview.seat);
  const selectedIds = new Set<string>(selected.map((seat) => seat.seatId));
  const coveredInstanceIds = new Set<string>();
  for (const preview of resolvedDefaults) {
    if (preview.provider !== null) {
      coveredInstanceIds.add(preview.provider.instanceId);
    }
  }
  if (selected.length < DEFAULT_DYNAMIC_COUNCIL_TARGET_SEATS) {
    // Fill remaining slots from the exact same roster buildCouncilSeatRoster exposes
    // (including non-default presets such as Fable as well as dynamic provider seats)
    // so defaultSeatIds is always a subset of the composer roster.
    const rosterPreviews = resolveCouncilSeatsPreview(providers, buildCouncilSeatRoster(providers));
    for (const preview of rosterPreviews) {
      if (selected.length >= DEFAULT_DYNAMIC_COUNCIL_TARGET_SEATS) break;
      if (preview.modelSelection === null || selectedIds.has(preview.seat.seatId)) continue;
      const instanceId = preview.provider?.instanceId ?? preview.modelSelection.instanceId;
      if (coveredInstanceIds.has(instanceId)) continue;
      coveredInstanceIds.add(instanceId);
      selectedIds.add(preview.seat.seatId);
      selected.push(preview.seat);
    }
  }
  return selected.length > 0 ? selected : DEFAULT_COUNCIL_SEATS;
}

export function formatCouncilProviderLabel(
  driver: string | undefined,
  modelProviderPrefix?: string | undefined,
): string {
  const normalizedPrefix = modelProviderPrefix?.trim().toLowerCase();
  if (normalizedPrefix === "openai-codex") {
    return driver === "omp" ? "Codex (OMP)" : "Codex";
  }
  if (normalizedPrefix === "anthropic") {
    return driver === "omp" ? "Claude (OMP)" : "Claude";
  }
  switch (driver) {
    case "antigravity":
      return "Gemini";
    case "codex":
      return "Codex";
    case "claudeAgent":
      return "Claude";
    case "omp":
      return "OMP";
    case "cursor":
      return "Cursor";
    case "opencode":
      return "OpenCode";
    case "grok":
      return "Grok";
    case "pi":
      return "Pi";
    case "acpRegistry":
      return "ACP";
    default:
      return driver ?? "Provider";
  }
}

export function formatCouncilModelLabel(selection: ModelSelection): string {
  const shortSlug = selection.model.includes("/")
    ? selection.model.slice(selection.model.lastIndexOf("/") + 1)
    : selection.model;
  const effort = selection.options?.find(
    (entry) =>
      EFFORT_OPTION_IDS.some((key) => key.toLowerCase() === entry.id.toLowerCase()) &&
      typeof entry.value === "string" &&
      entry.value.length > 0,
  )?.value;
  return typeof effort === "string" ? `${shortSlug} (${effort})` : shortSlug;
}

export function formatCouncilDuration(minutes: number): string {
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  const rem = minutes % 60;
  return rem === 0 ? `${hours}h` : `${hours}h ${rem}m`;
}

export function formatCouncilRemaining(endsAtIso: string | null, nowMs: number): string {
  if (endsAtIso === null) return "1 pass";
  const remainingMs = Date.parse(endsAtIso) - nowMs;
  if (!Number.isFinite(remainingMs) || remainingMs <= 0) return "0m left";
  const totalMinutes = Math.ceil(remainingMs / 60_000);
  return `${formatCouncilDuration(totalMinutes)} left`;
}

function formatPeerLinksBlock(
  members: ReadonlyArray<{
    readonly seatId: string;
    readonly label: string;
    readonly threadId: ThreadId;
    readonly modelSelection: ModelSelection;
  }>,
  selfThreadId: ThreadId,
): string {
  const peers = members.filter((member) => member.threadId !== selfThreadId);
  if (peers.length === 0) return "- (no other council members)";
  return peers
    .map((peer) => {
      const peerLabel = formatCouncilSeatLabel(peer.label);
      return `- **${peerLabel}** · \`${formatCouncilModelLabel(peer.modelSelection)}\`: [${peerLabel}](t3-thread://v1/${peer.threadId}) (\`${peer.threadId}\`)`;
    })
    .join("\n");
}

/**
 * Builds a follow-up prompt sent to an existing member thread when a Council is
 * reused for a new user prompt on the same parent thread.
 */
export function buildCouncilFollowUpPrompt(input: {
  readonly councilTitle: string;
  readonly selfSeatLabel: string;
  readonly selfThreadId: ThreadId;
  readonly parentThreadId?: ThreadId | null | undefined;
  readonly parentThreadTitle?: string | null | undefined;
  readonly parentContextSummary?: string | null | undefined;
  readonly members: ReadonlyArray<{
    readonly seatId: string;
    readonly label: string;
    readonly threadId: ThreadId;
    readonly modelSelection: ModelSelection;
  }>;
  readonly durationMinutes: number | null;
  readonly syncIntervalMinutes: number | null;
  readonly additionalInstructions?: string | null | undefined;
  readonly seatInstructions?: string | null | undefined;
  readonly userPrompt: string;
}): string {
  const selfLabel = formatCouncilSeatLabel(input.selfSeatLabel);
  const extraBlocks: string[] = [];
  if (input.parentThreadId) {
    const parentLabel = input.parentThreadTitle?.trim() || "Parent chat";
    extraBlocks.push(
      `Parent thread: [${parentLabel}](t3-thread://v1/${input.parentThreadId}) (\`${input.parentThreadId}\`). Continue working in parallel alongside this parent conversation (you may call \`t3_thread_read\` on the parent thread for latest context). When this round finishes, all members' outputs will be consolidated back into the parent thread.`,
    );
  }
  if (input.parentContextSummary?.trim()) {
    extraBlocks.push(`Latest parent thread context:\n${input.parentContextSummary.trim()}`);
  }
  if (input.additionalInstructions?.trim()) {
    extraBlocks.push(`Additional council instructions:\n${input.additionalInstructions.trim()}`);
  }
  if (input.seatInstructions?.trim()) {
    extraBlocks.push(`Instructions for ${selfLabel}:\n${input.seatInstructions.trim()}`);
  }
  const extraSection = extraBlocks.length > 0 ? `\n\n${extraBlocks.join("\n\n")}` : "";

  const scheduleLine =
    input.durationMinutes === null
      ? `Schedule: Single-pass council (no timer) — complete your independent pass for this follow-up now. Once all council members finish, a peer sync will share everyone's findings before consolidating back into the parent thread.`
      : `Timer & sync schedule: ${formatCouncilDuration(input.durationMinutes)} total timer, with automatic peer check-in syncs every ${formatCouncilDuration(input.syncIntervalMinutes ?? 30)} (and at least one sync before final output).`;

  return [
    `[Council Follow-up · "${input.councilTitle}" · Seat: ${selfLabel}]`,
    `New follow-up prompt in this ongoing parallel multi-agent Council as **${selfLabel}**.`,
    `Other council members working on this round:`,
    formatPeerLinksBlock(input.members, input.selfThreadId),
    scheduleLine,
    `Build on your prior work in this thread and work deeply and independently on this follow-up now. When a sync check-in arrives, you will receive summaries of your peers' work and can inspect their threads with \`t3_thread_read\`. ${extraSection}`
      .replace(/ \n\n/, "\n\n")
      .trimEnd(),
    `---`,
    input.userPrompt,
  ].join("\n\n");
}

/**
 * Builds the initial prompt sent to one member thread when a Council launches.
 */
export function buildCouncilInitialPrompt(input: {
  readonly councilTitle: string;
  readonly selfSeatLabel: string;
  readonly selfThreadId: ThreadId;
  readonly parentThreadId?: ThreadId | null | undefined;
  readonly parentThreadTitle?: string | null | undefined;
  readonly parentContextSummary?: string | null | undefined;
  readonly members: ReadonlyArray<{
    readonly seatId: string;
    readonly label: string;
    readonly threadId: ThreadId;
    readonly modelSelection: ModelSelection;
  }>;
  readonly durationMinutes: number | null;
  readonly syncIntervalMinutes: number | null;
  readonly additionalInstructions?: string | null | undefined;
  readonly seatInstructions?: string | null | undefined;
  readonly userPrompt: string;
}): string {
  const selfLabel = formatCouncilSeatLabel(input.selfSeatLabel);
  const extraBlocks: string[] = [];
  if (input.parentThreadId) {
    const parentLabel = input.parentThreadTitle?.trim() || "Parent chat";
    extraBlocks.push(
      `Parent thread: [${parentLabel}](t3-thread://v1/${input.parentThreadId}) (\`${input.parentThreadId}\`). You are running in parallel alongside this parent conversation (you may call \`t3_thread_read\` on the parent thread for full prior context). When the council finishes, all members' final outputs will be consolidated back into the parent thread.`,
    );
  }
  if (input.parentContextSummary?.trim()) {
    extraBlocks.push(`Recent parent thread context:\n${input.parentContextSummary.trim()}`);
  }
  if (input.additionalInstructions?.trim()) {
    extraBlocks.push(`Additional council instructions:\n${input.additionalInstructions.trim()}`);
  }
  if (input.seatInstructions?.trim()) {
    extraBlocks.push(`Instructions for ${selfLabel}:\n${input.seatInstructions.trim()}`);
  }
  const extraSection = extraBlocks.length > 0 ? `\n\n${extraBlocks.join("\n\n")}` : "";

  const scheduleLine =
    input.durationMinutes === null
      ? `Schedule: Single-pass council (no timer) — complete your independent pass thoroughly now. Once all council members finish, a peer sync will share everyone's findings for a final cross-check before consolidating back into the parent thread.`
      : `Timer & sync schedule: ${formatCouncilDuration(input.durationMinutes)} total timer, with automatic peer check-in syncs every ${formatCouncilDuration(input.syncIntervalMinutes ?? 30)} (and at least one sync before final output).`;

  return [
    `[Council Session: "${input.councilTitle}" · Seat: ${selfLabel}]`,
    `You are working independently as **${selfLabel}** in a parallel multi-agent Council.`,
    `Other council members working separately on this same task:`,
    formatPeerLinksBlock(input.members, input.selfThreadId),
    scheduleLine,
    `Work deeply and independently on the problem now. You do not need to wait for peers before making progress—when a sync check-in arrives, you will receive summaries of their work and can also inspect their full threads with \`t3_thread_read\`.${extraSection}`,
    `---`,
    input.userPrompt,
  ].join("\n\n");
}

function formatPeerSnapshots(
  peers: ReadonlyArray<CouncilPeerSnapshot>,
  excludeThreadId: ThreadId | null,
): string {
  const list =
    excludeThreadId === null ? peers : peers.filter((peer) => peer.threadId !== excludeThreadId);
  if (list.length === 0) return "_No active council members._";
  return list
    .map((peer) => {
      const peerLabel = formatCouncilSeatLabel(peer.label);
      const header = `### ${peerLabel} · \`${peer.modelLabel}\` — status: ${peer.status}\nThread: [${peerLabel}](t3-thread://v1/${peer.threadId}) (\`${peer.threadId}\`)`;
      const body = peer.summary?.trim()
        ? peer.summary.trim()
        : "_Still working / no assistant summary yet. Use `t3_thread_read` if you want to inspect their latest activity._";
      return `${header}\n${body}`;
    })
    .join("\n\n");
}

/**
 * Builds a periodic check-in sync prompt dispatched when the Council timer ticks
 * or when a user manually triggers a check-in sync.
 */
export function buildCouncilSyncPrompt(input: {
  readonly council: CouncilSession;
  readonly selfMember: CouncilMember;
  readonly syncNumber: number;
  readonly nowMs: number;
  readonly peers: ReadonlyArray<CouncilPeerSnapshot>;
  readonly earlyIdleSync?: boolean;
}): string {
  const selfLabel = formatCouncilSeatLabel(input.selfMember.label);
  const elapsedMin = Math.max(
    1,
    Math.round((input.nowMs - Date.parse(input.council.startedAt)) / 60_000),
  );
  const timingSummary =
    input.council.endsAt !== null
      ? `${formatCouncilDuration(elapsedMin)} elapsed, ${formatCouncilRemaining(input.council.endsAt, input.nowMs)}`
      : `${formatCouncilDuration(elapsedMin)} elapsed, single-pass mode`;
  const reasonLine = input.earlyIdleSync
    ? `All council members have completed their initial pass (${timingSummary}). Running peer sync #${input.syncNumber} now.`
    : `Check-in sync #${input.syncNumber} (${timingSummary}).`;

  return [
    `[Council Sync #${input.syncNumber} · "${input.council.title}" · Seat: ${selfLabel}]`,
    reasonLine,
    `Here is the latest progress from the other council members (you may also call \`t3_thread_read\` on any sibling thread for full details):`,
    formatPeerSnapshots(input.peers, input.selfMember.threadId),
    `Please review your peers' approaches and findings:`,
    `1. Identify any blind spots, bugs, stronger designs, or disagreements between your work and theirs.`,
    `2. Incorporate any genuinely better ideas or verify conflicting assumptions.`,
    `3. Continue refining your solution independently until the next check-in or final wrap-up.`,
  ].join("\n\n");
}

/**
 * Builds the final peer sync + wrap-up prompt dispatched when all members finish
 * their single pass (no-timer mode), when the timer expires, or when the user
 * manually finalizes the Council.
 */
export function buildCouncilFinalSyncPrompt(input: {
  readonly council: CouncilSession;
  readonly selfMember: CouncilMember;
  readonly syncNumber: number;
  readonly nowMs: number;
  readonly peers: ReadonlyArray<CouncilPeerSnapshot>;
  readonly manualFinalize?: boolean;
  readonly onePassComplete?: boolean;
}): string {
  const selfLabel = formatCouncilSeatLabel(input.selfMember.label);
  const elapsedMin = Math.max(
    1,
    Math.round((input.nowMs - Date.parse(input.council.startedAt)) / 60_000),
  );
  const triggerLine = input.onePassComplete
    ? `All council members have completed their initial pass (${formatCouncilDuration(elapsedMin)} elapsed). This is the peer sync (#${input.syncNumber}) before final output.`
    : input.manualFinalize
      ? `The user requested final council wrap-up (${formatCouncilDuration(elapsedMin)} elapsed). This is the final peer sync (#${input.syncNumber}) before final output.`
      : `The ${formatCouncilDuration(input.council.durationMinutes ?? elapsedMin)} council timer is up (${formatCouncilDuration(elapsedMin)} elapsed). This is the final peer sync (#${input.syncNumber}) before final output.`;
  const consolidationNote = input.council.parentThreadId
    ? ` Your final output will be consolidated back into the parent thread (\`${input.council.parentThreadId}\`) alongside your peers' outputs.`
    : "";

  return [
    `[Council Final Sync #${input.syncNumber} · "${input.council.title}" · Seat: ${selfLabel}]`,
    triggerLine,
    `Latest output and status from the other council members (you may also call \`t3_thread_read\` on any sibling thread for full details):`,
    formatPeerSnapshots(input.peers, input.selfMember.threadId),
    `Please perform a final cross-check against your peers' work, resolve any remaining issues, and deliver your clear, complete **final output** (including where you agree or deliberately diverge from the other council members).${consolidationNote}`,
  ].join("\n\n");
}

/**
 * Builds the consolidation prompt dispatched back into the Council's parent
 * thread once council members finish (or when the user manually consolidates).
 */
export function buildCouncilConsolidationPrompt(input: {
  readonly council: CouncilSession;
  readonly nowMs: number;
  readonly peers: ReadonlyArray<CouncilPeerSnapshot>;
  readonly manualConsolidate?: boolean;
}): string {
  const elapsedMin = Math.max(
    1,
    Math.round((input.nowMs - Date.parse(input.council.startedAt)) / 60_000),
  );
  const introLine = input.manualConsolidate
    ? `The user requested consolidation of Council **"${input.council.title}"** (${formatCouncilDuration(elapsedMin)} elapsed, ${input.council.syncCount} ${input.council.syncCount === 1 ? "sync" : "syncs"}) back into this parent conversation.`
    : `Council **"${input.council.title}"** has finished its final peer sync (${formatCouncilDuration(elapsedMin)} elapsed, ${input.council.syncCount} ${input.council.syncCount === 1 ? "sync" : "syncs"}) and is ready to consolidate back into this parent conversation.`;

  const originalPromptBlock = input.council.prompt.trim()
    ? `Original council prompt:\n> ${input.council.prompt.trim().replace(/\r?\n/g, "\n> ")}`
    : null;

  return [
    `[Council Consolidation · "${input.council.title}"]`,
    introLine,
    ...(originalPromptBlock ? [originalPromptBlock] : []),
    `Final outputs from all council members (call \`t3_thread_read\` on any member thread if you need full details beyond the summary below):`,
    formatPeerSnapshots(input.peers, null),
    `Please consolidate these parallel council results back into this parent thread:`,
    `1. Synthesize the strongest unified recommendation, answer, or implementation plan across the council members.`,
    `2. Clearly call out where members converged vs. where they meaningfully diverged (and explain which trade-off wins and why).`,
    `3. Note any concrete follow-up actions, risks, or unresolved items that belong in this parent conversation.`,
  ].join("\n\n");
}
