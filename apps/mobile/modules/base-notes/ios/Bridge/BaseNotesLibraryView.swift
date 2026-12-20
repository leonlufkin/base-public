import ExpoModulesCore
import SwiftUI
import UIKit

/// The notes library as a React Native view: SwiftUI's `NotesLibraryView`
/// in a hosting controller that is a child of the screen's view controller,
/// so its navigation, sheets and safe area behave as in a native app.
///
/// The library brings its own navigation bar; the screen that mounts this
/// view shows no header of its own.
final class BaseNotesLibraryView: ExpoView {
  let onOpenThread = EventDispatcher()
  let onAccessDenied = EventDispatcher()

  /// The props as JavaScript last set them, applied together by `propsDidUpdate`.
  var inputs = BaseNotesInputs()
  private var hosting: UIHostingController<NotesLibraryView<EmptyView>>?

  required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    clipsToBounds = true
  }

  /// Called once per update, after every changed prop was set.
  func propsDidUpdate() {
    let environment = BaseNotesHost.shared.configure(inputs, from: self)
    if hosting == nil {
      hosting = UIHostingController(rootView: NotesLibraryView(environment: environment))
    }
    attach()
  }

  override func didMoveToWindow() {
    super.didMoveToWindow()
    if window == nil {
      detach()
    } else {
      attach()
      BaseNotesHost.shared.present(self)
    }
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    hosting?.view.frame = bounds
  }

  private var parentController: UIViewController? {
    var responder = next
    while let current = responder {
      if let controller = current as? UIViewController { return controller }
      responder = current.next
    }
    return nil
  }

  private func attach() {
    guard let hosting, window != nil, hosting.view.superview !== self else { return }
    // Without a parent controller the library still shows; it only cannot
    // take part in the screen's appearance and rotation callbacks.
    let parent = parentController
    parent?.addChild(hosting)
    hosting.view.frame = bounds
    hosting.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
    addSubview(hosting.view)
    if let parent { hosting.didMove(toParent: parent) }
  }

  private func detach() {
    guard let hosting, hosting.view.superview === self else { return }
    hosting.willMove(toParent: nil)
    hosting.view.removeFromSuperview()
    hosting.removeFromParent()
  }
}
