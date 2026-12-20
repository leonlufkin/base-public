import type { VaultDocument } from "@t3tools/contracts";
import { vaultTasksInText } from "@t3tools/shared/vaultEditing";
import { parseVaultWikiLinkBody, vaultWikiLinkLabel } from "@t3tools/shared/vaultLinks";
import { vaultNoteTitle } from "@t3tools/shared/vaultTree";
import { useMemo, useState, type ReactNode } from "react";

import { Button } from "~/components/ui/button";
import { Checkbox } from "~/components/ui/checkbox";
import { CollapsibleSectionHeader } from "~/components/ui/collapsible-section-header";
import { ScrollArea } from "~/components/ui/scroll-area";

/** Rows shown per section; the rest are counted, not rendered. */
const MAXIMUM_ROWS = 200;
const MAXIMUM_EXCERPT_CHARACTERS = 240;

function InspectorSection(props: {
  readonly title: string;
  readonly count: number;
  readonly empty: string;
  readonly children: ReactNode;
}) {
  const [expanded, setExpanded] = useState(true);
  return (
    <section className="flex flex-col gap-1">
      <CollapsibleSectionHeader
        expanded={expanded}
        onClick={() => setExpanded((current) => !current)}
        accessory={<span className="text-xs text-muted-foreground">{props.count}</span>}
      >
        {props.title}
      </CollapsibleSectionHeader>
      {!expanded ? null : props.count === 0 ? (
        <p className="px-2 text-xs text-muted-foreground">{props.empty}</p>
      ) : (
        <ul className="flex flex-col gap-0.5">
          {props.children}
          {props.count > MAXIMUM_ROWS ? (
            <li className="px-2 py-1 text-xs text-muted-foreground">
              {props.count - MAXIMUM_ROWS} more not shown
            </li>
          ) : null}
        </ul>
      )}
    </section>
  );
}

/** One clickable inspector row: a title line and an optional line of detail. */
function InspectorRowButton(props: {
  readonly title: string;
  readonly detail?: string | undefined;
  readonly meta?: string | undefined;
  readonly onClick: () => void;
}) {
  return (
    <button
      type="button"
      className="flex w-full min-w-0 cursor-pointer flex-col gap-0.5 rounded-md px-2 py-1 text-left outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring"
      onClick={props.onClick}
    >
      <span className="flex min-w-0 items-baseline gap-2">
        <span className="min-w-0 flex-1 truncate text-sm text-foreground">{props.title}</span>
        {props.meta === undefined ? null : (
          <span className="shrink-0 text-xs text-muted-foreground">{props.meta}</span>
        )}
      </span>
      {props.detail === undefined || props.detail.length === 0 ? null : (
        <span className="line-clamp-2 text-xs text-muted-foreground">
          {props.detail.slice(0, MAXIMUM_EXCERPT_CHARACTERS)}
        </span>
      )}
    </button>
  );
}

/**
 * What surrounds the open note: the notes that link to it, the notes it links
 * to, and its tasks. Links and backlinks are those of the saved file; tasks
 * follow the text as it is typed.
 */
export function VaultInspectorPane(props: {
  readonly document: VaultDocument | null;
  /** The note's text as it is in the editor now. */
  readonly text: string;
  readonly canWrite: boolean;
  /** Line of the task being changed, which shows as busy. */
  readonly pendingTaskLine: number | null;
  readonly onOpenNote: (path: string, line?: number) => void;
  readonly onRevealLine: (line: number) => void;
  readonly onCreateNote: (target: string) => void;
  readonly onToggleTask: (line: number, completed: boolean) => void;
}) {
  const { document, text } = props;
  const tasks = useMemo(() => vaultTasksInText(text, MAXIMUM_ROWS + 1), [text]);
  const backlinks = document?.backlinks ?? [];
  const links = useMemo(() => {
    // A note often links the same target many times; one row per target, at its first line.
    const seen = new Set<string>();
    return (document?.links ?? []).filter((link) => {
      const key = link.path ?? `?${link.target}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }, [document]);

  return (
    <ScrollArea className="min-h-0 flex-1" scrollFade>
      <div className="flex flex-col gap-4 p-3">
        <InspectorSection
          title="Backlinks"
          count={backlinks.length}
          empty="No other note links here."
        >
          {backlinks.slice(0, MAXIMUM_ROWS).map((backlink) => (
            <li key={`${backlink.path}:${backlink.line}`}>
              <InspectorRowButton
                title={backlink.title}
                meta={`line ${backlink.line}`}
                detail={backlink.excerpt}
                onClick={() => props.onOpenNote(backlink.path, backlink.line)}
              />
            </li>
          ))}
        </InspectorSection>

        <InspectorSection title="Links" count={links.length} empty="This note links nowhere yet.">
          {links.slice(0, MAXIMUM_ROWS).map((link) => {
            const label = vaultWikiLinkLabel(parseVaultWikiLinkBody(link.target));
            const path = link.path;
            return path === null ? (
              <li
                key={`?${link.target}`}
                className="flex min-w-0 items-center gap-2 rounded-md px-2 py-1"
              >
                <span className="min-w-0 flex-1 truncate text-sm text-muted-foreground">
                  {label}
                </span>
                {props.canWrite ? (
                  <Button
                    size="xs"
                    variant="outline"
                    onClick={() => props.onCreateNote(link.target)}
                  >
                    Create
                  </Button>
                ) : (
                  <span className="shrink-0 text-xs text-muted-foreground">No such note</span>
                )}
              </li>
            ) : (
              <li key={path}>
                <InspectorRowButton
                  title={vaultNoteTitle(path)}
                  meta={`line ${link.line}`}
                  onClick={() => props.onOpenNote(path)}
                />
              </li>
            );
          })}
        </InspectorSection>

        <InspectorSection title="Tasks" count={tasks.length} empty="No tasks in this note.">
          {tasks.slice(0, MAXIMUM_ROWS).map((task) => (
            <li key={task.line} className="flex min-w-0 items-start gap-2 rounded-md px-2 py-1">
              <Checkbox
                className="mt-0.5"
                aria-label={task.completed ? "Mark as not done" : "Mark as done"}
                checked={task.completed}
                disabled={!props.canWrite || props.pendingTaskLine !== null}
                onCheckedChange={(checked) => props.onToggleTask(task.line, checked === true)}
              />
              <button
                type="button"
                className="min-w-0 flex-1 cursor-pointer rounded-sm text-left text-sm text-foreground outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring data-[done=true]:text-muted-foreground data-[done=true]:line-through"
                data-done={task.completed}
                onClick={() => props.onRevealLine(task.line)}
              >
                {task.text.length === 0
                  ? "Untitled task"
                  : task.text.slice(0, MAXIMUM_EXCERPT_CHARACTERS)}
              </button>
            </li>
          ))}
        </InspectorSection>
      </div>
    </ScrollArea>
  );
}
