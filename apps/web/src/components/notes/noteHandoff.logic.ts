import type { NoteHandoff, NotesHandoffResult } from "@t3tools/contracts";
import { NOTE_LIMITS } from "@t3tools/contracts";

export type NoteHandoffAttempt =
  /** The environment recorded the handoff; its `state` says whether the agent was reached. */
  | { readonly type: "recorded"; readonly handoff: NoteHandoff }
  | { readonly type: "refused"; readonly message: string };

/**
 * Hands a note revision to an agent, recovering once from each thing the
 * environment can refuse it for: blobs it lacks are supplied, and a revision
 * it does not hold is settled by saving and taking its version. `supplyMissing`
 * and `reconcile` resolve with the revision to hand off afterwards, or null
 * when they could not help.
 */
export async function sendNoteHandoff(input: {
  readonly revision: number;
  readonly send: (revision: number) => Promise<NotesHandoffResult>;
  readonly supplyMissing: (missing: ReadonlyArray<string>) => Promise<number | null>;
  readonly reconcile: () => Promise<number | null>;
}): Promise<NoteHandoffAttempt> {
  let revision = input.revision;
  let suppliedBlobs = false;
  let reconciled = false;
  for (;;) {
    const result = await input.send(revision);
    if (result.status === "recorded") return { type: "recorded", handoff: result.handoff };
    if (result.status === "missing_blobs") {
      const next = suppliedBlobs ? null : await input.supplyMissing(result.missing);
      suppliedBlobs = true;
      if (next === null) {
        return {
          type: "refused",
          message:
            "The environment is missing part of this note and this device cannot supply it. Open the note on the device that wrote it so it can finish uploading.",
        };
      }
      revision = next;
      continue;
    }
    const next = reconciled ? null : await input.reconcile();
    reconciled = true;
    if (next === null) {
      return {
        type: "refused",
        message:
          "The note changed on the environment and could not be brought up to date. Try again once it has saved.",
      };
    }
    revision = next;
  }
}

/** Why an instruction cannot be sent, or null when it can. */
export function handoffInstructionProblem(instruction: string): string | null {
  if (instruction.trim().length === 0) return "Say what the agent should do with the note.";
  return new TextEncoder().encode(instruction).byteLength > NOTE_LIMITS.maximumInstructionBytes
    ? `The instruction can be at most ${Math.floor(NOTE_LIMITS.maximumInstructionBytes / 1024)} KB.`
    : null;
}

/** Threads whose title or project contains every word of `query`, most recently updated first. */
export function filterHandoffThreads<
  T extends { readonly title: string; readonly updatedAt: string; readonly projectTitle: string },
>(threads: ReadonlyArray<T>, query: string, limit: number): ReadonlyArray<T> {
  const words = query.toLocaleLowerCase().split(/\s+/).filter(Boolean);
  return threads
    .filter((thread) => {
      const haystack = `${thread.title}\n${thread.projectTitle}`.toLocaleLowerCase();
      return words.every((word) => haystack.includes(word));
    })
    .toSorted((left, right) =>
      left.updatedAt < right.updatedAt ? 1 : left.updatedAt > right.updatedAt ? -1 : 0,
    )
    .slice(0, limit);
}
