# Upstream

`ios/BaseNotes` and `Tests/BaseNotesTests` are a fork of the `BaseNotes` Swift library of the
Base app.

- Repository: `git@github.com:leonlufkin/riad.git`
- Commit: `483018c6f88c821f66361e0fde83b42afafe3bab` (2026-11-23, "Base 0.4.5: Notes fixes from the
  audit of 0.4.4")
- Sources: `base/app/Base/Sources/BaseNotes` → `ios/BaseNotes`
- Tests: `base/app/Base/Tests/BaseNotesTests` → `Tests/BaseNotesTests`

`ios/Bridge`, `Package.swift` and everything else in this directory were written here.

## Modified upstream files

Keep this list complete: a file not named here is expected to be byte for byte the upstream one.

- `ios/BaseNotes/Model.swift`: `NotePage.inkSHA256` (`ink_sha256`) in coding, `isEmpty`, `blobDigests`
  and the check that a server's echo kept it. `NotePage.backdropPictureID` (`backdrop_picture_id`),
  `NotePage.textLines` (`text_lines`, `NotePageTextLine`) with the same, and `backdrop`,
  `loosePictures` and `picturesInDrawingOrder`; `NoteLimits.maximumTextLinesPerPage`.
- `ios/BaseNotes/NoteEditorModel.swift`: a save stores the ink document with the drawing; a page with
  ink and no drawing is drawn from its document; `addMissingInkDocuments`. `removeTopPicture` leaves a
  page's backdrop.
- `ios/BaseNotes/Import/NotabilityImporter.swift`: imported pages get their ink document.
- `ios/BaseNotes/Views/Editor/NoteEditorScreen.swift`: opening a note asks for the one save that adds
  missing ink documents.
- `ios/BaseNotes/NoteHandoff.swift`: `NoteHandoffHost.directories`. The server starts a thread only in
  a project folder, so a host can list the directories it accepts.
- `ios/BaseNotes/Views/NoteHandoffSheet.swift`: the directory of a new session is chosen from
  `NoteHandoffHost.directories` when the host lists any, instead of typed.
- `ios/BaseNotes/Import/NotabilityImportModel.swift`: `importPickedPDF`.
- `ios/BaseNotes/Views/NotesLibraryView.swift`: the import button also takes PDFs, and the progress
  line no longer says "from Notability".
- `ios/BaseNotes/NotePageRenderer.swift`, `ios/BaseNotes/Views/Editor/NotePaperBackdrop.swift`: a
  page's backdrop is drawn under its other pictures.
- `ios/BaseNotes/Views/Editor/NotePageManager.swift`: "Remove Top Photo" is offered only for pictures
  other than the backdrop.
- `ios/BaseNotes/Views/Editor/NoteCanvasController.swift`: a highlighter stroke drawn along a line of
  a page's text is replaced by a straight band over it, as one step of undo.

## Added files

- `ios/BaseNotes/NoteInkDocument.swift`: the `base-ink` document and its JSON
  ([format](../../../../docs/internals/base-surfaces.md#the-base-ink-document)).
- `ios/BaseNotes/NoteInkCodec.swift`: `PKDrawing` to and from the document.
- `ios/BaseNotes/NotePageInk.swift`: a stored page's ink as a drawing, and a drawing as the page's blobs.
- `ios/BaseNotes/Import/PDFNoteImporter.swift`: a PDF as a note, its pages as backdrops with their
  lines of text.
- `ios/BaseNotes/NoteTextLineSnap.swift`: where a highlighter stroke lands on a line of text.
- `Tests/BaseNotesTests/NoteInkCodecTests.swift`, `Tests/BaseNotesTests/NoteInkStorageTests.swift`,
  `Tests/BaseNotesTests/PDFNoteTests.swift`.

## Comparing with a later upstream commit

From this directory, with `RIAD` a checkout of the upstream repository and `NEW` the commit to
compare with:

```sh
tmp="$(mktemp -d)" &&
  git -C "$RIAD" archive "$NEW" base/app/Base/Sources/BaseNotes base/app/Base/Tests/BaseNotesTests | tar -x -C "$tmp" &&
  diff -ru "$tmp/base/app/Base/Sources/BaseNotes" ios/BaseNotes;
  diff -ru "$tmp/base/app/Base/Tests/BaseNotesTests" Tests/BaseNotesTests;
  rm -rf "$tmp"
```

With `NEW=483018c6f` the output is exactly this fork's changes: the files listed above. What upstream
changed since the fork is
`git -C "$RIAD" diff 483018c6f "$NEW" -- base/app/Base/Sources/BaseNotes base/app/Base/Tests/BaseNotesTests`;
apply it here and update the commit above.

## Tests

`swift test` in this directory builds the library for macOS and runs the tests; the canvas editor
and the bridge compile only for iOS, inside the app. Some tests are skipped unless their fixture is
named in the environment, as upstream: `BASE_NOTES_E2E_URL` (a development server),
`BASE_NOTABILITY_NOTE` (a real `.nbn` folder, which is not in either repository) and
`BASE_SNAPSHOT_DIR` (where snapshot images are written).
