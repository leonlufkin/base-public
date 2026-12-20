import { describe, expect, it } from "vite-plus/test";
import { providerAuthReturnUrl } from "./providerAuthReturnUrl.ts";

describe("provider auth return destinations", () => {
  it.each(["leon-base", "leon-base-dev"])(
    "returns to %s Welcome and the selected settings instance",
    (scheme) => {
      expect(providerAuthReturnUrl(`${scheme}://app/welcome?code=secret#agents:machine-id`)).toBe(
        `${scheme}://app/welcome#agents:machine-id`,
      );
      expect(
        providerAuthReturnUrl(`${scheme}://app/settings/providers?instanceId=work&code=secret`),
      ).toBe(`${scheme}://app/settings/providers?instanceId=work`);
    },
  );
  it("preserves the hosted callback only in the explicit upstream profile", () => {
    expect(providerAuthReturnUrl("https://app.t3.codes/welcome", "upstream")).toBe(
      "https://app.t3.codes/welcome",
    );
  });
  it("returns only to the calling product's own desktop schemes", () => {
    for (const scheme of ["leon-base", "leon-base-dev"]) {
      expect(providerAuthReturnUrl(`${scheme}://app/settings/providers?code=secret`, "base")).toBe(
        `${scheme}://app/settings/providers`,
      );
      expect(providerAuthReturnUrl(`${scheme}://app/settings`, "upstream")).toBeUndefined();
    }
    expect(providerAuthReturnUrl("t3code://app/settings", "base")).toBeUndefined();
    // Base has no hosted client.
    expect(providerAuthReturnUrl("https://app.t3.codes/welcome", "base")).toBeUndefined();
    expect(providerAuthReturnUrl("http://127.0.0.1:3973/welcome", "base")).toBe(
      "http://127.0.0.1:3973/welcome",
    );
  });
  it.each([
    "t3code://app/welcome",
    "https://app.t3.codes/welcome",
    "leon-base://attacker/welcome",
    "leon-base://app:123/welcome",
    "leon-base://app/auth/callback",
    "leon-base://user@ app/welcome",
    "leon-base://app/welcome/../evil",
    "https://attacker.example/welcome",
    "file:///welcome",
    "javascript:alert(1)",
  ])("rejects %s", (url) => expect(providerAuthReturnUrl(url)).toBeUndefined());
});
