module.exports = function (api) {
  // Widget functions are serialized into a separate JS runtime without the app manifest.
  // Inline this build's registered scheme before Expo serializes AgentActivity.
  const widgetScheme = api.cache.using(() => require("./app.config.ts").default.scheme);
  return {
    overrides: [
      {
        // Metro also loads the config without a filename when computing its cache key.
        test: (filename) =>
          typeof filename === "string" && /[/\\]widgets[/\\]AgentActivity\.tsx$/.test(filename),
        plugins: [
          ({ types }) => ({
            visitor: {
              ReferencedIdentifier(path) {
                if (path.node.name === "__BASE_WIDGET_SCHEME__")
                  path.replaceWith(types.stringLiteral(widgetScheme));
              },
            },
          }),
        ],
      },
    ],
    presets: [["babel-preset-expo", { unstable_transformImportMeta: true }]],
  };
};
