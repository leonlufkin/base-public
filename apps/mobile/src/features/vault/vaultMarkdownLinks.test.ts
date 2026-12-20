import type { VaultLink } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  resolveVaultImage,
  resolveVaultLinkPress,
  rewriteVaultMarkdown,
} from "./vaultMarkdownLinks";

const links: ReadonlyArray<VaultLink> = [
  { target: "Free Energy", path: "ideas/Free Energy.md", line: 1 },
  { target: "Plan#Next steps", path: "work/Plan (2026).md", line: 2 },
  { target: "Missing", path: null, line: 3 },
  { target: "notes/other.md", path: "notes/other.md", line: 4 },
  { target: "Escape", path: "../outside.md", line: 5 },
];

function rewrite(text: string, notePath = "ideas/today.md") {
  return rewriteVaultMarkdown({ text, notePath, links });
}

describe("rewriteVaultMarkdown", () => {
  it("turns a resolved wiki link into a link to its note", () => {
    const result = rewrite("See [[Free Energy]] first.");
    expect(result.markdown).toBe("See [Free Energy.md](./ideas/Free%20Energy.md) first.");
    expect(result.noteLinks.get("./ideas/Free%20Energy.md")).toBe("ideas/Free Energy.md");
  });

  it("uses an alias as the label and keeps parentheses out of the destination", () => {
    const result = rewrite("[[Plan#Next steps|the plan]]");
    expect(result.markdown).toBe("[the plan](./work/Plan%20%282026%29.md)");
    expect(result.noteLinks.get("./work/Plan%20%282026%29.md")).toBe("work/Plan (2026).md");
  });

  it("leaves an unresolved link as its text", () => {
    expect(rewrite("[[Missing]] and [[Nowhere|label]]").markdown).toBe("Missing and label");
  });

  it("does not link to a path outside the vault", () => {
    const result = rewrite("[[Escape]]");
    expect(result.markdown).toBe("Escape");
    expect(result.noteLinks.size).toBe(0);
  });

  it("turns an image embed into an image, tried beside the note and from the root", () => {
    const result = rewrite("![[diagram.png|300]]");
    expect(result.markdown).toBe("![diagram.png](./ideas/diagram.png)");
    expect(result.imageEmbeds.get("./ideas/diagram.png")).toEqual([
      "ideas/diagram.png",
      "diagram.png",
    ]);
  });

  it("turns a note embed into a link", () => {
    expect(rewrite("![[Free Energy]]").markdown).toBe("[Free Energy.md](./ideas/Free%20Energy.md)");
  });

  it("leaves code spans and fenced blocks exactly as written", () => {
    const text = [
      "`[[Free Energy]]` then [[Free Energy]]",
      "```",
      "[[Free Energy]]",
      "```",
      "~~~md",
      "[[Free Energy]]",
      "~~~",
    ].join("\n");
    expect(rewrite(text).markdown).toBe(
      [
        "`[[Free Energy]]` then [Free Energy.md](./ideas/Free%20Energy.md)",
        "```",
        "[[Free Energy]]",
        "```",
        "~~~md",
        "[[Free Energy]]",
        "~~~",
      ].join("\n"),
    );
  });

  it("keeps malformed brackets as text", () => {
    for (const text of ["[[unclosed", "[[]]", "[[ | ]]", "[[a[[b]]", `[[${"x".repeat(400)}]]`]) {
      const rewritten = rewrite(text).markdown;
      expect(rewritten).not.toContain("](");
    }
    expect(rewrite("[[unclosed").markdown).toBe("[[unclosed");
  });

  it("stays linear on hostile input", () => {
    const text = "[[".repeat(50_000);
    const started = Date.now();
    expect(rewrite(text).markdown).toBe(text);
    expect(Date.now() - started).toBeLessThan(2_000);
  });
});

describe("resolveVaultLinkPress", () => {
  const notePath = "ideas/today.md";
  const press = (href: string, text = "") =>
    resolveVaultLinkPress({ href, notePath, rewritten: rewrite(text), links });

  it("opens the note a rewritten wiki link names, as written or decoded", () => {
    const text = "[[Free Energy]]";
    expect(press("./ideas/Free%20Energy.md", text)).toEqual({
      kind: "note",
      path: "ideas/Free Energy.md",
    });
    expect(press("./ideas/Free Energy.md", text)).toEqual({
      kind: "note",
      path: "ideas/Free Energy.md",
    });
  });

  it("prefers the environment's resolution of a Markdown link", () => {
    expect(press("notes/other.md")).toEqual({ kind: "note", path: "notes/other.md" });
  });

  it("resolves an unlisted relative link against the note", () => {
    expect(press("sibling.md#heading")).toEqual({ kind: "note", path: "ideas/sibling.md" });
    expect(press("../paper.pdf")).toEqual({ kind: "file", path: "paper.pdf" });
  });

  it("opens web links outside and refuses other schemes", () => {
    expect(press("https://example.com/a")).toEqual({
      kind: "external",
      url: "https://example.com/a",
    });
    expect(press("javascript:alert(1)")).toEqual({ kind: "none" });
    expect(press("file:///etc/passwd")).toEqual({ kind: "none" });
  });

  it("goes nowhere for anchors and paths outside the vault", () => {
    expect(press("#heading")).toEqual({ kind: "none" });
    expect(press("../../etc/passwd")).toEqual({ kind: "none" });
  });
});

describe("resolveVaultImage", () => {
  const notePath = "ideas/today.md";

  it("finds an embed's candidates and resolves a relative image", () => {
    const rewritten = rewrite("![[diagram.png]]");
    expect(resolveVaultImage({ href: "./ideas/diagram.png", notePath, rewritten })).toEqual({
      kind: "vault",
      candidates: ["ideas/diagram.png", "diagram.png"],
    });
    expect(resolveVaultImage({ href: "img/a%20b.png?raw=1", notePath, rewritten })).toEqual({
      kind: "vault",
      candidates: ["ideas/img/a b.png"],
    });
  });

  it("leaves web images to the renderer and refuses everything else", () => {
    const rewritten = rewrite("");
    expect(resolveVaultImage({ href: "https://example.com/x.png", notePath, rewritten })).toEqual({
      kind: "remote",
    });
    expect(resolveVaultImage({ href: "file:///etc/passwd", notePath, rewritten })).toEqual({
      kind: "none",
    });
    expect(resolveVaultImage({ href: "../../x.png", notePath, rewritten })).toEqual({
      kind: "none",
    });
  });
});
