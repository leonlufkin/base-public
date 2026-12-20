import Combine
import Foundation

/// The tools of the editor's toolbox that act on the page.
enum NoteTool: String, Codable, CaseIterable, Sendable {
    case pen, pencil, highlighter, eraser, select

    /// The tools that leave ink and so have a colour and a thickness.
    static let inking: [NoteTool] = [.pen, .pencil, .highlighter]
    var isInking: Bool { Self.inking.contains(self) }

    var name: String {
        switch self {
        case .pen: return "Pen"
        case .pencil: return "Pencil"
        case .highlighter: return "Highlighter"
        case .eraser: return "Eraser"
        case .select: return "Select"
        }
    }

    /// Thickness the slider offers, in page points.
    var widthRange: ClosedRange<Double> {
        switch self {
        case .pen: return 1...16
        case .pencil: return 2.5...16
        case .highlighter: return 8...48
        case .eraser: return 6...80
        case .select: return 1...1
        }
    }
}

/// A colour as stored in a drawing: the one that shows on white paper.
/// On the black paper of the dark appearance PencilKit shows its
/// counterpart (black ink becomes white).
struct NoteInkColor: Codable, Hashable, Sendable {
    /// 0xRRGGBB.
    var rgb: UInt32

    init(_ rgb: UInt32) { self.rgb = rgb & 0xFFFFFF }

    init(red: Double, green: Double, blue: Double) {
        func byte(_ value: Double) -> UInt32 { UInt32((min(max(value.isFinite ? value : 0, 0), 1) * 255).rounded()) }
        rgb = byte(red) << 16 | byte(green) << 8 | byte(blue)
    }

    var red: Double { Double(rgb >> 16 & 0xFF) / 255 }
    var green: Double { Double(rgb >> 8 & 0xFF) / 255 }
    var blue: Double { Double(rgb & 0xFF) / 255 }

    static let black = NoteInkColor(0x000000)

    /// Sixteen colours for the pen and the pencil.
    static let palette: [NoteInkColor] = [
        0x000000, 0x4A4A4A, 0x9B9B9B, 0xFFFFFF, 0xE5342B, 0xF5821F, 0xF8C81C, 0x3DAA4B,
        0x12A5A0, 0x006FFF, 0x3949AB, 0x8E44AD, 0xE84393, 0x8D5A3B, 0x7ED6DF, 0xB8E986,
    ].map(NoteInkColor.init)

    /// Sixteen colours for the highlighter, the bright ones first.
    static let highlighterPalette: [NoteInkColor] = [
        0xFFE600, 0xB6F23A, 0x4DE38C, 0x49D8F2, 0x5AA9FF, 0xB18CFF, 0xFF7AC8, 0xFF8A5C,
        0xFFC24A, 0xFFF3A3, 0xD7F7A8, 0xBDF0E6, 0xC9E1FF, 0xE3D4FF, 0xFFD3E8, 0xD9D9D9,
    ].map(NoteInkColor.init)
}

/// A colour and a thickness: what a tool draws with, and what a favourite
/// slot remembers.
struct NoteInkStyle: Codable, Hashable, Sendable {
    var color: NoteInkColor
    var width: Double
}

struct NoteInkToolState: Codable, Equatable, Sendable {
    static let favoriteCount = 3
    var style: NoteInkStyle
    var favorites: [NoteInkStyle]
}

enum NoteEraserMode: String, Codable, CaseIterable, Sendable {
    /// Removes every stroke it touches.
    case whole
    /// Rubs out only what is under it.
    case partial
}

/// Everything the toolbox remembers between launches.
struct NoteToolbox: Codable, Equatable, Sendable {
    var tool: NoteTool = .pen
    var pen = NoteInkToolState(
        style: NoteInkStyle(color: .black, width: 2.4),
        favorites: [
            NoteInkStyle(color: .black, width: 2.4),
            NoteInkStyle(color: NoteInkColor(0x006FFF), width: 2.4),
            NoteInkStyle(color: NoteInkColor(0xE5342B), width: 4),
        ]
    )
    var pencil = NoteInkToolState(
        style: NoteInkStyle(color: NoteInkColor(0x4A4A4A), width: 3.5),
        favorites: [
            NoteInkStyle(color: NoteInkColor(0x4A4A4A), width: 3.5),
            NoteInkStyle(color: NoteInkColor(0x006FFF), width: 3.5),
            NoteInkStyle(color: NoteInkColor(0x000000), width: 7),
        ]
    )
    var highlighter = NoteInkToolState(
        style: NoteInkStyle(color: NoteInkColor(0xFFE600), width: 22),
        favorites: [
            NoteInkStyle(color: NoteInkColor(0xFFE600), width: 22),
            NoteInkStyle(color: NoteInkColor(0x4DE38C), width: 22),
            NoteInkStyle(color: NoteInkColor(0xFF7AC8), width: 22),
        ]
    )
    var eraserMode = NoteEraserMode.whole
    var eraserWidth: Double = 24
    /// Whether the toolbox shows the favourite styles beside the tools.
    var expanded = false
    /// The inking tool used last: its favourites are the ones on show
    /// while the eraser or the selection tool is active.
    var lastInkingTool = NoteTool.pen
    /// The tool to restore when switching back from the eraser.
    var previousTool = NoteTool.eraser

    init() {}

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        let fresh = NoteToolbox()
        tool = (try? c.decode(NoteTool.self, forKey: .tool)) ?? fresh.tool
        pen = (try? c.decode(NoteInkToolState.self, forKey: .pen)) ?? fresh.pen
        pencil = (try? c.decode(NoteInkToolState.self, forKey: .pencil)) ?? fresh.pencil
        highlighter = (try? c.decode(NoteInkToolState.self, forKey: .highlighter)) ?? fresh.highlighter
        eraserMode = (try? c.decode(NoteEraserMode.self, forKey: .eraserMode)) ?? fresh.eraserMode
        eraserWidth = (try? c.decode(Double.self, forKey: .eraserWidth)) ?? fresh.eraserWidth
        expanded = (try? c.decode(Bool.self, forKey: .expanded)) ?? fresh.expanded
        lastInkingTool = (try? c.decode(NoteTool.self, forKey: .lastInkingTool)) ?? fresh.lastInkingTool
        previousTool = (try? c.decode(NoteTool.self, forKey: .previousTool)) ?? fresh.previousTool
        normalize()
    }

    /// Brings stored values back into what the editor can use: widths
    /// inside each tool's range, exactly three favourites per tool.
    mutating func normalize() {
        let fresh = NoteToolbox()
        func clean(_ state: inout NoteInkToolState, _ tool: NoteTool, _ fallback: NoteInkToolState) {
            state.style.width = Self.clamp(state.style.width, to: tool.widthRange, fallback: fallback.style.width)
            var favorites = Array(state.favorites.prefix(NoteInkToolState.favoriteCount))
            for index in favorites.indices {
                favorites[index].width = Self.clamp(
                    favorites[index].width, to: tool.widthRange, fallback: fallback.style.width)
            }
            favorites.append(contentsOf: fallback.favorites.dropFirst(favorites.count))
            state.favorites = favorites
        }
        clean(&pen, .pen, fresh.pen)
        clean(&pencil, .pencil, fresh.pencil)
        clean(&highlighter, .highlighter, fresh.highlighter)
        eraserWidth = Self.clamp(eraserWidth, to: NoteTool.eraser.widthRange, fallback: fresh.eraserWidth)
        if !lastInkingTool.isInking { lastInkingTool = .pen }
        if tool.isInking { lastInkingTool = tool }
    }

    private static func clamp(_ value: Double, to range: ClosedRange<Double>, fallback: Double) -> Double {
        value.isFinite ? min(max(value, range.lowerBound), range.upperBound) : fallback
    }

    /// The style state of an inking tool; the pen's for the other tools.
    subscript(tool: NoteTool) -> NoteInkToolState {
        get {
            switch tool {
            case .pencil: return pencil
            case .highlighter: return highlighter
            default: return pen
            }
        }
        set {
            switch tool {
            case .pen: pen = newValue
            case .pencil: pencil = newValue
            case .highlighter: highlighter = newValue
            case .eraser, .select: break
            }
        }
    }

    /// The tool whose styles the toolbox shows and the style popover edits.
    var styleTool: NoteTool { tool.isInking ? tool : lastInkingTool }
}

/// The toolbox's state, kept in the user defaults so every tool comes back
/// with the colour, thickness and favourites it was left with.
@MainActor
final class NoteToolSettings: ObservableObject {
    static let defaultsKey = "BaseNotes.toolbox"

    @Published private(set) var toolbox: NoteToolbox
    private let defaults: UserDefaults
    // Only `toolbox` is durable. A squeeze must not replace the selection
    // or its history, even if the app is suspended before release.
    @Published private var squeezeStart: TimeInterval?
    private var lastQuickRelease: TimeInterval?
    // The end of a squeeze that was cancelled while held is still to come.
    private var swallowsNextEnd = false

    var effectiveToolbox: NoteToolbox {
        guard squeezeStart != nil, toolbox.tool != .eraser else { return toolbox }
        var effective = toolbox
        effective.tool = .eraser
        return effective
    }

    init(defaults: UserDefaults = .standard) {
        self.defaults = defaults
        if let data = defaults.data(forKey: Self.defaultsKey),
           let stored = try? JSONDecoder().decode(NoteToolbox.self, from: data) {
            toolbox = stored
        } else {
            toolbox = NoteToolbox()
        }
    }

    func update(_ change: (inout NoteToolbox) -> Void) {
        var next = toolbox
        change(&next)
        next.normalize()
        if next.tool != toolbox.tool { next.previousTool = toolbox.tool }
        guard next != toolbox else { return }
        toolbox = next
        if let data = try? JSONEncoder().encode(next) { defaults.set(data, forKey: Self.defaultsKey) }
    }

    func select(_ tool: NoteTool) {
        cancelSqueeze()
        update { $0.tool = tool }
    }

    func beginSqueeze(at time: TimeInterval) {
        swallowsNextEnd = false
        // A begin during a squeeze means its end was never reported:
        // restart, so the next end releases the eraser.
        if squeezeStart != nil { lastQuickRelease = nil }
        squeezeStart = time
    }

    func endSqueeze(at time: TimeInterval) {
        let start: TimeInterval
        if let squeezeStart {
            start = squeezeStart
            self.squeezeStart = nil
        } else if swallowsNextEnd {
            swallowsNextEnd = false
            return
        } else {
            // UIKit may report a discrete squeeze as its end alone: one
            // quick squeeze.
            start = time
        }
        guard (0...0.30).contains(time - start) else {
            lastQuickRelease = nil
            return
        }
        if let lastQuickRelease, (0...0.36).contains(start - lastQuickRelease) {
            self.lastQuickRelease = nil
            toggleEraser()
        } else {
            lastQuickRelease = time
        }
    }

    func cancelSqueeze() {
        if squeezeStart != nil {
            squeezeStart = nil
            swallowsNextEnd = true
        }
        lastQuickRelease = nil
    }

    /// Switches between the current tool and the eraser, for good.
    func toggleEraser() {
        cancelSqueeze()
        update { box in
            if box.tool != .eraser {
                box.tool = .eraser
            } else {
                box.tool = box.previousTool == .eraser ? box.lastInkingTool : box.previousTool
            }
        }
    }

    /// The Pencil's double tap set to "switch to last used tool".
    func switchToPreviousTool() {
        cancelSqueeze()
        update { $0.tool = $0.previousTool }
    }

    /// Changes the style the tool draws with.
    func setStyle(_ style: NoteInkStyle, for tool: NoteTool) {
        update { $0[tool].style = style }
    }

    /// Makes a favourite the tool's style and the tool the active one.
    func useFavorite(_ index: Int, of tool: NoteTool) {
        cancelSqueeze()
        update { box in
            guard tool.isInking, box[tool].favorites.indices.contains(index) else { return }
            box[tool].style = box[tool].favorites[index]
            box.tool = tool
        }
    }

    /// Stores the tool's current style in one of its favourite slots.
    func saveFavorite(_ index: Int, of tool: NoteTool) {
        update { box in
            guard tool.isInking, box[tool].favorites.indices.contains(index) else { return }
            box[tool].favorites[index] = box[tool].style
        }
    }
}
