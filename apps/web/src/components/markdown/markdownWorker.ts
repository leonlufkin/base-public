import { serveMarkdownWorker } from "@stream-mdx/worker/engine";
import { createBaseMarkdownExtensions, BASE_MARKDOWN_EXTENSION_ID } from "./baseMarkdownExtensions";

serveMarkdownWorker({
  extensions: createBaseMarkdownExtensions(),
  extensionId: BASE_MARKDOWN_EXTENSION_ID,
});
