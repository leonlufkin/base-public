import { AppText as Text } from "../../components/AppText";

/** Says, above a notes list in a build without the native editor, where notes can be edited. */
export function NotesReadOnlyNotice() {
  return (
    <Text className="mx-4 mb-2 text-xs leading-normal text-foreground-muted">
      Notes are read-only here. Writing and drawing need the iPhone or iPad app, or a desktop.
    </Text>
  );
}
