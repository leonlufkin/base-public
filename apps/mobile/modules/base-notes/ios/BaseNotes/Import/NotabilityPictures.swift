import CoreGraphics
import Foundation
import ImageIO

/// Turns a picture of a Notability note into the file Base stores for it.
///
/// The file is kept byte for byte when it can be: a PNG, JPEG or HEIC under
/// the blob limit that Notability shows whole and unmirrored. Otherwise the
/// part that shows is drawn again and encoded: Notability keeps the photo as
/// taken and records the crop beside it (`FigureCropRectKey`, in the file's
/// pixels from its top-left corner), and a Base picture has no crop.
enum NotabilityPictures {
    /// Largest picture file read.
    static let maximumFileBytes = 256 << 20
    /// Longest side, in pixels, of a picture that has to be drawn again. A
    /// page is under 1500 pixels wide at the scale Base renders it.
    static let maximumRedrawnPixel = 4096
    /// A file that claims more pixels than this is not decoded: a camera
    /// takes 48 million, and a small file can claim billions.
    static let maximumPixels = 200e6

    enum Failure: Error {
        case skipped(String)
    }

    private static let keptTypes: Set<String> = ["public.png", "public.jpeg", "public.heic"]

    /// Whether `file(for:in:)` would find a file to read for `picture`,
    /// judged by the file's entry alone: nothing is opened or decoded.
    static func hasFile(for picture: NotabilityDocument.Picture, in folder: URL) -> Bool {
        guard !picture.relativePath.isEmpty,
              let url = NotabilityReader.resolve(picture.relativePath, in: folder),
              let attributes = try? FileManager.default.attributesOfItem(atPath: url.path),
              attributes[.type] as? FileAttributeType == .typeRegular,
              let size = (attributes[.size] as? NSNumber)?.intValue, size > 0, size <= maximumFileBytes else {
            return false
        }
        return FileManager.default.isReadableFile(atPath: url.path)
    }

    /// The bytes to store for `picture`.
    static func file(for picture: NotabilityDocument.Picture, in folder: URL) throws -> Data {
        guard !picture.relativePath.isEmpty else { throw Failure.skipped("it names no file") }
        guard let url = NotabilityReader.resolve(picture.relativePath, in: folder) else {
            throw Failure.skipped("its file is outside the note")
        }
        let data: Data
        do {
            guard let read = try NotabilityReader.file(url, limit: maximumFileBytes, name: url.lastPathComponent) else {
                throw Failure.skipped("its file is missing")
            }
            data = read
        } catch is NotabilityImportError {
            throw Failure.skipped("its file is too large")
        }
        guard let source = CGImageSourceCreateWithData(data as CFData, nil),
              let type = CGImageSourceGetType(source) as String?,
              let properties = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
              var width = (properties[kCGImagePropertyPixelWidth] as? NSNumber)?.doubleValue,
              var height = (properties[kCGImagePropertyPixelHeight] as? NSNumber)?.doubleValue,
              width >= 1, height >= 1 else {
            throw Failure.skipped("its file is not a picture")
        }
        guard width * height <= maximumPixels else { throw Failure.skipped("its picture is too large to draw") }
        // Orientations 5 to 8 show the stored pixels turned a quarter.
        if let orientation = (properties[kCGImagePropertyOrientation] as? NSNumber)?.intValue, orientation >= 5 {
            swap(&width, &height)
        }
        let whole = CGRect(x: 0, y: 0, width: width, height: height)
        var crop = whole
        if let stated = picture.crop?.standardized.intersection(whole), stated.width >= 1, stated.height >= 1 {
            crop = stated
        }
        let isCropped = crop.width < width - 0.5 || crop.height < height - 0.5
        let isMirrored = picture.flippedHorizontally || picture.flippedVertically
        if !isCropped, !isMirrored, keptTypes.contains(type), data.count <= NoteLimits.maximumBlobBytes {
            return data
        }
        guard let image = NotePageRenderer.picture(data: data, maxPixel: maximumRedrawnPixel) else {
            throw Failure.skipped("its file is not a picture")
        }
        // The decoded picture may be smaller than the file's pixels.
        let scaleX = Double(image.width) / width, scaleY = Double(image.height) / height
        let pixels = CGRect(
            x: crop.minX * scaleX, y: crop.minY * scaleY, width: crop.width * scaleX, height: crop.height * scaleY
        ).integral.intersection(CGRect(x: 0, y: 0, width: image.width, height: image.height))
        guard pixels.width >= 1, pixels.height >= 1, let shown = image.cropping(to: pixels),
              let drawn = redraw(shown, mirrored: picture.flippedHorizontally, upsideDown: picture.flippedVertically),
              let encoded = encode(
                drawn, keepExact: type == "public.png" && data.count <= NoteLimits.maximumBlobBytes) else {
            throw Failure.skipped("it cannot be drawn")
        }
        return encoded
    }

    private static func redraw(_ image: CGImage, mirrored: Bool, upsideDown: Bool) -> CGImage? {
        guard mirrored || upsideDown else { return image }
        guard let space = CGColorSpace(name: CGColorSpace.sRGB),
              let context = CGContext(
                data: nil, width: image.width, height: image.height, bitsPerComponent: 8, bytesPerRow: 0,
                space: space, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
              ) else { return nil }
        let size = CGSize(width: image.width, height: image.height)
        context.translateBy(x: mirrored ? size.width : 0, y: upsideDown ? size.height : 0)
        context.scaleBy(x: mirrored ? -1 : 1, y: upsideDown ? -1 : 1)
        context.draw(image, in: CGRect(origin: .zero, size: size))
        return context.makeImage()
    }

    /// PNG when the source was one and the result fits a blob, else JPEG,
    /// at lower quality until it fits.
    private static func encode(_ image: CGImage, keepExact: Bool) -> Data? {
        if keepExact, let png = NotePageRenderer.pngData(image), png.count <= NoteLimits.maximumBlobBytes {
            return png
        }
        for quality in [0.9, 0.75, 0.5, 0.25] {
            let data = NSMutableData()
            guard let destination = CGImageDestinationCreateWithData(data, "public.jpeg" as CFString, 1, nil) else {
                return nil
            }
            let options = [kCGImageDestinationLossyCompressionQuality: quality] as CFDictionary
            CGImageDestinationAddImage(destination, image, options)
            if CGImageDestinationFinalize(destination), data.length <= NoteLimits.maximumBlobBytes {
                return data as Data
            }
        }
        return nil
    }
}
