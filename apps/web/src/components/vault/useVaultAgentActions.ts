import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts";
import { serializeComposerFileLink } from "@t3tools/shared/composerTrigger";
import { useCallback, useMemo } from "react";

import { toastManager } from "~/components/ui/toast";
import { useComposerDraftStore } from "~/composerDraftStore";
import { writeTextToClipboard } from "~/hooks/useCopyToClipboard";
import { useNewThreadHandler } from "~/hooks/useHandleNewThread";

/**
 * How a vault note reaches an agent. A vault is a project, so a note is a
 * workspace file and is named in a prompt the way the file browser names one:
 * by a file mention with its vault-relative path.
 */
export function useVaultAgentActions(
  environmentId: EnvironmentId,
  projectId: ProjectId,
): {
  /** Opens a new thread in the vault's project with the note mentioned in its composer. */
  readonly askAgent: (path: string) => Promise<void>;
  readonly copyMention: (path: string) => Promise<void>;
} {
  const newThread = useNewThreadHandler();

  const askAgent = useCallback(
    async (path: string) => {
      const session = await newThread(scopeProjectRef(environmentId, projectId)).then(
        (result) => result,
        () => null,
      );
      if (session === null) {
        toastManager.add({
          type: "error",
          title: "Could not start a thread",
          description: "The vault's project is not available right now.",
        });
        return;
      }
      const mention = serializeComposerFileLink(path);
      const store = useComposerDraftStore.getState();
      const prompt = store.getComposerDraft(session.draftId)?.prompt ?? "";
      // The draft may be one the user already started; their text stays, the mention is added once.
      if (prompt.includes(mention)) return;
      const separator = prompt.length === 0 || /\s$/.test(prompt) ? "" : " ";
      store.setPrompt(session.draftId, `${prompt}${separator}${mention} `);
    },
    [environmentId, newThread, projectId],
  );

  const copyMention = useCallback(async (path: string) => {
    try {
      await writeTextToClipboard(serializeComposerFileLink(path));
      toastManager.add({ type: "success", title: "Mention copied", description: path });
    } catch (error) {
      toastManager.add({
        type: "error",
        title: "Failed to copy mention",
        description: error instanceof Error ? error.message : "An error occurred.",
      });
    }
  }, []);

  return useMemo(() => ({ askAgent, copyMention }), [askAgent, copyMention]);
}
