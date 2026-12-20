import {
  AuthSettingsWriteScope,
  type ApertureLabRunsResult,
  type EnvironmentId,
} from "@t3tools/contracts";
import { useEffect, useMemo, useState } from "react";
import { ActivityIndicator, Pressable, ScrollView, View } from "react-native";

import { AppText as Text } from "../../components/AppText";
import { EmptyState } from "../../components/EmptyState";
import { apertureLabRuns } from "../../state/base";
import { useEnvironments } from "../../state/environments";
import { useEnvironmentsWithScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { chooseApertureTarget } from "./apertureTarget";

const setupDetails = {
  offline: "Connect a paired Base environment to see its Aperture runs.",
  unsupported: "Update your paired Base server to a version that supports Aperture in Lab.",
  restricted: "This pairing does not have permission to read Lab runs. Use a full-client pairing.",
  disabled:
    "In Base on desktop, open Aperture settings for this environment and turn on “Show runs in Lab.”",
  setup:
    "Set the API URL, default entity and default project in this environment’s Aperture settings on desktop. The API key stays on the server.",
} as const;

/** The request and its result live only in this mounted view, never in a query cache. */
function RunsPanel(props: { environmentId: EnvironmentId; label: string }) {
  const request = useAtomCommand(apertureLabRuns, { reportFailure: false, reportDefect: false });
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<ApertureLabRunsResult | "error" | null>(null);
  useEffect(() => {
    let active = true;
    void request({ environmentId: props.environmentId, input: {} }).then(
      (outcome) => {
        if (active) setResult(outcome._tag === "Success" ? outcome.value : "error");
      },
      () => {
        if (active) setResult("error");
      },
    );
    return () => {
      active = false;
    };
  }, [attempt, props.environmentId, request]);

  return (
    <ScrollView className="flex-1" contentContainerClassName="gap-3 px-4 py-3">
      <View className="flex-row items-center gap-2">
        <View className="min-w-0 flex-1">
          <Text accessibilityRole="header" className="text-xl font-t3-bold text-foreground">
            Aperture
          </Text>
          <Text numberOfLines={1} className="text-xs text-foreground-muted">
            {props.label.slice(0, 120)}
          </Text>
        </View>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Refresh Aperture runs"
          disabled={result === null}
          onPress={() => {
            setResult(null);
            setAttempt((n) => n + 1);
          }}
          className="min-h-11 justify-center px-3 active:opacity-70"
        >
          <Text className="text-sm font-t3-medium text-foreground">Refresh</Text>
        </Pressable>
      </View>
      {result === null ? (
        <View className="flex-row items-center gap-2 py-4">
          <ActivityIndicator />
          <Text className="text-sm text-foreground-muted">Loading runs…</Text>
        </View>
      ) : result === "error" ? (
        <EmptyState
          title="Could not load runs"
          detail="Check the server’s Aperture connection, API key and project, then refresh."
        />
      ) : (
        <>
          <Text selectable numberOfLines={2} className="text-sm font-t3-medium text-foreground">
            {result.entity} / {result.project}
          </Text>
          {result.runs.length === 0 ? (
            <EmptyState title="No runs yet" detail="Aperture returned no runs for this project." />
          ) : (
            result.runs.map((run, index) => (
              <View key={index} className="gap-1 rounded-[12px] bg-card px-3 py-2">
                <Text
                  selectable
                  numberOfLines={2}
                  className="text-base font-t3-bold text-foreground"
                >
                  {run.name.trim() || run.id}
                </Text>
                <Text selectable numberOfLines={2} className="text-xs text-foreground-muted">
                  ID: {run.id}
                </Text>
                <Text numberOfLines={1} className="text-xs text-foreground-muted">
                  State: {run.state?.trim() || "Unknown"}
                </Text>
              </View>
            ))
          )}
        </>
      )}
    </ScrollView>
  );
}

export function AperturePane(props: { preferredId: EnvironmentId | null }) {
  const { environments, isReady, networkStatus } = useEnvironments();
  const connected = useMemo(
    () =>
      environments.filter(
        (environment) =>
          isReady &&
          networkStatus !== "offline" &&
          environment.entry.enabled &&
          environment.connection.phase === "connected",
      ),
    [environments, isReady, networkStatus],
  );
  const supported = useMemo(
    () =>
      connected.filter((env) => env.serverConfig?.environment.capabilities.apertureLab === true),
    [connected],
  );
  const permittedIds = useEnvironmentsWithScope(supported, AuthSettingsWriteScope);
  const target = chooseApertureTarget(
    supported.map((environment) => {
      const aperture = environment.serverConfig?.settings.aperture;
      return {
        environmentId: environment.environmentId,
        label: environment.label,
        permitted: permittedIds.has(environment.environmentId),
        labEnabled: aperture?.labEnabled === true,
        configured: Boolean(
          aperture?.apiUrl && aperture.defaultEntity && aperture.defaultProject && aperture.apiKey,
        ),
        apiUrl: aperture?.apiUrl,
        entity: aperture?.defaultEntity,
        project: aperture?.defaultProject,
      };
    }),
    props.preferredId,
  );

  if (target?.status !== "ready") {
    const unavailable = target?.status ?? (connected.length > 0 ? "unsupported" : "offline");
    return (
      <View className="flex-1 justify-center">
        <EmptyState
          variant="plain"
          title="Aperture"
          detail={isReady ? setupDetails[unavailable] : "Loading paired environments…"}
        />
      </View>
    );
  }
  const { environmentId, label, apiUrl, entity, project } = target.candidate;
  return (
    <RunsPanel
      key={JSON.stringify([environmentId, apiUrl, entity, project])}
      environmentId={environmentId}
      label={label}
    />
  );
}
