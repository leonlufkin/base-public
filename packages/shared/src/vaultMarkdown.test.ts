import { describe, expect, it } from "vite-plus/test";

import {
  parseVaultLinkFragment,
  planVaultMarkdown,
  renderVaultMarkdown,
  VAULT_RENDER_LIMITS,
} from "./vaultMarkdown.ts";

const render = (text: string, urls: ReadonlyArray<string | null> = []) => {
  const plan = planVaultMarkdown(text);
  return { plan, text: renderVaultMarkdown(plan, (index) => urls[index] ?? null) };
};

describe("planVaultMarkdown", () => {
  it("turns wiki links into links the vault intercepts, labelled as the reader expects", () => {
    const { plan, text } = render("See [[Free energy]], [[Energy#Units|units]] and [[a_b*c]].");
    expect(text).toBe(
      "See [Free energy](#vault-link-0), [units](#vault-link-1) and [a\\_b\\*c](#vault-link-2).",
    );
    expect(plan.links).toEqual([
      { kind: "wiki", target: "Free energy" },
      { kind: "wiki", target: "Energy#Units|units" },
      { kind: "wiki", target: "a_b*c" },
    ]);
  });

  it("rewrites relative links to notes and leaves every other link alone", () => {
    const { plan, text } = render(
      '[a](sub/Other%20note.md) [b](https://x.test/y.md) [c](data.csv) [d](#heading) [e](<My note.md> "t")',
    );
    expect(text).toBe(
      "[a](#vault-link-0) [b](https://x.test/y.md) [c](data.csv) [d](#heading) [e](#vault-link-1)",
    );
    expect(plan.links).toEqual([
      { kind: "markdown", target: "sub/Other note.md" },
      { kind: "markdown", target: "My note.md" },
    ]);
  });

  it("leaves code, math and escaped brackets exactly as written", () => {
    const source = [
      "`[[inline code]]` and ``a ` [[b]]`` and $[[x]]_i$ and $$[[y]]$$ and \\[[not a link]]",
      "```md",
      "[[fenced]] ![img](a.png)",
      "```",
      "$$",
      "[[display math]]",
      "$$",
      "~~~",
      "[[tilde fence]]",
      "~~~",
      "costs $5 and [[Real link]] for $10",
    ].join("\n");
    const { plan, text } = render(source);
    expect(plan.links).toEqual([{ kind: "wiki", target: "Real link" }]);
    expect(plan.images).toEqual([]);
    expect(text).toBe(source.replace("[[Real link]]", "[Real link](#vault-link-0)"));
  });

  it("shows front matter as a code block without moving any line", () => {
    const source = "---\ntags: [[a]]\n---\n# Title\n- [ ] task with [[Link]]\n";
    const { text } = render(source);
    expect(text).toBe(
      "````yaml\ntags: [[a]]\n````\n# Title\n- [ ] task with [Link](#vault-link-0)\n",
    );
    expect(text.split("\n")).toHaveLength(source.split("\n").length);
    // A rule on the first line with no closing line is not front matter.
    expect(render("---\ntext [[A]]").text).toBe("---\ntext [A](#vault-link-0)");
  });

  it("loads vault images through the URLs it is given and keeps the source until then", () => {
    const source =
      'A ![alt text](img/pic%20one.png "Title") B ![[Pasted image.png|300]] C <img src="img/x.png" width="20"> D ![web](https://x.test/i.png)';
    const { plan, text } = render(source);
    expect(plan.images).toEqual([
      { kind: "markdown", destination: "img/pic one.png" },
      { kind: "embed", destination: "Pasted image.png" },
      { kind: "markdown", destination: "img/x.png" },
    ]);
    expect(text).toBe(source);
    expect(
      render(source, ["https://h.test/a/t1/pic (1).png", "https://h.test/a/t2/p.png", null]).text,
    ).toBe(
      'A ![alt text](https://h.test/a/t1/pic%20%281%29.png "Title") B ![Pasted image.png](https://h.test/a/t2/p.png) C <img src="img/x.png" width="20"> D ![web](https://x.test/i.png)',
    );
    expect(render('<img src="img/x.png" width="20">', ["https://h.test/a/t/x.png"]).text).toBe(
      '<img src="https://h.test/a/t/x.png" width="20">',
    );
  });

  it("links an embedded note instead of loading it as an image", () => {
    const { plan, text } = render("![[Other note]]");
    expect(plan.images).toEqual([]);
    expect(text).toBe("[Other note](#vault-link-0)");
  });

  it("never places a URL that could break out of its link or attribute", () => {
    expect(render("![a](x.png)", ['https://h.test/"><script>']).text).toBe("![a](x.png)");
    expect(render("![a](x.png)", ["https://h.test/a\nb"]).text).toBe("![a](x.png)");
  });

  it("stops rewriting at its bound and leaves the rest as written", () => {
    const source = "[[n]] ".repeat(VAULT_RENDER_LIMITS.maximumLinks + 3);
    const { plan, text } = render(source);
    expect(plan.links).toHaveLength(VAULT_RENDER_LIMITS.maximumLinks);
    expect(text.endsWith("[[n]] [[n]] [[n]] ")).toBe(true);
  });
});

describe("parseVaultLinkFragment", () => {
  it("reads the link index from a rendered href, however the page prefixed it", () => {
    expect(parseVaultLinkFragment("#vault-link-12")).toBe(12);
    expect(parseVaultLinkFragment("http://localhost:3000/vault/e/p?path=a.md#vault-link-3")).toBe(
      3,
    );
    for (const href of [
      "#vault-link-",
      "#vault-link-1x",
      "#other-1",
      "https://x.test",
      null,
      undefined,
    ]) {
      expect(parseVaultLinkFragment(href)).toBeNull();
    }
  });
});
