import { createFileRoute, redirect } from "@tanstack/react-router";

import { IS_BASE_PRODUCT } from "../baseProduct";
import { NotesLibraryPage } from "../components/notes/NotesLibraryPage";

export const Route = createFileRoute("/notes/")({
  beforeLoad: () => {
    // Notes exist only in the Base build; every other profile has no such page.
    if (!IS_BASE_PRODUCT) throw redirect({ to: "/", replace: true });
  },
  component: NotesLibraryPage,
});
