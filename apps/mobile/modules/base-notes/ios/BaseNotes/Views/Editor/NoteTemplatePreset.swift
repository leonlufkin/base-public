import Foundation

struct NoteTemplatePreset: Codable, Equatable {
    var paper: PaperStyle
    var color: NotePaperColor
    var lineSpacing: Double
    var width: Double
    var height: Double

    var isValid: Bool {
        NoteDocumentLayout.sideRange.contains(width) && NoteDocumentLayout.sideRange.contains(height)
            && (lineSpacing == 0 || (4...400).contains(lineSpacing))
    }
}

/// What Template Settings is about to apply, and which parts of it the
/// owner chose there: only those may change what the pages already have.
struct NoteTemplateDraft: Equatable {
    /// The slider's lower end. Closer lines make a page of thousands of dots.
    static let minimumSpacing: Double = 12

    var preset: NoteTemplatePreset
    /// Whether Apply gives the pages the draft's dimensions.
    private(set) var resize = false
    /// Whether Apply sets the paper colour. The draft starts with what
    /// this client displays, which for a colour of a newer client is white.
    private(set) var colorChosen = false

    init(page: NotePage) {
        let size = NoteDocumentLayout.size(of: page)
        preset = NoteTemplatePreset(
            paper: page.paper, color: page.paperColor,
            lineSpacing: (4...400).contains(page.lineSpacing) ? page.lineSpacing : 0,
            width: size.width, height: size.height)
    }

    var isLandscape: Bool { preset.width > preset.height }

    /// Turns the paper. A square has no other orientation: asking for one
    /// must not make Apply resize every page to that square.
    mutating func setLandscape(_ landscape: Bool) {
        guard landscape != isLandscape, preset.width != preset.height else { return }
        (preset.width, preset.height) = (preset.height, preset.width)
        resize = true
    }

    /// A named paper size, in the orientation the draft has.
    mutating func setSize(shortSide: Double, longSide: Double) {
        let landscape = isLandscape
        preset.width = landscape ? longSide : shortSide
        preset.height = landscape ? shortSide : longSide
        resize = true
    }

    mutating func keepDimensions(of page: NotePage) {
        let size = NoteDocumentLayout.size(of: page)
        preset.width = size.width
        preset.height = size.height
        resize = false
    }

    mutating func chooseColor(_ color: NotePaperColor) {
        preset.color = color
        colorChosen = true
    }

    /// A saved template brings its own colour and dimensions.
    mutating func use(_ saved: NoteTemplatePreset) {
        preset = saved
        resize = true
        colorChosen = true
    }

    /// What the spacing slider offers, fixed while it is on screen: an upper
    /// end that followed the value would shrink under the owner's finger.
    static func spacingRange(showing spacing: Double) -> ClosedRange<Double> {
        minimumSpacing...max(108, spacing.isFinite ? min(spacing, 400) : 0)
    }

    /// Where the slider's thumb is: the default spacing for "default",
    /// and the nearest end for a spacing the slider does not offer.
    func spacingShown(in range: ClosedRange<Double>) -> Double {
        let spacing = preset.lineSpacing == 0 ? Double(NotePaper.lineSpacing) : preset.lineSpacing
        return min(max(spacing, range.lowerBound), range.upperBound)
    }

    /// The owner moved the slider. A slider that only reports where its
    /// thumb already is must not replace a spacing it cannot show.
    mutating func setSpacing(_ value: Double, in range: ClosedRange<Double>) {
        guard value.isFinite, value != spacingShown(in: range) else { return }
        preset.lineSpacing = min(max(value, range.lowerBound), range.upperBound)
    }
}

#if os(iOS)
import SwiftUI

private struct NamedNoteTemplate: Codable, Identifiable {
    let id: UUID
    let name: String
    let preset: NoteTemplatePreset
}

struct NoteMyTemplates: View {
    let current: NoteTemplatePreset
    let onSelect: (NoteTemplatePreset) -> Void

    @AppStorage("BaseNotes.myTemplates.v1") private var stored = Data("[]".utf8)
    @State private var naming = false
    @State private var name = ""
    @State private var saveFailed = false

    init(current: NoteTemplatePreset, onSelect: @escaping (NoteTemplatePreset) -> Void) {
        self.current = current
        self.onSelect = onSelect
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            if let templates = try? JSONDecoder().decode([NamedNoteTemplate].self, from: stored) {
                Button {
                    name = ""
                    naming = true
                } label: {
                    Label("Save Current Template", systemImage: "plus.circle")
                }
                .tint(.noteAccent)
                .disabled(templates.count >= 100)
                .accessibilityIdentifier("note.template.saveCurrent")
                .alert("Save Current Template", isPresented: $naming) {
                    TextField("Template name", text: $name)
                    Button("Cancel", role: .cancel) {}
                    Button("Save") {
                        let template = NamedNoteTemplate(id: UUID(), name: String(trimmedName.prefix(80)), preset: current)
                        persist([template] + templates)
                    }
                    .disabled(trimmedName.isEmpty)
                }

                if templates.isEmpty {
                    Text("No saved templates on this device.")
                        .font(.subheadline)
                        .foregroundStyle(.secondary)
                } else {
                    ForEach(templates) { template in
                        HStack(spacing: 4) {
                            Button {
                                onSelect(template.preset)
                            } label: {
                                Text(verbatim: template.name)
                                    .lineLimit(2)
                                    .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                                    .contentShape(Rectangle())
                            }
                            .accessibilityHint("Use this template")
                            Button(role: .destructive) {
                                persist(templates.filter { $0.id != template.id })
                            } label: {
                                Image(systemName: "trash")
                                    .foregroundStyle(.red)
                                    .frame(width: 44, height: 44)
                                    .contentShape(Rectangle())
                            }
                            .accessibilityLabel(Text(verbatim: "Delete \(template.name)"))
                        }
                        .buttonStyle(.plain)
                        .padding(.leading, 12)
                        .background(NoteControlBackground())
                    }
                }
            } else {
                Text("Saved templates could not be read.")
                    .foregroundStyle(.secondary)
            }
        }
        .alert("Couldn’t save templates", isPresented: $saveFailed) {
            Button("OK", role: .cancel) {}
        }
    }

    private var trimmedName: String {
        name.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    private func persist(_ templates: [NamedNoteTemplate]) {
        do {
            stored = try JSONEncoder().encode(templates)
        } catch {
            saveFailed = true
        }
    }
}
#endif
