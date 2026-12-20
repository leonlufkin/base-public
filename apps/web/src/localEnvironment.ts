const cachedDisabledByReader = new WeakMap<() => boolean, boolean>();

/**
 * True when the desktop app runs without its local server. The renderer then
 * has no primary environment: it skips primary auth and discovery and only
 * connects to saved remote environments. Always false in browsers and on
 * desktop builds predating the setting.
 *
 * Toggling this setting relaunches Electron, so the result is constant for the
 * lifetime of a desktop bridge instance. Caching per reader avoids repeated
 * synchronous IPC round-trips on hot render and polling paths while staying
 * isolated across test bridge mocks.
 */
export function isLocalEnvironmentDisabled(): boolean {
  const reader = window.desktopBridge?.getLocalEnvironmentEnabled;
  if (typeof reader !== "function") {
    return false;
  }
  const cached = cachedDisabledByReader.get(reader);
  if (cached !== undefined) {
    return cached;
  }
  const disabled = reader() === false;
  cachedDisabledByReader.set(reader, disabled);
  return disabled;
}
