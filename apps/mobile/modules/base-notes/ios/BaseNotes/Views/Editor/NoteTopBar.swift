#if os(iOS)
import SwiftUI

/// Sizes of the bar's parts, in points.
enum NoteBarMetrics {
    /// Width one tool takes in the toolbox and one action in the group on
    /// the right.
    static let cell: CGFloat = 42
    static let toolboxHeight: CGFloat = 48
    static let buttonHeight: CGFloat = 46
    static let toolboxRadius: CGFloat = 12
    static let buttonRadius: CGFloat = 10
    static let topPadding: CGFloat = 8
    static let bottomPadding: CGFloat = 16
    static let sidePadding: CGFloat = 20
}

/// What the bar shows of the editor's state and what its controls do. The
/// screen owns the state; the bar only draws it.
struct NoteTopBarState {
    var canUndo = false
    var canRedo = false
    var showsText = false
    var showsPages = false
    var fingerDrawing = false
    /// Nil when the app offers no dictation: the microphone is left out.
    var dictation: (available: Bool, listening: Bool)?
    var canAddPage = true
    var pageCount = 1
    /// The page in view, counted from 1.
    var currentPage = 1
}

struct NoteTopBarActions {
    var back: () -> Void = {}
    var undo: () -> Void = {}
    var redo: () -> Void = {}
    var toggleText: () -> Void = {}
    var togglePages: () -> Void = {}
    var toggleFinger: () -> Void = {}
    var toggleDictation: () -> Void = {}
    var handOff: () -> Void = {}
    var addPage: () -> Void = {}
    var addPhoto: () -> Void = {}
    var editPageTemplate: () -> Void = {}
    var editNoteTemplate: () -> Void = {}
    var rename: () -> Void = {}
    var goToPage: () -> Void = {}
    /// Clears the ink of the page in view; the eraser's popover has asked.
    var erasePage: () -> Void = {}
    var deleteNote: () -> Void = {}
}

/// The bar across the top of the editor: back on the left, the toolbox in
/// the middle, and undo, redo, more, hand off and pages on the right.
struct NoteTopBar: View {
    @ObservedObject var tools: NoteToolSettings
    let state: NoteTopBarState
    let actions: NoteTopBarActions

    var body: some View {
        VStack(spacing: 0) {
            ViewThatFits(in: .horizontal) {
                // The toolbox sits in the middle of the screen whenever the
                // two sides leave it room there.
                HStack(spacing: 12) {
                    backButton.frame(maxWidth: .infinity, alignment: .leading)
                    toolbox.fixedSize()
                    actionGroup.frame(maxWidth: .infinity, alignment: .trailing)
                }
                VStack(spacing: 8) {
                    HStack {
                        backButton
                        Spacer(minLength: 8)
                        actionGroup
                    }
                    ScrollView(.horizontal, showsIndicators: false) { toolbox.padding(.vertical, 6) }
                        .padding(.vertical, -6)
                }
            }
            .padding(.horizontal, NoteBarMetrics.sidePadding)
            .padding(.top, NoteBarMetrics.topPadding)
            .padding(.bottom, NoteBarMetrics.bottomPadding)
            Rectangle().fill(Color.noteHairline).frame(height: 1)
        }
        .background(Color.noteBar.ignoresSafeArea(edges: .top))
    }

    private var backButton: some View {
        Button(action: actions.back) {
            NoteBarSymbol(name: "arrow.left", size: 19)
                .frame(width: NoteBarMetrics.buttonHeight, height: NoteBarMetrics.buttonHeight)
                .background(NoteControlBackground(radius: NoteBarMetrics.buttonRadius))
        }
        .buttonStyle(NoteBarButtonStyle())
        .accessibilityLabel("Back to Notes")
        .accessibilityIdentifier("note.back")
    }

    private var toolbox: some View {
        NoteToolboxView(tools: tools, state: state, actions: actions)
    }

    private var actionGroup: some View {
        HStack(spacing: 0) {
            barButton("arrow.uturn.backward", label: "Undo", id: "note.undo", enabled: state.canUndo, action: actions.undo)
            barButton("arrow.uturn.forward", label: "Redo", id: "note.redo", enabled: state.canRedo, action: actions.redo)
            Menu {
                Button("Rename", systemImage: "pencil", action: actions.rename)
                Button("Template Settings", systemImage: "doc.richtext", action: actions.editNoteTemplate)
                Button("Go to Page", systemImage: "arrow.right.doc.on.clipboard", action: actions.goToPage)
                    .disabled(state.pageCount < 2)
                Divider()
                Button("Delete Note", systemImage: "trash", role: .destructive, action: actions.deleteNote)
            } label: {
                NoteBarSymbol(name: "ellipsis.circle", size: 22).frame(width: NoteBarMetrics.cell, height: NoteBarMetrics.buttonHeight)
            }
            .accessibilityLabel("More")
            .accessibilityIdentifier("note.more")
            barButton("paperplane", label: "Hand Off", id: "note.handoff", action: actions.handOff)
            Button(action: actions.togglePages) {
                NoteToolIcon(kind: .pages, active: state.showsPages)
                    .frame(width: NoteBarMetrics.cell, height: NoteBarMetrics.buttonHeight)
                    .contentShape(Rectangle())
            }
            .buttonStyle(NoteBarButtonStyle())
            .accessibilityLabel("Pages")
            .accessibilityValue(state.showsPages ? "Shown" : "Hidden")
            .accessibilityIdentifier("note.pages")
        }
        .padding(.horizontal, 7)
        .background(NoteControlBackground(radius: NoteBarMetrics.buttonRadius))
    }

    private func barButton(_ symbol: String, label: String, id: String, enabled: Bool = true, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            NoteBarSymbol(name: symbol, size: 19)
                .opacity(enabled ? 1 : 0.35)
                .frame(width: NoteBarMetrics.cell, height: NoteBarMetrics.buttonHeight)
                .contentShape(Rectangle())
        }
        .buttonStyle(NoteBarButtonStyle())
        .disabled(!enabled)
        .accessibilityLabel(label)
        .accessibilityIdentifier(id)
    }
}

/// A press dims the glyph; nothing else moves.
struct NoteBarButtonStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label.opacity(configuration.isPressed ? 0.45 : 1)
    }
}

/// The toolbox: the writing tools, text, selection, add, microphone, the
/// finger switch, and a chevron that opens the active tool's favourite
/// styles beside them.
struct NoteToolboxView: View {
    @ObservedObject var tools: NoteToolSettings
    let state: NoteTopBarState
    let actions: NoteTopBarActions
    @State private var styleTool: NoteTool?
    @State private var showsEraser = false
    @Environment(\.colorScheme) private var scheme

    private var box: NoteToolbox { tools.effectiveToolbox }

    var body: some View {
        HStack(spacing: 0) {
            toolButton(.pen, .pen)
            toolButton(.pencil, .pencil)
            toolButton(.highlighter, .highlighter)
            toolButton(.eraser, .eraser)
                .popover(isPresented: $showsEraser, arrowEdge: .top) {
                    NoteEraserPopover(tools: tools, pageNumber: state.currentPage, erasePage: {
                        showsEraser = false
                        actions.erasePage()
                    })
                }
            cell(label: "Text", id: "note.tool.text", selected: state.showsText, action: actions.toggleText) {
                NoteToolIcon(kind: .text, active: state.showsText)
            }
            toolButton(.select, .select)
            addMenu
            if let dictation = state.dictation {
                cell(
                    label: dictation.listening ? "Stop Dictation" : "Dictate", id: "note.tool.microphone",
                    selected: dictation.listening, action: actions.toggleDictation
                ) {
                    NoteBarSymbol(
                        name: dictation.listening ? "mic.fill" : "mic",
                        color: dictation.listening ? .red : .noteOutline, size: 21
                    )
                    .opacity(dictation.available ? 1 : 0.35)
                }
                .disabled(!dictation.available)
            }
            divider
            cell(label: "Draw with Finger", id: "note.tool.finger", selected: state.fingerDrawing, action: actions.toggleFinger) {
                // The standard pointing hand, turned to point up and right.
                NoteBarSymbol(
                    name: state.fingerDrawing ? "hand.point.up.left.fill" : "hand.point.up.left",
                    color: state.fingerDrawing ? .noteActive : .noteOutline, size: 23, mirrored: true
                )
            }
            if box.expanded {
                divider
                ForEach(0..<NoteInkToolState.favoriteCount, id: \.self) { favorite($0) }
            }
            Button {
                withAnimation(.easeInOut(duration: 0.2)) { tools.update { $0.expanded.toggle() } }
            } label: {
                NoteBarSymbol(name: "chevron.right", color: .noteActive, size: 15)
                    .rotationEffect(.degrees(box.expanded ? 180 : 0))
                    .frame(width: NoteBarMetrics.cell, height: NoteBarMetrics.toolboxHeight)
                    .contentShape(Rectangle())
            }
            .buttonStyle(NoteBarButtonStyle())
            .accessibilityLabel(box.expanded ? "Hide Favourite Styles" : "Show Favourite Styles")
            .accessibilityIdentifier("note.toolbox.expand")
        }
        .padding(.leading, 15)
        .padding(.trailing, 5)
        .frame(height: NoteBarMetrics.toolboxHeight)
        .background(NoteControlBackground(radius: NoteBarMetrics.toolboxRadius))
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("note.toolbox")
    }

    private var divider: some View {
        Rectangle().fill(Color.noteHairline).frame(width: 1, height: 28).padding(.horizontal, 5)
    }

    /// A writing tool, the eraser or the selection tool. A tap selects it;
    /// a tap on the tool already active opens its styles.
    private func toolButton(_ tool: NoteTool, _ icon: NoteToolIcon.Kind) -> some View {
        let selected = box.tool == tool
        return cell(label: tool.name, id: "note.tool.\(tool.rawValue)", selected: selected, action: {
            guard selected else { return tools.select(tool) }
            if tool.isInking { styleTool = tool } else if tool == .eraser { showsEraser = true }
        }) {
            NoteToolIcon(
                kind: icon, active: selected,
                tip: tool.isInking ? Color(uiColor: NoteEditorTheme.display(box[tool].style.color, in: scheme)) : nil
            )
        }
        .popover(
            isPresented: Binding(get: { styleTool == tool }, set: { if !$0, styleTool == tool { styleTool = nil } }),
            arrowEdge: .top
        ) {
            NoteInkStylePopover(tools: tools, tool: tool)
        }
    }

    private func cell<Icon: View>(
        label: String, id: String, selected: Bool, action: @escaping () -> Void, @ViewBuilder icon: () -> Icon
    ) -> some View {
        Button(action: action) {
            icon()
                .frame(width: NoteBarMetrics.cell, height: NoteBarMetrics.toolboxHeight)
                .contentShape(Rectangle())
        }
        .buttonStyle(NoteBarButtonStyle())
        .accessibilityLabel(label)
        .accessibilityAddTraits(selected ? .isSelected : [])
        .accessibilityIdentifier(id)
    }

    private var addMenu: some View {
        Menu {
            Button("Add Page", systemImage: "plus.rectangle.portrait", action: actions.addPage)
                .disabled(!state.canAddPage)
            Button("Photo", systemImage: "photo", action: actions.addPhoto)
            Button("Page Template", systemImage: "doc", action: actions.editPageTemplate)
        } label: {
            NoteBarSymbol(name: "plus.circle", size: 23)
                .frame(width: NoteBarMetrics.cell, height: NoteBarMetrics.toolboxHeight)
                .contentShape(Rectangle())
        }
        .accessibilityLabel("Add")
        .accessibilityIdentifier("note.tool.add")
    }

    /// One favourite style of the tool on show: its colour as the page
    /// shows it, with a dot as thick as it draws.
    private func favorite(_ index: Int) -> some View {
        let tool = box.styleTool
        let style = box[tool].favorites.indices.contains(index) ? box[tool].favorites[index] : box[tool].style
        let current = box.tool == tool && box[tool].style == style
        return Button {
            tools.useFavorite(index, of: tool)
        } label: {
            NoteStyleSwatch(style: style, tool: tool, selected: current, diameter: 28)
                .frame(width: 38, height: NoteBarMetrics.toolboxHeight)
                .contentShape(Rectangle())
        }
        .buttonStyle(NoteBarButtonStyle())
        .accessibilityLabel("\(tool.name) favourite \(index + 1)")
        .accessibilityAddTraits(current ? .isSelected : [])
        .accessibilityIdentifier("note.favorite.\(index + 1)")
    }
}
#endif
