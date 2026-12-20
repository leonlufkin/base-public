import {
  GPU_HOST_LIMIT,
  GPU_HOST_MAX_LENGTH,
  SU_CREDIT_HOST_LIMIT,
  SU_CREDIT_HOST_MAX_LENGTH,
  type ServerSettings,
  type UnifiedSettings,
} from "@t3tools/contracts";
import { useState } from "react";

import { SettingResetButton, SettingsRow, SettingsSection } from "../settings/settingsLayout";
import {
  useScopedSettings,
  useScopedSettingsMixed,
  useUpdateScopedSettings,
} from "../settings/useScopedSettings";
import { DraftInput } from "../ui/draft-input";
import { parseGpuHosts, parseSuCreditHosts, type GpuHostsEntry } from "./baseStatus.logic";

const GPU_HOSTS_TITLE = "GPU hosts";
const GPU_HOSTS_KEYS = ["gpuMonitorHosts"] as const satisfies ReadonlyArray<keyof ServerSettings>;

const SU_CREDIT_HOSTS_TITLE = "SU credit hosts";
const SU_CREDIT_HOSTS_KEYS = ["suCreditHosts"] as const satisfies ReadonlyArray<
  keyof ServerSettings
>;

// Joined in the selector so the field's value is a string that stays equal
// between renders while the saved names do.
const selectGpuHosts = (settings: UnifiedSettings) => settings.gpuMonitorHosts.join(", ");
const selectSuCreditHosts = (settings: UnifiedSettings) => settings.suCreditHosts.join(", ");

type RefusedHosts = Extract<GpuHostsEntry, { readonly accepted: false }>;

function GpuHostsRow() {
  const hosts = useScopedSettings(selectGpuHosts);
  const mixed = useScopedSettingsMixed(GPU_HOSTS_KEYS);
  const updateSettings = useUpdateScopedSettings();
  const [refusal, setRefusal] = useState<RefusedHosts | null>(null);

  return (
    <SettingsRow
      id="base-gpu-hosts"
      serverScoped
      settingKeys={GPU_HOSTS_KEYS}
      title={GPU_HOSTS_TITLE}
      description={
        <>
          Enter SSH aliases or targets like <code>user@host:2222</code>, separated by commas or
          spaces. User and port are optional. The server runs <code>nvidia-smi</code> using its SSH
          keys. Its own GPUs appear automatically.
        </>
      }
      status={
        refusal === null ? null : (
          <span className="text-destructive-foreground">
            {refusal.reason === "count"
              ? `Nothing was saved. At most ${GPU_HOST_LIMIT} hosts fit, and “${refusal.refused}” is one more.`
              : `Nothing was saved. Use an SSH alias or [user@]host[:port] up to ${GPU_HOST_MAX_LENGTH} characters. Ports must be 1–65535. Do not include a password or command options.`}
          </span>
        )
      }
      resetAction={
        hosts.length > 0 ? (
          <SettingResetButton
            label={GPU_HOSTS_TITLE}
            onClick={() => {
              setRefusal(null);
              updateSettings({ gpuMonitorHosts: [] });
            }}
          />
        ) : null
      }
      control={
        <DraftInput
          size="sm"
          font="mono"
          className="w-full sm:w-72"
          value={mixed ? "" : hosts}
          onCommit={(next) => {
            const entry = parseGpuHosts(next);
            if (!entry.accepted) {
              setRefusal(entry);
              return;
            }
            setRefusal(null);
            updateSettings({ gpuMonitorHosts: entry.hosts });
          }}
          placeholder={mixed ? "Mixed" : "None"}
          aria-invalid={refusal !== null}
          aria-label={GPU_HOSTS_TITLE}
          autoCapitalize="off"
          autoComplete="off"
          spellCheck={false}
        />
      }
    />
  );
}

function SuCreditHostsRow() {
  const hosts = useScopedSettings(selectSuCreditHosts);
  const mixed = useScopedSettingsMixed(SU_CREDIT_HOSTS_KEYS);
  const updateSettings = useUpdateScopedSettings();
  const [refusal, setRefusal] = useState<RefusedHosts | null>(null);

  return (
    <SettingsRow
      id="base-su-credit-hosts"
      serverScoped
      settingKeys={SU_CREDIT_HOSTS_KEYS}
      title={SU_CREDIT_HOSTS_TITLE}
      description={
        <>
          Enter SSH aliases or targets like <code>aces</code> or <code>user@host:2222</code>,
          separated by commas or spaces. User and port are optional. The server runs{" "}
          <code>myproject -m</code> using its SSH keys to show remaining Service Units under the
          sidebar token bars.
        </>
      }
      status={
        refusal === null ? null : (
          <span className="text-destructive-foreground">
            {refusal.reason === "count"
              ? `Nothing was saved. At most ${SU_CREDIT_HOST_LIMIT} hosts fit, and “${refusal.refused}” is one more.`
              : `Nothing was saved. Use an SSH alias or [user@]host[:port] up to ${SU_CREDIT_HOST_MAX_LENGTH} characters. Ports must be 1–65535. Do not include a password or command options.`}
          </span>
        )
      }
      resetAction={
        hosts.length > 0 ? (
          <SettingResetButton
            label={SU_CREDIT_HOSTS_TITLE}
            onClick={() => {
              setRefusal(null);
              updateSettings({ suCreditHosts: [] });
            }}
          />
        ) : null
      }
      control={
        <DraftInput
          size="sm"
          font="mono"
          className="w-full sm:w-72"
          value={mixed ? "" : hosts}
          onCommit={(next) => {
            const entry = parseSuCreditHosts(next);
            if (!entry.accepted) {
              setRefusal(entry);
              return;
            }
            setRefusal(null);
            updateSettings({ suCreditHosts: entry.hosts });
          }}
          placeholder={mixed ? "Mixed" : "None"}
          aria-invalid={refusal !== null}
          aria-label={SU_CREDIT_HOSTS_TITLE}
          autoCapitalize="off"
          autoComplete="off"
          spellCheck={false}
        />
      }
    />
  );
}

/** The Base profile's environment settings, shown on the General settings page. */
export function BaseSettingsSection() {
  return (
    <SettingsSection id="base" title="Base">
      <GpuHostsRow />
      <SuCreditHostsRow />
    </SettingsSection>
  );
}
