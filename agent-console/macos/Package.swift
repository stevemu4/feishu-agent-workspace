// swift-tools-version: 6.0
import PackageDescription
let package = Package(name: "AgentConsole", platforms: [.macOS(.v14)], products: [.executable(name: "AgentConsole", targets: ["AgentConsole"])], targets: [.executableTarget(name: "AgentConsole", resources: [.copy("Resources")])], swiftLanguageVersions: [.v5])
