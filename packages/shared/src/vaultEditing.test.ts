import { describe, expect, it } from "vite-plus/test";

import {
  continueVaultList,
  indentVaultSelection,
  normalizeVaultLineEndings,
  restoreVaultLineEndings,
  vaultLineOfHeading,
  vaultLineOfOffset,
  vaultOffsetOfLine,
  vaultTasksInText,
} from "./vaultEditing.ts";

/** Runs an edit on text whose selection is marked with `|` (one for a cursor, two for a range). */
const marked = (source: string) => {
  const start = source.indexOf("|");
  const end = source.lastIndexOf("|");
  const text = source.replaceAll("|", "");
  return { text, start, end: end === start ? start : end - 1 };
};
const show = (edit: { text: string; selectionStart: number; selectionEnd: number } | null) => {
  if (edit === null) return null;
  const { text, selectionStart, selectionEnd } = edit;
  return selectionStart === selectionEnd
    ? `${text.slice(0, selectionStart)}|${text.slice(selectionStart)}`
    : `${text.slice(0, selectionStart)}|${text.slice(selectionStart, selectionEnd)}|${text.slice(selectionEnd)}`;
};
const enter = (source: string) => {
  const { text, start, end } = marked(source);
  return show(continueVaultList(text, start, end));
};
const tab = (source: string, direction: "indent" | "outdent" = "indent") => {
  const { text, start, end } = marked(source);
  return show(indentVaultSelection(text, start, end, direction));
};

describe("continueVaultList", () => {
  it("starts the next bullet, number, task and quote", () => {
    expect(enter("- one|")).toBe("- one\n- |");
    expect(enter("  * one|")).toBe("  * one\n  * |");
    expect(enter("9. nine|")).toBe("9. nine\n10. |");
    expect(enter("1) one|")).toBe("1) one\n2) |");
    expect(enter("- [x] done|")).toBe("- [x] done\n- [ ] |");
    expect(enter("> quoted|")).toBe("> quoted\n> |");
    expect(enter("> - nested|")).toBe("> - nested\n> - |");
  });

  it("splits an item at the cursor and replaces a selection inside it", () => {
    expect(enter("- one| two\nnext")).toBe("- one\n- | two\nnext");
    expect(enter("- on|e t|wo")).toBe("- on\n- |wo");
  });

  it("ends the list on an empty item", () => {
    expect(enter("- one\n- |\nafter")).toBe("- one\n|\nafter");
    expect(enter("- [ ] |")).toBe("|");
    expect(enter("> |")).toBe("|");
  });

  it("keeps the indentation of an indented line", () => {
    expect(enter("\tcode|")).toBe("\tcode\n\t|");
  });

  it("leaves plain lines, the marker itself and multi-line selections to the editor", () => {
    expect(enter("plain|")).toBeNull();
    expect(enter("|- one")).toBeNull();
    expect(enter("- o|ne\n- t|wo")).toBeNull();
    expect(enter("---|")).toBeNull();
  });
});

describe("indentVaultSelection", () => {
  it("inserts a tab at the cursor in prose and indents a list item as a whole", () => {
    expect(tab("word|s")).toBe("word\t|s");
    expect(tab("- it|em")).toBe("\t- it|em");
  });

  it("moves every selected line and keeps the selection on them", () => {
    expect(tab("a\n|b\nc|\nd")).toBe("a\n\t|b\n\tc|\nd");
    expect(tab("a\n\t|b\n    c|\nd", "outdent")).toBe("a\n|b\nc|\nd");
  });

  it("does not indent a line the selection only touches the start of, or blank lines", () => {
    expect(tab("|a\n\nb\n|c")).toBe("\t|a\n\n\tb\n|c");
  });

  it("outdents the cursor's line and never moves the cursor before it", () => {
    expect(tab("\t- it|em", "outdent")).toBe("- it|em");
    expect(tab("  |x", "outdent")).toBe("|x");
    expect(tab("plain|", "outdent")).toBe("plain|");
  });
});

describe("line offsets", () => {
  const text = "one\ntwo\n\nfour";
  it("maps offsets to one-based lines and back", () => {
    expect(vaultLineOfOffset(text, 0)).toBe(1);
    expect(vaultLineOfOffset(text, 3)).toBe(1);
    expect(vaultLineOfOffset(text, 4)).toBe(2);
    expect(vaultLineOfOffset(text, 9)).toBe(4);
    expect(vaultLineOfOffset(text, 999)).toBe(4);
    expect(vaultOffsetOfLine(text, 1)).toBe(0);
    expect(vaultOffsetOfLine(text, 3)).toBe(8);
    expect(vaultOffsetOfLine(text, 4)).toBe(9);
    expect(vaultOffsetOfLine(text, 99)).toBe(text.length);
  });
});

describe("vaultTasksInText", () => {
  it("lists checkbox lines with their line numbers, outside code blocks", () => {
    const text = [
      "# Plan",
      "- [ ] first",
      "  * [x] nested done",
      "3. [X] numbered",
      "> - [ ] quoted",
      "- not a task",
      "```",
      "- [ ] in code",
      "```",
      "- [ ]no space",
    ].join("\n");
    expect(vaultTasksInText(text, 10)).toEqual([
      { line: 2, text: "first", completed: false },
      { line: 3, text: "nested done", completed: true },
      { line: 4, text: "numbered", completed: true },
      { line: 5, text: "quoted", completed: false },
    ]);
    expect(vaultTasksInText(text, 2)).toHaveLength(2);
  });
});

describe("vaultLineOfHeading", () => {
  const text = [
    "# Title",
    "intro",
    "## Units of energy ##",
    "a paragraph ^abc123",
    "#not a heading",
  ].join("\n");
  it("finds a heading by its text, whatever its level or case", () => {
    expect(vaultLineOfHeading(text, "title")).toBe(1);
    expect(vaultLineOfHeading(text, " Units of Energy ")).toBe(3);
  });
  it("finds a block by its id", () => {
    expect(vaultLineOfHeading(text, "^abc123")).toBe(4);
  });
  it("returns null for a heading or block the note does not have", () => {
    expect(vaultLineOfHeading(text, "not a heading")).toBeNull();
    expect(vaultLineOfHeading(text, "^nope")).toBeNull();
    expect(vaultLineOfHeading(text, "")).toBeNull();
  });
});

describe("line endings", () => {
  it("shows a Windows file with line feeds and saves it back unchanged", () => {
    const file = "one\r\ntwo\r\n\r\nfour\r\n";
    const shown = normalizeVaultLineEndings(file);
    expect(shown).toBe("one\ntwo\n\nfour\n");
    expect(restoreVaultLineEndings(file, shown)).toBe(file);
  });

  it("gives typed lines the file's ending and leaves the others as they were", () => {
    const file = "one\r\ntwo\r\nthree";
    expect(restoreVaultLineEndings(file, "one\ntwo and more\nnew line\nthree")).toBe(
      "one\r\ntwo and more\r\nnew line\r\nthree",
    );
    expect(restoreVaultLineEndings(file, "one\ntwo\nthree\nappended\n")).toBe(
      "one\r\ntwo\r\nthree\r\nappended\r\n",
    );
    expect(restoreVaultLineEndings(file, "three")).toBe("three");
  });

  it("keeps each untouched line's own ending in a file that mixes them", () => {
    const file = "a\nb\r\nc\r\nd\ne";
    expect(restoreVaultLineEndings(file, normalizeVaultLineEndings(file))).toBe(file);
    expect(restoreVaultLineEndings(file, "a\nb\nC\nd\ne")).toBe("a\nb\r\nC\r\nd\ne");
  });

  it("does not touch a file that has no carriage returns", () => {
    expect(normalizeVaultLineEndings("a\nb")).toBe("a\nb");
    expect(restoreVaultLineEndings("a\nb", "a\nb\nc")).toBe("a\nb\nc");
  });

  it("reads tasks from a file with Windows line endings", () => {
    expect(vaultTasksInText("- [ ] one\r\n- [x] two\r\n", 10)).toEqual([
      { line: 1, text: "one", completed: false },
      { line: 2, text: "two", completed: true },
    ]);
  });
});
