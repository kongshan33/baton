import Foundation

public struct Status: Codable, Equatable {
  public var running: Bool
  public var needsYou: Int
  public var activeRuns: Int
  public var draining: Bool
  public static let stopped = Status(running: false, needsYou: 0, activeRuns: 0, draining: false)

  public func needsYouCount(available: Bool) -> Int? {
    available && running ? needsYou : nil
  }
}

public enum MenuItem: Hashable {
  case status, quick, open, needsYou, start, stop, shortcut
  case login(Bool)
  case quit
}
public func menuModel(_ status: Status, loginItem: Bool) -> [MenuItem] {
  [.status, .quick, .open, .needsYou, .login(loginItem), .shortcut, status.running ? .stop : .start, .quit]
}

public enum Icon: String {
  case stopped = "circle"
  case running = "play.circle"
  case needsYou = "exclamationmark.circle.fill"
}
public func iconState(_ status: Status) -> Icon {
  guard status.running else { return .stopped }
  return status.needsYou > 0 ? .needsYou : .running
}

public enum StopDecision: Equatable {
  case stopNow
  case confirm(Int)
}
public func stopDecision(_ activeRuns: Int) -> StopDecision {
  activeRuns > 0 ? .confirm(activeRuns) : .stopNow
}

/// nil means the user declined and no POST may be sent.
public func cancellationFlag(activeRuns: Int, confirm: (Int) -> Bool) -> Bool? {
  switch stopDecision(activeRuns) {
  case .stopNow: return false
  case .confirm(let count): return confirm(count) ? true : nil
  }
}

public enum Version: Equatable {
  case ok
  case mismatch(Int, Int)
}
public func versionCheck(_ client: Int, _ server: Int) -> Version {
  client == server ? .ok : .mismatch(client, server)
}

public func launchAgentPlist(node: String, cli: String, root: String, stateDir: String) throws
  -> Data
{
  let job: [String: Any] = [
    "Label": "dev.baton.service", "ProgramArguments": [node, cli, "serve", "--managed-by", "launchd"],
    "WorkingDirectory": root, "RunAtLoad": true, "ProcessType": "Interactive",
    "KeepAlive": ["SuccessfulExit": false], "EnvironmentVariables": ["BATON_STATE_DIR": stateDir],
  ]
  return try PropertyListSerialization.data(fromPropertyList: job, format: .xml, options: 0)
}
