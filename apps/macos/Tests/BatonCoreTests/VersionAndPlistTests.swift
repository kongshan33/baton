import Foundation
import Testing

@testable import BatonCore

@Test func versionsMustMatch() {
  for client in 1...16 {
    for server in 1...16 {
      #expect(versionCheck(client, server) == (client == server ? .ok : .mismatch(client, server)))
    }
  }
}

@Test func agentUsesOnlyUserStateAndRestartsOnFailure() throws {
  for path in ["/tmp/normal", "/tmp/A & B", "/tmp/工程 <1>"] {
    let data = try launchAgentPlist(
      node: path + "/node", cli: path + "/cli", root: path, stateDir: path)
    let plist = try #require(
      PropertyListSerialization.propertyList(from: data, format: nil) as? [String: Any])
    #expect(
      Set(plist.keys) == [
        "Label", "WorkingDirectory", "ProgramArguments", "KeepAlive", "RunAtLoad", "ProcessType",
        "EnvironmentVariables",
      ])
    #expect(plist["EnvironmentVariables"] as? [String: String] == ["BATON_STATE_DIR": path])
    #expect(plist["KeepAlive"] as? [String: Bool] == ["SuccessfulExit": false])
    #expect(plist["ProgramArguments"] as? [String] == [path + "/node", path + "/cli", "serve", "--managed-by", "launchd"])
  }
}
