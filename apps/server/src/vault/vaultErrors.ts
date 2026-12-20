import { VaultError, type VaultErrorCode } from "@t3tools/contracts";

import { clipText } from "./vaultText.ts";

const MAXIMUM_REPORTED_PATH_LENGTH = 240;

const describe = (code: VaultErrorCode, subject: string): string => {
  switch (code) {
    case "not_a_vault":
      return "This project is not a vault.";
    case "invalid_path":
      return "Choose a file inside this vault. Hidden files, packages and symbolic links are not available.";
    case "invalid_name":
      return "Use a nonempty note name without path separators, a leading dot or control characters.";
    case "not_found":
      return `${subject} was not found.`;
    case "already_exists":
      return `${subject} already exists.`;
    case "conflict":
      return `${subject} changed since it was read. Review the current file before saving.`;
    case "not_utf8":
      return `${subject} is not UTF-8 text. It was not changed.`;
    case "too_large":
      return `${subject} is larger than the vault's size limit. It was not changed.`;
    case "unavailable":
      return "The vault could not be reached.";
  }
};

/**
 * Builds a `VaultError` whose message follows from its code and path. The
 * path is reported clipped, since a refused one can be anything a caller sent.
 */
export const vaultFailure = (
  code: VaultErrorCode,
  details: {
    readonly path?: string | undefined;
    readonly currentRevision?: string | undefined;
    readonly cause?: unknown;
  } = {},
) => {
  const path =
    details.path === undefined ? undefined : clipText(details.path, MAXIMUM_REPORTED_PATH_LENGTH);
  return new VaultError({
    code,
    message: describe(code, path ?? "The file"),
    ...(path === undefined ? {} : { path }),
    ...(details.currentRevision === undefined ? {} : { currentRevision: details.currentRevision }),
    ...(details.cause === undefined ? {} : { cause: details.cause }),
  });
};
