import type { EnvironmentId, ProjectId, VaultDocument, VaultTask } from "@t3tools/contracts";
import { memo, useCallback, useState } from "react";
import { Alert, Pressable, View } from "react-native";

import { SymbolView } from "../../components/AppSymbol";
import { AppText as Text } from "../../components/AppText";
import { cn } from "../../lib/cn";
import { baseEnvironment } from "../../state/base";
import { useAtomCommand } from "../../state/use-atom-command";
import { vaultFailure } from "./vaultErrors";

const TASK_TEXT_LIMIT = 500;
const NOTE_TITLE_LIMIT = 80;

export function vaultTaskKey(task: Pick<VaultTask, "path" | "line">): string {
  return `${task.path}:${task.line}`;
}

/**
 * Checks and unchecks vault tasks. A task carries the revision of the file it
 * was read from, so a line that moved since is refused rather than changing
 * whichever task now sits on that line; the index then delivers the new lines.
 */
export function useVaultTaskToggle(input: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly onChanged?: (document: VaultDocument) => void;
}) {
  const { environmentId, projectId, onChanged } = input;
  const setTask = useAtomCommand(baseEnvironment.vault.setTask, { reportFailure: false });
  const [pending, setPending] = useState<ReadonlySet<string>>(() => new Set());
  const toggle = useCallback(
    async (task: VaultTask) => {
      const key = vaultTaskKey(task);
      setPending((current) => new Set(current).add(key));
      const result = await setTask({
        environmentId,
        input: {
          projectId,
          path: task.path,
          line: task.line,
          completed: !task.completed,
          revision: task.revision,
        },
      });
      setPending((current) => {
        const next = new Set(current);
        next.delete(key);
        return next;
      });
      if (result._tag === "Success") {
        onChanged?.(result.value);
        return;
      }
      const failure = vaultFailure(result);
      Alert.alert(
        "Could not change the task",
        failure.code === "conflict"
          ? "The note changed since this list was read. The list is updating; try again."
          : failure.message,
      );
    },
    [environmentId, onChanged, projectId, setTask],
  );
  return { pending, toggle } as const;
}

export const VaultTaskRow = memo(function VaultTaskRow(props: {
  readonly task: VaultTask;
  readonly pending: boolean;
  readonly disabled: boolean;
  /** Shown under the task where the list spans notes. */
  readonly showNote?: boolean;
  readonly onToggle: (task: VaultTask) => void;
  readonly onOpenNote?: (path: string) => void;
}) {
  const { task } = props;
  const text = task.text.trim().slice(0, TASK_TEXT_LIMIT) || "Untitled task";
  return (
    <View className="flex-row items-start gap-1 px-2">
      <Pressable
        accessibilityRole="checkbox"
        accessibilityLabel={text}
        accessibilityState={{ checked: task.completed, disabled: props.disabled || props.pending }}
        disabled={props.disabled || props.pending}
        hitSlop={4}
        onPress={() => props.onToggle(task)}
        className="h-11 w-11 items-center justify-center active:opacity-60"
        style={{ opacity: props.pending ? 0.4 : 1 }}
      >
        <SymbolView
          name={task.completed ? "checkmark.circle" : "circle"}
          size={22}
          tintColorClassName={task.completed ? "accent-icon-muted" : "accent-icon"}
          type="monochrome"
        />
      </Pressable>
      <Pressable
        accessibilityRole={props.onOpenNote ? "button" : "text"}
        disabled={props.onOpenNote === undefined}
        onPress={() => props.onOpenNote?.(task.path)}
        className="min-h-11 min-w-0 flex-1 justify-center py-2 active:opacity-70"
      >
        <Text
          className={cn(
            "text-sm leading-normal",
            task.completed ? "text-foreground-tertiary line-through" : "text-foreground",
          )}
        >
          {text}
        </Text>
        {props.showNote ? (
          <Text className="text-2xs text-foreground-tertiary" numberOfLines={1}>
            {task.noteTitle.trim().slice(0, NOTE_TITLE_LIMIT) || task.path}
          </Text>
        ) : null}
      </Pressable>
    </View>
  );
});
