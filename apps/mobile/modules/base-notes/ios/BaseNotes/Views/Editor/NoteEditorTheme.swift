#if os(iOS)
import PencilKit
import SwiftUI
import UIKit

/// The editor's colours in both appearances. Light is white paper and
/// white chrome with slate outlines; dark is black paper and near-black
/// chrome with pale outlines.
enum NoteEditorTheme {
    private static func dynamic(light: UInt32, dark: UInt32) -> UIColor {
        UIColor { $0.userInterfaceStyle == .dark ? UIColor(rgb: dark) : UIColor(rgb: light) }
    }

    /// Behind the top bar.
    static let bar = dynamic(light: 0xFFFFFF, dark: 0x0F1115)
    /// The rounded backgrounds of the bar's buttons and of the toolbox.
    static let control = dynamic(light: 0xFFFFFF, dark: 0x232931)
    static let hairline = dynamic(light: 0xDCDEE3, dark: 0x2A2F38)
    /// Outline of an idle icon.
    static let outline = dynamic(light: 0x4A5364, dark: 0xC3CAD6)
    /// Inside of an idle icon.
    static let iconFill = dynamic(light: 0xECEDEF, dark: 0x2F3641)
    /// Outline and body of the active tool.
    static let active = dynamic(light: 0x15171B, dark: 0xFFFFFF)
    /// The light band on the body of the active tool.
    static let activeBand = dynamic(light: 0xC6C6C6, dark: 0x5B6270)
    static let accent = dynamic(light: 0x3B76F6, dark: 0x5B93FF)
    static let accentSoft = dynamic(light: 0xCFDDFB, dark: 0x25406F)
    /// What shows between and around pages.
    static let desk = dynamic(light: 0xE4E6EB, dark: 0x1B1E24)
    static let paper = dynamic(light: 0xFFFFFF, dark: 0x000000)
    /// Floating panels: the page manager and popovers.
    static let panel = dynamic(light: 0xF4F4F7, dark: 0x171A20)

    /// A stored ink colour as the page shows it in `scheme`.
    static func display(_ color: NoteInkColor, in scheme: ColorScheme) -> UIColor {
        let stored = UIColor(red: color.red, green: color.green, blue: color.blue, alpha: 1)
        guard scheme == .dark else { return stored }
        return PKInkingTool.convertColor(stored, from: .light, to: .dark)
    }

    /// The colour to store for one picked while looking at `scheme`.
    static func stored(_ shown: UIColor, in scheme: ColorScheme) -> NoteInkColor {
        let color = scheme == .dark ? PKInkingTool.convertColor(shown, from: .dark, to: .light) : shown
        var (r, g, b, a): (CGFloat, CGFloat, CGFloat, CGFloat) = (0, 0, 0, 0)
        guard color.getRed(&r, green: &g, blue: &b, alpha: &a) else { return .black }
        return NoteInkColor(red: r, green: g, blue: b)
    }
}

extension NotePaperColor {
    func uiColor(dark: Bool) -> UIColor {
        guard dark else { return UIColor(cgColor: lightFill) }
        switch self {
        case .white: return .black
        case .cream: return UIColor(rgb: 0x241E16)
        case .yellow: return UIColor(rgb: 0x2C240B)
        case .pink: return UIColor(rgb: 0x2C1720)
        case .blue: return UIColor(rgb: 0x101E2E)
        case .green: return UIColor(rgb: 0x12251A)
        case .gray: return UIColor(rgb: 0x1B1D21)
        }
    }

    func rulingColor(dark: Bool) -> CGColor {
        if !dark { return NotePaper.line }
        // Keep lines distinct from the dark tints without changing any ink.
        return UIColor(rgb: self == .white ? 0x30343C : 0x535963).cgColor
    }
}

extension UIColor {
    convenience init(rgb: UInt32) {
        self.init(
            red: CGFloat(rgb >> 16 & 0xFF) / 255, green: CGFloat(rgb >> 8 & 0xFF) / 255,
            blue: CGFloat(rgb & 0xFF) / 255, alpha: 1
        )
    }
}

extension Color {
    static let noteBar = Color(uiColor: NoteEditorTheme.bar)
    static let noteControl = Color(uiColor: NoteEditorTheme.control)
    static let noteHairline = Color(uiColor: NoteEditorTheme.hairline)
    static let noteOutline = Color(uiColor: NoteEditorTheme.outline)
    static let noteIconFill = Color(uiColor: NoteEditorTheme.iconFill)
    static let noteActive = Color(uiColor: NoteEditorTheme.active)
    static let noteActiveBand = Color(uiColor: NoteEditorTheme.activeBand)
    static let noteAccent = Color(uiColor: NoteEditorTheme.accent)
    static let noteAccentSoft = Color(uiColor: NoteEditorTheme.accentSoft)
    static let noteDesk = Color(uiColor: NoteEditorTheme.desk)
    static let notePanel = Color(uiColor: NoteEditorTheme.panel)
}

/// The soft rounded background of the bar's buttons: white with a faint
/// shadow on the light bar, a lighter slab on the dark one.
struct NoteControlBackground: View {
    var radius: CGFloat = 10
    @Environment(\.colorScheme) private var scheme

    var body: some View {
        RoundedRectangle(cornerRadius: radius, style: .continuous)
            .fill(Color.noteControl)
            .shadow(color: .black.opacity(scheme == .dark ? 0 : 0.10), radius: 5, y: 1)
            .overlay(
                RoundedRectangle(cornerRadius: radius, style: .continuous)
                    .strokeBorder(Color.noteHairline.opacity(scheme == .dark ? 0.9 : 0.55), lineWidth: 0.5)
            )
    }
}
#endif
