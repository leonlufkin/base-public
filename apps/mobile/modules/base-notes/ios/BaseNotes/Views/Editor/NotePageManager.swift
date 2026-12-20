#if os(iOS)
import PencilKit
import SwiftUI

/// The panel on the right of the editor: every page as a thumbnail, top to
/// bottom, with its number. A tap scrolls the note there; the page in view
/// is outlined and carries the menu of page actions.
struct NotePageManager: View {
    @ObservedObject var model: NoteEditorModel
    let controller: NoteCanvasController
    let editTemplate: (String) -> Void
    let erasePage: (String) -> Void

    static let width: CGFloat = 196

    var body: some View {
        VStack(spacing: 0) {
            ScrollViewReader { proxy in
                ScrollView {
                    LazyVStack(spacing: 6) {
                        ForEach(model.note.pages) { page in
                            thumbnail(page)
                        }
                    }
                    .padding(.horizontal, 16)
                    .padding(.vertical, 14)
                }
                .onChange(of: model.selectedPageID) { _, id in
                    withAnimation { proxy.scrollTo(id) }
                }
                .onAppear { proxy.scrollTo(model.selectedPageID) }
            }
            Rectangle().fill(Color.noteHairline).frame(height: 1)
            Button {
                controller.addPage(after: model.note.pages.last?.id ?? model.selectedPageID)
            } label: {
                Label("Add Page", systemImage: "plus")
                    .font(.subheadline.weight(.semibold))
                    .frame(maxWidth: .infinity, minHeight: 44)
                    .contentShape(Rectangle())
            }
            .buttonStyle(NoteBarButtonStyle())
            .foregroundStyle(Color.noteAccent)
            .disabled(!model.canAddPage)
            .accessibilityIdentifier("note.pages.add")
        }
        .frame(width: Self.width)
        .background(Color.notePanel)
        .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).strokeBorder(Color.noteHairline))
        .shadow(color: .black.opacity(0.18), radius: 14, y: 4)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("note.pagemanager")
    }

    private func thumbnail(_ page: NotePage) -> some View {
        let selected = page.id == model.selectedPageID
        let strokes = controller.strokeCount(pageID: page.id)
        return VStack(spacing: 4) {
            Button {
                controller.scroll(toPage: page.id, animated: true)
            } label: {
                NotePageThumbnail(model: model, page: page, version: model.pageVersions[page.id] ?? 0)
                    .clipShape(RoundedRectangle(cornerRadius: 6, style: .continuous))
                    .overlay(
                        RoundedRectangle(cornerRadius: 6, style: .continuous)
                            .strokeBorder(selected ? Color.noteAccent : Color.noteOutline.opacity(0.45), lineWidth: selected ? 3 : 1)
                    )
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Page \(page.index + 1)")
            .accessibilityValue(strokes == 1 ? "1 stroke" : "\(strokes) strokes")
            .accessibilityAddTraits(selected ? .isSelected : [])
            .accessibilityIdentifier("note.page.\(page.index + 1)")
            .overlay(alignment: .bottomLeading) {
                if selected { pageMenu(page) }
            }
            Text("\(page.index + 1)")
                .font(.caption2.monospacedDigit())
                .foregroundStyle(.secondary)
                .accessibilityHidden(true)
        }
        .id(page.id)
    }

    private func pageMenu(_ page: NotePage) -> some View {
        Menu {
            Button("Add Page After", systemImage: "plus") { controller.addPage(after: page.id) }
                .disabled(!model.canAddPage)
            Button("Move Up", systemImage: "arrow.up") { controller.movePage(page.id, by: -1) }
                .disabled(page.index == 0)
            Button("Move Down", systemImage: "arrow.down") { controller.movePage(page.id, by: 1) }
                .disabled(page.index >= model.note.pages.count - 1)
            Button("Template Settings", systemImage: "doc.richtext") { editTemplate(page.id) }
            if !page.loosePictures.isEmpty {
                Button("Remove Top Photo", systemImage: "photo.badge.minus") { model.removeTopPicture(pageID: page.id) }
            }
            Divider()
            Button("Erase Page", systemImage: "eraser", role: .destructive) { erasePage(page.id) }
            Button("Delete Page", systemImage: "trash", role: .destructive) { controller.deletePage(page.id) }
        } label: {
            Image(systemName: "ellipsis")
                .font(.system(size: 13, weight: .semibold))
                .foregroundStyle(Color.noteOutline)
                .frame(width: 26, height: 26)
                .background(Color.noteControl, in: Circle())
                .overlay(Circle().strokeBorder(Color.noteOutline, lineWidth: 1.2))
                .padding(8)
                .contentShape(Rectangle())
        }
        .accessibilityLabel("Page \(page.index + 1) actions")
        .accessibilityIdentifier("note.page.menu")
    }
}

/// One page as the editor shows it, drawn again a moment after its ink,
/// paper or pictures change.
private struct NotePageThumbnail: View {
    let model: NoteEditorModel
    let page: NotePage
    /// The model's change counter for the page.
    let version: Int
    @State private var image: UIImage?
    @Environment(\.colorScheme) private var scheme
    @Environment(\.displayScale) private var displayScale

    private struct Key: Equatable {
        let page: NotePage
        let version: Int
        let dark: Bool
    }

    var body: some View {
        ZStack {
            Color(uiColor: page.paperColor.uiColor(dark: scheme == .dark))
            if let image {
                Image(uiImage: image).resizable().interpolation(.high)
            }
        }
        .aspectRatio(aspect, contentMode: .fit)
        .task(id: Key(page: page, version: version, dark: scheme == .dark)) {
            let (page, dark, load) = (page, scheme == .dark, model.pictureFile)
            let drawing = model.drawing(for: page.id)
            let maxPixel = NotePageManager.width * displayScale
            let rendered = await Task.detached(priority: .utility) {
                NotePageSnapshot.image(page: page, drawing: drawing, dark: dark, maxPixel: maxPixel, pictures: load)
            }.value
            if !Task.isCancelled, let rendered { image = rendered }
        }
    }

    private var aspect: CGFloat {
        let size = NoteDocumentLayout.size(of: page)
        return size.width / size.height
    }
}
#endif
