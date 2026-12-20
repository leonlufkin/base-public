// BaseNotes: handwritten and typed notes, and their handoff to an agent
// session hosted by a Base daemon.
//
// The app mounts the feature with one object and one view:
//
//     NotesLibraryView(environment: NotesEnvironment(…))
//
// Layers, each usable and tested without the ones above it:
//
//     Model.swift               the wire and on-disk JSON (Note, NotePage, Handoff, …)
//     NotesLibrary.swift        on-device store: atomic writes, blobs, tombstones, search
//     NotePageRenderer.swift    page to PNG and thumbnails
//     Import/                   Notability notes (.nbn folders) to Base notes with their ink:
//                               NotabilityArchive, NotabilityDocument, NotabilityReader, NotabilityInkReader (the format),
//                               NotabilityCurveFitter, NotabilityShapePaths, NotabilityInk (curves to PKStrokes),
//                               NotabilityPictures, NotabilityImporter (NotesLibrary.importNotability),
//                               NotabilityImportModel (the library's picker and inbox folder)
//     NoteTextRecognizer.swift  handwriting to text (Vision)
//     NotesTransport.swift      the daemon's Notes API; HTTPNotesTransport
//     NotesSyncEngine.swift     push, pull, conflicts, per-note sync state
//     NoteHandoff.swift         hand a note to a session
//     NoteEditorModel.swift     edits, autosave, recognition
//     Views/                    NotesLibraryView, NoteEditorView, NoteHandoffSheet
//     Views/Editor/             the note-taking screen: one continuous canvas for all pages
//                               (NoteDocumentLayout, NoteCanvasController, NotePaperBackdrop),
//                               the top bar and toolbox (NoteTopBar, NoteToolIcons, NoteToolSettings,
//                               NoteStylePopover), NotePageManager, NoteTextPane, NotePhotoImport
