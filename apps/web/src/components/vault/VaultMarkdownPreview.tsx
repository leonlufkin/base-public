import type { AssetResource, EnvironmentId, VaultLink } from "@t3tools/contracts";
import { vaultLineOfOffset } from "@t3tools/shared/vaultEditing";
import { resolveVaultRelativePath, type VaultLinkResolver } from "@t3tools/shared/vaultLinks";
import {
  parseVaultLinkFragment,
  planVaultMarkdown,
  renderVaultMarkdown,
  type VaultRenderLink,
} from "@t3tools/shared/vaultMarkdown";
import { vaultParentFolder } from "@t3tools/shared/vaultTree";
import {
  memo,
  useEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
} from "react";

import { useAssetUrls } from "~/assets/assetUrls";
import ChatMarkdown from "~/components/ChatMarkdown";
import { projectEnvironment } from "~/state/projects";
import { useAtomQueryRunner } from "~/state/use-atom-query-runner";
import { resolvePathLinkTarget } from "~/terminal-links";
import {
  pickWorkspaceBasenameMatch,
  WORKSPACE_BASENAME_LOOKUP_LIMIT,
} from "~/workspaceBasenameLookup";

/** Bare `![[image.png]]` names looked up in the vault per note. */
const MAXIMUM_ATTACHMENT_LOOKUPS = 24;

export interface VaultPreviewLinkTarget {
  /** The note the link resolves to; null when no note matches. */
  readonly path: string | null;
  /** What the link names, for offering to create it. */
  readonly target: string;
}

/**
 * Where the files named by bare `![[name]]` embeds are: Obsidian finds an
 * attachment anywhere in the vault by its file name, so the vault's file
 * index is asked for each name once. A name maps to null when nothing matches
 * and is absent while its lookup is still running.
 */
function useVaultAttachmentPaths(
  environmentId: EnvironmentId,
  root: string,
  names: ReadonlyArray<string>,
): ReadonlyMap<string, string | null> {
  const searchEntries = useAtomQueryRunner(projectEnvironment.searchEntries, {
    reportFailure: false,
  });
  const scope = `${environmentId}\n${root}`;
  const [found, setFound] = useState<{
    readonly scope: string;
    readonly paths: ReadonlyMap<string, string | null>;
  }>({ scope, paths: new Map() });
  const requested = useRef<{ scope: string; names: Set<string> }>({ scope, names: new Set() });
  const key = names.join("\n");

  useEffect(() => {
    if (requested.current.scope !== scope) requested.current = { scope, names: new Set() };
    const pending = key
      .split("\n")
      .filter((name) => name.length > 0 && name.length <= 256)
      .filter((name) => !requested.current.names.has(name))
      .slice(0, MAXIMUM_ATTACHMENT_LOOKUPS - requested.current.names.size);
    for (const name of pending) {
      requested.current.names.add(name);
      void searchEntries({
        environmentId,
        input: { cwd: root, query: name, limit: WORKSPACE_BASENAME_LOOKUP_LIMIT, kind: "file" },
      }).then((result) => {
        // An answer for a vault the page has since left is for nobody.
        if (requested.current.scope !== scope) return;
        const path =
          result._tag === "Success" ? pickWorkspaceBasenameMatch(name, result.value.entries) : null;
        setFound((current) => ({
          scope,
          paths: new Map(current.scope === scope ? current.paths : []).set(name, path),
        }));
      });
    }
  }, [environmentId, key, root, scope, searchEntries]);

  return found.scope === scope ? found.paths : EMPTY_ATTACHMENT_PATHS;
}

const EMPTY_ATTACHMENT_PATHS: ReadonlyMap<string, string | null> = new Map();

/**
 * A vault note rendered with the app's Markdown renderer. Wiki links and
 * links to other notes open inside the vault, and images stored in the vault
 * load through signed asset URLs like any other workspace file.
 */
export const VaultMarkdownPreview = memo(function VaultMarkdownPreview(props: {
  readonly environmentId: EnvironmentId;
  /** Absolute path of the vault on the environment's host. */
  readonly root: string;
  readonly notePath: string;
  readonly text: string;
  /** The saved note's links as the environment resolved them; they win over local resolution. */
  readonly links: ReadonlyArray<VaultLink>;
  readonly resolver: VaultLinkResolver;
  readonly onOpenLink: (link: VaultPreviewLinkTarget) => void;
  /** Ticks or unticks the task on a one-based line; absent when the note cannot be changed. */
  readonly onToggleTask: ((line: number, completed: boolean) => void) | undefined;
}) {
  const { environmentId, root, notePath, text, links, resolver, onOpenLink, onToggleTask } = props;
  const plan = useMemo(() => planVaultMarkdown(text), [text]);

  const bareEmbedNames = useMemo(
    () => [
      ...new Set(
        plan.images
          .filter((image) => image.kind === "embed" && !image.destination.includes("/"))
          .map((image) => image.destination),
      ),
    ],
    [plan],
  );
  const attachmentPaths = useVaultAttachmentPaths(environmentId, root, bareEmbedNames);

  const { resources, resourceOfImage } = useMemo(() => {
    const list: Array<AssetResource> = [];
    const indexes = plan.images.map((image) => {
      const path =
        image.kind === "markdown"
          ? resolveVaultRelativePath(image.destination, notePath)
          : image.destination.includes("/")
            ? resolveVaultRelativePath(image.destination, "")
            : (attachmentPaths.get(image.destination) ?? null);
      if (path === null || path.length > 1024) return null;
      list.push({ _tag: "draft-workspace-file", cwd: root, path });
      return list.length - 1;
    });
    return { resources: list, resourceOfImage: indexes };
  }, [attachmentPaths, notePath, plan, root]);
  const urls = useAssetUrls(environmentId, resources);

  const rendered = useMemo(
    () =>
      renderVaultMarkdown(plan, (image) => {
        const resource = resourceOfImage[image];
        return resource === null || resource === undefined ? null : (urls[resource] ?? null);
      }),
    [plan, resourceOfImage, urls],
  );

  const resolveLink = (link: VaultRenderLink): VaultPreviewLinkTarget => {
    // The environment resolved the saved note's links; text typed since is resolved here.
    const known = links.find((candidate) => candidate.target === link.target);
    return {
      path: known?.path ?? resolver.resolve(link.target, notePath),
      target: link.target,
    };
  };

  /** Takes over a click on a rewritten note link before the renderer treats it as a page anchor. */
  const interceptLink = (event: ReactMouseEvent<HTMLDivElement>) => {
    if (!(event.target instanceof Element)) return;
    const anchor = event.target.closest("a[href]");
    const index = parseVaultLinkFragment(anchor?.getAttribute("href"));
    const link = index === null ? undefined : plan.links[index];
    if (link === undefined) return;
    event.preventDefault();
    event.stopPropagation();
    if (event.button === 0) onOpenLink(resolveLink(link));
  };

  const lastSeparator = notePath.lastIndexOf("/");
  return (
    <div className="contents" onClickCapture={interceptLink} onAuxClickCapture={interceptLink}>
      <ChatMarkdown
        text={rendered}
        cwd={root}
        environmentId={environmentId}
        imageBaseDir={
          lastSeparator < 0 ? root : resolvePathLinkTarget(vaultParentFolder(notePath), root)
        }
        className="mx-auto max-w-3xl px-6 py-5"
        // Obsidian's reading view breaks a line where the note does.
        lineBreaks
        onTaskListChange={
          onToggleTask === undefined
            ? undefined
            : ({ markerOffset, checked }) =>
                // Rewriting never moves a line, so the rendered line is the note's line.
                onToggleTask(vaultLineOfOffset(rendered, markerOffset), checked)
        }
      />
    </div>
  );
});
