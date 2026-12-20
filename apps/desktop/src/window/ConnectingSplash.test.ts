import { assert, describe, it } from "@effect/vitest";

import {
  buildConnectingSplashDataUrl,
  buildConnectingSplashHtml,
  CONNECTING_SPLASH_BACKGROUND_COLOR,
} from "./ConnectingSplash.ts";

describe("ConnectingSplash", () => {
  it("renders a self-contained offline data URL with space-black background, Lora font, and Earth image", () => {
    const url = buildConnectingSplashDataUrl({ productName: "Base", wsl: false });
    assert.equal(new URL(url).protocol, "data:");

    const html = decodeURIComponent(url.slice("data:text/html;charset=utf-8,".length));
    assert.include(html, CONNECTING_SPLASH_BACKGROUND_COLOR);
    assert.include(html, "data:image/jpeg;base64,");
    assert.include(html, "data:font/woff2;base64,");
    assert.include(html, "default-src 'none'");
    assert.include(html, "Waiting for the local server…");
    assert.include(html, ">Base</h1>");
    assert.include(html, "__baseSplashReady");
    assert.include(html, "__baseSplashLaunch");
    assert.notInclude(html, "fonts.googleapis.com");
  });

  it("renders the WSL status notice and escapes product names", () => {
    const html = buildConnectingSplashHtml({ productName: "Base <Dev>", wsl: true });
    assert.include(html, "Waiting for the WSL server…");
    assert.include(html, ">Base &lt;Dev&gt;</h1>");
  });
});
