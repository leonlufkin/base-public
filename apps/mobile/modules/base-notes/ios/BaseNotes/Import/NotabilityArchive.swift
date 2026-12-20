import Foundation

/// An `NSKeyedArchiver` property list read as plain data.
///
/// Notability's classes do not exist here, so the archive is never
/// unarchived: it is a table of objects (`$objects`) whose fields point at
/// each other by index, and this type follows those indexes on request.
/// Everything in the file is untrusted, so every accessor checks the type
/// and the bounds of what it returns and answers nil for anything else.
struct NotabilityArchive {
    /// Largest archive read. The real `Session.plist` of a long note is a
    /// few megabytes.
    static let maximumBytes = 256 << 20

    private let objects: [Any]
    /// The archive's roots, `$top`.
    let top: [String: Any]

    /// Key a reference is rewritten to before it is followed, see `init`.
    private static let referenceKey = "CF-UID"

    init(data: Data) throws {
        guard data.count <= Self.maximumBytes else { throw NotabilityImportError.tooLarge("Session.plist") }
        // Foundation parses a reference into an opaque CFKeyedArchiverUID
        // with no public accessor. Written as XML the same reference is the
        // dictionary {"CF$UID": index}, and read back under any other key it
        // stays a dictionary. The key cannot occur in the XML except as that
        // markup: text content has its "<" escaped.
        let parsed = try PropertyListSerialization.propertyList(from: data, options: [], format: nil)
        var xml = try PropertyListSerialization.data(fromPropertyList: parsed, format: .xml, options: 0)
        let marker = Data("<key>CF$UID</key>".utf8)
        let replacement = Data("<key>\(Self.referenceKey)</key>".utf8)
        var from = xml.startIndex
        while let found = xml.range(of: marker, in: from..<xml.endIndex) {
            xml.replaceSubrange(found, with: replacement)
            from = found.lowerBound + replacement.count
        }
        guard let root = try PropertyListSerialization.propertyList(from: xml, options: [], format: nil)
                as? [String: Any],
              let objects = root["$objects"] as? [Any] else {
            throw NotabilityImportError.unreadable("Session.plist is not a keyed archive")
        }
        self.objects = objects
        self.top = root["$top"] as? [String: Any] ?? [:]
    }

    /// `value` with a reference followed. A reference to nothing, to an
    /// index outside the table or to another reference is nil.
    func resolve(_ value: Any?) -> Any? {
        guard let value else { return nil }
        var result = value
        if let reference = value as? [String: Any], reference.count == 1,
           let index = reference[Self.referenceKey] as? Int {
            guard objects.indices.contains(index) else { return nil }
            result = objects[index]
            if let again = result as? [String: Any], again.count == 1, again[Self.referenceKey] != nil {
                return nil
            }
        }
        if let text = result as? String, text == "$null" { return nil }
        return result
    }

    func object(_ value: Any?) -> [String: Any]? {
        resolve(value) as? [String: Any]
    }

    func className(_ object: [String: Any]) -> String? {
        self.object(object["$class"])?["$classname"] as? String
    }

    /// Every object in the archive whose class is one of `names`, in file
    /// order.
    func objects(ofClass names: Set<String>) -> [[String: Any]] {
        objects.compactMap { entry in
            guard let object = entry as? [String: Any], let name = className(object),
                  names.contains(name) else { return nil }
            return object
        }
    }

    /// A string stored plainly or as an archived `NSString`.
    func string(_ value: Any?) -> String? {
        let resolved = resolve(value)
        if let text = resolved as? String { return text }
        guard let object = resolved as? [String: Any] else { return nil }
        if let text = object["NS.string"] as? String { return text }
        if let bytes = object["NS.bytes"] as? Data { return String(data: bytes, encoding: .utf8) }
        return nil
    }

    /// Bytes stored plainly or as an archived `NSData`.
    func bytes(_ value: Any?) -> Data? {
        let resolved = resolve(value)
        if let data = resolved as? Data { return data }
        guard let object = resolved as? [String: Any] else { return nil }
        return (object["NS.bytes"] ?? object["NS.data"]) as? Data
    }

    /// A finite number. A boolean is not a number.
    func number(_ value: Any?) -> Double? {
        guard let number = resolve(value) as? NSNumber, CFGetTypeID(number) != CFBooleanGetTypeID() else {
            return nil
        }
        let double = number.doubleValue
        return double.isFinite ? double : nil
    }

    func bool(_ value: Any?) -> Bool {
        (resolve(value) as? NSNumber)?.boolValue ?? false
    }

    /// The elements of an archived `NSArray`, references not yet followed.
    func array(_ value: Any?) -> [Any] {
        let resolved = resolve(value)
        if let plain = resolved as? [Any] { return plain }
        return (resolved as? [String: Any])?["NS.objects"] as? [Any] ?? []
    }

    /// An archived `NSDictionary` with string keys, values not yet followed.
    func dictionary(_ value: Any?) -> [String: Any] {
        guard let object = object(value), let keys = object["NS.keys"] as? [Any],
              let values = object["NS.objects"] as? [Any] else { return [:] }
        var result: [String: Any] = [:]
        for (key, value) in zip(keys, values) {
            if let name = string(key) { result[name] = value }
        }
        return result
    }

    /// An archived `NSDate`.
    func date(_ value: Any?) -> Date? {
        guard let seconds = number(object(value)?["NS.time"]) else { return nil }
        // Year 2001 to 2201: anything else is not a date a note was written.
        guard seconds > 0, seconds < 200 * 366 * 86_400 else { return nil }
        return Date(timeIntervalSinceReferenceDate: seconds)
    }
}

/// Why a Notability note could not be imported.
public enum NotabilityImportError: Error, LocalizedError, Equatable {
    case notANote(String)
    case missing(String)
    case tooLarge(String)
    case unreadable(String)
    case nothingToImport

    public var errorDescription: String? {
        switch self {
        case .notANote(let name): return "“\(name)” is not a Notability note folder (.nbn)."
        case .missing(let file): return "The note has no \(file)."
        case .tooLarge(let file): return "\(file) is too large to read."
        case .unreadable(let detail): return "The note cannot be read: \(detail)."
        case .nothingToImport: return "The note has no handwriting, pictures or text."
        }
    }
}
