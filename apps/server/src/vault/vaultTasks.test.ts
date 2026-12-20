import { describe, expect, it } from "vite-plus/test";

import { checkboxAtLine, collectCheckboxes } from "./vaultTasks.ts";

const bytesOf = (text: string) => new TextEncoder().encode(text);

const tasksOf = (text: string) =>
  collectCheckboxes(bytesOf(text), 100).checkboxes.map((checkbox) => [
    checkbox.line,
    checkbox.text,
    checkbox.completed,
  ]);

describe("vault task parsing", () => {
  it("reads list items with a checkbox, whatever the marker and line ending", () => {
    expect(tasksOf("- [ ] dash\r+ [x] plus\r\n* [X] star\n12) [ ] numbered  \n- [ ]\n")).toEqual([
      [1, "dash", false],
      [2, "plus", true],
      [3, "star", true],
      [4, "numbered", false],
      [5, "", false],
    ]);
  });

  it("reports the byte a toggle rewrites, after a byte order mark and multibyte text", () => {
    const bytes = bytesOf("\uFEFF- [ ] café ☕\n  - [x] nested\n");
    const { checkboxes } = collectCheckboxes(bytes, 100);
    expect(checkboxes.map((checkbox) => String.fromCharCode(bytes[checkbox.offset] ?? 0))).toEqual([
      " ",
      "x",
    ]);
    expect(checkboxes.map((checkbox) => checkbox.text)).toEqual(["café ☕", "nested"]);
  });

  it("finds no tasks in front matter, code or comments", () => {
    const text = [
      "---",
      "- [ ] front matter",
      "...",
      "- item",
      "  ```",
      "  - [ ] fenced inside a list item",
      "  ```",
      "  - [ ] nested task",
      "",
      "        - [ ] indented code",
      "<!--",
      "- [ ] inside a comment",
      "-->",
      "- [ ] after the comment",
      "``` js `not a fence` ```",
      "- [x] after inline code",
    ].join("\n");
    expect(tasksOf(text)).toEqual([
      [8, "nested task", false],
      [14, "after the comment", false],
      [16, "after inline code", true],
    ]);
  });

  it("stops at the limit and says more were left", () => {
    const text = "- [ ] one\n- [ ] two\n- [ ] three\n";
    const limited = collectCheckboxes(bytesOf(text), 2);
    expect(limited.checkboxes).toHaveLength(2);
    expect(limited.truncated).toBe(true);
    expect(collectCheckboxes(bytesOf(text), 3).truncated).toBe(false);
  });

  it("finds the task on one line only", () => {
    const bytes = bytesOf("text\n- [x] task\n");
    expect(checkboxAtLine(bytes, 1)).toBeNull();
    expect(checkboxAtLine(bytes, 2)).toMatchObject({ line: 2, text: "task", completed: true });
    expect(checkboxAtLine(bytes, 3)).toBeNull();
  });
});
