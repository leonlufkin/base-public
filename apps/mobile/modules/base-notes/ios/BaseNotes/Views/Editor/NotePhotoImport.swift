import CoreGraphics
import Foundation
import ImageIO

/// Turns a picked photo into a file a page can hold.
enum NotePhotoImport {
    /// The formats a page picture is stored in.
    static let storedTypes: Set<String> = ["public.png", "public.jpeg", "public.heic"]

    /// `data` itself when it is a PNG, JPEG or HEIC within the blob limit;
    /// otherwise the picture decoded (upright, bounded) and written as PNG,
    /// or as JPEG when the PNG would be over the limit. Nil when `data` is
    /// not a picture.
    static func file(from data: Data) -> Data? {
        guard let source = CGImageSourceCreateWithData(data as CFData, nil),
              CGImageSourceGetCount(source) > 0 else { return nil }
        let type = CGImageSourceGetType(source) as String?
        if let type, storedTypes.contains(type), data.count <= NoteLimits.maximumBlobBytes { return data }
        guard let image = NotePageRenderer.picture(data: data) else { return nil }
        if let png = NotePageRenderer.pngData(image), png.count <= NoteLimits.maximumBlobBytes { return png }
        return jpeg(image)
    }

    private static func jpeg(_ image: CGImage) -> Data? {
        let data = NSMutableData()
        guard let destination = CGImageDestinationCreateWithData(data, "public.jpeg" as CFString, 1, nil) else {
            return nil
        }
        let options = [kCGImageDestinationLossyCompressionQuality: 0.9] as CFDictionary
        CGImageDestinationAddImage(destination, image, options)
        guard CGImageDestinationFinalize(destination), data.length <= NoteLimits.maximumBlobBytes else { return nil }
        return data as Data
    }
}
