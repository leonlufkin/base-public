import Foundation

/// File primitives of the on-device library: private permissions and writes
/// that either land whole or leave the previous file untouched.
enum NoteFiles {
    /// Marks a file that is still being written. A crash leaves such a file
    /// behind; it is never read and is swept when the library opens.
    static let temporaryMarker = ".tmp-"

    struct POSIXFailure: Error, LocalizedError, Equatable {
        let operation: String
        let path: String
        let code: Int32
        var errorDescription: String? {
            "\(operation) \(path): \(String(cString: strerror(code)))"
        }
    }

    static func ensureDirectory(_ url: URL) throws {
        try FileManager.default.createDirectory(
            at: url,
            withIntermediateDirectories: true,
            attributes: [.posixPermissions: 0o700]
        )
    }

    /// Writes `data` to `url` so a reader sees either the previous content or
    /// all of the new content: the bytes go to a sibling temporary file, are
    /// flushed, and replace `url` in one rename. `beforeRename` lets a test
    /// interrupt the write at the point a crash would do the most damage.
    static func writeAtomically(
        _ data: Data,
        to url: URL,
        beforeRename: ((URL) throws -> Void)? = nil
    ) throws {
        let directory = url.deletingLastPathComponent()
        let temporary = directory.appendingPathComponent(
            ".\(url.lastPathComponent)\(temporaryMarker)\(UUID().uuidString)"
        )
        let descriptor = open(temporary.path, O_WRONLY | O_CREAT | O_EXCL, 0o600)
        guard descriptor >= 0 else {
            throw POSIXFailure(operation: "create", path: temporary.path, code: errno)
        }
        var isOpen = true
        do {
            // The process umask may be looser or tighter than 0600.
            guard fchmod(descriptor, 0o600) == 0 else {
                throw POSIXFailure(operation: "chmod", path: temporary.path, code: errno)
            }
            try data.withUnsafeBytes { (buffer: UnsafeRawBufferPointer) in
                var offset = 0
                while offset < buffer.count {
                    let written = write(descriptor, buffer.baseAddress! + offset, buffer.count - offset)
                    if written < 0 {
                        if errno == EINTR { continue }
                        throw POSIXFailure(operation: "write", path: temporary.path, code: errno)
                    }
                    offset += written
                }
            }
            guard fsync(descriptor) == 0 else {
                throw POSIXFailure(operation: "fsync", path: temporary.path, code: errno)
            }
            isOpen = false
            guard close(descriptor) == 0 else {
                throw POSIXFailure(operation: "close", path: temporary.path, code: errno)
            }
            try beforeRename?(url)
            guard rename(temporary.path, url.path) == 0 else {
                throw POSIXFailure(operation: "rename", path: url.path, code: errno)
            }
        } catch {
            if isOpen { close(descriptor) }
            unlink(temporary.path)
            throw error
        }
        // The rename is durable once the directory entry is flushed.
        let directoryDescriptor = open(directory.path, O_RDONLY)
        if directoryDescriptor >= 0 {
            fsync(directoryDescriptor)
            close(directoryDescriptor)
        }
    }

    /// Removes interrupted writes from `directory`.
    static func sweepTemporaryFiles(in directory: URL) {
        let names = (try? FileManager.default.contentsOfDirectory(atPath: directory.path)) ?? []
        for name in names where name.hasPrefix(".") && name.contains(temporaryMarker) {
            try? FileManager.default.removeItem(at: directory.appendingPathComponent(name))
        }
    }
}
