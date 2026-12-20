import CoreGraphics
import Foundation
import Vision

public enum NoteRecognitionError: Error, LocalizedError {
    case unreadableImage
    public var errorDescription: String? { "The page image could not be read for text recognition." }
}

/// Handwriting (and print) to text with Vision, on the rendered page image.
public enum NoteTextRecognizer {
    /// Recognizes the text in `image`, one line of the page per line of the
    /// result, top to bottom. The work runs on a background queue, never on
    /// the caller's actor, and stops when the calling task is cancelled.
    public static func recognize(image: CGImage, languages: [String] = []) async throws -> String {
        let job = Job(image: image, languages: languages)
        return try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { continuation in
                DispatchQueue.global(qos: .userInitiated).async {
                    continuation.resume(with: Result { try job.run() })
                }
            }
        } onCancel: {
            job.cancel()
        }
    }

    /// Recognizes the text of a page image stored as PNG.
    public static func recognize(png: Data, languages: [String] = []) async throws -> String {
        guard let image = NotePageRenderer.decode(png: png) else { throw NoteRecognitionError.unreadableImage }
        return try await recognize(image: image, languages: languages)
    }

    private final class Job: @unchecked Sendable {
        private let image: CGImage
        private let request = VNRecognizeTextRequest()
        private let lock = NSLock()
        private var cancelled = false

        init(image: CGImage, languages: [String]) {
            self.image = image
            request.recognitionLevel = .accurate
            request.usesLanguageCorrection = true
            if !languages.isEmpty { request.recognitionLanguages = languages }
        }

        func cancel() {
            lock.withLock { cancelled = true }
            request.cancel()
        }

        func run() throws -> String {
            if lock.withLock({ cancelled }) { throw CancellationError() }
            do {
                try VNImageRequestHandler(cgImage: image, options: [:]).perform([request])
            } catch {
                if lock.withLock({ cancelled }) { throw CancellationError() }
                throw error
            }
            if lock.withLock({ cancelled }) { throw CancellationError() }
            // Vision's origin is the bottom-left corner: larger y is higher
            // on the page.
            let lines = (request.results ?? [])
                .sorted {
                    let (a, b) = ($0.boundingBox, $1.boundingBox)
                    // Boxes that overlap vertically by half share a line.
                    if abs(a.midY - b.midY) > min(a.height, b.height) / 2 { return a.midY > b.midY }
                    return a.minX < b.minX
                }
                .compactMap { $0.topCandidates(1).first?.string }
            return lines.joined(separator: "\n")
                .truncatedUTF8(maximumBytes: NoteLimits.maximumRecognizedTextBytes)
        }
    }
}
