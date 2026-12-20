import { useAtomValue } from "@effect/atom-react";
import { monitoredGpuStatusAtom, monitoredSuCreditsAtom } from "@t3tools/client-runtime/state/base";
import type { EnvironmentId } from "@t3tools/contracts";
import { collectLimitAccounts } from "@t3tools/shared/usageLimits";
import { useEffect, useMemo, useState } from "react";
import { Alert, Pressable, ScrollView, View } from "react-native";

import { AppText as Text } from "../../components/AppText";
import { cn } from "../../lib/cn";
import { baseEnvironment } from "../../state/base";
import { environmentPresentations } from "../../state/presentation";
import { WorkspaceConnectionTitle } from "../home/WorkspaceConnectionTitle";
import { DRIVER_LABEL } from "../usage/usageProviders";
import { gpuChips, staleReadingAge, type GpuChip, type GpuChipTone } from "./gpuStatusPresentation";
import {
  staleSuReadingAge,
  suCreditChips,
  type SuCreditChip,
  type SuCreditChipTone,
} from "./suCreditsPresentation";
import {
  usageLimitMeters,
  usageLimitTone,
  type UsageLimitBar,
  type UsageLimitMeter,
} from "./usageLimitMeters";
import { gpuEnvironmentIds, suCreditEnvironmentIds } from "./baseSurfaceEnvironment";

// The desktop sidebar's colours: green has had a free GPU for a while, red has
// one free right now, yellow has none free but room to spare on one, blue is
// busy. A node that could not be read keeps no colour and shows a cross.
const GPU_CHIP_CLASS: Record<GpuChipTone, { readonly chip: string; readonly fill: string }> = {
  idle: { chip: "bg-emerald-500/10", fill: "bg-emerald-500/30" },
  available: { chip: "bg-red-500/10", fill: "bg-red-500/30" },
  headroom: { chip: "bg-amber-500/10", fill: "bg-amber-500/30" },
  busy: { chip: "bg-sky-500/10", fill: "bg-sky-500/30" },
  error: { chip: "border border-dashed border-border", fill: "" },
};
const SU_CHIP_CLASS: Record<
  SuCreditChipTone,
  { readonly chip: string; readonly dot: string; readonly hairline: string }
> = {
  healthy: {
    chip: "bg-foreground-muted/10",
    dot: "bg-emerald-500",
    hairline: "bg-foreground-muted/35",
  },
  low: {
    chip: "bg-amber-500/10",
    dot: "bg-amber-500",
    hairline: "bg-amber-500",
  },
  critical: {
    chip: "bg-red-500/10",
    dot: "bg-red-500",
    hairline: "bg-red-500",
  },
  error: {
    chip: "border border-dashed border-border",
    dot: "bg-red-500",
    hairline: "",
  },
};
const USAGE_FILL_CLASS = {
  critical: "bg-red-500",
  low: "bg-amber-500",
  normal: "bg-emerald-500",
} as const;
const BAR_LABEL: Record<UsageLimitBar["kind"], string> = {
  session: "session",
  weekly: "week",
  monthly: "month",
  other: "limit",
};

/** The clock, a minute at a time: a reading's age cannot say more between ticks. */
function useNowMinute(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

/** Free over total on a chip filled as far as the node is free; a tap says the rest. */
function GpuNodeChip(props: { readonly chip: GpuChip }) {
  const { chip } = props;
  const tone = GPU_CHIP_CLASS[chip.tone];
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={chip.accessibilityLabel}
      accessibilityHint="Shows the node's details"
      onPress={() => Alert.alert(chip.node, chip.detail.join("\n"))}
      // The padding is the touch target: the chip itself stays a slim bar.
      className="min-w-9 flex-1 basis-0 py-1 active:opacity-70"
    >
      <View className={cn("h-6 items-center justify-center overflow-hidden rounded-md", tone.chip)}>
        <View
          className={cn("absolute bottom-0 left-0 top-0", tone.fill)}
          style={{ width: `${chip.freeShare * 100}%` }}
        />
        <Text
          className={cn(
            "text-3xs font-t3-medium tabular-nums",
            chip.tone === "error" ? "text-foreground-muted" : "text-foreground",
          )}
          numberOfLines={1}
        >
          {chip.count}
        </Text>
      </View>
    </Pressable>
  );
}

/**
 * One line of GPUs, as the desktop sidebar draws it: a chip per node, and the
 * reading's age once the environment has stopped renewing it. Renders nothing
 * while the environment has no GPUs to read.
 */
function GpuStrip(props: { readonly environmentIds: readonly EnvironmentId[] }) {
  const statusAtom = useMemo(
    () => monitoredGpuStatusAtom(props.environmentIds, baseEnvironment.gpuStatus.status),
    [props.environmentIds],
  );
  const status = useAtomValue(statusAtom);
  const chips = useMemo(() => gpuChips(status), [status]);
  const now = useNowMinute();
  if (status === null) return null;

  const staleAge = staleReadingAge(status.capturedAt, now);

  return (
    <View className="flex-row items-center gap-1.5 px-4">
      {chips.length === 0 ? (
        <Text className="flex-1 py-1.5 text-2xs text-foreground-muted" numberOfLines={1}>
          {status.capturedAt === null ? "Reading GPUs…" : "No GPUs found"}
        </Text>
      ) : (
        // The chips share the width; more nodes than fit scroll instead.
        <ScrollView
          horizontal
          alwaysBounceHorizontal={false}
          showsHorizontalScrollIndicator={false}
          className="flex-1"
          contentContainerClassName="grow gap-0.5"
        >
          {chips.map((chip) => (
            <GpuNodeChip key={chip.key} chip={chip} />
          ))}
        </ScrollView>
      )}
      {staleAge.length > 0 ? (
        <Text className="text-3xs tabular-nums text-foreground-muted" numberOfLines={1}>
          {staleAge}
        </Text>
      ) : null}
    </View>
  );
}

function SuCreditChipItem(props: { readonly chip: SuCreditChip; readonly showLabel: boolean }) {
  const { chip, showLabel } = props;
  const tone = SU_CHIP_CLASS[chip.tone];
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={chip.accessibilityLabel}
      accessibilityHint="Shows cluster status details"
      onPress={() => Alert.alert(chip.title, chip.detail.join("\n"))}
      className="min-w-28 flex-1 basis-0 py-1 active:opacity-70"
    >
      <View
        className={cn(
          "h-6 flex-row items-center justify-between gap-2 overflow-hidden rounded-md px-2",
          tone.chip,
        )}
      >
        <View className="flex-row items-center gap-1.5">
          <View className={cn("h-1.5 w-1.5 rounded-full", tone.dot)} />
          {showLabel || chip.value === null ? (
            <Text className="text-3xs text-foreground-muted" numberOfLines={1}>
              {chip.label}
            </Text>
          ) : null}
          {chip.value !== null ? (
            <Text
              className={cn(
                "text-3xs font-t3-medium tabular-nums",
                chip.tone === "error" ? "text-foreground-muted" : "text-foreground",
              )}
              numberOfLines={1}
            >
              {chip.value}
            </Text>
          ) : null}
        </View>
        <Text
          className={cn(
            "shrink text-3xs tabular-nums",
            chip.authFailed ? "font-t3-medium text-red-400" : "text-foreground-muted",
          )}
          numberOfLines={1}
        >
          {chip.summary}
        </Text>
        {chip.tone !== "error" ? (
          <View className="absolute bottom-0 left-0 right-0 h-[1.5px] bg-foreground-muted/15">
            <View
              className={cn("h-full", tone.hairline)}
              style={{ width: `${chip.remainingShare * 100}%` }}
            />
          </View>
        ) : null}
      </View>
    </Pressable>
  );
}

/** One line of HPC cluster SU balance and queue status beneath the usage bars. */
function SuCreditsStrip(props: { readonly environmentIds: readonly EnvironmentId[] }) {
  const statusAtom = useMemo(
    () => monitoredSuCreditsAtom(props.environmentIds, baseEnvironment.suCredits.status),
    [props.environmentIds],
  );
  const status = useAtomValue(statusAtom);
  const chips = useMemo(() => suCreditChips(status), [status]);
  const now = useNowMinute();
  if (status === null) return null;

  const staleAge = staleSuReadingAge(status.capturedAt, now);
  const showLabel = chips.length > 1;

  return (
    <View className="flex-row items-center gap-1.5 px-4 pb-2">
      {chips.length === 0 ? (
        <Text className="flex-1 py-1 text-2xs text-foreground-muted" numberOfLines={1}>
          {status.capturedAt === null ? "Reading cluster…" : "No SU credits found"}
        </Text>
      ) : (
        <ScrollView
          horizontal
          alwaysBounceHorizontal={false}
          showsHorizontalScrollIndicator={false}
          className="flex-1"
          contentContainerClassName="grow gap-0.5"
        >
          {chips.map((chip) => (
            <SuCreditChipItem key={chip.key} chip={chip} showLabel={showLabel} />
          ))}
        </ScrollView>
      )}
      {staleAge.length > 0 ? (
        <Text className="text-3xs tabular-nums text-foreground-muted" numberOfLines={1}>
          {staleAge}
        </Text>
      ) : null}
    </View>
  );
}

function meterSummary(meter: UsageLimitMeter): string {
  const name = meter.name ?? DRIVER_LABEL[meter.driver] ?? String(meter.driver);
  const left = meter.bars.map((bar) => `${BAR_LABEL[bar.kind]} ${bar.remaining}% left`);
  return `${name}: ${left.join(", ")}`;
}

/**
 * One line of subscription limits, as the desktop sidebar draws it: per
 * account, how full its weekly window is (falling back to the tightest window
 * when no weekly window is reported). The whole line opens Usage, which names
 * the accounts.
 */
function UsageMeters(props: {
  readonly meters: ReadonlyArray<UsageLimitMeter>;
  readonly onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`Usage limits. ${props.meters.map(meterSummary).join(". ")}`}
      accessibilityHint="Opens usage"
      onPress={props.onPress}
      className="flex-row gap-1 px-4 pb-2 pt-1 active:opacity-70"
    >
      {props.meters.map((meter) => (
        <View key={meter.key} className="min-w-3 flex-1 basis-0 gap-0.5">
          {meter.bars.map((bar) => (
            <View
              key={bar.kind}
              className="h-1 overflow-hidden rounded-full bg-foreground-muted/15"
            >
              <View
                className={cn("h-full", USAGE_FILL_CLASS[usageLimitTone(bar.remaining)])}
                style={{ width: `${100 - bar.remaining}%` }}
              />
            </View>
          ))}
        </View>
      ))}
    </Pressable>
  );
}

/**
 * What sits above the thread list in the Base product: GPU availability,
 * provider subscription limits, and HPC SU credit balances. Renders nothing
 * when none are reported.
 */
export function BaseStatusStrip(props: {
  readonly selectedEnvironmentId: EnvironmentId | null;
  readonly onOpenUsage: () => void;
  readonly onOpenEnvironments: () => void;
}) {
  const presentations = useAtomValue(environmentPresentations.presentationsAtom);
  const { gpuIds, suCreditIds, usage } = useMemo(() => {
    const selected =
      props.selectedEnvironmentId === null
        ? presentations
        : new Map(
            [...presentations].filter(
              ([environmentId]) => environmentId === props.selectedEnvironmentId,
            ),
          );
    return {
      gpuIds: gpuEnvironmentIds(selected),
      suCreditIds: suCreditEnvironmentIds(selected),
      usage: usageLimitMeters(collectLimitAccounts(selected)),
    };
  }, [presentations, props.selectedEnvironmentId]);

  return (
    <View>
      {/* Home's title slot holds the section switch here, so an interrupted
          connection is reported in the list instead. */}
      <View className="px-4">
        <WorkspaceConnectionTitle brand={null} onPress={props.onOpenEnvironments} />
      </View>
      {gpuIds.length > 0 ? <GpuStrip environmentIds={gpuIds} /> : null}
      {usage.length > 0 ? <UsageMeters meters={usage} onPress={props.onOpenUsage} /> : null}
      {suCreditIds.length > 0 ? <SuCreditsStrip environmentIds={suCreditIds} /> : null}
    </View>
  );
}
