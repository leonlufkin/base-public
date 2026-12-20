import {
  COUNCIL_SEAT_PRESETS,
  DEFAULT_COUNCIL_SEAT_IDS,
  DEFAULT_COUNCIL_SYNC_INTERVAL_MINUTES,
  isProviderReadyForSelection,
  type CouncilSeatConfig,
  type CouncilSession,
  type ServerProvider,
} from "@t3tools/contracts";
import {
  buildCouncilSeatRoster,
  createCouncilSeatForModel,
  formatCouncilDuration,
  formatCouncilModelLabel,
  formatCouncilProviderLabel,
  resolveCouncilSeatsPreview,
  resolveDefaultCouncilSeats,
  type ResolvedCouncilSeat,
} from "@t3tools/shared/council";
import {
  AlertCircleIcon,
  CheckIcon,
  ClockIcon,
  PlusIcon,
  RefreshCwIcon,
  UsersRoundIcon,
  XIcon,
} from "lucide-react";
import { memo, useMemo, useState } from "react";

import { cn } from "~/lib/utils";
import { Badge } from "../ui/badge";
import { Input } from "../ui/input";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { Switch } from "../ui/switch";
import { Textarea } from "../ui/textarea";
import {
  ComposerControl,
  ComposerControlChevron,
  ComposerControlIcon,
  type ComposerControlSize,
} from "./ComposerControl";
import { useComposerMenuProps } from "./composerEventScope";
import { useComposerMenuState } from "./useComposerMenuState";

export interface CouncilComposerConfig {
  readonly enabled: boolean;
  /** When true and a reusable council exists on this thread, start a brand-new council instead of continuing it. */
  readonly createNew?: boolean;
  /** Null means no timer (1 independent pass per member, sync when done, then consolidate). */
  readonly durationMinutes: number | null;
  readonly syncIntervalMinutes: number;
  readonly additionalInstructions: string;
  readonly selectedSeatIds: ReadonlyArray<string>;
  readonly customizedSeats?: boolean;
  readonly customSeats?: ReadonlyArray<CouncilSeatConfig>;
}

export const DEFAULT_COUNCIL_COMPOSER_CONFIG: CouncilComposerConfig = {
  enabled: false,
  durationMinutes: null,
  syncIntervalMinutes: DEFAULT_COUNCIL_SYNC_INTERVAL_MINUTES,
  additionalInstructions: "",
  selectedSeatIds: [...DEFAULT_COUNCIL_SEAT_IDS],
};

const DURATION_PRESETS = [30, 60, 120, 240] as const;
const SYNC_INTERVAL_PRESETS = [15, 30, 60] as const;

function isDefaultSeatSelection(selectedSeatIds: ReadonlyArray<string>): boolean {
  if (selectedSeatIds.length !== DEFAULT_COUNCIL_SEAT_IDS.length) return false;
  const set = new Set(selectedSeatIds);
  return DEFAULT_COUNCIL_SEAT_IDS.every((id) => set.has(id));
}

function usesAutomaticDefaultSeats(config: CouncilComposerConfig): boolean {
  return (
    !config.customizedSeats &&
    isDefaultSeatSelection(config.selectedSeatIds) &&
    (config.customSeats?.length ?? 0) === 0
  );
}

export function getActiveCouncilSeats(
  config: CouncilComposerConfig,
  providers?: ReadonlyArray<ServerProvider>,
): ReadonlyArray<CouncilSeatConfig> {
  const customSeats = config.customSeats ?? [];
  if (providers !== undefined) {
    if (usesAutomaticDefaultSeats(config)) {
      return resolveDefaultCouncilSeats(providers);
    }
    const roster = [...buildCouncilSeatRoster(providers), ...customSeats];
    const selected = new Set(config.selectedSeatIds);
    return roster.filter((seat) => selected.has(seat.seatId));
  }
  const selected = new Set(config.selectedSeatIds);
  return [...COUNCIL_SEAT_PRESETS, ...customSeats].filter((seat) => selected.has(seat.seatId));
}

export function formatCouncilTriggerLabel(config: CouncilComposerConfig): string {
  if (!config.enabled) return "Council";
  if (config.durationMinutes === null) return "Council · 1 pass";
  return `Council · ${formatCouncilDuration(config.durationMinutes)}`;
}

export const CouncilComposerControl = memo(function CouncilComposerControl(props: {
  config: CouncilComposerConfig;
  providers: ReadonlyArray<ServerProvider>;
  reusableCouncil?: CouncilSession | null;
  size?: ComposerControlSize;
  hidden?: boolean;
  disabled?: boolean;
  onChange: (next: CouncilComposerConfig) => void;
}) {
  const size = props.size ?? "sm";
  const [open, setOpen] = useComposerMenuState(props.hidden);
  const composerFloatingLayerProps = useComposerMenuProps();
  const [addingSeat, setAddingSeat] = useState(false);
  const [selectedAddKey, setSelectedAddKey] = useState("");

  const customSeats = props.config.customSeats ?? [];
  const customSeatIds = useMemo(
    () => new Set(customSeats.map((seat) => seat.seatId)),
    [customSeats],
  );

  const roster = useMemo(
    () => [...buildCouncilSeatRoster(props.providers), ...customSeats],
    [props.providers, customSeats],
  );

  const previews = useMemo(
    () => resolveCouncilSeatsPreview(props.providers, roster),
    [props.providers, roster],
  );

  const hasAnyAvailableSeat = useMemo(
    () => previews.some((preview) => preview.modelSelection !== null),
    [previews],
  );

  const defaultSeatIds = useMemo(
    () => resolveDefaultCouncilSeats(props.providers).map((seat) => seat.seatId),
    [props.providers],
  );

  const usingDefaultSeats = usesAutomaticDefaultSeats(props.config);

  const effectiveSelectedIds = useMemo(
    () => (usingDefaultSeats ? defaultSeatIds : props.config.selectedSeatIds),
    [usingDefaultSeats, defaultSeatIds, props.config.selectedSeatIds],
  );

  const selectedSet = useMemo(() => new Set(effectiveSelectedIds), [effectiveSelectedIds]);

  const visiblePreviews = useMemo(
    () =>
      hasAnyAvailableSeat
        ? previews.filter(
            (preview) => preview.modelSelection !== null || selectedSet.has(preview.seat.seatId),
          )
        : previews,
    [hasAnyAvailableSeat, previews, selectedSet],
  );

  const groupedPreviews = useMemo(() => {
    const groups: Array<{
      readonly driverKey: string;
      readonly providerLabel: string;
      readonly seats: ResolvedCouncilSeat[];
    }> = [];
    const byKey = new Map<string, (typeof groups)[number]>();
    for (const preview of visiblePreviews) {
      const resolvedDriver = preview.modelSelection
        ? (preview.provider?.driver ?? preview.seat.preferredDriver)
        : preview.seat.preferredDriver;
      const resolvedPrefix =
        preview.modelSelection && preview.isFallback ? undefined : preview.seat.modelProviderPrefix;
      const instanceKey = preview.seat.providerInstanceId ?? "";
      const driverKey = `${resolvedDriver ?? "other"}:${resolvedPrefix ?? ""}:${instanceKey}`;
      let group = byKey.get(driverKey);
      if (!group) {
        const baseLabel = formatCouncilProviderLabel(resolvedDriver, resolvedPrefix);
        const instanceLabel =
          preview.provider?.displayName &&
          preview.provider.displayName.toLowerCase() !== baseLabel.toLowerCase()
            ? `${baseLabel} · ${preview.provider.displayName}`
            : baseLabel;
        group = {
          driverKey,
          providerLabel: instanceLabel,
          seats: [],
        };
        byKey.set(driverKey, group);
        groups.push(group);
      }
      group.seats.push(preview);
    }
    return groups;
  }, [visiblePreviews]);

  const enabledPreviews = useMemo(
    () => previews.filter((preview) => selectedSet.has(preview.seat.seatId)),
    [previews, selectedSet],
  );
  const availableEnabledCount = useMemo(
    () => enabledPreviews.filter((preview) => preview.modelSelection !== null).length,
    [enabledPreviews],
  );

  const addableModelOptions = useMemo(() => {
    const existingKeys = new Set(
      previews
        .filter((preview) => preview.modelSelection !== null)
        .map(
          (preview) => `${preview.modelSelection!.instanceId}::${preview.modelSelection!.model}`,
        ),
    );
    const options: Array<{
      readonly key: string;
      readonly label: string;
      readonly provider: ServerProvider;
      readonly model: ServerProvider["models"][number];
    }> = [];
    for (const provider of props.providers) {
      if (!provider.enabled || !isProviderReadyForSelection(provider)) continue;
      const providerLabel =
        provider.displayName?.trim() || formatCouncilProviderLabel(provider.driver);
      for (const model of provider.models) {
        const key = `${provider.instanceId}::${model.slug}`;
        if (existingKeys.has(key)) continue;
        options.push({
          key,
          label: `${providerLabel} · ${model.shortName ?? model.name}`,
          provider,
          model,
        });
      }
    }
    return options;
  }, [props.providers, previews]);

  const toggleSeat = (seatId: string) => {
    const isSelected = selectedSet.has(seatId);
    if (isSelected && enabledPreviews.length <= 1) {
      return;
    }
    const nextSelected = isSelected
      ? effectiveSelectedIds.filter((id) => id !== seatId)
      : [...effectiveSelectedIds, seatId];
    props.onChange({
      ...props.config,
      customizedSeats: true,
      selectedSeatIds: nextSelected,
    });
  };

  const handleAddCustomSeat = () => {
    const targetKey = selectedAddKey || addableModelOptions[0]?.key || "";
    const chosen = addableModelOptions.find((option) => option.key === targetKey);
    if (!chosen) return;
    const seatId = `custom:${chosen.provider.instanceId}:${chosen.model.slug}`;
    const seat = createCouncilSeatForModel({
      seatId,
      provider: chosen.provider,
      model: chosen.model,
    });
    const nextCustomSeats = [...customSeats.filter((entry) => entry.seatId !== seatId), seat];
    const nextSelected = selectedSet.has(seatId)
      ? [...effectiveSelectedIds]
      : [...effectiveSelectedIds, seatId];
    props.onChange({
      ...props.config,
      enabled: true,
      customizedSeats: true,
      customSeats: nextCustomSeats,
      selectedSeatIds: nextSelected,
    });
    setSelectedAddKey("");
    setAddingSeat(false);
  };

  const removeCustomSeat = (seatId: string) => {
    const nextCustomSeats = customSeats.filter((seat) => seat.seatId !== seatId);
    const nextSelected = effectiveSelectedIds.filter((id) => id !== seatId);
    props.onChange({
      ...props.config,
      customizedSeats: true,
      customSeats: nextCustomSeats,
      selectedSeatIds: nextSelected.length > 0 ? nextSelected : defaultSeatIds,
    });
  };

  const triggerLabel = formatCouncilTriggerLabel(props.config);
  const isTimed = props.config.durationMinutes !== null;

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={
          <ComposerControl
            size={size}
            disabled={props.disabled}
            aria-pressed={props.config.enabled}
            aria-label={
              props.config.enabled
                ? isTimed
                  ? `Council enabled (${formatCouncilDuration(props.config.durationMinutes!)}, sync every ${formatCouncilDuration(props.config.syncIntervalMinutes)})`
                  : "Council enabled (no timer, single pass)"
                : "Configure Council mode"
            }
            data-composer-council-trigger="true"
            data-council-enabled={props.config.enabled ? "true" : "false"}
            className={cn(
              props.config.enabled &&
                "bg-primary/12 text-primary hover:bg-primary/18 [&_svg:not([class*='text-'])]:text-primary",
            )}
          />
        }
      >
        <ComposerControlIcon icon={UsersRoundIcon} size={size} />
        <span data-composer-control-label className="truncate">
          {triggerLabel}
        </span>
        <ComposerControlChevron size={size} />
      </PopoverTrigger>
      <PopoverPopup
        align="start"
        side="top"
        width="md"
        padding="default"
        {...composerFloatingLayerProps}
      >
        <div className="flex flex-col gap-3.5" data-council-popover="true">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <div className="flex items-center gap-1.5">
                <UsersRoundIcon className="size-3.5 text-primary" aria-hidden="true" />
                <span className="font-medium text-foreground text-sm">Council</span>
                {props.config.enabled ? (
                  <Badge variant="info" size="sm">
                    Active
                  </Badge>
                ) : null}
              </div>
              <p className="mt-0.5 text-muted-foreground text-xs">
                {props.reusableCouncil
                  ? props.config.createNew
                    ? "Starts a new council under this chat. Finished councils settle automatically; active ones stay open alongside it."
                    : `Continues "${props.reusableCouncil.title}". Switch to New council to start a fresh one.`
                  : "Run models in parallel under this chat, sync their findings, and consolidate back here."}
              </p>
            </div>
            <Switch
              size="sm"
              aria-label="Enable Council mode"
              checked={props.config.enabled}
              onCheckedChange={(checked) => {
                props.onChange({
                  ...props.config,
                  enabled: checked,
                });
              }}
            />
          </div>

          {props.reusableCouncil ? (
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() =>
                  props.onChange({
                    ...props.config,
                    enabled: true,
                    createNew: false,
                  })
                }
                className={cn(
                  "rounded-md border px-2 py-1 text-xs font-medium transition-colors",
                  !props.config.createNew
                    ? "border-primary/40 bg-primary/12 text-primary"
                    : "border-border bg-transparent text-muted-foreground hover:bg-accent hover:text-foreground",
                )}
              >
                Continue
              </button>
              <button
                type="button"
                onClick={() =>
                  props.onChange({
                    ...props.config,
                    enabled: true,
                    createNew: true,
                  })
                }
                className={cn(
                  "rounded-md border px-2 py-1 text-xs font-medium transition-colors",
                  props.config.createNew
                    ? "border-primary/40 bg-primary/12 text-primary"
                    : "border-border bg-transparent text-muted-foreground hover:bg-accent hover:text-foreground",
                )}
              >
                New council
              </button>
            </div>
          ) : null}

          <div className="flex flex-col gap-2">
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 font-medium text-foreground text-xs">
                <ClockIcon className="size-3.5 text-muted-foreground" aria-hidden="true" />
                Timer
              </span>
              <span className="text-muted-foreground text-xs">
                {isTimed
                  ? formatCouncilDuration(props.config.durationMinutes!)
                  : "No timer (1 pass)"}
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() =>
                  props.onChange({
                    ...props.config,
                    enabled: true,
                    durationMinutes: null,
                  })
                }
                className={cn(
                  "rounded-md border px-2 py-1 text-xs font-medium transition-colors",
                  !isTimed
                    ? "border-primary/40 bg-primary/12 text-primary"
                    : "border-border bg-transparent text-muted-foreground hover:bg-accent hover:text-foreground",
                )}
              >
                No timer
              </button>
              {DURATION_PRESETS.map((minutes) => {
                const selected = props.config.durationMinutes === minutes;
                return (
                  <button
                    key={minutes}
                    type="button"
                    onClick={() =>
                      props.onChange({
                        ...props.config,
                        enabled: true,
                        durationMinutes: minutes,
                      })
                    }
                    className={cn(
                      "rounded-md border px-2 py-1 text-xs font-medium transition-colors",
                      selected
                        ? "border-primary/40 bg-primary/12 text-primary"
                        : "border-border bg-transparent text-muted-foreground hover:bg-accent hover:text-foreground",
                    )}
                  >
                    {formatCouncilDuration(minutes)}
                  </button>
                );
              })}
              <div className="flex items-center gap-1">
                <div className="w-16">
                  <Input
                    type="number"
                    size="sm"
                    min={5}
                    max={720}
                    step={5}
                    placeholder="min"
                    aria-label="Custom timer minutes"
                    value={isTimed ? String(props.config.durationMinutes) : ""}
                    onChange={(event) => {
                      const raw = event.target.value.trim();
                      if (raw === "") {
                        props.onChange({
                          ...props.config,
                          durationMinutes: null,
                        });
                        return;
                      }
                      const parsed = Number.parseInt(raw, 10);
                      if (Number.isFinite(parsed) && parsed >= 5 && parsed <= 720) {
                        props.onChange({
                          ...props.config,
                          enabled: true,
                          durationMinutes: parsed,
                        });
                      }
                    }}
                  />
                </div>
                <span className="text-muted-foreground text-2xs">min</span>
              </div>
            </div>
          </div>

          {isTimed ? (
            <div className="flex flex-col gap-2">
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 font-medium text-foreground text-xs">
                  <RefreshCwIcon className="size-3.5 text-muted-foreground" aria-hidden="true" />
                  Sync check-in
                </span>
                <span className="text-muted-foreground text-xs">
                  Every {formatCouncilDuration(props.config.syncIntervalMinutes)}
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                {SYNC_INTERVAL_PRESETS.map((minutes) => {
                  const selected = props.config.syncIntervalMinutes === minutes;
                  return (
                    <button
                      key={minutes}
                      type="button"
                      onClick={() =>
                        props.onChange({
                          ...props.config,
                          enabled: true,
                          syncIntervalMinutes: minutes,
                        })
                      }
                      className={cn(
                        "rounded-md border px-2 py-1 text-xs font-medium transition-colors",
                        selected
                          ? "border-primary/40 bg-primary/12 text-primary"
                          : "border-border bg-transparent text-muted-foreground hover:bg-accent hover:text-foreground",
                      )}
                    >
                      Every {formatCouncilDuration(minutes)}
                    </button>
                  );
                })}
              </div>
              <p className="text-2xs text-muted-foreground">
                Members always sync at least once before consolidating their final outputs back to
                this chat.
              </p>
            </div>
          ) : (
            <div className="flex items-start gap-1.5 rounded-lg border border-border/60 bg-muted/25 px-2.5 py-2 text-2xs text-muted-foreground">
              <RefreshCwIcon className="mt-0.5 size-3 shrink-0" aria-hidden="true" />
              <span>
                Single pass — each member finishes 1 pass, syncs once when all are done, then
                updates this chat.
              </span>
            </div>
          )}

          <div className="flex flex-col gap-2">
            <div className="flex items-center justify-between gap-2">
              <span className="font-medium text-foreground text-xs">Members</span>
              <div className="flex items-center gap-2">
                {!usingDefaultSeats ? (
                  <button
                    type="button"
                    onClick={() =>
                      props.onChange({
                        ...props.config,
                        customizedSeats: false,
                        customSeats: [],
                        selectedSeatIds: [...DEFAULT_COUNCIL_SEAT_IDS],
                      })
                    }
                    className="text-2xs text-primary hover:underline"
                  >
                    Defaults
                  </button>
                ) : null}
                <span className="text-2xs text-muted-foreground">
                  {availableEnabledCount}/{enabledPreviews.length} ready
                </span>
              </div>
            </div>
            <div className="flex flex-col gap-2">
              {groupedPreviews.map((group) => (
                <div key={group.driverKey} className="flex flex-col gap-1">
                  <span className="font-medium text-3xs uppercase tracking-wide text-muted-foreground">
                    {group.providerLabel}
                  </span>
                  <div className="grid grid-cols-2 gap-1.5">
                    {group.seats.map((preview) => {
                      const isEnabled = selectedSet.has(preview.seat.seatId);
                      const isCustom = customSeatIds.has(preview.seat.seatId);
                      const resolvedLabel = preview.modelSelection
                        ? formatCouncilModelLabel(preview.modelSelection)
                        : null;
                      return (
                        <div
                          key={preview.seat.seatId}
                          className={cn(
                            "flex min-w-0 items-start gap-1 rounded-lg border transition-colors",
                            isEnabled
                              ? "border-primary/35 bg-accent/45 hover:bg-accent/70"
                              : "border-border/50 bg-transparent opacity-65 hover:border-border hover:bg-accent/25 hover:opacity-100",
                          )}
                        >
                          <button
                            type="button"
                            onClick={() => toggleSeat(preview.seat.seatId)}
                            className="flex min-w-0 flex-1 items-start gap-2 px-2 py-1.5 text-left"
                          >
                            <span
                              className={cn(
                                "mt-0.5 flex size-3.5 shrink-0 items-center justify-center rounded border",
                                isEnabled
                                  ? "border-primary bg-primary text-primary-foreground"
                                  : "border-muted-foreground/40 bg-transparent",
                              )}
                            >
                              {isEnabled ? (
                                <CheckIcon className="size-2.5" aria-hidden="true" />
                              ) : null}
                            </span>
                            <div className="min-w-0 flex-1">
                              <div className="truncate font-medium text-foreground text-xs">
                                {preview.seat.label}
                              </div>
                              <div className="truncate text-3xs text-muted-foreground">
                                {resolvedLabel ?? (
                                  <span className="inline-flex items-center gap-0.5 text-warning-foreground">
                                    <AlertCircleIcon
                                      className="size-2.5 shrink-0"
                                      aria-hidden="true"
                                    />
                                    Unavailable
                                  </span>
                                )}
                              </div>
                            </div>
                          </button>
                          {isCustom ? (
                            <button
                              type="button"
                              aria-label={`Remove ${preview.seat.label}`}
                              onClick={() => removeCustomSeat(preview.seat.seatId)}
                              className="p-1 text-muted-foreground hover:text-foreground"
                            >
                              <XIcon className="size-3" aria-hidden="true" />
                            </button>
                          ) : null}
                        </div>
                      );
                    })}
                  </div>
                </div>
              ))}
              {addableModelOptions.length > 0 ? (
                addingSeat ? (
                  <div className="flex items-center gap-1.5 pt-0.5">
                    <select
                      aria-label="Choose model to add to council"
                      value={selectedAddKey || addableModelOptions[0]?.key || ""}
                      onChange={(event) => setSelectedAddKey(event.target.value)}
                      className="min-w-0 flex-1 rounded-md border border-border bg-background px-2 py-1 text-xs text-foreground"
                    >
                      {addableModelOptions.map((option) => (
                        <option key={option.key} value={option.key}>
                          {option.label}
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      onClick={handleAddCustomSeat}
                      className="rounded-md border border-primary/40 bg-primary/12 px-2 py-1 text-xs font-medium text-primary hover:bg-primary/20"
                    >
                      Add
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setAddingSeat(false);
                        setSelectedAddKey("");
                      }}
                      className="rounded-md border border-border px-1.5 py-1 text-xs text-muted-foreground hover:text-foreground"
                    >
                      Cancel
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => setAddingSeat(true)}
                    className="inline-flex w-fit items-center gap-1 text-2xs font-medium text-muted-foreground hover:text-foreground"
                  >
                    <PlusIcon className="size-3" aria-hidden="true" />
                    Add model seat
                  </button>
                )
              ) : null}
            </div>
          </div>

          <div className="flex flex-col gap-1.5">
            <label
              htmlFor="council-additional-instructions"
              className="font-medium text-foreground text-xs"
            >
              Additional instructions{" "}
              <span className="font-normal text-muted-foreground">(optional)</span>
            </label>
            <Textarea
              id="council-additional-instructions"
              size="sm"
              rows={2}
              placeholder="e.g. Compare architecture trade-offs, verify with tests before final output..."
              value={props.config.additionalInstructions}
              onChange={(event) =>
                props.onChange({
                  ...props.config,
                  additionalInstructions: event.target.value,
                })
              }
            />
          </div>

          {props.config.enabled ? (
            <div className="rounded-lg border border-primary/20 bg-primary/5 px-2.5 py-2 text-2xs text-foreground">
              {availableEnabledCount === 0
                ? "None of the selected seats have an available provider model on this environment."
                : `Sending your prompt will launch ${availableEnabledCount} parallel ${availableEnabledCount === 1 ? "member" : "members"} (${isTimed ? formatCouncilDuration(props.config.durationMinutes!) : "1 pass, sync when done"}) under this chat and open them side by side.`}
            </div>
          ) : null}
        </div>
      </PopoverPopup>
    </Popover>
  );
});
