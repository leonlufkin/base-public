#if os(iOS)
import SwiftUI

/// A colour and thickness shown as a disc: the colour as the page shows it,
/// and in its middle a dot as thick as the style draws.
struct NoteStyleSwatch: View {
    let style: NoteInkStyle
    let tool: NoteTool
    var selected = false
    var diameter: CGFloat = 30
    @Environment(\.colorScheme) private var scheme

    var body: some View {
        let shown = NoteEditorTheme.display(style.color, in: scheme)
        let range = tool.widthRange
        let share = (style.width - range.lowerBound) / max(range.upperBound - range.lowerBound, 0.001)
        Circle()
            .fill(Color(uiColor: shown))
            .overlay(Circle().strokeBorder(Color.noteOutline.opacity(0.35), lineWidth: 1))
            .overlay(
                Circle()
                    .fill(Color(uiColor: shown.noteContrast))
                    .frame(width: diameter * (0.16 + 0.36 * share), height: diameter * (0.16 + 0.36 * share))
            )
            .frame(width: diameter, height: diameter)
            .padding(3)
            .overlay(Circle().strokeBorder(selected ? Color.noteAccent : .clear, lineWidth: 2))
    }
}

extension UIColor {
    /// Black or white, whichever shows on this colour.
    var noteContrast: UIColor {
        var (r, g, b, a): (CGFloat, CGFloat, CGFloat, CGFloat) = (0, 0, 0, 0)
        guard getRed(&r, green: &g, blue: &b, alpha: &a) else { return .gray }
        return 0.299 * r + 0.587 * g + 0.114 * b > 0.6 ? .black : .white
    }
}

/// The styles of a writing tool: a preview of the stroke, the thickness,
/// the colours, and three favourites.
struct NoteInkStylePopover: View {
    @ObservedObject var tools: NoteToolSettings
    let tool: NoteTool
    @Environment(\.colorScheme) private var scheme

    private var state: NoteInkToolState { tools.toolbox[tool] }
    private var palette: [NoteInkColor] { tool == .highlighter ? NoteInkColor.highlighterPalette : NoteInkColor.palette }

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            Text(tool.name).font(.headline)
            preview
            thickness
            colors
            favorites
        }
        .padding(18)
        .frame(width: 340)
        .background(Color.notePanel)
        .presentationCompactAdaptation(.popover)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("note.style")
    }

    /// The stroke the tool would draw, on the paper of the page.
    private var preview: some View {
        let shown = Color(uiColor: NoteEditorTheme.display(state.style.color, in: scheme))
        return Canvas { context, size in
            var wave = Path()
            let inset: CGFloat = 26
            let steps = 60
            for step in 0...steps {
                let t = CGFloat(step) / CGFloat(steps)
                let point = CGPoint(
                    x: inset + (size.width - inset * 2) * t,
                    y: size.height / 2 + sin(t * .pi * 2) * size.height * 0.2
                )
                if step == 0 { wave.move(to: point) } else { wave.addLine(to: point) }
            }
            let marker = tool == .highlighter
            context.opacity = marker ? 0.45 : tool == .pencil ? 0.8 : 1
            context.stroke(
                wave, with: .color(shown),
                style: StrokeStyle(lineWidth: state.style.width, lineCap: marker ? .butt : .round, lineJoin: .round)
            )
        }
        .frame(height: 76)
        .background(Color(uiColor: NoteEditorTheme.paper), in: RoundedRectangle(cornerRadius: 10))
        .overlay(RoundedRectangle(cornerRadius: 10).strokeBorder(Color.noteHairline))
        .accessibilityLabel("Preview")
    }

    private var thickness: some View {
        VStack(alignment: .leading, spacing: 2) {
            HStack {
                Text("Thickness").font(.subheadline.weight(.medium))
                Spacer()
                Text(String(format: "%.1f pt", state.style.width))
                    .font(.subheadline.monospacedDigit())
                    .foregroundStyle(.secondary)
            }
            Slider(
                value: Binding(
                    get: { state.style.width },
                    set: { width in tools.setStyle(NoteInkStyle(color: state.style.color, width: width), for: tool) }
                ),
                in: tool.widthRange
            )
            .accessibilityIdentifier("note.style.thickness")
        }
    }

    private var colors: some View {
        VStack(alignment: .leading, spacing: 8) {
            LazyVGrid(columns: Array(repeating: GridItem(.fixed(30), spacing: 8), count: 8), spacing: 8) {
                ForEach(Array(palette.enumerated()), id: \.offset) { index, color in
                    Button {
                        tools.setStyle(NoteInkStyle(color: color, width: state.style.width), for: tool)
                    } label: {
                        Circle()
                            .fill(Color(uiColor: NoteEditorTheme.display(color, in: scheme)))
                            .overlay(Circle().strokeBorder(Color.noteOutline.opacity(0.35), lineWidth: 1))
                            .frame(width: 26, height: 26)
                            .padding(2)
                            .overlay(Circle().strokeBorder(color == state.style.color ? Color.noteAccent : .clear, lineWidth: 2))
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("Colour \(index + 1)")
                    .accessibilityAddTraits(color == state.style.color ? .isSelected : [])
                    .accessibilityIdentifier("note.style.color.\(index + 1)")
                }
            }
            ColorPicker(
                "Custom colour",
                selection: Binding(
                    get: { Color(uiColor: NoteEditorTheme.display(state.style.color, in: scheme)) },
                    set: { picked in
                        let color = NoteEditorTheme.stored(UIColor(picked), in: scheme)
                        tools.setStyle(NoteInkStyle(color: color, width: state.style.width), for: tool)
                    }
                ),
                supportsOpacity: false
            )
            .font(.subheadline.weight(.medium))
            .accessibilityIdentifier("note.style.custom")
        }
    }

    private var favorites: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text("Favourites").font(.subheadline.weight(.medium))
            HStack(spacing: 18) {
                ForEach(Array(state.favorites.enumerated()), id: \.offset) { index, favorite in
                    VStack(spacing: 4) {
                        Button {
                            tools.useFavorite(index, of: tool)
                        } label: {
                            NoteStyleSwatch(style: favorite, tool: tool, selected: favorite == state.style, diameter: 34)
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel("Favourite \(index + 1)")
                        .accessibilityIdentifier("note.style.favorite.\(index + 1)")
                        Button("Replace") { tools.saveFavorite(index, of: tool) }
                            .font(.caption)
                            .disabled(favorite == state.style)
                            .accessibilityLabel("Replace favourite \(index + 1) with this style")
                            .accessibilityIdentifier("note.style.replace.\(index + 1)")
                    }
                }
                Spacer(minLength: 0)
            }
            Text("The favourites also show in the toolbox when it is opened with the arrow at its end.")
                .font(.caption)
                .foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
        }
    }
}

/// The eraser's choices: what it removes, how wide it rubs, and clearing
/// the page.
struct NoteEraserPopover: View {
    @ObservedObject var tools: NoteToolSettings
    /// The page Erase Page would clear, counted from 1.
    let pageNumber: Int
    let erasePage: () -> Void
    /// Erase Page asks first, here in the popover.
    @State private var confirmsErasePage = false

    private var box: NoteToolbox { tools.toolbox }

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            Text("Eraser").font(.headline)
            HStack(spacing: 8) {
                mode(.whole, title: "Whole", detail: "Removes each stroke it touches")
                mode(.partial, title: "Partial", detail: "Rubs out only what is under it")
            }
            VStack(alignment: .leading, spacing: 2) {
                HStack {
                    Text("Size").font(.subheadline.weight(.medium))
                    Spacer()
                    Text(String(format: "%.0f pt", box.eraserWidth))
                        .font(.subheadline.monospacedDigit())
                        .foregroundStyle(.secondary)
                }
                Slider(
                    value: Binding(get: { box.eraserWidth }, set: { width in tools.update { $0.eraserWidth = width } }),
                    in: NoteTool.eraser.widthRange
                )
                .disabled(box.eraserMode != .partial)
                .accessibilityIdentifier("note.eraser.size")
                if box.eraserMode != .partial {
                    Text("The size applies to the partial eraser.").font(.caption).foregroundStyle(.secondary)
                }
            }
            if confirmsErasePage {
                VStack(alignment: .leading, spacing: 8) {
                    Text("Erase all ink on page \(pageNumber)? Pictures and paper stay. This cannot be undone.")
                        .font(.caption)
                        .fixedSize(horizontal: false, vertical: true)
                    HStack(spacing: 8) {
                        pageButton("Cancel", tint: .noteOutline) { confirmsErasePage = false }
                            .accessibilityIdentifier("note.eraser.page.cancel")
                        pageButton("Erase Page \(pageNumber)", tint: .red, action: erasePage)
                            .accessibilityIdentifier("note.eraser.page.confirm")
                    }
                }
            } else {
                pageButton("Erase Page", tint: .red) { confirmsErasePage = true }
                    .accessibilityIdentifier("note.eraser.page")
            }
        }
        .padding(18)
        .frame(width: 320)
        .background(Color.notePanel)
        .presentationCompactAdaptation(.popover)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("note.eraser")
    }

    private func pageButton(_ title: String, tint: Color, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Text(title)
                .font(.subheadline.weight(.semibold))
                .frame(maxWidth: .infinity)
                .padding(.vertical, 9)
                .background(tint.opacity(0.12), in: RoundedRectangle(cornerRadius: 9))
        }
        .buttonStyle(.plain)
        .foregroundStyle(tint)
    }

    private func mode(_ mode: NoteEraserMode, title: String, detail: String) -> some View {
        let selected = box.eraserMode == mode
        return Button {
            tools.update { $0.eraserMode = mode }
        } label: {
            VStack(alignment: .leading, spacing: 3) {
                Text(title).font(.subheadline.weight(.semibold))
                Text(detail)
                    .font(.caption)
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
            .frame(maxWidth: .infinity, minHeight: 58, alignment: .topLeading)
            .padding(10)
            .background(Color.noteControl, in: RoundedRectangle(cornerRadius: 10))
            .overlay(
                RoundedRectangle(cornerRadius: 10)
                    .strokeBorder(selected ? Color.noteAccent : Color.noteHairline, lineWidth: selected ? 2 : 1)
            )
        }
        .buttonStyle(.plain)
        .accessibilityLabel("\(title) eraser")
        .accessibilityAddTraits(selected ? .isSelected : [])
        .accessibilityIdentifier("note.eraser.\(mode.rawValue)")
    }
}
#endif
