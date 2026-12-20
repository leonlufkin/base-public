import { useAtomValue } from "@effect/atom-react";
import { useNavigation, type StaticScreenProps } from "@react-navigation/native";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import {
  VAULT_LIMITS,
  type EnvironmentId,
  type VaultBacklink,
  type VaultDocument,
} from "@t3tools/contracts";
import { serializeComposerFileLink } from "@t3tools/shared/composerTrigger";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  Platform,
  Pressable,
  ScrollView,
  TextInput,
  View,
} from "react-native";
import { KeyboardAvoidingView } from "react-native-keyboard-controller";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppText as Text } from "../../components/AppText";
import { EmptyState } from "../../components/EmptyState";
import { MaterialScreenContent } from "../../components/MaterialScreenContent";
import { ScreenHeader } from "../../components/ScreenHeader";
import { copyTextWithHaptic } from "../../lib/copyTextWithHaptic";
import { tryOpenExternalUrl } from "../../lib/openExternalUrl";
import { baseEnvironment } from "../../state/base";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { createNewTaskDraft, setComposerDraftText } from "../../state/use-composer-drafts";
import { parseEnvironmentId, parseProjectId } from "../base/routeIds";
import { useBaseDetailLinkNavigation } from "../base/useBaseDetailNavigation";
import { useBaseRouteEnvironment } from "../base/useBaseSurfaceEnvironment";
import { confirmVaultRemoval, promptForVaultText } from "./vaultDialogs";
import { vaultFailure } from "./vaultErrors";
import { VaultMarkdown } from "./VaultMarkdown";
import type { VaultLinkDestination } from "./vaultMarkdownLinks";
import { VaultNoteHeader, type VaultNoteCommand } from "./VaultNoteHeader";
import { vaultEditorIsDirty } from "./vaultNoteEditor";
import {
  isSafeVaultPath,
  isVaultNotePath,
  vaultConflictCopyTitle,
  vaultFolderOf,
  vaultNoteTitle,
  vaultRenamedPath,
} from "./vaultPaths";
import { useVaultTaskToggle, vaultTaskKey, VaultTaskRow } from "./VaultTaskRow";
import { useVaultNoteEditor, type VaultNoteEditor } from "./useVaultNoteEditor";
import { useVaultProjects } from "./useVaultProjects";

const CONTENT_MAX_WIDTH = 760;
const TITLE_LIMIT = 80;
const EXCERPT_LIMIT = 240;
/** Tasks one note lists; a note with more shows its first in line order. */
const NOTE_TASK_LIMIT = 500;

type VaultNoteRouteScreenProps = StaticScreenProps<{
  readonly environmentId: string;
  readonly projectId: string;
  /** Vault-relative path of the note. A query parameter, so any file name survives a URL. */
  readonly path?: string;
}>;

function SectionHeading(props: { readonly children: string }) {
  return (
    <Text className="px-4 pb-1 pt-5 text-xs font-t3-bold uppercase text-foreground-tertiary">
      {props.children}
    </Text>
  );
}

function BannerButton(props: { readonly label: string; readonly onPress: () => void }) {
  return (
    <Pressable
      accessibilityRole="button"
      onPress={props.onPress}
      className="min-h-11 justify-center rounded-full bg-subtle-strong px-4 active:opacity-70"
    >
      <Text className="text-sm font-t3-medium text-foreground">{props.label}</Text>
    </Pressable>
  );
}

/** Why the last save did not land, and what the owner can do about it. */
function SaveStatus(props: {
  readonly editor: VaultNoteEditor;
  readonly canWrite: boolean;
  readonly busy: boolean;
  readonly onOverwrite: () => void;
  readonly onReload: () => void;
  readonly onSaveCopy: () => void;
  readonly onRetry: () => void;
}) {
  const { state } = props.editor;
  if (state.phase === "conflict") {
    return (
      <View className="gap-3 border-b border-border-subtle bg-subtle px-4 py-3">
        <Text accessibilityRole="alert" className="text-sm leading-normal text-foreground">
          This note changed somewhere else after you opened it. Your text is kept here and has not
          been saved.
        </Text>
        {props.busy ? (
          <ActivityIndicator size="small" />
        ) : (
          <View className="flex-row flex-wrap gap-2">
            <BannerButton label="Overwrite" onPress={props.onOverwrite} />
            <BannerButton label="Reload" onPress={props.onReload} />
            <BannerButton label="Save as copy" onPress={props.onSaveCopy} />
          </View>
        )}
      </View>
    );
  }
  if (state.phase === "failed") {
    return (
      <View className="flex-row items-center gap-3 border-b border-border-subtle bg-subtle px-4 py-2">
        <Text
          accessibilityRole="alert"
          className="min-w-0 flex-1 text-xs leading-normal text-foreground"
        >
          Not saved: {state.failure}
        </Text>
        <BannerButton label="Try again" onPress={props.onRetry} />
      </View>
    );
  }
  if (!props.canWrite) {
    return (
      <View className="border-b border-border-subtle bg-subtle px-4 py-2">
        <Text className="text-xs text-foreground-muted">
          This connection cannot write files, so the note is read-only.
        </Text>
      </View>
    );
  }
  return null;
}

function BacklinkRow(props: {
  readonly backlink: VaultBacklink;
  readonly onPress: (path: string) => void;
}) {
  const { backlink } = props;
  const excerpt = backlink.excerpt.trim().slice(0, EXCERPT_LIMIT);
  return (
    <Pressable
      accessibilityRole="button"
      onPress={() => props.onPress(backlink.path)}
      className="mx-2 min-h-11 justify-center gap-0.5 rounded-[12px] px-2 py-2 active:bg-subtle"
    >
      <Text className="text-sm font-t3-medium text-foreground" numberOfLines={1}>
        {backlink.title.trim().slice(0, TITLE_LIMIT) || backlink.path}
      </Text>
      {excerpt.length > 0 ? (
        <Text className="text-xs leading-normal text-foreground-muted" numberOfLines={2}>
          {excerpt}
        </Text>
      ) : null}
    </Pressable>
  );
}

function VaultNoteDocument(props: {
  readonly environmentId: EnvironmentId;
  readonly project: EnvironmentProject;
  readonly path: string;
  readonly loaded: VaultDocument;
  readonly loadError: string | null;
  readonly onRefresh: () => void;
}) {
  const { environmentId, project, path, onRefresh } = props;
  const projectId = project.id;
  const navigation = useNavigation();
  const openDetail = useBaseDetailLinkNavigation();
  const insets = useSafeAreaInsets();
  const canWrite = useAtomValue(baseEnvironment.vault.writeNote.permissionAtom(environmentId));
  const readNote = useAtomCommand(baseEnvironment.vault.readNote, { reportFailure: false });
  const createNote = useAtomCommand(baseEnvironment.vault.createNote, { reportFailure: false });
  const renameNote = useAtomCommand(baseEnvironment.vault.renameNote, { reportFailure: false });
  const deleteNote = useAtomCommand(baseEnvironment.vault.deleteNote, { reportFailure: false });
  const [document, setDocument] = useState(props.loaded);
  const [mode, setMode] = useState<"read" | "edit">("read");
  const [busy, setBusy] = useState(false);
  const editor = useVaultNoteEditor({
    environmentId,
    projectId,
    path,
    document: props.loaded,
    onSaved: setDocument,
  });
  const { edit, flush, follow, overwrite, reload } = editor;
  const dirty = vaultEditorIsDirty(editor.state);

  // A newer read of the file replaces what is shown, and the editor follows
  // it unless it holds unsaved text. A read that began before this screen's
  // own write can arrive after it; the file's modification time tells such a
  // late answer from a real change, so it cannot put older text back.
  const shownModifiedAt = useRef(document.note.modifiedAt);
  shownModifiedAt.current = document.note.modifiedAt;
  useEffect(() => {
    const loadedAt = Date.parse(props.loaded.note.modifiedAt ?? "");
    const shownAt = Date.parse(shownModifiedAt.current ?? "");
    if (loadedAt < shownAt) return;
    setDocument(props.loaded);
    follow(props.loaded);
  }, [follow, props.loaded]);

  // The index is pushed whenever a file in the vault changes. When this
  // note's entry differs from the one last seen, read the note again.
  const index = useEnvironmentQuery(
    baseEnvironment.vault.index({ environmentId, input: { projectId } }),
  );
  const indexed = useMemo(() => {
    const summary = index.data?.notes.find((note) => note.path === path);
    return {
      signature: summary === undefined ? null : `${summary.modifiedAt}:${summary.sizeBytes}`,
      tasks: index.data?.tasks.filter((task) => task.path === path).slice(0, NOTE_TASK_LIMIT) ?? [],
    };
  }, [index.data, path]);
  const seenSignature = useRef(indexed.signature);
  useEffect(() => {
    if (indexed.signature === null || indexed.signature === seenSignature.current) return;
    const first = seenSignature.current === null;
    seenSignature.current = indexed.signature;
    if (!first) onRefresh();
  }, [indexed.signature, onRefresh]);

  const applyDocument = useCallback(
    (next: VaultDocument) => {
      setDocument(next);
      follow(next);
    },
    [follow],
  );
  const tasks = useVaultTaskToggle({ environmentId, projectId, onChanged: applyDocument });

  const openNote = useCallback(
    (notePath: string) => openDetail("VaultNote", { environmentId, projectId, path: notePath }),
    [environmentId, openDetail, projectId],
  );
  const handleOpenLink = useCallback(
    (destination: VaultLinkDestination) => {
      switch (destination.kind) {
        case "note":
          openNote(destination.path);
          return;
        case "file":
          // Any other file in the vault opens in the project file viewer.
          navigation.navigate("NewTaskSheet", {
            screen: "NewTaskFile",
            params: {
              environmentId,
              cwd: project.workspaceRoot,
              projectName: project.title,
              path: destination.path.split("/"),
            },
          });
          return;
        case "external":
          void tryOpenExternalUrl(destination.url, "markdown-link");
          return;
        case "none":
          return;
      }
    },
    [environmentId, navigation, openNote, project.title, project.workspaceRoot],
  );

  const report = (title: string, result: Parameters<typeof vaultFailure>[0]) => {
    Alert.alert(title, vaultFailure(result).message);
  };

  const handleReload = async () => {
    setBusy(true);
    const result = await readNote({ environmentId, input: { projectId, path } });
    setBusy(false);
    if (result._tag === "Failure") {
      report("Could not reload the note", result);
      return;
    }
    setDocument(result.value);
    reload(result.value);
  };

  const handleOverwrite = async () => {
    setBusy(true);
    const current = await readNote({ environmentId, input: { projectId, path } });
    if (current._tag === "Failure") {
      setBusy(false);
      report("Could not overwrite the note", current);
      return;
    }
    await overwrite(current.value.revision);
    setBusy(false);
  };

  const handleSaveCopy = async () => {
    setBusy(true);
    const copy = await createNote({
      environmentId,
      input: {
        projectId,
        folder: vaultFolderOf(path),
        title: vaultConflictCopyTitle(vaultNoteTitle(path), new Date()),
        text: editor.state.text,
      },
    });
    if (copy._tag === "Failure") {
      setBusy(false);
      report("Could not save a copy", copy);
      return;
    }
    // The copy holds the edit, so this note can go back to what the file says.
    const current = await readNote({ environmentId, input: { projectId, path } });
    setBusy(false);
    if (current._tag === "Success") {
      setDocument(current.value);
      reload(current.value);
    }
    openNote(copy.value.note.path);
  };

  const handleAskAgent = () => {
    const draftKey = createNewTaskDraft({ environmentId, projectId });
    setComposerDraftText(draftKey, `${serializeComposerFileLink(path)} `);
    navigation.navigate("NewTaskSheet", {
      screen: "NewTaskDraft",
      params: { draftId: draftKey, environmentId, projectId, title: project.title },
    });
  };

  const handleNewNote = () => {
    promptForVaultText({
      title: "New note",
      initialValue: "",
      confirmText: "Create",
      onConfirm: (title) => {
        if (title.trim().length === 0) return;
        void createNote({
          environmentId,
          input: { projectId, folder: vaultFolderOf(path), title: title.trim() },
        }).then((result) => {
          if (result._tag === "Failure") {
            report("Could not create the note", result);
            return;
          }
          openNote(result.value.note.path);
        });
      },
    });
  };

  const handleRename = () => {
    promptForVaultText({
      title: "Rename note",
      initialValue: vaultNoteTitle(path),
      confirmText: "Rename",
      onConfirm: (title) => {
        const newPath = vaultRenamedPath(path, title);
        if (newPath === null) {
          Alert.alert("Could not rename the note", "That name cannot be used for a note.");
          return;
        }
        if (newPath === path) return;
        void (async () => {
          // The file must hold the latest text before it moves.
          if (!(await flush())) {
            Alert.alert(
              "Could not rename the note",
              "The note has text that could not be saved. Resolve that first.",
            );
            return;
          }
          const result = await renameNote({ environmentId, input: { projectId, path, newPath } });
          if (result._tag === "Failure") {
            report("Could not rename the note", result);
            return;
          }
          navigation.setParams({ path: result.value.note.path });
        })();
      },
    });
  };

  const handleDelete = () => {
    confirmVaultRemoval({
      title: "Delete note?",
      message: `“${vaultNoteTitle(path).slice(0, TITLE_LIMIT)}” moves to the vault’s trash.`,
      confirmText: "Delete",
      onConfirm: () => {
        void (async () => {
          const result = await deleteNote({
            environmentId,
            input: { projectId, path, revision: document.revision },
          });
          if (result._tag === "Failure") {
            const failure = vaultFailure(result);
            Alert.alert(
              "Could not delete the note",
              failure.code === "conflict"
                ? "The note changed since it was opened. Reload it and delete again."
                : failure.message,
            );
            return;
          }
          // The file is gone: nothing unsaved is worth writing back to it.
          reload(document);
          if (navigation.canGoBack()) navigation.goBack();
        })();
      },
    });
  };

  // The header keeps its native items while the text changes, so it is given
  // one stable dispatcher instead of handlers that are new on every render.
  const commands = {
    back: () => navigation.goBack(),
    toggleMode: () => {
      if (mode === "edit") void flush();
      setMode(mode === "edit" ? "read" : "edit");
    },
    askAgent: handleAskAgent,
    newNote: handleNewNote,
    rename: handleRename,
    copyPath: () => copyTextWithHaptic(path),
    remove: handleDelete,
  } satisfies Record<VaultNoteCommand, () => void>;
  const commandsRef = useRef(commands);
  commandsRef.current = commands;
  const runCommand = useCallback((command: VaultNoteCommand) => commandsRef.current[command](), []);

  const saveLabel =
    editor.state.phase === "saving"
      ? "Saving…"
      : editor.state.phase === "conflict" || editor.state.phase === "failed"
        ? "Not saved"
        : dirty
          ? "Edited"
          : null;
  const folder = vaultFolderOf(path);
  const text =
    editor.state.text.length > VAULT_LIMITS.maximumNoteBytes
      ? editor.state.text.slice(0, VAULT_LIMITS.maximumNoteBytes)
      : editor.state.text;
  const backlinks = document.backlinks.slice(0, VAULT_LIMITS.maximumBacklinks);

  return (
    <View className="flex-1 bg-sheet">
      <VaultNoteHeader
        title={vaultNoteTitle(path).slice(0, TITLE_LIMIT)}
        subtitle={[saveLabel, folder.length > 0 ? folder : project.title]
          .filter((part) => part !== null)
          .join(" · ")}
        editing={mode === "edit"}
        canWrite={canWrite}
        onCommand={runCommand}
      />
      <MaterialScreenContent>
        <SaveStatus
          editor={editor}
          canWrite={canWrite}
          busy={busy}
          onOverwrite={() => void handleOverwrite()}
          onReload={() => void handleReload()}
          onSaveCopy={() => void handleSaveCopy()}
          onRetry={() => void flush()}
        />
        {props.loadError !== null ? (
          <View className="border-b border-border-subtle bg-subtle px-4 py-2">
            <Text accessibilityRole="alert" className="text-xs text-foreground-muted">
              Showing the note as it was last read: {props.loadError}
            </Text>
          </View>
        ) : null}
        {mode === "edit" && canWrite ? (
          <KeyboardAvoidingView automaticOffset behavior="padding" className="flex-1">
            <TextInput
              // Uncontrolled: the input owns its text while typing. A new key
              // mounts it again when the text was replaced from outside.
              key={editor.generation}
              accessibilityLabel="Note source"
              autoCapitalize="sentences"
              autoCorrect
              defaultValue={editor.state.text}
              maxLength={VAULT_LIMITS.maximumNoteBytes}
              multiline
              onChangeText={edit}
              scrollEnabled
              textAlignVertical="top"
              className="flex-1 px-4 py-3 font-mono text-base leading-relaxed text-foreground"
              style={{ paddingBottom: insets.bottom + 12 }}
            />
          </KeyboardAvoidingView>
        ) : (
          <ScrollView
            className="flex-1"
            contentInsetAdjustmentBehavior={Platform.OS === "ios" ? "automatic" : "never"}
            contentContainerStyle={{ paddingBottom: insets.bottom + 24 }}
          >
            <View className="mx-auto w-full" style={{ maxWidth: CONTENT_MAX_WIDTH }}>
              {text.trim().length === 0 ? (
                <Text className="px-4 py-6 text-sm text-foreground-muted">
                  This note is empty.{canWrite ? " Edit it to start writing." : ""}
                </Text>
              ) : (
                <View className="px-4 pt-4">
                  <VaultMarkdown
                    environmentId={environmentId}
                    vaultRoot={project.workspaceRoot}
                    notePath={path}
                    text={text}
                    links={document.links}
                    onOpenLink={handleOpenLink}
                  />
                </View>
              )}
              {indexed.tasks.length > 0 ? (
                <>
                  <SectionHeading>Tasks</SectionHeading>
                  {indexed.tasks.map((task) => (
                    <VaultTaskRow
                      key={vaultTaskKey(task)}
                      task={task}
                      pending={tasks.pending.has(vaultTaskKey(task))}
                      // A line read from another revision of the file may no
                      // longer be this task; it is enabled once the index catches up.
                      disabled={
                        !canWrite ||
                        dirty ||
                        editor.state.phase !== "idle" ||
                        task.revision !== document.revision
                      }
                      onToggle={(changed) => void tasks.toggle(changed)}
                    />
                  ))}
                </>
              ) : null}
              {backlinks.length > 0 ? (
                <>
                  <SectionHeading>Linked from</SectionHeading>
                  {backlinks.map((backlink) => (
                    <BacklinkRow
                      key={`${backlink.path}:${backlink.line}`}
                      backlink={backlink}
                      onPress={openNote}
                    />
                  ))}
                </>
              ) : null}
            </View>
          </ScrollView>
        )}
      </MaterialScreenContent>
    </View>
  );
}

/**
 * One vault note: rendered Markdown with its tasks and backlinks, and an Edit
 * mode that is the file's exact text. A vault is a project, so the note's
 * images and "Ask an agent" go through that project.
 */
export function VaultNoteRouteScreen(props: VaultNoteRouteScreenProps) {
  const navigation = useNavigation();
  const params = props.route.params;
  const environmentId = parseEnvironmentId(params.environmentId);
  const projectId = parseProjectId(params.projectId);
  const path =
    typeof params.path === "string" && isSafeVaultPath(params.path) && isVaultNotePath(params.path)
      ? params.path
      : null;
  const environment = useBaseRouteEnvironment("vault", environmentId);
  const supported = environment?.advertises === true;
  const vaults = useVaultProjects(supported ? environmentId : null);
  const project = vaults.find((vault) => vault.id === projectId) ?? null;
  const query = useEnvironmentQuery(
    environmentId !== null && project !== null && path !== null
      ? baseEnvironment.vault.document({ environmentId, input: { projectId: project.id, path } })
      : null,
  );

  if (environmentId !== null && project !== null && path !== null && query.data !== null) {
    return (
      <VaultNoteDocument
        key={JSON.stringify([environmentId, project.id, path])}
        environmentId={environmentId}
        project={project}
        path={path}
        loaded={query.data}
        loadError={query.error}
        onRefresh={query.refresh}
      />
    );
  }

  const unavailable =
    environment === null
      ? "This link does not name a saved environment."
      : !supported
        ? `${environment.label} does not offer a vault.`
        : project === null
          ? environment.connected
            ? `This project is not a vault on ${environment.label}.`
            : `${environment.label} is not connected, so its vaults are not known yet.`
          : path === null
            ? "This link does not name a note."
            : query.error !== null
              ? query.error
              : !environment.connected
                ? `${environment.label} is not connected, so the note cannot be loaded.`
                : null;
  return (
    <View className="flex-1 bg-sheet">
      <ScreenHeader
        title={path === null ? "Note" : vaultNoteTitle(path).slice(0, TITLE_LIMIT)}
        subtitle={project?.title}
        onBack={() => navigation.goBack()}
        hideBottomBorder
      />
      <View className="flex-1 items-center justify-center px-6">
        {unavailable === null ? (
          <ActivityIndicator size="small" />
        ) : (
          <EmptyState title="Note unavailable" detail={unavailable} />
        )}
      </View>
    </View>
  );
}
