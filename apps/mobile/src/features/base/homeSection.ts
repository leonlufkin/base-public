/** The surfaces Home switches between in the Base product, in the order the control shows them. */
export const BASE_HOME_SECTIONS = [
  { value: "library", label: "Library" },
  { value: "lab", label: "Lab" },
  { value: "agents", label: "Code" },
] as const;

export type BaseHomeSection = (typeof BASE_HOME_SECTIONS)[number]["value"];
export const BASE_LIBRARY_SOURCES = [
  { value: "notes", label: "Notes" },
  { value: "vault", label: "Vault" },
] as const;
export type BaseLibrarySource = (typeof BASE_LIBRARY_SOURCES)[number]["value"];

/** Old devices stored the Library source as the Home section itself. */
export function decodeBaseHomePreferences(
  section: unknown,
  source: unknown,
): { baseHomeSection?: BaseHomeSection; baseLibrarySource?: BaseLibrarySource } {
  if (section === "notes" || section === "vault") {
    return { baseHomeSection: "library", baseLibrarySource: section };
  }
  return {
    ...(section === "library" || section === "lab" || section === "agents"
      ? { baseHomeSection: section }
      : {}),
    ...(source === "notes" || source === "vault" ? { baseLibrarySource: source } : {}),
  };
}

/**
 * The section Home shows. Every other product profile is always on Agents,
 * which is the thread list it had before the sections existed; so is a Base
 * build that has not stored a choice yet.
 */
export function visibleBaseHomeSections(
  showLab: boolean,
): ReadonlyArray<(typeof BASE_HOME_SECTIONS)[number]> {
  return showLab
    ? BASE_HOME_SECTIONS
    : BASE_HOME_SECTIONS.filter((section) => section.value !== "lab");
}

export function resolveBaseHomeSection(input: {
  readonly isBaseProduct: boolean;
  readonly stored: unknown;
  readonly showLab?: boolean;
}): BaseHomeSection {
  if (!input.isBaseProduct) return "agents";
  if (input.stored === "library") return "library";
  if (input.stored === "lab" && input.showLab !== false) return "lab";
  return "agents";
}
