// swift-tools-version: 5.9
import PackageDescription

let package = Package(
  name: "BatonMenu",
  platforms: [.macOS(.v13)],
  products: [
    .library(name: "BatonCore", targets: ["BatonCore"]),
    .executable(name: "BatonMenu", targets: ["BatonMenu"]),
  ],
  targets: [
    .target(name: "BatonCore"),
    .executableTarget(name: "BatonMenu", dependencies: ["BatonCore"]),
    .executableTarget(name: "BatonConfig", dependencies: ["BatonCore"]),
    .testTarget(name: "BatonCoreTests", dependencies: ["BatonCore"]),
    .testTarget(name: "BatonMenuTests", dependencies: ["BatonMenu", "BatonCore"]),
  ]
)
