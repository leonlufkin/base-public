import type { EnvironmentId, VaultLink } from "@t3tools/contracts";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Text as NativeText } from "react-native";
import {
  Markdown,
  type CustomRenderers,
  type NodeStyleOverrides,
  type PartialMarkdownTheme,
} from "react-native-nitro-markdown";

import {
  resolveMarkdownFontSizes,
  resolveNativeMarkdownTypography,
} from "../../lib/appearancePreferences";
import { useFontFamily } from "../../lib/useFontFamily";
import { useUniwindTheme } from "../../lib/useUniwindTheme";
import {
  hasNativeSelectableMarkdownText,
  SelectableMarkdownText,
  type MarkdownImageRenderer,
  type NativeMarkdownTextStyle,
} from "../../native/SelectableMarkdownText";
import { useWorkspaceFileAssetUrlState } from "../files/workspaceFileAssetUrl";
import { useAppearancePreferences } from "../settings/appearance/AppearancePreferencesProvider";
import { ThreadMarkdownImageView } from "../threads/ThreadMarkdownImage";
import {
  resolveVaultImage,
  resolveVaultLinkPress,
  rewriteVaultMarkdown,
  type VaultLinkDestination,
} from "./vaultMarkdownLinks";

function ignorePreview() {
  // A vault image has no full-screen preview; the press is left to selection.
}

/**
 * An image a note embeds, served through the vault project's workspace asset
 * URL. `candidates` are the files it may be; the next is tried when the
 * environment cannot serve one.
 */
function VaultImage(props: {
  readonly environmentId: EnvironmentId;
  readonly vaultRoot: string;
  readonly candidates: ReadonlyArray<string>;
  readonly alt: string | null;
}) {
  const [position, setPosition] = useState(0);
  const path = props.candidates[position] ?? null;
  const asset = useWorkspaceFileAssetUrlState({
    cwd: props.vaultRoot,
    environmentId: props.environmentId,
    relativePath: path,
    threadId: null,
    draftCwd: props.vaultRoot,
  });
  const failed = asset._tag === "Failure";
  const hasNext = position < props.candidates.length - 1;
  useEffect(() => {
    if (failed && hasNext) setPosition((current) => current + 1);
  }, [failed, hasNext]);
  return (
    <ThreadMarkdownImageView
      uri={asset._tag === "Success" ? asset.url : null}
      sourceKey={`vault:${path ?? ""}`}
      unavailable={path === null || (failed && !hasNext)}
      knownSize={asset._tag === "Success" ? asset.imageDimensions : undefined}
      alt={props.alt}
      onPressPreview={ignorePreview}
    />
  );
}

function useVaultMarkdownStyles(input: {
  readonly renderImage: MarkdownImageRenderer;
  readonly onLinkPress: (href: string) => void;
}) {
  const { onLinkPress, renderImage } = input;
  const { appearance } = useAppearancePreferences();
  const theme = useUniwindTheme();
  const body = theme["--color-md-body"];
  const strong = theme["--color-md-strong"];
  const link = theme["--color-md-link"];
  const blockquoteBorder = theme["--color-md-blockquote-border"];
  const blockquoteBackground = theme["--color-md-blockquote-bg"];
  const codeBackground = theme["--color-md-code-bg"];
  const codeText = theme["--color-md-code-text"];
  const horizontalRule = theme["--color-md-hr"];
  const regularFontFamily = useFontFamily("regular");
  const mediumFontFamily = useFontFamily("medium");
  const boldFontFamily = useFontFamily("bold");

  return useMemo(() => {
    const typography = resolveNativeMarkdownTypography(appearance.baseFontSize);
    const fontSizes = resolveMarkdownFontSizes(appearance.baseFontSize);
    const nativeTextStyle: NativeMarkdownTextStyle = {
      color: body,
      strongColor: strong,
      mutedColor: body,
      linkColor: link,
      inlineCodeColor: codeText,
      codeColor: codeText,
      codeBackgroundColor: codeBackground,
      codeBlockBackgroundColor: codeBackground,
      fileTextColor: codeText,
      skillTextColor: codeText,
      quoteMarkerColor: blockquoteBorder,
      dividerColor: horizontalRule,
      fontSize: typography.fontSize,
      lineHeight: typography.lineHeight,
      headingFontSizes: typography.headingFontSizes,
      fontFamily: regularFontFamily,
      headingFontFamily: boldFontFamily,
      boldFontFamily,
    };
    // The renderer for platforms without the native selectable text view.
    const fallbackTheme: PartialMarkdownTheme = {
      colors: {
        text: body,
        heading: strong,
        link,
        blockquote: blockquoteBorder,
        border: horizontalRule,
        surface: "transparent",
        surfaceLight: blockquoteBackground,
        accent: link,
        tableBorder: horizontalRule,
        tableHeader: blockquoteBackground,
        tableHeaderText: strong,
        tableRowOdd: blockquoteBackground,
        tableRowEven: "transparent",
        code: codeText,
        codeBackground,
      },
    };
    const fallbackStyles: NodeStyleOverrides = {
      text: {
        color: body,
        fontFamily: regularFontFamily,
        fontSize: fontSizes.m,
        lineHeight: fontSizes.bodyLineHeight,
      },
      heading: { color: strong, fontFamily: boldFontFamily },
      bold: { color: strong, fontFamily: boldFontFamily },
      link: { color: link, fontFamily: mediumFontFamily },
      blockquote: {
        backgroundColor: blockquoteBackground,
        borderLeftColor: blockquoteBorder,
        borderLeftWidth: 3,
        paddingLeft: 12,
      },
      code_inline: {
        backgroundColor: codeBackground,
        color: codeText,
        fontFamily: "ui-monospace",
      },
      code_block: { backgroundColor: codeBackground, borderRadius: 12, padding: 12 },
      horizontal_rule: { backgroundColor: horizontalRule },
    };
    const fallbackRenderers: CustomRenderers = {
      link: ({ href, children }) => (
        <NativeText
          className="font-t3-medium"
          onPress={() => {
            if (href) onLinkPress(href);
          }}
          style={{ color: link, textDecorationLine: "none" }}
        >
          {children}
        </NativeText>
      ),
      image: ({ node }) =>
        node.href
          ? (renderImage({
              href: node.href,
              alt: node.alt ?? null,
              title: node.title ?? null,
            }) ?? undefined)
          : undefined,
    };
    return { nativeTextStyle, fallbackTheme, fallbackStyles, fallbackRenderers };
  }, [
    appearance.baseFontSize,
    blockquoteBackground,
    blockquoteBorder,
    body,
    boldFontFamily,
    codeBackground,
    codeText,
    horizontalRule,
    link,
    mediumFontFamily,
    onLinkPress,
    regularFontFamily,
    renderImage,
    strong,
  ]);
}

/**
 * A vault note rendered with the app's Markdown component. Wiki links and
 * relative links stay inside the vault: `onOpenLink` receives where each one
 * leads, as the environment resolved it for this document.
 */
export function VaultMarkdown(props: {
  readonly environmentId: EnvironmentId;
  /** Workspace root of the vault's project. */
  readonly vaultRoot: string;
  readonly notePath: string;
  readonly text: string;
  readonly links: ReadonlyArray<VaultLink>;
  readonly onOpenLink: (destination: VaultLinkDestination) => void;
}) {
  const { environmentId, links, notePath, onOpenLink, vaultRoot } = props;
  const rewritten = useMemo(
    () => rewriteVaultMarkdown({ text: props.text, notePath, links }),
    [links, notePath, props.text],
  );
  const handleLinkPress = useCallback(
    (href: string) => onOpenLink(resolveVaultLinkPress({ href, notePath, rewritten, links })),
    [links, notePath, onOpenLink, rewritten],
  );
  const renderImage = useCallback<MarkdownImageRenderer>(
    (image) => {
      const source = resolveVaultImage({ href: image.href, notePath, rewritten });
      // Null leaves a web image to the renderer's own loading.
      if (source.kind === "remote") return null;
      return (
        <VaultImage
          key={image.href}
          environmentId={environmentId}
          vaultRoot={vaultRoot}
          candidates={source.kind === "vault" ? source.candidates : []}
          alt={image.alt}
        />
      );
    },
    [environmentId, notePath, rewritten, vaultRoot],
  );
  const styles = useVaultMarkdownStyles({ renderImage, onLinkPress: handleLinkPress });

  return hasNativeSelectableMarkdownText() ? (
    <SelectableMarkdownText
      markdown={rewritten.markdown}
      onLinkPress={handleLinkPress}
      renderImage={renderImage}
      textStyle={styles.nativeTextStyle}
    />
  ) : (
    <Markdown
      options={{ gfm: true }}
      renderers={styles.fallbackRenderers}
      styles={styles.fallbackStyles}
      theme={styles.fallbackTheme}
    >
      {rewritten.markdown}
    </Markdown>
  );
}
