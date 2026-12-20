import XCTest
@testable import BaseNotes

@MainActor
final class NoteEditorToolSettingsTests: XCTestCase {
    private var suite = ""
    private var defaults: UserDefaults!

    override func setUp() async throws {
        suite = "NoteEditorToolSettingsTests-\(UUID().uuidString)"
        defaults = UserDefaults(suiteName: suite)
    }

    override func tearDown() async throws {
        defaults.removePersistentDomain(forName: suite)
    }

    func testEveryToolComesBackWithTheStyleItWasLeftWith() {
        let settings = NoteToolSettings(defaults: defaults)
        XCTAssertEqual(settings.toolbox, NoteToolbox(), "a first launch starts from the defaults")

        let green = NoteInkStyle(color: NoteInkColor(0x3DAA4B), width: 6)
        settings.setStyle(green, for: .pen)
        settings.setStyle(NoteInkStyle(color: NoteInkColor(0xFF7AC8), width: 30), for: .highlighter)
        settings.saveFavorite(1, of: .pen)
        settings.select(.highlighter)
        settings.update {
            $0.eraserMode = .partial
            $0.eraserWidth = 40
            $0.expanded = true
        }

        let relaunched = NoteToolSettings(defaults: defaults).toolbox
        XCTAssertEqual(relaunched.tool, .highlighter)
        XCTAssertEqual(relaunched.pen.style, green)
        XCTAssertEqual(relaunched.pen.favorites[1], green)
        XCTAssertEqual(relaunched.pen.favorites[0], NoteToolbox().pen.favorites[0], "the other slots are as they were")
        XCTAssertEqual(relaunched.highlighter.style.color, NoteInkColor(0xFF7AC8))
        XCTAssertEqual(relaunched.pencil, NoteToolbox().pencil, "a tool nobody touched keeps its own style")
        XCTAssertEqual(relaunched.eraserMode, .partial)
        XCTAssertEqual(relaunched.eraserWidth, 40)
        XCTAssertTrue(relaunched.expanded)
    }

    func testAFavouriteBecomesTheStyleAndSelectsItsTool() {
        let settings = NoteToolSettings(defaults: defaults)
        settings.select(.eraser)
        XCTAssertEqual(settings.toolbox.styleTool, .pen, "the eraser shows the styles of the last writing tool")
        settings.select(.pencil)
        settings.select(.select)
        XCTAssertEqual(settings.toolbox.styleTool, .pencil)

        settings.useFavorite(2, of: .pencil)
        XCTAssertEqual(settings.toolbox.tool, .pencil)
        XCTAssertEqual(settings.toolbox.pencil.style, NoteToolbox().pencil.favorites[2])
        settings.useFavorite(9, of: .pencil)
        settings.useFavorite(0, of: .eraser)
        XCTAssertEqual(settings.toolbox.pencil.style, NoteToolbox().pencil.favorites[2], "slots that do not exist change nothing")
    }

    func testHeldEraserNeverReplacesTheSavedHighlighter() {
        let tools = NoteToolSettings(defaults: defaults)
        tools.select(.highlighter)
        let original = tools.toolbox
        tools.beginSqueeze(at: 1)
        XCTAssertEqual(tools.effectiveToolbox.tool, .eraser)
        XCTAssertEqual(NoteToolSettings(defaults: defaults).toolbox, original)
        tools.endSqueeze(at: 2)
        XCTAssertEqual(tools.effectiveToolbox, original)
        tools.beginSqueeze(at: 2.1)
        tools.endSqueeze(at: 2.2)
        XCTAssertEqual(tools.effectiveToolbox, original, "a hold cannot start a double squeeze")
        tools.beginSqueeze(at: 2.3)
        tools.cancelSqueeze()
        tools.endSqueeze(at: 2.4)
        tools.beginSqueeze(at: 2.5)
        tools.endSqueeze(at: 2.6)
        XCTAssertEqual(tools.effectiveToolbox, original, "cancellation clears the pair")
    }

    func testOnlyTwoQuickSqueezesToggleAndTheReversePairRestoresTheUtensil() {
        let tools = NoteToolSettings(defaults: defaults)
        func quick(_ time: Double) {
            tools.beginSqueeze(at: time)
            tools.endSqueeze(at: time + 0.08)
        }
        tools.select(.pencil)
        quick(0); quick(1)
        XCTAssertEqual(tools.effectiveToolbox.tool, .pencil, "slow pair must not latch")
        tools.beginSqueeze(at: 1.2); tools.endSqueeze(at: 2)
        XCTAssertEqual(tools.effectiveToolbox.tool, .pencil, "a long second squeeze must not latch")
        quick(3); quick(3.2)
        XCTAssertEqual(NoteToolSettings(defaults: defaults).toolbox.tool, .eraser)
        quick(3.4)
        XCTAssertEqual(tools.effectiveToolbox.tool, .eraser, "a pair is consumed just once")
        quick(3.6)
        XCTAssertEqual(NoteToolSettings(defaults: defaults).toolbox.tool, .pencil)
    }

    func testSqueezesReportedOnlyAsTheirEndStillPair() {
        let tools = NoteToolSettings(defaults: defaults)
        tools.select(.pencil)
        tools.endSqueeze(at: 1)
        XCTAssertEqual(tools.effectiveToolbox.tool, .pencil, "one squeeze is not a pair")
        tools.endSqueeze(at: 1.15)
        XCTAssertEqual(NoteToolSettings(defaults: defaults).toolbox.tool, .eraser)
        tools.endSqueeze(at: 1.3)
        XCTAssertEqual(tools.effectiveToolbox.tool, .eraser, "a third squeeze alone must not toggle back")
        tools.endSqueeze(at: 1.45)
        XCTAssertEqual(NoteToolSettings(defaults: defaults).toolbox.tool, .pencil)
        tools.endSqueeze(at: 3)
        tools.endSqueeze(at: 4)
        XCTAssertEqual(tools.effectiveToolbox.tool, .pencil, "slow ends must not latch")
    }

    func testTheEndOfACancelledHoldIsSwallowed() {
        let tools = NoteToolSettings(defaults: defaults)
        tools.select(.pen)
        tools.beginSqueeze(at: 1)
        tools.cancelSqueeze()
        XCTAssertEqual(tools.effectiveToolbox.tool, .pen)
        tools.endSqueeze(at: 1.05)
        tools.endSqueeze(at: 1.2)
        XCTAssertEqual(tools.effectiveToolbox.tool, .pen, "the cancelled squeeze's own end counted as a squeeze")
        tools.endSqueeze(at: 1.35)
        XCTAssertEqual(tools.effectiveToolbox.tool, .eraser, "only that one end is swallowed")
    }

    func testABeginDuringAHoldRestartsIt() {
        let tools = NoteToolSettings(defaults: defaults)
        tools.select(.highlighter)
        let original = tools.toolbox
        tools.beginSqueeze(at: 1)
        // The end of the first squeeze never arrived.
        tools.beginSqueeze(at: 5)
        XCTAssertEqual(tools.effectiveToolbox.tool, .eraser)
        tools.endSqueeze(at: 5.1)
        XCTAssertEqual(tools.effectiveToolbox, original, "the eraser stayed held")
        // Timed from its own begin, the restarted squeeze was a quick one.
        tools.beginSqueeze(at: 5.2)
        tools.endSqueeze(at: 5.3)
        XCTAssertEqual(NoteToolSettings(defaults: defaults).toolbox.tool, .eraser)
    }

    func testDoubleTapTogglesTheEraserOrReturnsToTheToolBefore() {
        let tools = NoteToolSettings(defaults: defaults)
        tools.toggleEraser()
        XCTAssertEqual(NoteToolSettings(defaults: defaults).toolbox.tool, .eraser)
        tools.toggleEraser()
        XCTAssertEqual(NoteToolSettings(defaults: defaults).toolbox.tool, .pen)

        tools.select(.pencil)
        tools.select(.highlighter)
        tools.switchToPreviousTool()
        XCTAssertEqual(NoteToolSettings(defaults: defaults).toolbox.tool, .pencil)
        tools.switchToPreviousTool()
        XCTAssertEqual(NoteToolSettings(defaults: defaults).toolbox.tool, .highlighter)
        tools.toggleEraser()
        tools.toggleEraser()
        XCTAssertEqual(tools.toolbox.tool, .highlighter, "the eraser gives back the tool it took over from")

        // A tap while the Pencil is squeezed ends the hold; its release
        // must not count as a squeeze of its own.
        tools.beginSqueeze(at: 1)
        tools.switchToPreviousTool()
        XCTAssertEqual(tools.effectiveToolbox.tool, .eraser)
        tools.endSqueeze(at: 1.1)
        tools.endSqueeze(at: 1.2)
        XCTAssertEqual(tools.effectiveToolbox.tool, .eraser)
        tools.toggleEraser()
        XCTAssertEqual(tools.effectiveToolbox.tool, .highlighter)
    }

    func testStoredValuesOutsideWhatTheEditorOffersAreBroughtBack() throws {
        let stored = """
        {"tool":"chisel","pen":{"style":{"color":{"rgb":255},"width":900},"favorites":[{"color":{"rgb":1},"width":-3}]},
         "highlighter":"none","eraserWidth":1e9,"eraserMode":"laser","lastInkingTool":"eraser"}
        """
        defaults.set(Data(stored.utf8), forKey: NoteToolSettings.defaultsKey)
        let box = NoteToolSettings(defaults: defaults).toolbox
        XCTAssertEqual(box.tool, .pen)
        XCTAssertEqual(box.pen.style.color, NoteInkColor(0x0000FF))
        XCTAssertEqual(box.pen.style.width, NoteTool.pen.widthRange.upperBound)
        XCTAssertEqual(box.pen.favorites.count, NoteInkToolState.favoriteCount)
        XCTAssertEqual(box.pen.favorites[0].width, NoteTool.pen.widthRange.lowerBound)
        XCTAssertEqual(box.pen.favorites[1], NoteToolbox().pen.favorites[1])
        XCTAssertEqual(box.highlighter, NoteToolbox().highlighter)
        XCTAssertEqual(box.eraserWidth, NoteTool.eraser.widthRange.upperBound)
        XCTAssertEqual(box.eraserMode, .whole)
        XCTAssertEqual(box.lastInkingTool, .pen)

        defaults.set(Data("not json".utf8), forKey: NoteToolSettings.defaultsKey)
        XCTAssertEqual(NoteToolSettings(defaults: defaults).toolbox, NoteToolbox())
    }

    func testColoursKeepTheirChannels() {
        let color = NoteInkColor(red: 0, green: 111.0 / 255, blue: 1)
        XCTAssertEqual(color, NoteInkColor(0x006FFF))
        XCTAssertEqual(color.green, 111.0 / 255, accuracy: 0.0001)
        XCTAssertEqual(NoteInkColor(red: .nan, green: 7, blue: -1), NoteInkColor(0x00FF00))
        XCTAssertEqual(NoteInkColor.palette.count, 16)
        XCTAssertEqual(NoteInkColor.highlighterPalette.count, 16)
        XCTAssertEqual(Set(NoteInkColor.palette).count, 16, "no colour is offered twice")
    }
}
