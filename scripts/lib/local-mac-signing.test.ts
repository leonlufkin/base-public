import { expect, it } from "vite-plus/test";

import { resolveLocalMacSigningIdentity } from "./local-mac-signing.ts";

const dev = "Apple Development: Test (TEAM123456)";
const release = "Developer ID Application: Test (TEAM123456)";
const first = "A".repeat(40);
const second = "B".repeat(40);
const revoked = `  1) ${first} "${dev}" (CSSMERR_TP_CERT_REVOKED)`;

it("selects the valid development fingerprint, even with a revoked cert of the same name", () => {
  const list = () => `${revoked}\n  2) ${second} "${dev}"\n`;
  expect(resolveLocalMacSigningIdentity("launcher", "", list)).toBe(second);
  expect(resolveLocalMacSigningIdentity("package", dev, list)).toBe(second);
  expect(() => resolveLocalMacSigningIdentity("package", first, list)).toThrow(/No valid/);
});

it("never silently packages ad hoc or uses a distribution key", () => {
  const list = () => `${revoked}\n  2) ${second} "${release}"\n  2 valid identities found`;
  expect(() => resolveLocalMacSigningIdentity("package", "", list)).toThrow(/dev:desktop/);
  expect(resolveLocalMacSigningIdentity("launcher", "", list)).toBe("-");
  expect(resolveLocalMacSigningIdentity("package", "-", list)).toBe("-");
  expect(resolveLocalMacSigningIdentity("package", release, list)).toBe(second);
});

it("requires an exact choice rather than depending on keychain enumeration order", () => {
  const list = () => `  1) ${first} "${dev}"\n  2) ${second} "${dev}"`;
  expect(() => resolveLocalMacSigningIdentity("package", "", list)).toThrow(/fingerprint/);
  expect(() => resolveLocalMacSigningIdentity("launcher", dev, list)).toThrow(/fingerprint/);
  expect(resolveLocalMacSigningIdentity("package", second.toLowerCase(), list)).toBe(second);
});
