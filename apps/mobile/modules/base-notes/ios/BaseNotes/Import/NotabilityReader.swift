import CoreGraphics
import Foundation

/// Reads a Notability `.nbn` folder into a `NotabilityDocument`.
///
/// The format is undocumented and was worked out from real notes (app
/// versions 10 to 16):
///
///     <Title>.nbn/
///       Session.plist                 the note, an NSKeyedArchiver archive
///       metadata.plist                creation and modification dates
///       HandwritingIndex/index.plist  recognized handwriting per page
///       Images/<name>.png             pictures placed on the canvas
///
/// The folder is untrusted. A part that is malformed is left out and noted
/// in `skipped`; the read throws only when there is no note to speak of.
enum NotabilityReader {
    static let folderExtension = "nbn"
    /// Largest handwriting index read.
    static let maximumIndexBytes = 64 << 20

    static func isNoteFolder(_ url: URL) -> Bool {
        var isDirectory: ObjCBool = false
        return url.pathExtension.lowercased() == folderExtension
            && FileManager.default.fileExists(atPath: url.path, isDirectory: &isDirectory)
            && isDirectory.boolValue
    }

    /// The bytes of `Session.plist`, which identify the note's content.
    static func session(in folder: URL) throws -> Data {
        guard isNoteFolder(folder) else { throw NotabilityImportError.notANote(folder.lastPathComponent) }
        let url = folder.appendingPathComponent("Session.plist")
        guard let data = try file(url, limit: NotabilityArchive.maximumBytes, name: "Session.plist") else {
            throw NotabilityImportError.missing("Session.plist")
        }
        return data
    }

    static func read(folder: URL, session: Data) throws -> NotabilityDocument {
        let archive: NotabilityArchive
        do {
            archive = try NotabilityArchive(data: session)
        } catch let error as NotabilityImportError {
            throw error
        } catch {
            throw NotabilityImportError.unreadable("Session.plist is not a property list")
        }
        var document = NotabilityDocument(title: folder.deletingPathExtension().lastPathComponent)
        readDates(into: &document, archive: archive, folder: folder)
        readPaper(into: &document, archive: archive)
        for ink in archive.objects(ofClass: ["InkedSpatialHash"]) {
            NotabilityInkReader.read(ink, archive: archive, into: &document)
        }
        for media in archive.objects(ofClass: ["ImageMediaObject"]) {
            if let picture = picture(media, archive: archive) {
                document.pictures.append(picture)
            } else {
                document.skipped.add(.picture, "its place on the page is missing")
            }
        }
        let unread: [(String, NotabilityImportResult.Skipped.Item, String)] = [
            ("PDFFile", .pdf, "PDF pages are not imported"),
            ("TextBlockMediaObject", .textBox, "text boxes are not imported"),
        ]
        for (name, item, reason) in unread {
            document.skipped.add(item, reason, count: archive.objects(ofClass: [name]).count)
        }
        document.typedText = typedText(archive)
        readRecognizedText(into: &document, folder: folder)
        return document
    }

    // MARK: Files

    /// The file's bytes, nil when it does not exist. Never reads more than
    /// `limit`.
    static func file(_ url: URL, limit: Int, name: String) throws -> Data? {
        guard let attributes = try? FileManager.default.attributesOfItem(atPath: url.path),
              attributes[.type] as? FileAttributeType == .typeRegular,
              let size = (attributes[.size] as? NSNumber)?.intValue else { return nil }
        guard size <= limit else { throw NotabilityImportError.tooLarge(name) }
        return try? Data(contentsOf: url, options: .mappedIfSafe)
    }

    /// The file a note names by relative path, nil when the path leaves the
    /// note folder (by "..", by an absolute path or through a link).
    static func resolve(_ relativePath: String, in folder: URL) -> URL? {
        let parts = relativePath.split(separator: "/", omittingEmptySubsequences: true)
        guard !relativePath.hasPrefix("/"), !parts.isEmpty, parts.count <= 16,
              !parts.contains(where: { $0 == ".." || $0 == "." || $0.contains("\0") }) else { return nil }
        let root = folder.resolvingSymlinksInPath().standardizedFileURL.path
        var url = folder
        for part in parts { url.appendPathComponent(String(part)) }
        let resolved = url.resolvingSymlinksInPath().standardizedFileURL
        return resolved.path.hasPrefix(root.hasSuffix("/") ? root : root + "/") ? resolved : nil
    }

    // MARK: Session

    private static func readDates(into document: inout NotabilityDocument, archive: NotabilityArchive, folder: URL) {
        // metadata.plist holds the dates Notability shows; a copied folder's
        // own dates only say when it was copied.
        let metadataURL = folder.appendingPathComponent("metadata.plist")
        if let data = try? file(metadataURL, limit: 1 << 20, name: "metadata.plist"),
           let metadata = try? NotabilityArchive(data: data) {
            for object in [metadata.object(metadata.top["$0"]), metadata.object(metadata.top["root"])] {
                guard let object else { continue }
                document.created = document.created ?? metadata.date(object["noteCreationDateKey"])
                document.modified = document.modified ?? metadata.date(object["noteModifiedDateKey"])
            }
        }
        if document.created == nil {
            for session in archive.objects(ofClass: ["NoteTakingSession"]) {
                document.created = document.created ?? archive.date(session["creationDate"])
            }
        }
        let sessionURL = folder.appendingPathComponent("Session.plist")
        let attributes = try? FileManager.default.attributesOfItem(atPath: sessionURL.path)
        document.modified = document.modified ?? attributes?[.modificationDate] as? Date
        document.created = document.created ?? attributes?[.creationDate] as? Date ?? document.modified
    }

    private static func readPaper(into document: inout NotabilityDocument, archive: NotabilityArchive) {
        let attributes = archive.objects(ofClass: ["GLModel.PaperAttributes", "Notability.PaperAttributes"]).first ?? [:]
        if let size = archive.string(attributes["paperSize"]) { document.paper.size = size }
        document.paper.landscape = archive.string(attributes["paperOrientation"])?.lowercased() == "landscape"
        document.paper.lineStyle = archive.string(attributes["lineStyle2"]) ?? ""
        for reflow in archive.objects(ofClass: ["NBReflowStateLocked"]) where document.pageWidth <= 0 {
            document.pageWidth = archive.number(reflow["pageWidthInDocumentCoordsKey"]) ?? 0
        }
        if document.pageWidth <= 0, let sizing = archive.string(attributes["paperSizingBehavior"]) {
            // "lockedWidth:716.8:iPad"
            let fields = sizing.split(separator: ":")
            if fields.count >= 2, fields[0] == "lockedWidth", let width = Double(fields[1]), width.isFinite {
                document.pageWidth = width
            }
        }
    }

    private static func picture(_ media: [String: Any], archive: NotabilityArchive) -> NotabilityDocument.Picture? {
        guard let origin = pair(archive.string(media["documentOrigin"])),
              let size = pair(archive.string(media["unscaledContentSize"])) else { return nil }
        let scale = archive.number(media["scale"]).flatMap { $0 > 0 ? $0 : nil } ?? 1
        let figure = archive.object(media["figure"]) ?? [:]
        let background = archive.object(figure["FigureBackgroundObjectKey"]) ?? [:]
        let snapshot = archive.object(background["kImageObjectSnapshotKey"]) ?? [:]
        var picture = NotabilityDocument.Picture(
            relativePath: archive.string(snapshot["relativePath"]) ?? "",
            origin: CGPoint(x: origin.0, y: origin.1),
            size: CGSize(width: size.0 * scale, height: size.1 * scale),
            rotation: archive.number(media["rotationDegrees"]) ?? 0
        )
        picture.flippedHorizontally = archive.bool(media["isFlippedHorizontal"])
        picture.flippedVertically = archive.bool(media["isFlippedVertical"])
        // "{{x, y}, {width, height}}" in the file's pixels; all zero when
        // the picture is not cropped.
        let crop = numbers(archive.string(figure["FigureCropRectKey"]))
        if crop.count == 4, crop[2] > 0, crop[3] > 0 {
            picture.crop = CGRect(x: crop[0], y: crop[1], width: crop[2], height: crop[3])
        }
        return picture
    }

    /// The text typed into the note. Notability keeps it as a backing string
    /// in two archived dictionaries under "stringKey"; the longest one found
    /// is the text. Its attributes (fonts, colours) are not read.
    private static func typedText(_ archive: NotabilityArchive) -> String {
        var best = ""
        for formatted in archive.objects(ofClass: ["FormattedString"]) {
            var holders = [formatted["attributedString"]]
            if let backing = archive.object(formatted["NBAttributedBackingString"]) {
                holders.append(backing["NBAttributedBackingStringCodingKey"])
                holders.append(backing["NBAttributedLayoutStringCodingKey"])
            }
            for holder in holders {
                if let text = archive.string(archive.dictionary(holder)["stringKey"]), text.count > best.count {
                    best = text
                }
            }
        }
        // U+FFFC marks where a picture is anchored in the text.
        let cleaned = best.replacingOccurrences(of: "\u{FFFC}", with: "")
            .trimmingCharacters(in: .whitespacesAndNewlines)
        return cleaned.truncatedUTF8(maximumBytes: NoteLimits.maximumTextBytes)
    }

    // MARK: Handwriting index

    private static func readRecognizedText(into document: inout NotabilityDocument, folder: URL) {
        let url = folder.appendingPathComponent("HandwritingIndex").appendingPathComponent("index.plist")
        guard let data = try? file(url, limit: maximumIndexBytes, name: "index.plist"),
              let root = try? PropertyListSerialization.propertyList(from: data, options: [], format: nil)
                as? [String: Any],
              let pages = root["pages"] as? [String: Any] else { return }
        // Page keys are strings counting from "1".
        for (key, value) in pages {
            guard let number = Int(key), number >= 1, number <= NoteLimits.maximumPages,
                  let text = (value as? [String: Any])?["text"] as? String else { continue }
            let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
            if !trimmed.isEmpty {
                document.recognizedText[number - 1] = trimmed.truncatedUTF8(
                    maximumBytes: NoteLimits.maximumRecognizedTextBytes)
            }
        }
    }

    // MARK: Text forms

    /// The finite numbers in a geometry string such as "{12.5, 30}" or
    /// "{{0, 0}, {10, 20}}", in order. At most eight are read.
    static func numbers(_ text: String?) -> [Double] {
        guard let text, text.utf8.count <= 256 else { return [] }
        var result: [Double] = []
        for field in text.split(whereSeparator: { "{}, ".contains($0) }) {
            guard result.count < 8, let value = Double(field), value.isFinite else { return [] }
            result.append(value)
        }
        return result
    }

    static func pair(_ text: String?) -> (Double, Double)? {
        let values = numbers(text)
        return values.count == 2 ? (values[0], values[1]) : nil
    }
}
