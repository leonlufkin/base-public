import { describe, expect, it } from "vite-plus/test";
import { speakableText, speechSegments } from "./speechText.ts";

describe("speechText", () => {
  it("drops fenced code blocks, tables, display math, HTML comments, images, and raw URLs", () => {
    const markdown = [
      "# Summary",
      "",
      "Check [the docs](https://example.com/docs) and https://example.com/raw.",
      "",
      "```ts",
      "const secret = 'never read code aloud';",
      "```",
      "",
      "| Col A | Col B |",
      "| --- | --- |",
      "| 1 | 2 |",
      "",
      "$$E = mc^2$$",
      "\\[a^2 + b^2 = c^2\\]",
      "<!-- hidden comment -->",
      "![diagram](https://example.com/img.png)",
      "",
      "---",
      "",
      "- **First** item with `my_identifier` and _emphasis_.",
      "- [x] Second item with ~~old~~ text",
    ].join("\n");

    expect(speakableText(markdown)).toBe(
      "Summary. Check the docs and . First item with my_identifier and emphasis. Second item with old text.",
    );
  });

  it("preserves snake_case identifiers while stripping surrounding underscore emphasis", () => {
    expect(speakableText("Call _run_fast_now_ inside `foo_bar`.")).toBe(
      "Call run_fast_now inside foo_bar.",
    );
  });

  it("preserves math comparisons while stripping HTML tags", () => {
    expect(speakableText("When a <b and c> d, use <strong>bold</strong> text.")).toBe(
      "When a <b and c> d, use bold text.",
    );
  });

  it("returns empty segments for code-only or punctuation-only replies", () => {
    expect(speechSegments("```js\nconsole.log(1)\n```")).toEqual([]);
    expect(speechSegments("---\n***\n")).toEqual([]);
  });

  it("splits long prose on sentence and clause boundaries within the segment cap", () => {
    const prose = [
      "First sentence explains the fix clearly.",
      "Second sentence describes the verification suite.",
      "Third sentence confirms everything builds cleanly.",
    ].join(" ");
    const segments = speechSegments(prose, { maxSegmentChars: 60 });
    expect(segments).toEqual([
      "First sentence explains the fix clearly.",
      "Second sentence describes the verification suite.",
      "Third sentence confirms everything builds cleanly.",
    ]);
  });

  it("caps total output at maxChars without cutting mid-sentence when possible", () => {
    const prose = "Short one. Second sentence is here. Third sentence is truncated.";
    const segments = speechSegments(prose, { maxChars: 38, maxSegmentChars: 320 });
    expect(segments).toEqual(["Short one. Second sentence is here."]);
  });
});
