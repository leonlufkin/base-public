import XCTest
@testable import BaseNotes

/// What Template Settings applies, and what it leaves alone.
final class NoteTemplateDraftTests: XCTestCase {
    func testAnOrientationTapOnASquarePageResizesNothing() {
        var draft = NoteTemplateDraft(page: NotePage(width: 600, height: 600))
        draft.setLandscape(true)
        draft.setLandscape(false)
        XCTAssertFalse(draft.resize, "a square has no other orientation: Apply would resize every page to it")
        XCTAssertEqual(draft.preset.width, 600)
        XCTAssertEqual(draft.preset.height, 600)
    }

    func testTurningThePaperSwapsItsSidesAndResizes() {
        var draft = NoteTemplateDraft(page: NotePage(width: 612, height: 792))
        XCTAssertFalse(draft.isLandscape)
        draft.setLandscape(false)
        XCTAssertFalse(draft.resize, "the orientation it already has changes nothing")
        draft.setLandscape(true)
        XCTAssertTrue(draft.resize)
        XCTAssertEqual(draft.preset.width, 792)
        XCTAssertEqual(draft.preset.height, 612)

        draft.setSize(shortSide: 595, longSide: 842)
        XCTAssertEqual(draft.preset.width, 842, "a named size keeps the orientation")
        XCTAssertEqual(draft.preset.height, 595)

        draft.keepDimensions(of: NotePage(width: 612, height: 792))
        XCTAssertFalse(draft.resize)
        XCTAssertEqual(draft.preset.width, 612)
        XCTAssertEqual(draft.preset.height, 792)
    }

    func testOnlyAColourChosenInTheSheetIsApplied() throws {
        // A tint from a newer client: this one can only show it as white.
        let json = #"{"id":"p1","paper":"ruled","paper_color":"lavender","width":612,"height":792}"#
        let page = try JSONDecoder().decode(NotePage.self, from: Data(json.utf8))
        var draft = NoteTemplateDraft(page: page)
        XCTAssertEqual(draft.preset.color, .white)
        draft.preset.paper = .grid
        draft.setSpacing(40, in: NoteTemplateDraft.spacingRange(showing: draft.preset.lineSpacing))
        draft.setLandscape(true)
        XCTAssertFalse(draft.colorChosen, "ruling, spacing and size must not replace a colour nobody chose")

        draft.chooseColor(.white)
        XCTAssertTrue(draft.colorChosen, "white is a choice once the owner taps it")

        var saved = NoteTemplateDraft(page: page)
        saved.use(NoteTemplatePreset(paper: .dots, color: .cream, lineSpacing: 24, width: 420, height: 595))
        XCTAssertTrue(saved.colorChosen)
        XCTAssertTrue(saved.resize)
        XCTAssertEqual(saved.preset.color, .cream)
    }

    func testTheSpacingSliderStartsAtTwelveAndItsUpperEndStaysPut() {
        XCTAssertEqual(NoteTemplateDraft.spacingRange(showing: 0), 12...108)
        XCTAssertEqual(NoteTemplateDraft.spacingRange(showing: 6), 12...108)
        XCTAssertEqual(NoteTemplateDraft.spacingRange(showing: 250), 12...250)
        XCTAssertEqual(NoteTemplateDraft.spacingRange(showing: .infinity), 12...108)
        XCTAssertEqual(NoteTemplateDraft.spacingRange(showing: .nan), 12...108)

        var wide = NoteTemplateDraft(page: NotePage(lineSpacing: 250))
        let range = NoteTemplateDraft.spacingRange(showing: wide.preset.lineSpacing)
        wide.setSpacing(60, in: range)
        XCTAssertEqual(wide.preset.lineSpacing, 60)
        wide.setSpacing(250, in: range)
        XCTAssertEqual(wide.preset.lineSpacing, 250, "the range was fixed when the slider appeared")
        wide.setSpacing(4, in: range)
        XCTAssertEqual(wide.preset.lineSpacing, 12, "nothing below the lower end can be set")
    }

    func testASmallerSpacingIsKeptUntilTheSliderMoves() {
        var draft = NoteTemplateDraft(page: NotePage(lineSpacing: 6))
        let range = NoteTemplateDraft.spacingRange(showing: draft.preset.lineSpacing)
        XCTAssertEqual(draft.preset.lineSpacing, 6, "opening the sheet changes nothing")
        XCTAssertEqual(draft.spacingShown(in: range), 12)
        draft.setSpacing(12, in: range)
        XCTAssertEqual(draft.preset.lineSpacing, 6, "the slider reporting where its thumb rests is not a move")
        draft.setSpacing(.nan, in: range)
        XCTAssertEqual(draft.preset.lineSpacing, 6)
        draft.setSpacing(13, in: range)
        XCTAssertEqual(draft.preset.lineSpacing, 13)

        var standard = NoteTemplateDraft(page: NotePage())
        XCTAssertEqual(standard.spacingShown(in: range), Double(NotePaper.lineSpacing))
        standard.setSpacing(Double(NotePaper.lineSpacing), in: range)
        XCTAssertEqual(standard.preset.lineSpacing, 0, "the default stays the default")
    }

    #if os(iOS)
    func testTheBannerNamesThePagesWhoseInkDidNotLoad() {
        XCTAssertNil(NoteEditorNotices.unreadableInk(pageNumbers: []))
        XCTAssertEqual(
            NoteEditorNotices.unreadableInk(pageNumbers: [3]),
            "The ink of page 3 could not be loaded on this device. Writing on that page is not saved.")
        XCTAssertEqual(
            NoteEditorNotices.unreadableInk(pageNumbers: [5, 2, 3]),
            "The ink of pages 2, 3 and 5 could not be loaded on this device. Writing on those pages is not saved.")
    }
    #endif
}
