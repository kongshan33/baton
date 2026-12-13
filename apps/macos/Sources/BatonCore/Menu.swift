import Foundation

// Only decode the parts of the authorized account projection needed by the menu.
struct TodayMenuCounts: Codable, Equatable {
  struct Project: Codable, Equatable {
    struct Counts: Codable, Equatable {
      let decisions: Int
      let acceptance: Int
    }
    let projectId: String
    let snapshotId: String
    let counts: Counts
  }
  let scope: String
  let projects: [Project]
  let decisions: Int
  let acceptance: Int

  var consistent: Bool {
    guard scope == "account" else { return false }
    var ids = Set<String>()
    var remainingDecisions = decisions
    var remainingAcceptance = acceptance
    for project in projects {
      let counts = project.counts
      guard !project.projectId.isEmpty, ids.insert(project.projectId).inserted,
        !project.snapshotId.isEmpty,
        counts.decisions >= 0, counts.decisions <= remainingDecisions,
        counts.acceptance >= 0, counts.acceptance <= remainingAcceptance
      else { return false }
      remainingDecisions -= counts.decisions
      remainingAcceptance -= counts.acceptance
    }
    return remainingDecisions == 0 && remainingAcceptance == 0
  }
}

public struct Status: Codable, Equatable {
  public var running: Bool
  public var needsYou: Int?
  public var activeRuns: Int
  public var draining: Bool
  public var awaitingAcceptance: Int?
  var today: TodayMenuCounts?
  public static let stopped = Status(running: false, needsYou: nil, activeRuns: 0, draining: false)

  private func account(available: Bool) -> TodayMenuCounts? {
    guard available, running, let today, today.decisions == needsYou,
      today.acceptance == awaitingAcceptance, today.consistent
    else { return nil }
    return today
  }

  public func needsYouCount(available: Bool) -> Int? {
    // Older services supply only the original open-item count.
    if today == nil && awaitingAcceptance == nil, available, running, let needsYou, needsYou >= 0 {
      return needsYou
    }
    return account(available: available)?.decisions
  }

  public func acceptanceCount(available: Bool) -> Int? {
    account(available: available)?.acceptance
  }

  public func projectCount(available: Bool) -> Int? {
    account(available: available)?.projects.count
  }

  /// The Web account view handles ambiguity. Never choose the first of several projects.
  public func singleReviewProject(available: Bool) -> String? {
    let projects = account(available: available)?.projects.filter { $0.counts.acceptance > 0 }
    return projects?.count == 1 ? projects?.first?.projectId : nil
  }

  /// Forget the previous viewer's snapshot without losing the stop-confirmation state.
  public mutating func clearCounts() {
    needsYou = nil
    awaitingAcceptance = nil
    today = nil
  }
}

public enum MenuItem: Hashable {
  case status, quick, open, needsYou, acceptance, start, stop, shortcut
  case login(Bool)
  case quit
}
public func menuModel(_ status: Status, loginItem: Bool) -> [MenuItem] {
  [
    .status, .quick, .open, .needsYou, .acceptance, .login(loginItem), .shortcut,
    status.running ? .stop : .start, .quit,
  ]
}

public enum Icon: String {
  case stopped = "circle"
  case running = "play.circle"
  case needsYou = "exclamationmark.circle.fill"
}
public func iconState(_ status: Status) -> Icon {
  guard status.running else { return .stopped }
  if let decisions = status.needsYouCount(available: true), decisions > 0 { return .needsYou }
  return .running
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
