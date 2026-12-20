import { EnvironmentId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  NOTES_HANDOFF_SESSION_LIMIT,
  notesConnectionNotice,
  notesHandoffDirectories,
  notesHandoffSessions,
} from "./notesHandoff";

const mini = EnvironmentId.make("mini");
const laptop = EnvironmentId.make("laptop");

function thread(id: string, updatedAt: string, overrides: object = {}) {
  return { environmentId: mini, id, title: id, updatedAt, archivedAt: null, ...overrides };
}

describe("notesHandoffSessions", () => {
  it("lists the environment's unarchived threads, most recent first", () => {
    expect(
      notesHandoffSessions(
        [
          thread("old", "2026-11-01T00:00:00.000Z"),
          thread("new", "2026-11-20T00:00:00.000Z"),
          thread("archived", "2026-11-22T00:00:00.000Z", { archivedAt: "2026-11-22T01:00:00Z" }),
          thread("elsewhere", "2026-11-23T00:00:00.000Z", { environmentId: laptop }),
          thread("unnamed", "2026-11-10T00:00:00.000Z", { title: "   " }),
        ],
        mini,
      ),
    ).toEqual([
      { id: "new", name: "new" },
      { id: "unnamed", name: "Untitled thread" },
      { id: "old", name: "old" },
    ]);
  });

  it("is bounded, keeping the most recent", () => {
    const threads = Array.from({ length: NOTES_HANDOFF_SESSION_LIMIT + 50 }, (_, index) =>
      thread(`t${index}`, new Date(Date.UTC(2026, 0, 1) + index * 60_000).toISOString()),
    );
    const sessions = notesHandoffSessions(threads, mini);
    expect(sessions).toHaveLength(NOTES_HANDOFF_SESSION_LIMIT);
    expect(sessions[0]?.id).toBe(`t${NOTES_HANDOFF_SESSION_LIMIT + 49}`);
  });

  it("does not reorder the list it was given", () => {
    const threads = [
      thread("a", "2026-11-01T00:00:00.000Z"),
      thread("b", "2026-11-20T00:00:00.000Z"),
    ];
    notesHandoffSessions(threads, mini);
    expect(threads.map((entry) => entry.id)).toEqual(["a", "b"]);
  });
});

describe("notesHandoffDirectories", () => {
  it("lists each workspace root of the environment once, most recent first", () => {
    expect(
      notesHandoffDirectories(
        [
          { environmentId: mini, workspaceRoot: "/srv/old", updatedAt: "2026-01-01T00:00:00Z" },
          { environmentId: mini, workspaceRoot: "/srv/vault", updatedAt: "2026-11-01T00:00:00Z" },
          { environmentId: mini, workspaceRoot: "/srv/vault", updatedAt: "2026-06-01T00:00:00Z" },
          { environmentId: laptop, workspaceRoot: "/home/x", updatedAt: "2026-11-23T00:00:00Z" },
          { environmentId: mini, workspaceRoot: "  ", updatedAt: "2026-11-23T00:00:00Z" },
        ],
        mini,
      ),
    ).toEqual(["/srv/vault", "/srv/old"]);
  });
});

describe("notesConnectionNotice", () => {
  const ready = { environmentLabel: "Mini", connected: true, canWrite: true, grantError: null };

  it("says nothing while notes can sync", () => {
    expect(notesConnectionNotice(ready)).toBeNull();
  });

  it("names the reason notes are not syncing", () => {
    expect(notesConnectionNotice({ ...ready, environmentLabel: null })).toContain(
      "No connected environment stores notes",
    );
    expect(notesConnectionNotice({ ...ready, connected: false })).toContain("is not connected");
    expect(notesConnectionNotice({ ...ready, canWrite: false })).toContain("cannot write files");
    expect(notesConnectionNotice({ ...ready, grantError: "boom" })).toContain("Could not reach");
  });

  it("never repeats a server error, which could carry a grant URL", () => {
    expect(
      notesConnectionNotice({ ...ready, grantError: "GET /notes-grant/secret failed" }),
    ).not.toContain("secret");
  });
});
