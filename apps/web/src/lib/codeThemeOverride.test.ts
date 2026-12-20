import { expect, it } from "vite-plus/test";

import { resolveDiffThemeName } from "./diffRendering";
import { codeThemeOverride, getSyntaxHighlighterPromise } from "./syntaxHighlighting";

it("highlights TypeScript with VS Code's dark high-contrast palette without replacing the app theme", async () => {
  const appTheme = resolveDiffThemeName("light");
  const override = codeThemeOverride("vscode-default-high-contrast");
  if (!override) throw new Error("Expected high-contrast code theme");
  const highlighter = await getSyntaxHighlighterPromise("typescript", override.theme);
  const { bg, fg, tokens } = highlighter.codeToTokens(
    'const arg = "text";\nif (arg) run(arg); // comment',
    { lang: "typescript", theme: override.theme },
  );
  expect(bg?.toLowerCase()).toBe("#000000");
  expect(fg?.toLowerCase()).toBe("#ffffff");
  const expected = [
    ["const", "#569cd6"],
    ["arg", "#9cdcfe"],
    ["text", "#ce9178"],
    ["if", "#c586c0"],
    ["run", "#dcdcaa"],
    ["comment", "#7ca668"],
  ] as const;
  const allTokens = tokens.flat();
  for (const [source, color] of expected) {
    const token = allTokens.find((part) => part.content.includes(source));
    expect(token?.color?.toLowerCase(), source).toBe(color);
  }
  expect(override.themeType).toBe("dark");
  expect(codeThemeOverride("app")).toBeUndefined();
  expect(resolveDiffThemeName("light")).toBe(appTheme);
});

it("highlights TypeScript with VS Code's light high-contrast palette without replacing the app theme", async () => {
  const appTheme = resolveDiffThemeName("dark");
  const override = codeThemeOverride("vscode-default-high-contrast-light");
  if (!override) throw new Error("Expected light high-contrast code theme");
  const highlighter = await getSyntaxHighlighterPromise("typescript", override.theme);
  const { bg, fg, tokens } = highlighter.codeToTokens(
    'const arg = "text";\nif (arg) run(arg); // comment',
    { lang: "typescript", theme: override.theme },
  );
  expect(bg?.toLowerCase()).toBe("#ffffff");
  expect(fg?.toLowerCase()).toBe("#292929");
  const expected = [
    ["const", "#0f4a85"],
    ["arg", "#02715d"],
    ["text", "#0f4a85"],
    ["if", "#b5200d"],
    ["run", "#5e2cbc"],
    ["comment", "#515151"],
  ] as const;
  const allTokens = tokens.flat();
  for (const [source, color] of expected) {
    const token = allTokens.find((part) => part.content.includes(source));
    expect(token?.color?.toLowerCase(), source).toBe(color);
  }
  expect(override.themeType).toBe("light");
  expect(resolveDiffThemeName("dark")).toBe(appTheme);
});
