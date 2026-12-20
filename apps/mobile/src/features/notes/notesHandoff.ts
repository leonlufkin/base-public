import type { EnvironmentId } from "@t3tools/contracts";

/** The handoff sheet lists recent work; the full history stays in the Agents section. */
export const NOTES_HANDOFF_SESSION_LIMIT = 200;
export const NOTES_HANDOFF_DIRECTORY_LIMIT = 200;
const SESSION_NAME_LIMIT = 200;
const DIRECTORY_LENGTH_LIMIT = 1024;

interface HandoffThread {
  readonly environmentId: EnvironmentId;
  readonly id: string;
  readonly title: string;
  readonly updatedAt: string;
  readonly archivedAt: string | null;
}

interface HandoffProject {
  readonly environmentId: EnvironmentId;
  readonly workspaceRoot: string;
  readonly updatedAt: string;
}

/** Newest first; ISO timestamps order as strings. */
function byUpdatedDescending(
  left: { readonly updatedAt: string },
  right: { readonly updatedAt: string },
): number {
  return left.updatedAt < right.updatedAt ? 1 : left.updatedAt > right.updatedAt ? -1 : 0;
}

/**
 * Threads the native notes editor offers as handoff targets: the
 * environment's unarchived threads, most recently active first.
 */
export function notesHandoffSessions(
  threads: ReadonlyArray<HandoffThread>,
  environmentId: EnvironmentId,
): ReadonlyArray<{ readonly id: string; readonly name: string }> {
  return threads
    .filter((thread) => thread.environmentId === environmentId && thread.archivedAt === null)
    .sort(byUpdatedDescending)
    .slice(0, NOTES_HANDOFF_SESSION_LIMIT)
    .map((thread) => ({
      id: thread.id,
      name: thread.title.trim().slice(0, SESSION_NAME_LIMIT) || "Untitled thread",
    }));
}

/**
 * Directories a handoff can start a new thread in: the workspace roots of the
 * environment's projects, most recently changed first, each once.
 */
export function notesHandoffDirectories(
  projects: ReadonlyArray<HandoffProject>,
  environmentId: EnvironmentId,
): ReadonlyArray<string> {
  const directories = new Set<string>();
  for (const project of projects
    .filter((candidate) => candidate.environmentId === environmentId)
    .sort(byUpdatedDescending)) {
    const root = project.workspaceRoot.trim();
    if (root.length === 0 || root.length > DIRECTORY_LENGTH_LIMIT) continue;
    directories.add(root);
    if (directories.size === NOTES_HANDOFF_DIRECTORY_LIMIT) break;
  }
  return [...directories];
}

/** Why the native editor has no environment to sync with, in the words the section shows. */
export function notesConnectionNotice(input: {
  readonly environmentLabel: string | null;
  readonly connected: boolean;
  readonly canWrite: boolean;
  readonly grantError: string | null;
}): string | null {
  if (input.environmentLabel === null) {
    return "No connected environment stores notes. Notes stay on this device until one does.";
  }
  if (!input.connected) {
    return `${input.environmentLabel} is not connected. Notes stay on this device and sync when it returns.`;
  }
  if (!input.canWrite) {
    return `This connection to ${input.environmentLabel} cannot write files, so notes are not synced. Pair again with file access to sync.`;
  }
  if (input.grantError !== null) {
    return `Could not reach notes on ${input.environmentLabel}. Notes stay on this device until it answers.`;
  }
  return null;
}
