import { describe, expect, it } from "vite-plus/test";

import { collapseVaultDiff, diffVaultText, VAULT_DIFF_LIMITS } from "./vaultDiff.ts";

const summary = (left: string, right: string) =>
  diffVaultText(left, right).rows.map((row) => {
    const mark = { same: " ", changed: "~", removed: "-", added: "+" }[row.kind];
    return `${mark} ${row.leftLine ?? "."}:${row.left ?? ""} | ${row.rightLine ?? "."}:${row.right ?? ""}`;
  });

describe("diffVaultText", () => {
  it("pairs unchanged lines and sets replaced lines side by side", () => {
    expect(summary("a\nb\nc\nd", "a\nB\nc\nd")).toEqual([
      "  1:a | 1:a",
      "~ 2:b | 2:B",
      "  3:c | 3:c",
      "  4:d | 4:d",
    ]);
  });

  it("shows lines only one side has", () => {
    expect(summary("a\nb\nc", "a\nc")).toEqual(["  1:a | 1:a", "- 2:b | .:", "  3:c | 2:c"]);
    expect(summary("a\nc", "a\nb\nx\nc")).toEqual([
      "  1:a | 1:a",
      "+ .: | 2:b",
      "+ .: | 3:x",
      "  2:c | 4:c",
    ]);
  });

  it("aligns around a line both sides kept in the middle of a rewrite", () => {
    expect(summary("one\nkeep\ntwo", "ONE\nextra\nkeep\nTWO")).toEqual([
      "~ 1:one | 1:ONE",
      "+ .: | 2:extra",
      "  2:keep | 3:keep",
      "~ 3:two | 4:TWO",
    ]);
  });

  it("reports identical and empty texts without differences", () => {
    expect(diffVaultText("same\ntext", "same\ntext").rows.every((row) => row.kind === "same")).toBe(
      true,
    );
    expect(summary("", "")).toEqual(["  1: | 1:"]);
  });

  it("stops aligning past its bound but still shows both sides in full", () => {
    const lines = Math.ceil(Math.sqrt(VAULT_DIFF_LIMITS.maximumCells)) + 1;
    const left = Array.from({ length: lines }, (_, index) => `l${index}`).join("\n");
    const right = Array.from({ length: lines }, (_, index) => `r${index}`).join("\n");
    const diff = diffVaultText(`head\n${left}\ntail`, `head\n${right}\ntail`);
    expect(diff.aligned).toBe(false);
    expect(diff.rows).toHaveLength(lines + 2);
    expect(diff.rows[0]?.kind).toBe("same");
    expect(diff.rows[1]).toMatchObject({ kind: "changed", left: "l0", right: "r0" });
    expect(diff.rows.at(-1)).toMatchObject({ kind: "same", left: "tail" });
  });
});

describe("collapseVaultDiff", () => {
  const left = Array.from({ length: 30 }, (_, index) => `line ${index + 1}`);
  const right = left.map((line, index) => (index === 14 ? "changed" : line));
  const diff = diffVaultText(left.join("\n"), right.join("\n"));

  it("keeps the differences with context and counts the unchanged runs between", () => {
    const { sections, truncated } = collapseVaultDiff(diff, 2, 100);
    expect(truncated).toBe(false);
    expect(
      sections.map((section) =>
        section.kind === "unchanged" ? section.count : section.rows.map((row) => row.leftLine),
      ),
    ).toEqual([12, [13, 14, 15, 16, 17], 13]);
  });

  it("stops at the row bound and says so", () => {
    const { sections, truncated } = collapseVaultDiff(diff, 2, 3);
    expect(truncated).toBe(true);
    expect(sections.at(-1)).toMatchObject({ kind: "rows" });
    expect(
      sections.flatMap((section) => (section.kind === "rows" ? section.rows : [])),
    ).toHaveLength(3);
  });
});
