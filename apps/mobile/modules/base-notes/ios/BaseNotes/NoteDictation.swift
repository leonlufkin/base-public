import Foundation

/// Speech to text, implemented by the app (its dictation engine lives
/// outside this module).
@MainActor
public protocol NoteDictationSource: AnyObject {
    /// False while dictation cannot start: no microphone access, no speech
    /// service, or another dictation in progress elsewhere in the app.
    var isDictationAvailable: Bool { get }
    /// Starts listening. `onText` receives each finished piece of
    /// transcript in order, as soon as it exists. `onFinish` is called
    /// exactly once when listening has ended and no more text follows, with
    /// a message when it ended because of an error.
    func startDictation(
        onText: @escaping @MainActor (String) -> Void,
        onFinish: @escaping @MainActor (String?) -> Void
    )
    /// Stops listening; text still being transcribed arrives before `onFinish`.
    func stopDictation()
}

/// The microphone button's state and the rule for joining dictated text
/// onto what is already written.
@MainActor
public final class NoteDictationModel: ObservableObject {
    @Published public private(set) var isListening = false
    @Published public private(set) var error: String?
    private let source: NoteDictationSource?
    /// Distinguishes the current session from one whose late callbacks
    /// arrive after it was replaced.
    private var session = 0

    public init(source: NoteDictationSource?) {
        self.source = source
    }

    public var isAvailable: Bool { source != nil && (isListening || source?.isDictationAvailable == true) }

    /// Starts dictation, or stops it when it is running. Each piece of
    /// transcript is passed to `insert`.
    public func toggle(insert: @escaping @MainActor (String) -> Void) {
        guard let source else { return }
        if isListening {
            source.stopDictation()
            return
        }
        guard source.isDictationAvailable else {
            error = "Dictation is not available right now."
            return
        }
        session += 1
        let current = session
        isListening = true
        error = nil
        source.startDictation(
            onText: { [weak self] text in
                guard self?.session == current else { return }
                insert(text)
            },
            onFinish: { [weak self] message in
                guard let self, self.session == current else { return }
                self.isListening = false
                self.error = message
            }
        )
    }

    /// Stops a running dictation, for when its text field goes away.
    public func stop() {
        if isListening { source?.stopDictation() }
    }

    /// `text` with a dictated `piece` added at the end, separated by one
    /// space unless the text already ends in whitespace.
    public nonisolated static func appending(_ piece: String, to text: String) -> String {
        let piece = piece.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !piece.isEmpty else { return text }
        guard let last = text.last else { return piece }
        return last.isWhitespace ? text + piece : text + " " + piece
    }
}
