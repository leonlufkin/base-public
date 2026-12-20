import CoreGraphics
import SwiftUI

/// Decoded page pictures, kept while memory allows, so scrolling a grid does
/// not decode the same PNG again.
private final class NotePageImageCache: @unchecked Sendable {
    static let shared = NotePageImageCache()
    private final class Box { let image: CGImage; init(_ image: CGImage) { self.image = image } }
    private let cache = NSCache<NSString, Box>()

    init() { cache.countLimit = 300 }

    func image(for key: String) -> CGImage? { cache.object(forKey: key as NSString)?.image }
    func store(_ image: CGImage, for key: String) { cache.setObject(Box(image), forKey: key as NSString) }
}

/// A page as stored in the library: its rendered image, or its bare paper
/// while it has no ink. `maxPixel` nil shows the full image.
struct NotePageImage: View {
    let library: NotesLibrary
    let noteID: String
    let page: NotePage
    var maxPixel: Int? = NotePageRenderer.thumbnailMaxPixel

    @State private var image: CGImage?

    private var key: String {
        "\(noteID)/\(page.imageSHA256)/\(page.paper.rawValue)/\(page.paperColor.rawValue)/\(page.lineSpacing)/\(page.width)x\(page.height)/\(maxPixel ?? 0)"
    }

    var body: some View {
        ZStack {
            Color(cgColor: page.paperColor.lightFill)
            if let image {
                Image(decorative: image, scale: 1)
                    .resizable()
                    .interpolation(.high)
            }
        }
        .aspectRatio(page.width / max(page.height, 1), contentMode: .fit)
        .task(id: key) {
            if let cached = NotePageImageCache.shared.image(for: key) {
                image = cached
                return
            }
            let (library, noteID, page, maxPixel, key) = (library, noteID, page, maxPixel, key)
            // Decoding a page-sized PNG is too slow for the main actor.
            let loaded = await Task.detached(priority: .userInitiated) { () -> CGImage? in
                let stored = page.imageSHA256.isEmpty ? nil : library.blob(noteID: noteID, digest: page.imageSHA256)
                let image: CGImage?
                if let stored {
                    image = maxPixel.map { NotePageRenderer.thumbnail(png: stored, maxPixel: $0) }
                        ?? NotePageRenderer.decode(png: stored)
                } else if let maxPixel {
                    image = NotePageRenderer.thumbnail(page: page, drawing: nil, maxPixel: maxPixel)
                } else {
                    image = NotePageRenderer.image(page: page, drawing: nil)
                }
                if let image { NotePageImageCache.shared.store(image, for: key) }
                return image
            }.value
            if !Task.isCancelled { image = loaded }
        }
    }
}

/// The badge that says whether a note has reached the daemon.
struct NoteSyncBadge: View {
    let state: NoteSyncState?

    var body: some View {
        switch state {
        case .synced:
            Image(systemName: "checkmark.icloud").foregroundStyle(.secondary)
                .accessibilityLabel("Synced")
        case .pending:
            Image(systemName: "arrow.triangle.2.circlepath.icloud").foregroundStyle(.orange)
                .accessibilityLabel("Waiting to sync")
        case .failed(let message):
            Image(systemName: "exclamationmark.icloud").foregroundStyle(.red)
                .accessibilityLabel("Sync failed: \(message)")
                .help(message)
        case nil:
            Image(systemName: "icloud.slash").foregroundStyle(.tertiary)
                .accessibilityLabel("Only on this device")
        }
    }
}

extension PaperStyle {
    var displayName: String {
        switch self {
        case .blank: return "Blank"
        case .ruled: return "Ruled"
        case .grid: return "Grid"
        case .dots: return "Dots"
        }
    }
}
