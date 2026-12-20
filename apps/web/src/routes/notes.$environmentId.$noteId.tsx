import { createFileRoute, redirect } from "@tanstack/react-router";

import { IS_BASE_PRODUCT } from "../baseProduct";
import { NoteEditorPage } from "../components/notes/NoteEditorPage";

function NoteEditorRoute() {
  const { environmentId, noteId } = Route.useParams();
  return <NoteEditorPage environmentId={environmentId} noteId={noteId} />;
}

export const Route = createFileRoute("/notes/$environmentId/$noteId")({
  beforeLoad: () => {
    // Notes exist only in the Base build; every other profile has no such page.
    if (!IS_BASE_PRODUCT) throw redirect({ to: "/", replace: true });
  },
  component: NoteEditorRoute,
});
