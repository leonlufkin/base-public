import Foundation

/// Whether the connected Base hosts can take notes. Notes are synced and
/// handed off through a daemon's Notes API, which Base has from 0.4 on; an
/// older daemon answers those requests with a bare routing error. The app
/// reports what its fleet looks like and the notes screens say it in words.
public enum NotesHostAvailability: Equatable, Sendable {
    /// Every connected host serves the Notes API.
    case available
    /// Some connected hosts serve the Notes API and others run a Base from
    /// before 0.4; only the former are offered.
    case availableOnSomeHosts
    case noHostConnected
    /// Hosts are connected, and every one runs a Base from before 0.4.
    case needsNewerBase

    /// What the library shows while notes cannot sync; nil when they can.
    public var syncMessage: String? {
        switch self {
        case .available, .availableOnSomeHosts:
            return nil
        case .noHostConnected:
            return "No Base host is connected. Notes are kept on this device."
        case .needsNewerBase:
            return "Syncing notes needs a host running Base 0.4 or later, and none of the connected hosts is. "
                + "Notes are kept on this device."
        }
    }

    /// What the handoff sheet shows instead of its form; nil when a note
    /// can be handed off.
    public var handoffMessage: String? {
        switch self {
        case .available, .availableOnSomeHosts:
            return nil
        case .noHostConnected:
            return "Handing off needs a connected Base host, and none is connected. The note is kept on this device."
        case .needsNewerBase:
            return "Handing off needs a host running Base 0.4 or later, and none of the connected hosts is. "
                + "The note is kept on this device."
        }
    }

    /// Shown under the handoff form's targets when hosts were left out of
    /// them, so a missing session is explained.
    public var handoffNote: String? {
        self == .availableOnSomeHosts
            ? "Hosts running a Base older than 0.4 cannot receive notes. They and their sessions are not listed."
            : nil
    }

    /// The same in a few words, for a menu.
    public var shortMessage: String? {
        switch self {
        case .available: return nil
        case .availableOnSomeHosts: return "Hosts older than Base 0.4 are not listed."
        case .noHostConnected: return "No host is connected."
        case .needsNewerBase: return "No connected host runs Base 0.4 or later."
        }
    }
}
