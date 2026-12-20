import { describe, expect, it } from "vite-plus/test";

import { computeRemoteDraftPatch } from "./workspaceSync";

describe("computeRemoteDraftPatch", () => {
  it("skips our own echoed draft update so active typing is never overwritten", () => {
    const updates = computeRemoteDraftPatch({
      prevRemoteDrafts: {},
      nextRemoteDrafts: { "env-1:thread-1": "hello " },
      lastSentDrafts: { "env-1:thread-1": "hello " },
    });

    expect(updates).toEqual([]);
  });

  it("skips an older in-flight self-echo even after a newer draft flush was sent", () => {
    const updates = computeRemoteDraftPatch({
      prevRemoteDrafts: {},
      nextRemoteDrafts: { "env-1:thread-1": "hello" },
      lastSentDrafts: { "env-1:thread-1": "hello world" },
      pendingSentValues: new Map([
        ["env-1:thread-1", new Set<string | null>(["hello", "hello world"])],
      ]),
    });

    expect(updates).toEqual([]);
  });

  it("skips our own echoed draft clear after sending or clearing locally", () => {
    const updates = computeRemoteDraftPatch({
      prevRemoteDrafts: { "env-1:thread-1": "old prompt" },
      nextRemoteDrafts: {},
      lastSentDrafts: {},
    });

    expect(updates).toEqual([]);
  });

  it("applies genuine external draft edits from MCP or another client", () => {
    const updates = computeRemoteDraftPatch({
      prevRemoteDrafts: { "env-1:thread-1": "old prompt" },
      nextRemoteDrafts: {
        "env-1:thread-1": "updated remotely",
        "env-1:thread-2": "brand new remote draft",
      },
      lastSentDrafts: { "env-1:thread-1": "old prompt" },
    });

    expect(updates).toEqual([
      { scopeKey: "env-1:thread-1", prompt: "updated remotely" },
      { scopeKey: "env-1:thread-2", prompt: "brand new remote draft" },
    ]);
  });

  it("applies genuine external draft deletions from MCP or another client", () => {
    const updates = computeRemoteDraftPatch({
      prevRemoteDrafts: { "env-1:thread-1": "old prompt" },
      nextRemoteDrafts: {},
      lastSentDrafts: { "env-1:thread-1": "old prompt" },
    });

    expect(updates).toEqual([{ scopeKey: "env-1:thread-1", prompt: "" }]);
  });
});
