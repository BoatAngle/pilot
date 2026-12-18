// swift-tools-version:5.10
import PackageDescription

let package = Package(
    name: "PilotSensor",
    platforms: [.macOS(.v14)],
    targets: [
        .executableTarget(
            name: "pilot-sensor",
            path: "Sources/PilotSensor"
        ),
        .executableTarget(
            name: "pilot-voice",
            path: "Sources/PilotVoice"
        ),
    ]
)
