import Foundation

public struct Instance: Codable, Equatable {
  public let url: URL
  public let pid: Int32
  public let startedAt: Double
  public let protocolVersion: Int
}

/// service-runner removes its own discovery file when the drained HTTP server closes.
/// Both signals are needed: a crash leaves the record, and removal precedes process exit.
public func stopCompleted(processExited: Bool, discoveryRemoved: Bool) -> Bool {
  processExited && discoveryRemoved
}
