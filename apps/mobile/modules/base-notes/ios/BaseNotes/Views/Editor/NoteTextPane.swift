#if os(iOS)
import SwiftUI

/// The note's typed text, Markdown source, beside the pages. Base keeps
/// typed text next to the handwriting rather than on the page.
struct NoteTextPane: View {
    @ObservedObject var model: NoteEditorModel
    @ObservedObject var dictation: NoteDictationModel
    /// True while the pane takes the whole editor and the pages are hidden.
    @Binding var expanded: Bool
    @FocusState.Binding var focused: Bool

    var body: some View {
        VStack(spacing: 0) {
            HStack(spacing: 10) {
                Text("Typed text · Markdown")
                    .font(.caption)
                    .foregroundStyle(.secondary)
                Spacer(minLength: 0)
                if dictation.isListening {
                    Label("Listening", systemImage: "mic.fill")
                        .font(.caption)
                        .foregroundStyle(.red)
                } else if let error = dictation.error {
                    Text(error).font(.caption).foregroundStyle(.red).lineLimit(2)
                }
                Button {
                    expanded.toggle()
                } label: {
                    Image(systemName: expanded ? "arrow.down.right.and.arrow.up.left" : "arrow.up.left.and.arrow.down.right")
                        .font(.system(size: 14, weight: .medium))
                        .foregroundStyle(Color.noteOutline)
                        .frame(width: 32, height: 32)
                        .contentShape(Rectangle())
                }
                .buttonStyle(NoteBarButtonStyle())
                .accessibilityLabel(expanded ? "Show Pages Beside Text" : "Show Text Only")
                .accessibilityIdentifier("note.text.expand")
            }
            .padding(.leading, 14)
            .padding(.trailing, 6)
            .frame(height: 38)
            Rectangle().fill(Color.noteHairline).frame(height: 1)
            TextEditor(text: Binding(get: { model.note.text }, set: { model.setText($0) }))
                .font(.system(.body, design: .monospaced))
                .scrollContentBackground(.hidden)
                .padding(.horizontal, 8)
                .focused($focused)
                .accessibilityIdentifier("note.text")
        }
        .background(Color.noteBar)
    }
}
#endif
