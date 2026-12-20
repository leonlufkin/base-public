import ExpoModulesCore

/// The native notes library for React Native. JavaScript reaches it through
/// `@t3tools/mobile-base-notes`, which is where the props and events below
/// are typed.
public final class BaseNotesModule: Module {
  public func definition() -> ModuleDefinition {
    Name("BaseNotes")

    // False on platforms without the PencilKit editor.
    Constant("isAvailable") { true }

    View(BaseNotesLibraryView.self) {
      ViewName("BaseNotesLibraryView")

      // `{ baseUrl, hostKey, hostName }`, or null while no environment can
      // take notes: the library then keeps them on the device and sync is idle.
      Prop("connection") { (view: BaseNotesLibraryView, connection: [String: Any]?) in
        view.inputs.connection = connection.flatMap { fields in
          BaseNotesInputs.connection(
            baseUrl: fields["baseUrl"] as? String ?? "",
            hostKey: fields["hostKey"] as? String ?? "",
            hostName: fields["hostName"] as? String ?? ""
          )
        }
      }

      Prop("deviceName") { (view: BaseNotesLibraryView, deviceName: String) in
        view.inputs.deviceName = deviceName
      }

      // Threads a note can be handed to: `[{ id, name }]`.
      Prop("handoffSessions") { (view: BaseNotesLibraryView, sessions: [[String: Any]]) in
        view.inputs.sessions = BaseNotesInputs.sessions(
          sessions.prefix(BaseNotesInputs.maximumSessions).map { fields in
            (id: fields["id"] as? String ?? "", name: fields["name"] as? String ?? "")
          }
        )
      }

      // Project folders a new thread can start in, most recent first.
      Prop("handoffDirectories") { (view: BaseNotesLibraryView, directories: [String]) in
        view.inputs.directories = BaseNotesInputs.directories(directories)
      }

      Events("onOpenThread", "onAccessDenied")

      OnViewDidUpdateProps { (view: BaseNotesLibraryView) in
        view.propsDidUpdate()
      }
    }
  }
}
