#if os(iOS)
import SwiftUI

enum NoteTemplateTarget: Identifiable {
    case note, page(String)
    var pageID: String? { if case .page(let id) = self { id } else { nil } }
    var id: String { pageID ?? "note" }
}

/// All controls edit a draft. Dismissing a template preview must never
/// re-rule the page beneath the owner's handwriting.
struct NoteTemplateSettings: View {
    let page: NotePage
    let wholeNote: Bool
    let apply: (NoteTemplateDraft) -> String?
    @State private var draft: NoteTemplateDraft
    @State private var myTemplates = false
    @State private var showsSpacing = false
    @State private var spacingRange = NoteTemplateDraft.spacingRange(showing: 0)
    @State private var error: String?
    @Environment(\.dismiss) private var dismiss
    @Environment(\.colorScheme) private var scheme

    init(page: NotePage, wholeNote: Bool, apply: @escaping (NoteTemplateDraft) -> String?) {
        self.page = page
        self.wholeNote = wholeNote
        self.apply = apply
        _draft = State(initialValue: NoteTemplateDraft(page: page))
    }

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 20) {
                    Picker("Templates", selection: $myTemplates) {
                        Text("Gallery").tag(false)
                        Text("My Templates").tag(true)
                    }.pickerStyle(.segmented)
                    if myTemplates {
                        NoteMyTemplates(current: draft.preset) { saved in
                            guard saved.isValid else { error = "This saved template has invalid dimensions."; return }
                            draft.use(saved)
                            myTemplates = false
                        }
                    } else {
                        sizeControls
                        Text("Paper Color").font(.headline)
                        ViewThatFits(in: .horizontal) {
                            colors
                            ScrollView(.horizontal) { colors }
                        }
                        Text("Basic").font(.headline)
                        LazyVGrid(columns: [GridItem(.adaptive(minimum: 88, maximum: 144))], alignment: .leading, spacing: 12) {
                            ForEach(PaperStyle.allCases, id: \.self) { card($0) }
                        }
                    }
                    Text(wholeNote ? "Applies to all pages in this note." : "Applies to page \(page.index + 1) only.")
                        .font(.footnote).foregroundStyle(.secondary)
                }.padding(20)
            }
            .navigationTitle("Template Settings")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Apply") {
                        if let message = apply(draft) { error = message } else { dismiss() }
                    }.accessibilityIdentifier("note.template.apply")
                }
            }
            .alert("Template Not Applied", isPresented: Binding(get: { error != nil }, set: { if !$0 { error = nil } })) {
                Button("OK", role: .cancel) {}
            } message: { Text(error ?? "") }
        }
    }

    private static let sizes: [(name: String, width: Double, height: Double)] = [
        ("Letter", 612, 792), ("Legal", 612, 1008), ("Tabloid", 792, 1224),
        ("A3", 842, 1191), ("A4", 595, 842), ("A5", 420, 595), ("A6", 298, 420), ("A7", 210, 298)
    ]

    private var sizeControls: some View {
        let preset = draft.preset
        let named = Self.sizes.first { $0.width == min(preset.width, preset.height) && $0.height == max(preset.width, preset.height) }
        return VStack(alignment: .leading, spacing: 12) {
            HStack {
                Text("Size").font(.headline)
                Spacer()
                Menu {
                    Button("Keep Current Dimensions") { draft.keepDimensions(of: page) }
                    ForEach(Self.sizes, id: \.name) { size in
                        Button(size.name) { draft.setSize(shortSide: size.width, longSide: size.height) }
                    }
                } label: {
                    HStack { Text(named?.name ?? "Current Size"); Image(systemName: "chevron.down") }
                }
            }
            Picker("Orientation", selection: Binding(get: { draft.isLandscape }, set: { draft.setLandscape($0) })) {
                Text("Portrait").tag(false); Text("Landscape").tag(true)
            }.pickerStyle(.segmented)
        }
    }

    private var colors: some View {
        let chosen = draft.preset.color
        return HStack(spacing: 8) {
            ForEach(NotePaperColor.allCases, id: \.self) { tint in
                Button { draft.chooseColor(tint) } label: {
                    Circle().fill(Color(uiColor: tint.uiColor(dark: false)))
                        .overlay(Circle().strokeBorder(tint == chosen ? Color.accentColor : .gray.opacity(0.4), lineWidth: tint == chosen ? 3 : 1))
                        .frame(width: 34, height: 34).padding(.vertical, 5)
                }.buttonStyle(.plain).accessibilityLabel(tint.rawValue.capitalized)
                    .accessibilityAddTraits(tint == chosen ? .isSelected : [])
            }
        }
    }

    private func card(_ paper: PaperStyle) -> some View {
        let preset = draft.preset
        let selected = paper == preset.paper
        return VStack(spacing: 6) {
            ZStack(alignment: .bottomTrailing) {
                Button { draft.preset.paper = paper } label: {
                    Canvas { ctx, size in
                        let scale = min(size.width / preset.width, size.height / preset.height)
                        ctx.translateBy(x: (size.width - preset.width * scale) / 2, y: (size.height - preset.height * scale) / 2)
                        ctx.scaleBy(x: scale, y: scale)
                        let rect = CGRect(x: 0, y: 0, width: preset.width, height: preset.height)
                        ctx.fill(Path(rect), with: .color(Color(uiColor: preset.color.uiColor(dark: scheme == .dark))))
                        let paths = NotePaperRuling.paths(paper, size: rect.size, lineSpacing: preset.lineSpacing)
                        ctx.stroke(Path(paths.lines), with: .color(.secondary), lineWidth: max(1, 0.65 / scale))
                        ctx.fill(Path(paths.dots), with: .color(.secondary))
                    }
                    .frame(height: 120)
                    .background(Color.notePanel)
                    .clipShape(RoundedRectangle(cornerRadius: 8))
                    .overlay(RoundedRectangle(cornerRadius: 8).strokeBorder(selected ? Color.accentColor : Color.noteHairline, lineWidth: selected ? 3 : 1))
                    .contentShape(Rectangle())
                }.buttonStyle(.plain).accessibilityLabel(paper.displayName)
                    .accessibilityAddTraits(selected ? .isSelected : []).accessibilityIdentifier("note.template.\(paper.rawValue)")
                if selected && paper != .blank {
                    Button {
                        spacingRange = NoteTemplateDraft.spacingRange(showing: preset.lineSpacing)
                        showsSpacing = true
                    } label: {
                        Image(systemName: "ellipsis.circle.fill").font(.title3).padding(8)
                    }.accessibilityLabel("Line Spacing")
                    .popover(isPresented: $showsSpacing) { spacingPanel }
                }
            }
            Text(paper.displayName).font(.caption)
        }
    }

    private var spacingPanel: some View {
        let spacing = draft.preset.lineSpacing
        return VStack(alignment: .leading, spacing: 12) {
            Text("Line Spacing").font(.headline)
            Text(spacing == 0 ? "Default" : "\(spacing.formatted(.number.precision(.fractionLength(0...1)))) pt")
            Slider(value: Binding(get: { draft.spacingShown(in: spacingRange) },
                                  set: { draft.setSpacing($0, in: spacingRange) }), in: spacingRange, step: 1)
                .accessibilityLabel("Line Spacing")
            Button("Use Default") { draft.preset.lineSpacing = 0 }
        }.padding().frame(width: 250).presentationCompactAdaptation(.popover)
    }
}
#endif
