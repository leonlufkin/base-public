// swift-tools-version:5.9
import PackageDescription

// The note library on its own, so its logic is built and tested on macOS with
// `swift test`. The app does not consume this manifest: CocoaPods compiles the
// same sources, plus `ios/Bridge`, through `BaseNotesNative.podspec`.
let package = Package(
    name: "BaseNotes",
    // .v18 needs PackageDescription 6; the string form keeps tools 5.9.
    platforms: [.macOS(.v14), .iOS("18.0")],
    products: [
        .library(name: "BaseNotes", targets: ["BaseNotes"]),
    ],
    targets: [
        .target(
            name: "BaseNotes",
            path: "ios/BaseNotes"
        ),
        .testTarget(
            name: "BaseNotesTests",
            dependencies: ["BaseNotes"],
            path: "Tests/BaseNotesTests"
        ),
    ]
)
