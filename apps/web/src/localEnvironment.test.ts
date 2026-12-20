// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { isLocalEnvironmentDisabled } from "./localEnvironment";

describe("isLocalEnvironmentDisabled", () => {
  const originalBridge = window.desktopBridge;

  afterEach(() => {
    Object.defineProperty(window, "desktopBridge", {
      configurable: true,
      writable: true,
      value: originalBridge,
    });
  });

  it("caches repeated reads per desktop bridge function without leaking across mocks", () => {
    const enabledReader = vi.fn(() => true);
    Object.defineProperty(window, "desktopBridge", {
      configurable: true,
      writable: true,
      value: { getLocalEnvironmentEnabled: enabledReader },
    });

    expect(isLocalEnvironmentDisabled()).toBe(false);
    expect(isLocalEnvironmentDisabled()).toBe(false);
    expect(enabledReader).toHaveBeenCalledTimes(1);

    const disabledReader = vi.fn(() => false);
    Object.defineProperty(window, "desktopBridge", {
      configurable: true,
      writable: true,
      value: { getLocalEnvironmentEnabled: disabledReader },
    });

    expect(isLocalEnvironmentDisabled()).toBe(true);
    expect(isLocalEnvironmentDisabled()).toBe(true);
    expect(disabledReader).toHaveBeenCalledTimes(1);
  });
});
